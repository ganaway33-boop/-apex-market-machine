"use strict";
const fs = require("node:fs"),
  http = require("node:http"),
  path = require("node:path");
const { ledger, fresh } = require("./engine.cjs");
const { vetoes: unsafe, executionAgent } = require("./agents.cjs");
const f = require("./feeds.cjs");
const dir = process.env.APEX_DATA || path.join(__dirname, "data");
const port = Number(process.env.PORT || 8786),
  host = "127.0.0.1:" + port;
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
const stop = path.join(dir, "STOP"),
  book = ledger(path.join(dir, "paper.sqlite")),
  db = book.db;
db.exec(
  "CREATE INDEX IF NOT EXISTS wallet_events ON events(mint,id) WHERE kind='whale'",
);
const all = (sql, ...args) => db.prepare(sql).all(...args);
const recent = (kind, n) =>
  all(
    "SELECT ts,mint,body FROM events WHERE kind=? ORDER BY id DESC LIMIT ?",
    kind,
    n,
  ).map((x) => ({ ...x, body: JSON.parse(x.body) }));
const {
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
} = require("./scanner.cjs");
const metrics = telemetry(book);
const policy = require("./momentum.cjs"),
  performanceStats = policy.monitor(book);
function filter(m, reason, detail = {}) {
  const now = Date.now();
  book.event(now, "filter", m, { reason, ...detail });
  book.reject(m, reason, now);
}
const history = new Map(),
  checked = new Map(),
  seen = new Map(),
  lists = new Map(),
  running = new Set();
let watch = [],
  round = 0,
  awake,
  unplug,
  interval,
  checking = false,
  missed = 0;
const managing = new Set();
const retryPrice = new Map();
const past = all(
  "SELECT ts,kind,body FROM events WHERE ts>? AND kind IN ('route','mark','buy','failed')",
  Date.now() - 60000,
);
const previous = past.some((x) => x.kind === "route")
  ? past.filter((x) => x.kind === "route").map((x) => x.ts)
  : past.flatMap((x) => (x.kind === "buy" ? [x.ts, x.ts] : [x.ts]));
const budget = quoteBudget(previous);
function track(m) {
  book.event(Date.now(), "route", m, {});
}
const discover = (m, source) =>
  db
    .prepare("INSERT OR IGNORE INTO discoveries VALUES(?,?,?)")
    .run(m, Date.now(), source);
