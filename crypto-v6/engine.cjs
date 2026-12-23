"use strict";
const { exitReason } = require("./momentum.cjs");
const { evaluate, limits } = require("./risk.cjs");
const { DatabaseSync } = require("node:sqlite");
const HORIZON = 48 * 3600000;
const valid = (n) => Number.isFinite(n) && n > 0;
const fresh = (ts, now) =>
  valid(ts) && ts <= now && now - ts <= limits.maxAgeMs;
const address = (m) =>
  typeof m === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(m);
function momentum(history, now) {
  const h = history.filter((x) => x.ts <= now && x.ts >= now - 150000);
  const last = h.at(-1),
    near = (s) => h.findLast((x) => x.ts <= now - s * 1000);
  const a = near(30),
    b = near(90);
  if (
    !a ||
    !b ||
    now - a.ts > 50000 ||
    now - b.ts > 110000 ||
    !fresh(last.ts, now) ||
    h.some((x, i) => !valid(x.price) || (i && x.ts - h[i - 1].ts > 30000))
  )
    return null;
  const short = last.price / a.price - 1,
    long = last.price / b.price - 1;
  return {
    short,
    long,
    buy:
      short >= 0.003 &&
      long >= 0.01 &&
      long <= 0.25 &&
      last.buys >= 5 &&
      last.buys > last.sells &&
      last.volume >= 1000,
  };
}
function security(m, account, report, accounts) {
  const mint = account?.data?.parsed?.info,
    token = report?.token;
  if (
    !mint ||
    !token ||
    !Array.isArray(report.topHolders) ||
    !report.topHolders.length ||
    !Array.isArray(report.risks)
  )
    throw Error("Incomplete risk report");
  const holders = report.topHolders.slice(0, 10);
  const whales = holders.map((h, i) => {
    const v = accounts?.[i]?.data?.parsed?.info;
    if (
      !v ||
      v.mint !== m ||
      v.owner !== h.owner ||
      !address(h.owner) ||
      !valid(+mint.supply) ||
      !valid(+v.tokenAmount?.amount) ||
      !valid(h.pct)
    )
      throw Error("Holder mismatch");
    const pct = (100 * Number(v.tokenAmount.amount)) / Number(mint.supply);
    if (Math.abs(pct - h.pct) > 1) throw Error("Stale concentration");
    return { wallet: h.owner, pct };
  });
  const owners = new Map();
  for (const x of whales)
    owners.set(x.wallet, (owners.get(x.wallet) || 0) + x.pct);
  const standard =
    account.owner === "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" ||
    (account.owner === "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb" &&
      Array.isArray(mint.extensions) &&
      mint.extensions.every((x) =>
        ["metadataPointer", "tokenMetadata", "mintCloseAuthority"].includes(
          x.extension,
        ),
      ));
  return {
    whales,
    decimals: mint.decimals,
    mintSafe:
      mint.mintAuthority === null &&
      token.mintAuthority === null &&
      mint.isInitialized === true &&
      standard,
    freezeSafe: mint.freezeAuthority === null && token.freezeAuthority === null,
    sourcesAgree:
      report.mint === m &&
      token.decimals === mint.decimals &&
      account.owner === report.tokenProgram &&
      valid(+token.supply) &&
      Math.abs(+mint.supply / +token.supply - 1) < 0.01 &&
      report.rugged === false &&
      Number.isFinite(report.score_normalised) &&
      report.score_normalised <= 30 &&
      report.risks.every((r) => r.level === "info"),
    concentrationSafe:
      whales.length === 10 &&
      Math.max(...owners.values()) <= 15 &&
      whales.reduce((s, x) => s + x.pct, 0) <= 40 &&
      holders.every((h) => h.insider === false),
  };
}
function ledger(file, start = Date.now()) {
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode=WAL;PRAGMA synchronous=FULL;
 CREATE TABLE IF NOT EXISTS state(id INTEGER PRIMARY KEY,body TEXT);
 CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY,ts INTEGER,kind TEXT,mint TEXT,body TEXT);
 CREATE INDEX IF NOT EXISTS bytype ON events(kind,id);
 CREATE TABLE IF NOT EXISTS discoveries(mint TEXT PRIMARY KEY,ts INTEGER,source TEXT);
 CREATE TABLE IF NOT EXISTS rejected(mint TEXT PRIMARY KEY,ts INTEGER,reason TEXT);`);
  const get = () =>
    JSON.parse(db.prepare("SELECT body FROM state WHERE id=1").get().body);
  const init = {
    start,
    end: start + HORIZON,
    cash: limits.startingBalance,
    peak: 1000,
    maxDD: 0,
    positions: {},
    closed: 0,
    wins: 0,
    net: 0,
    fees: 0,
    halt: false,
    last: 0,
    activeMs: 0,
    maxGap: 0,
  };
  db.prepare("INSERT OR IGNORE INTO state VALUES(1,?)").run(
    JSON.stringify(init),
  );
  const event = (ts, k, m, data) =>
    db
      .prepare("INSERT INTO events(ts,kind,mint,body) VALUES(?,?,?,?)")
      .run(ts, k, m, JSON.stringify(data));
  function change(fn) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const s = get();
      const res = fn(s);
      db.prepare("UPDATE state SET body=? WHERE id=1").run(JSON.stringify(s));
      db.exec("COMMIT");
      return res;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  function totals(s) {
    const ps = Object.values(s.positions),
      gross = ps.reduce((a, p) => a + p.mark, 0);
    return {
      gross,
      equity: s.cash + gross,
      committed: ps.reduce((a, p) => a + Math.max(p.mark, p.cost), 0),
    };
  }
  function mark(s) {
    const { equity } = totals(s);
    s.peak = Math.max(s.peak, equity);
    s.maxDD = Math.max(s.maxDD, 1 - equity / s.peak);
  }
  function reject(m, reason, now) {
    db.prepare("INSERT OR REPLACE INTO rejected VALUES(?,?,?)").run(
      m,
      now,
      reason,
    );
    event(now, "reject", m, { reason });
    return reason;
  }
  function open(x, now = Date.now()) {
    return change((s) => {
      const { mint: m, amount, units, fee, liquidation } = x;
      const { equity, committed } = totals(s);
      if (s.halt || now >= s.end - 300000 || now < s.start) return "Stopped";
      if (
        !address(m) ||
        s.positions[m] ||
        !valid(amount) ||
        !valid(fee) ||
        !valid(liquidation) ||
        typeof units !== "string" ||
        !/^\d+$/.test(units) ||
        !valid(+units) ||
        !x.signal ||
        x.signal.buy !== true ||
        !fresh(x.quoteTime, now) ||
        !fresh(x.priceTime, now) ||
        Object.values(s.positions).some(
          (p) => p.unsafe || !fresh(p.updated, now),
        )
      )
        return reject(m, "Unready or stale", now);
      const cost = amount + fee;
      const risk = evaluate(
        {
          ...x.risk,
          timestamp: x.timestamp,
          mode: "paper",
          killSwitch: s.halt,
          equity: Math.min(equity, equity - cost + liquidation),
          tokenExposure: 0,
          grossExposure: committed,
          orderNotional: amount,
          estimatedCosts: fee + Math.max(0, amount - liquidation),
        },
        now,
      );
      if (
        risk.status !== "PAPER_ELIGIBLE" ||
        cost > s.cash ||
        liquidation > cost ||
        liquidation < amount * 0.94
      )
        return reject(
          m,
          risk.status === "PAPER_ELIGIBLE" ? "Execution cost" : risk.reason,
          now,
        );
      s.cash -= cost;
      s.fees += fee;
      s.positions[m] = {
        cost,
        units,
        strategy: x.strategy,
        opened: now,
        mark: liquidation,
        updated: now,
        high: liquidation,
      };
      mark(s);
      event(now, "buy", m, x);
      return "buy";
    });
  }
  function flagUnsafe(m) {
    change((s) => {
      if (s.positions[m] && !s.halt) {
        s.positions[m].unsafe = true;
        event(Date.now(), "pending-safety", m, {});
      }
    });
  }
  function update(m, q, now = Date.now()) {
    return change((s) => {
      const p = s.positions[m];
      if (!p || s.halt || now >= s.end) return;
      if (
        !fresh(q.ts, now) ||
        q.ts < p.opened ||
        q.units !== p.units ||
        !valid(q.proceeds) ||
        !valid(q.fee) ||
        q.fee >= q.proceeds
      ) {
        event(now, "failed", m, { reason: "No current exit quote" });
        return;
      }
      p.mark = q.proceeds - q.fee;
      p.updated = q.ts;
      p.high = Math.max(p.high, p.mark);
      mark(s);
      const { equity, gross } = totals(s);
      const reason =
        p.mark > equity * 0.02 || gross > equity * 0.1
          ? "exposure"
          : q.unsafe || p.unsafe
            ? "safety"
            : exitReason(p, now) ||
              (now - p.opened >= 300000 || s.end - now < 60000 ? "time" : null);
      event(now, "mark", m, q);
      if (!reason) return;
      const net = p.mark - p.cost;
      s.cash += p.mark;
      s.fees += q.fee;
      s.net += net;
      s.closed++;
      s.wins += Number(net > 0);
      delete s.positions[m];
      event(now, "sell", m, { ...q, net, reason, strategy: p.strategy });
      return reason;
    });
  }
  function heartbeat(now = Date.now()) {
    change((s) => {
      const delta = now - (s.last || s.start);
      if (delta > 0 && delta <= 30000) s.activeMs += delta;
      s.maxGap = Math.max(s.maxGap, delta);
      s.last = now;
    });
  }
  function halt() {
    change((s) => {
      s.halt = true;
      event(Date.now(), "halt", "", {});
    });
  }
  return {
    db,
    get,
    totals,
    event,
    reject,
    open,
    update,
    flagUnsafe,
    heartbeat,
    halt,
  };
}
module.exports = { ledger, momentum, security, fresh, address, valid, HORIZON };
