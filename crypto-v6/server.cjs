"use strict";
const fs = require("node:fs"),
  http = require("node:http"),
  path = require("node:path");
const { ledger, momentum, fresh } = require("./engine.cjs");
const { trendAgent, vetoes: unsafe, executionAgent } = require("./agents.cjs");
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
let universe = [],
  history = new Map(),
  watch = [],
  round = 0,
  awake,
  unplug,
  interval,
  checking = false;
const discover = (m, source) =>
  db
    .prepare("INSERT OR IGNORE INTO discoveries VALUES(?,?,?)")
    .run(m, Date.now(), source);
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
async function manage([m, p]) {
  try {
    let unsafeExit = false;
    if (round % 4 === 0) {
      try {
        unsafeExit = unsafe(await inspect(m)).length > 0;
      } catch (e) {
        failure(m, e);
        unsafeExit = true;
      }
    }
    const q = await f.sell(m, p.units);
    if (!stopped()) book.update(m, { ...q, unsafe: unsafeExit });
  } catch (e) {
    failure(m, e);
  }
}
async function scan() {
  const now = Date.now();
  if (round % 6 === 0 || !universe.length) {
    try {
      universe = (await f.profiles()).slice(0, 20);
      for (const m of universe) discover(m, "DEX");
    } catch (e) {
      failure("", e);
    }
  }
  if (round % 30 === 0) await f.tips().catch((e) => failure("", e));
  const queued = all(
    "SELECT mint FROM discoveries WHERE source LIKE 'Pump%' AND ts>? AND mint NOT IN (SELECT mint FROM rejected) ORDER BY rowid LIMIT 6",
    now - 600000,
  ).map((x) => x.mint);
  const launches = all(
    "SELECT mint FROM discoveries WHERE source LIKE 'Pump%' ORDER BY rowid DESC LIMIT 200",
  ).map((x) => x.mint);
  const ms = [
    ...new Set([
      ...Object.keys(book.get().positions),
      ...universe,
      ...queued,
      ...launches.slice(0, 2),
      ...launches.slice((round % 18) * 10),
    ]),
  ].slice(0, 30);
  if (!ms.length || stopped()) return;
  const prices = await f.prices(ms);
  if (stopped()) return;
  watch = [];
  for (const m of ms) {
    const x = prices.get(m);
    if (!x || x.liq < 25000) {
      book.reject(m, x ? "Thin pool" : "No priced pool", Date.now());
      continue;
    }
    const h = history.get(m) || [];
    if (h.at(-1)?.pool !== x.pool) h.length = 0;
    h.push(x);
    history.set(m, h.slice(-25));
    const signal = trendAgent(h, Date.now());
    watch.push({ m, ...x, signal });
    book.event(x.ts, "sample", m, x);
  }
  for (const [m, h] of history)
    if (now - h.at(-1).ts > 180000) history.delete(m);
  if (watch.some((x) => fresh(x.ts, Date.now()))) book.heartbeat();
  const candidates = watch
    .filter((x) => !book.get().positions[x.m] && x.signal?.buy)
    .sort((a, b) => b.signal.short - a.signal.short);
  const x =
    candidates[round % (candidates.length || 1)] || watch[round % watch.length];
  if (!x || (!candidates.length && round % 2)) return;
  try {
    const r = await inspect(x.m);
    if (stopped()) return;
    const blocked = unsafe(r);
    if (blocked.length) return book.reject(x.m, blocked.join(", "), Date.now());
    if (!x.signal?.buy || !fresh(x.ts, Date.now()) || book.get().positions[x.m])
      return;
    const order = await f.entry(x.m, x, x.signal, r);
    if (!stopped()) {
      if (!executionAgent(order, Date.now()))
        return book.reject(x.m, "Exit cost or stale quote", Date.now());
      book.open(order);
    }
  } catch (e) {
    failure(x.m, e);
    book.reject(x.m, "Verification or route unavailable", Date.now());
  }
}
async function tick() {
  if (stopped()) return finish();
  if (checking) return;
  checking = true;
  try {
    await Promise.allSettled([
      scan().catch((e) => failure("", e)),
      ...Object.entries(book.get().positions).map(manage),
    ]);
  } catch (e) {
    failure("", e);
  } finally {
    round++;
    checking = false;
  }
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
        "-i", "-w", String(process.pid), "-t",
        String(Math.ceil((book.get().end - Date.now()) / 1000)),
      ]);
      awake.on("error", () => failure("", Error("Idle sleep guard unavailable")));
    }
    unplug = f.pump(discover);
    interval = setInterval(tick, 10000);
    tick();
  });