function transactional(fn) {
  db.exec("BEGIN IMMEDIATE");
  try {
    fn();
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
function background(name, load) {
  if (running.has(name)) return;
  running.add(name);
  load()
    .catch((e) => failure("", e))
    .finally(() => running.delete(name));
}
function refreshListings(retry = false) {
  const names = ["Profiles", "Updates", "Boosts", "Communities", "Raydium"];
  // Stagger trending pages to avoid competing for a shared public quota.
  if (round % 6 === 0) names.push("Trending " + (1 + ((round / 6) % 4)));
  for (const name of names) {
    if (
      retry &&
      !name.startsWith("Trending ") &&
      f.health[name]?.status === "OK"
    )
      continue;
    background(name, async () => {
      const ms = await f.listings(name);
      if (stopped()) return;
      lists.set(name, ms);
      transactional(() => {
        for (const m of ms) discover(m, name);
      });
    });
  }
}
function stopped() {
  if (fs.existsSync(stop) && !book.get().halt) book.halt();
  const s = book.get();
  return s.halt || Date.now() >= s.end;
}
function finish() {
  if (interval) {
    clearInterval(interval);
    interval = null;
    unplug();
    awake?.kill();
    book.event(Date.now(), "ended", "", {});
  }
}
function state() {
  const s = book.get(),
    total = book.totals(s);
  return {
    ...s,
    ...total,
    now: Date.now(),
    pnl: total.equity - 1000,
    winRate: s.closed ? s.wins / s.closed : null,
    health: f.health,
    strategy: performanceStats(s, Date.now()),
    speed: {
      ...metrics.stats(Date.now()),
      pass: PASS,
      max: MAX,
      lanes: LANES,
      missed,
      quotes: budget.used(),
    },
    watch,
    discoveries: all(
      "SELECT source,count(*) n FROM discoveries GROUP BY source",
    ),
    latest: all("SELECT * FROM discoveries ORDER BY rowid DESC LIMIT 8"),
    rejections: all(
      "SELECT reason,count(*) n FROM rejected GROUP BY reason ORDER BY n DESC",
    ),
    whales: recent("whale", 8),
    trades: all(
      "SELECT ts,mint,kind,body FROM events WHERE kind IN ('buy','sell') ORDER BY id DESC LIMIT 50",
    ).map((x) => ({ ...x, body: JSON.parse(x.body) })),
    errors: recent("failed", 4),
  };
}
function failure(m, e) {
  book.event(Date.now(), "failed", m, { reason: e.message.slice(0, 90) });
}
async function inspect(m) {
  const r = await f.verify(m);
  const prev = all(
    "SELECT body FROM events WHERE kind='whale' AND mint=? ORDER BY id DESC LIMIT 1",
    m,
  )[0];
  const before = prev ? JSON.parse(prev.body).whales : [];
  for (const w of r.whales) {
    const old = before.find((x) => x.wallet === w.wallet);
    w.delta = old ? w.pct - old.pct : null;
  }
  book.event(Date.now(), "whale", m, r);
  return r;
}
async function manage([m, p], audit) {
  try {
    let unsafeExit = false;
    if (audit) {
      try {
        unsafeExit = unsafe(await inspect(m)).length > 0;
      } catch (e) {
        failure(m, e);
        unsafeExit = true;
      }
    }
    if (stopped()) return;
    if (unsafeExit) book.flagUnsafe(m);
    budget.exit();
    track(m);
    const q = await f.sell(m, p.units);
    if (!stopped()) book.update(m, { ...q, unsafe: unsafeExit });
  } catch (e) {
    failure(m, e);
  }
}
async function consider(x, signal) {
  const m = x.m;
  let permit;
  try {
    checked.set(m, Date.now());
    retryPrice.delete(m);
    if (signal)
      book.event(Date.now(), "candidate", m, {
        signal: x.signal,
        fast: x.fast,
        impulse: x.impulse,
      });
    const r = await inspect(m);
    if (stopped()) return;
    const blocked = unsafe(r);
    if (blocked.length) return book.reject(m, blocked.join(", "), Date.now());
    const s = book.get();
    if (
      !signal ||
      !fresh(x.ts, Date.now()) ||
      s.positions[m] ||
      s.end - Date.now() <= 300000
    )
      return;
    if (Object.values(s.positions).some((p) => !fresh(p.updated, Date.now())))
      return book.reject(m, "Stale position mark", Date.now());
    if (Object.values(s.positions).some((p) => p.unsafe))
      return book.reject(m, "Pending safety exit", Date.now());
    permit = budget.reserve(Object.keys(s.positions).length);
    if (!permit)
      return book.reject(m, "Quote capacity reserved for exits", Date.now());
    const request = (direct) =>
      f.entry(
        m,
        x,
        x.signal,
        r,
        {
          take() {
            if (stopped()) throw Error("Stopped");
            permit.take();
            track(m);
          },
        },
        direct,
      );
    let order = await request(false);
    if (stopped()) return;
    if (
      !policy.affordable(order) &&
      executionAgent(order, Date.now()) &&
      (order.q.hops > 1 || order.back.hops > 1) &&
      Date.now() - x.ts < 4000
    ) {
      // A second complete route needs a fresh reservation. Exits always win.
      permit.release();
      permit = budget.reserve(Object.keys(book.get().positions).length);
      if (permit) {
        try {
          const alt = await request(true);
          if (
            executionAgent(alt, Date.now()) &&
            policy.affordable(alt) &&
            alt.liquidation > order.liquidation
          ) {
            order = { ...alt, originalDrag: policy.drag(order) };
          }
        } catch (e) {
          if (!stopped())
            book.event(Date.now(), "direct-unavailable", m, {
              reason: e.message.slice(0, 80),
            });
        }
      }
    }
    if (stopped()) return;
    if (!executionAgent(order, Date.now()))
      return book.reject(m, "Exit cost or stale quote", Date.now());
    // The synchronous ledger re-reads exposure and all gates inside the
    // transaction, including when two valid quote pairs arrive together.
    if (stopPauses(db, Date.now()).has(m))
      return book.reject(m, "Loss or safety cooldown", Date.now());
    const { reason, hurdle } = policy.costCheck(order, Date.now());
    if (reason === "Momentum below cost buffer") retryPrice.set(m, x.price);
    if (reason) return filter(m, reason, { hurdle, signal: x.signal });
    if (!policy.affordable(order))
      return filter(m, "Round trip above 2.5%", {
        hurdle,
        drag: policy.drag(order),
      });
    book.open({
      ...order,
      hurdle,
      impulse: x.impulse,
      fast: x.fast,
      strategy: policy.version,
    });
  } catch (e) {
    failure(m, e);
    if (!stopped())
      book.reject(m, "Verification or route unavailable", Date.now());
  } finally {
    permit?.release();
  }
}
async function scan(fast = false) {
  const now = Date.now(),
    held = Object.keys(book.get().positions),
    pass = round;
  const pump = all(
    "SELECT mint FROM discoveries WHERE source LIKE 'Pump%' AND ts>? ORDER BY rowid DESC LIMIT 600",
    now - 3600000,
  ).map((x) => x.mint);
  const hot = [...history]
    .filter(([, h]) => fresh(h.at(-1).ts, now))
    .sort((a, b) => (b[1].at(-1).volume || 0) - (a[1].at(-1).volume || 0))
    .map(([m]) => m);
  const sources = [...lists.values()].flat();
  const ms = fast
    ? fastList(watch, now)
    : selectMints(held, hot, sources, pump, seen);
  if (!ms.length || stopped()) return;
  const prices = await lookup(ms, f.prices, failure);
  if (stopped()) return;
  const at = Date.now(),
    next = [];
  transactional(() => {
    for (const [m, x] of prices) {
      seen.set(m, at);
      if (!x || x.liq < 25000 || !fresh(x.ts, at)) {
        history.delete(m);
        book.reject(
          m,
          !x ? "No priced pool" : x.liq < 25000 ? "Thin pool" : "Stale pool",
          at,
        );
        continue;
      }
      next.push(addSample(history, m, x, at));
      book.event(x.ts, "sample", m, x);
    }
  });
  for (const [m, ts] of seen)
    if (at - ts > 600000) {
      history.delete(m);
      seen.delete(m);
      checked.delete(m);
      retryPrice.delete(m);
    }
  watch = (
    fast
      ? [...next, ...watch.filter((x) => !ms.includes(x.m) && fresh(x.ts, at))]
      : next
  ).sort(
    (a, b) =>
      Number(!!b.signal?.buy) - Number(!!a.signal?.buy) ||
      (b.volume || 0) - (a.volume || 0),
  );
  if (!fast && next.length) book.heartbeat(at);
  const positions = {
    ...Object.fromEntries(held.map((m) => [m, true])),
    ...book.get().positions,
  };
  const paused = stopPauses(db, at);
  for (const x of next) {
    x.fast = fast;
    x.pausedUntil = paused.get(x.m);
    if (x.signal?.buy && !positions[x.m]) {
      x.filter = x.pausedUntil
        ? "Loss or safety cooldown"
        : policy.setup(history.get(x.m), x.signal, at);
      x.impulse = policy.impulse(history.get(x.m), at);
      if (!x.filter && !x.impulse) x.filter = "No fresh 12s impulse";
      if (x.filter) filter(x.m, x.filter, { signal: x.signal });
      else if (x.price > retryPrice.get(x.m) && at - checked.get(x.m) >= 2200)
        checked.delete(x.m);
    }
  }
  const picks = candidates(next, positions, checked, at);
  if (picks.length) {
    await Promise.allSettled(picks.map((x) => consider(x, true)));
  } else if (!fast && pass % 4 === 0) {
    const standby = watch.find(
      (x) =>
        !positions[x.m] &&
        !x.signal?.buy &&
        (!checked.has(x.m) || at - checked.get(x.m) > 60000),
    );
    if (standby) await consider(standby, false);
  }
}
function restore() {
  const now = Date.now();
  for (const e of all(
    "SELECT ts,kind,mint,body FROM events WHERE ts>? AND kind IN ('sample','reject','candidate') ORDER BY id",
    now - 150000,
  )) {
    if (e.kind === "candidate") {
      checked.set(e.mint, e.ts);
      continue;
    }
    const x = JSON.parse(e.body);
    if (e.kind === "sample") {
      if (x.liq >= 25000) addSample(history, e.mint, x, e.ts);
      seen.set(e.mint, e.ts);
    } else if (
      ["Thin pool", "No priced pool", "Stale pool"].includes(x.reason)
    ) {
      history.delete(e.mint);
    }
  }
}
let half = false;
function tick() {
  if (stopped()) return finish();
  half = !half;
  if (!half) {
    if (!checking) {
      checking = true;
      scan(true)
        .catch((e) => failure("", e))
        .finally(() => (checking = false));
    }
    return;
  }
  const ts = Date.now();
  metrics.record(ts);
  if (round % 12 === 0) refreshListings();
  else if (round % 3 === 0) refreshListings(true);
  if (round % 60 === 0) background("Jito", f.tips);
  if (round % 2 === 0) {
    for (const [m, p] of Object.entries(book.get().positions)) {
      if (managing.has(m)) continue;
      managing.add(m);
      manage([m, p], round % 8 === 0).finally(() => managing.delete(m));
    }
  }
  if (!checking) {
    checking = true;
    scan()
      .catch((e) => failure("", e))
      .finally(() => (checking = false));
  } else missed++;
  round++;
}
const html = fs.readFileSync(path.join(__dirname, "dashboard.html"));
http
  .createServer((req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    );
    if (req.headers.host !== host) return res.writeHead(403).end();
    if (
      req.method === "POST" &&
      req.url === "/stop" &&
      req.headers.origin === "http://" + host &&
      req.headers["x-apex"] === "halt"
    ) {
      book.halt();
      finish();
      return res.writeHead(204).end();
    }
    if (req.method === "GET" && req.url === "/state")
      return res
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify(state()));
    if (req.method === "GET" && req.url === "/")
      return res
        .writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
        .end(html);
    res.writeHead(404).end();
  })
  .listen(port, "127.0.0.1", () => {
    console.log("Paper dashboard http://" + host);
    if (stopped()) return;
    if (process.env.APEX_AWAKE === "1" && process.platform === "darwin") {
      awake = require("node:child_process").spawn("/usr/bin/caffeinate", [
        "-i",
        "-w",
        String(process.pid),
        "-t",
        String(Math.ceil((book.get().end - Date.now()) / 1000)),
      ]);
      awake.on("error", () =>
        failure("", Error("Idle sleep guard unavailable")),
      );
    }
    restore();
    unplug = f.pump(discover);
    interval = setInterval(tick, PASS / 2);
    tick();
  });
