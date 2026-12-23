"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict");
const { ledger } = require("./engine.cjs");
const {
  MAX,
  LANES,
  selectMints,
  lookup,
  candidates,
  addSample,
  telemetry,
  quoteBudget,
} = require("./scanner.cjs");
const now = 1700000000000;
const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const ids = Array.from(
  { length: 700 },
  (_, i) => "A".repeat(42) + alphabet[Math.floor(i / 58)] + alphabet[i % 58],
);
test("rotation preserves held and liquid mints, rotates older inventory, no duplicates", () => {
  const seen = new Map(),
    args = [
      [ids[699]],
      ids.slice(0, 150),
      ids.slice(0, 240),
      ids.slice(150, 600),
      seen,
    ];
  const a = selectMints(...args);
  assert.equal(a.length, MAX);
  assert.equal(new Set(a).size, a.length);
  assert.ok(a.includes(ids[699]));
  for (const m of a) seen.set(m, now);
  const b = selectMints(...args);
  assert.ok(b.every((m, i) => i > 150 || a.includes(m)));
  assert.ok(b.some((m) => !seen.has(m)));
});
test("eight batch requests, partial failure cannot turn into a sample", async () => {
  let active = 0,
    peak = 0,
    attempts = 0,
    failures = 0;
  const res = await lookup(
    ids.slice(0, 240),
    async (batch) => {
      assert.ok(batch.length <= 30);
      attempts++;
      peak = Math.max(peak, ++active);
      await new Promise((r) => setTimeout(r, 3));
      active--;
      if (batch.includes(ids[75])) throw Error("HTTP 429");
      return new Map([[batch[0], { liq: 34000 }]]);
    },
    () => failures++,
  );
  assert.equal(peak, LANES);
  assert.equal(failures, 1);
  assert.equal(attempts, 8);
  assert.equal(res.size, 210);
  assert.ok(!res.has(ids[75]));
  assert.equal(res.get(ids[2]), undefined);
});
test("faster samples require full momentum windows and reset on changing pool", () => {
  const history = new Map();
  for (let i = 0; i <= 19; i++) {
    const ts = now + 5000 * i;
    const x = addSample(
      history,
      ids[0],
      {
        ts,
        price: 1 + 0.002 * i,
        pool: i === 19 ? ids[2] : ids[1],
        liq: 30000,
        volume: 2000,
        buys: 30,
        sells: 14,
      },
      ts,
    );
    if (i < 18 || i === 19) assert.equal(x.signal, null);
    else assert.ok(x.signal.buy);
  }
});
test("three independent signals, no occupied, just-checked or stale token", () => {
  const rows = ids.slice(0, 8).map((m, i) => ({
    m,
    signal: { buy: i !== 3, short: 1 / i },
    ts: now - (i === 1 ? 31000 : 0),
  }));
  assert.deepEqual(
    candidates(rows, { [ids[0]]: {} }, new Map([[ids[2], now]]), now).map(
      (x) => x.m,
    ),
    ids.slice(4, 7),
  );
});
test("entry reservations prioritize exits and recover after a rolling minute", () => {
  let t = now;
  const b = quoteBudget(Array(27).fill(t), () => t);
  assert.equal(b.reserve(2), null);
  b.exit();
  b.exit();
  b.exit();
  assert.throws(() => b.exit());
  t += 60001;
  const permits = [b.reserve(0), b.reserve(0), b.reserve(0)];
  for (const p of permits) {
    p.take();
    p.take();
    assert.throws(() => p.take());
    p.release();
  }
  assert.equal(b.used(), 6);
  assert.equal(b.reserve(4), null);
  for (let i = 0; i < 20; i++) b.reserve(0).release();
  assert.equal(b.used(), 6);
});
test("rate comparison excludes failed probes and repeated addresses, persists across restarts", () => {
  const book = ledger(":memory:", now - 120000);
  book.event(now - 5000, "sample", ids[1], {});
  book.reject(ids[1], "Thin pool", now - 1000);
  book.event(now - 500, "failed", ids[2], {});
  const telemetry1 = telemetry(book, now);
  book.event(now + 50, "sample", ids[2], {});
  book.event(now + 60, "candidate", ids[2], {});
  book.reject(ids[3], "No priced pool", now + 70);
  telemetry1.record(now + 75);
  const r = telemetry(book, now + 80).stats(now + 100);
  assert.equal(r.baseline.scanned, 1);
  assert.equal(r.baseline.minutes, 2);
  assert.equal(r.current.scanned, 2);
  assert.equal(r.current.liquid, 1);
  assert.equal(r.current.checks, 1);
  assert.equal(r.current.buys, 0);
  assert.equal(r.curve[0].pnl, 0);
  assert.equal(r.since, now);
});
test("incomplete RugCheck evidence blocks the candidate before RPC", async () => {
  const f = require("./feeds.cjs"),
    original = global.fetch;
  let calls = 0;
  try {
    global.fetch = async () => {
      calls++;
      return Response.json(
        { topHolders: null },
        { headers: { Date: new Date().toUTCString() } },
      );
    };
    await assert.rejects(f.verify(ids[1]), /missing top ten holders/);
    assert.equal(calls, 1);
  } finally {
    global.fetch = original;
  }
});
test("a stop pauses just that mint for five minutes, across scanner restarts", () => {
  const { stopPauses } = require("./scanner.cjs"),
    book = ledger(":memory:", now);
  book.event(now, "sell", ids[1], { reason: "stop" });
  book.event(now, "sell", ids[2], { reason: "time" });
  const paused = stopPauses(book.db, now + 299999);
  const rows = [ids[1], ids[2]].map((m) => ({
    m,
    pausedUntil: paused.get(m),
    signal: { buy: true },
    ts: now + 299999,
  }));
  assert.deepEqual(
    candidates(rows, {}, new Map(), now + 299999).map((x) => x.m),
    [ids[2]],
  );
  assert.equal(stopPauses(book.db, now + 300000).size, 0);
  assert.equal(candidates(rows, {}, new Map(), now + 300000).length, 2);
});
