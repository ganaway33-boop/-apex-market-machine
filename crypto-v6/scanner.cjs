"use strict";
const { fresh, address } = require("./engine.cjs");
const { pauses } = require("./momentum.cjs");
const { trendAgent } = require("./agents.cjs");
const PASS = 5000,
  BATCH = 30,
  MAX = 240,
  LANES = 3;
const minute = 60000;

// Use the older scanner's actual sample/rejection stream for a like-for-like
// comparison. A discovered mint without a completed lookup doesn't count.
function telemetry(book, now = Date.now()) {
  const db = book.db;
  db.exec(`CREATE TABLE IF NOT EXISTS expansion(id INTEGER PRIMARY KEY,ts INTEGER,baseline TEXT);
 CREATE TABLE IF NOT EXISTS equity_curve(ts INTEGER PRIMARY KEY,pnl REAL,realized REAL);
 CREATE INDEX IF NOT EXISTS bytime ON events(ts);
 
 CREATE INDEX IF NOT EXISTS classified ON discoveries(source,ts);`);
  const counts = (from, to) =>
    db
      .prepare(
        `SELECT
 count(DISTINCT CASE WHEN kind='sample' OR (kind='reject' AND json_extract(body,'$.reason') IN ('Thin pool','No priced pool')) THEN mint END) AS scanned,
 count(DISTINCT CASE WHEN kind='sample' THEN mint END) AS liquid,
 count(CASE WHEN kind='sample' THEN 1 END) AS samples,
 count(CASE WHEN kind='buy' THEN 1 END) AS buys,
 count(CASE WHEN kind='sell' THEN 1 END) AS sells,
 count(CASE WHEN kind='candidate' THEN 1 END) AS checks
 FROM events WHERE ts>=? AND ts<?`,
      )
      .get(from, to);
  let row = db.prepare("SELECT * FROM expansion WHERE id=1").get();
  if (!row) {
    const s = book.get();
    const b = {
      ...counts(Math.max(s.start, now - minute), now),
      minutes: (now - s.start) / minute,
      entries: s.closed + Object.keys(s.positions).length,
      closed: s.closed,
      pnl: book.totals(s).equity - 1000,
      net: s.net,
      fees: s.fees,
    };
    db.prepare("INSERT INTO expansion VALUES(1,?,?)").run(
      now,
      JSON.stringify(b),
    );
    row = { ts: now, baseline: JSON.stringify(b) };
  }
  const baseline = JSON.parse(row.baseline);
  function record(ts) {
    const s = book.get();
    db.prepare("INSERT OR REPLACE INTO equity_curve VALUES(?,?,?)").run(
      ts,
      book.totals(s).equity - 1000,
      s.net,
    );
  }
  function stats(ts) {
    return {
      since: row.ts,
      baseline,
      current: counts(Math.max(row.ts, ts - minute + 1), ts + 1),
      curve: db
        .prepare("SELECT * FROM equity_curve ORDER BY ts DESC LIMIT 180")
        .all()
        .reverse(),
    };
  }
  return { record, stats };
}

// A single extra DEX batch between full scans. Never displace full coverage.
function fastList(watch, now) {
  return watch
    .filter(
      (x) =>
        fresh(x.ts, now) && x.volume >= 1000 && x.buys >= 5 && x.liq >= 25000,
    )
    .sort(
      (a, b) =>
        Number(!!b.signal?.buy) - Number(!!a.signal?.buy) ||
        b.buys / (b.sells + b.buys) - a.buys / (a.sells + a.buys) ||
        b.volume - a.volume,
    )
    .slice(0, BATCH)
    .map((x) => x.m);
}
function selectMints(held, hot, sources, pump, seen) {
  const age = (a, b) => (seen.get(a) || 0) - (seen.get(b) || 0);
  const universe = [...new Set([...sources, ...pump])]
    .filter(address)
    .sort(age);
  const chosen = new Set([...held, ...hot.slice(0, 150), ...pump.slice(0, 10)]);
  for (const m of universe) {
    if (chosen.size >= MAX) break;
    chosen.add(m);
  }
  return [...chosen].slice(0, MAX);
}

async function lookup(mints, prices, fail) {
  const found = new Map(),
    queue = [];
  for (let i = 0; i < mints.length; i += BATCH)
    queue.push(mints.slice(i, i + BATCH));
  async function worker() {
    while (queue.length) {
      const batch = queue.shift();
      try {
        const result = await prices(batch);
        if (!(result instanceof Map)) throw Error("Invalid DEX response");
        for (const m of batch) found.set(m, result.get(m));
      } catch (e) {
        fail("", e);
      }
    }
  }
  await Promise.all(Array.from({ length: LANES }, worker));
  return found;
}

function addSample(history, m, x, now) {
  let h = history.get(m) || [];
  if (h.at(-1)?.pool !== x.pool || x.ts - h.at(-1).ts > 30000) h = [];
  h.push(x);
  h = h.filter((y) => now - y.ts <= 150000);
  history.set(m, h);
  const signal = trendAgent(h, now);
  // Faster sampling must still provide roughly 20s of persistent depth.
  if (signal?.buy && (x.ts - h[0].ts < 20000 || h.some((y) => y.liq < 25000)))
    signal.buy = false;
  return { m, ...x, signal };
}

// Consult persisted fills so restarting never clears a cooling period.
function stopPauses(db, now) {
  return pauses(
    db
      .prepare(
        `SELECT mint,ts,json_extract(body,'$.reason') reason,json_extract(body,'$.net') net FROM events WHERE kind='sell' AND ts>? ORDER BY id`,
      )
      .all(now - 3600000),
    now,
  );
}

function candidates(watch, positions, checked, now) {
  return watch
    .filter(
      (x) =>
        x.signal?.buy &&
        !x.filter &&
        !(x.pausedUntil > now) &&
        !positions[x.m] &&
        fresh(x.ts, now) &&
        (!checked.has(x.m) || now - checked.get(x.m) >= 9500),
    )
    .sort(
      (a, b) =>
        (b.impulse || 0) - (a.impulse || 0) ||
        (checked.get(a.m) || 0) - (checked.get(b.m) || 0) ||
        b.signal.short - a.signal.short,
    )
    .slice(0, LANES);
}

// Keyless Jupiter budget. A two-sided entry must leave room for scheduled
// marks on existing and pending positions. Exit requests take precedence.
function quoteBudget(initial = [], clock = Date.now) {
  let times = initial.slice(),
    pending = 0,
    held = 0;
  function used(at = clock()) {
    times = times.filter((t) => t > at - minute);
    return times.length;
  }
  function reserve(open) {
    const now = clock();
    used(now);
    for (let i = 0; i <= 5; i++) {
      const prior = times.filter((t) => t > now + i * 10000 - minute).length;
      if (prior + held + 2 + (open + pending + 1) * (i + 1) > 30) return null;
    }
    held += 2;
    pending++;
    let left = 2,
      done = false;
    return {
      take() {
        if (done || !left || used() >= 30) throw Error("Jupiter capacity");
        held--;
        left--;
        times.push(clock());
      },
      release() {
        if (!done) {
          held -= left;
          pending--;
          done = true;
        }
      },
    };
  }
  function exit() {
    if (used() >= 30) throw Error("Jupiter capacity");
    times.push(clock());
  }
  return { reserve, exit, used };
}
module.exports = {
  PASS,
  MAX,
  LANES,
  telemetry,
  fastList,
  selectMints,
  lookup,
  addSample,
  candidates,
  stopPauses,
  quoteBudget,
};
