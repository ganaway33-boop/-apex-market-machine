"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict");
const {
  setup,
  costCheck,
  exitReason,
  pauses,
  version,
  monitor,
} = require("./momentum.cjs");
const { ledger } = require("./engine.cjs");
const t = 1700000000000,
  mint = "A".repeat(44);
const order = {
  mint,
  amount: 17,
  fee: 0.06,
  units: "500",
  priceTime: t,
  quoteTime: t,
  back: { ts: t },
  timestamp: t,
  liquidation: 16.4,
  signal: { buy: true, short: 0.03, long: 0.06 },
  risk: {
    mintSafe: true,
    freezeSafe: true,
    sellable: true,
    liquiditySafe: true,
    concentrationSafe: true,
    sourcesAgree: true,
  },
};
const h = [
  { ts: t - 60000, price: 1, pool: mint },
  { ts: t, price: 1.04, pool: mint, buys: 55, sells: 45 },
];
test("positive 60s confirmation, pressure and spike rules only veto", () => {
  assert.equal(setup(h, order.signal, t), null);
  for (const change of [
    { price: 0.98 },
    { sells: 60 },
    { buys: NaN },
    { pool: "other" },
  ])
    assert.ok(setup([h[0], { ...h[1], ...change }], order.signal, t));
  assert.ok(setup(h, { ...order.signal, short: 0.12 }, t));
  assert.ok(setup(h, { ...order.signal, buy: false }, t));
  assert.ok(setup(h, order.signal, t + 6001));
});
test("entry uses after-fee sell value and rejects weak or stale quotes", () => {
  const ok = costCheck(order, t);
  assert.equal(ok.reason, null);
  assert.equal(ok.hurdle, 17.06 / 16.4 - 1);
  for (const change of [
    { liquidation: 0 },
    { liquidation: NaN },
    { priceTime: t - 6100 },
    { quoteTime: t + 1 },
    { back: null },
    { signal: { short: 0.04, long: 0.05 } },
    { signal: { short: 0.01, long: 0.06 } },
  ])
    assert.ok(costCheck({ ...order, ...change }, t).reason);
});
test("early stop, giveback, stall and trail use executable proceeds", () => {
  const p = { cost: 100, mark: 96, high: 98, opened: t };
  assert.equal(exitReason({ ...p, mark: 94 }, t), "stop");
  assert.equal(exitReason(p, t + 89999), null);
  assert.equal(exitReason(p, t + 90000), "stalled");
  assert.equal(
    exitReason({ ...p, high: 101, mark: 99.9 }, t + 5000),
    "giveback",
  );
  assert.equal(exitReason({ ...p, high: 104, mark: 101 }, t + 5000), "trail");
  assert.equal(exitReason({ ...p, high: 110, mark: 109 }, t + 190000), null);
});
test("second stop extends only the affected mint's pause", () => {
  const stop = { mint, ts: t, reason: "stop" };
  const rows = [
    stop,
    { ...stop, ts: t + 360000 },
    { mint: "B", reason: "time", net: -0.1, ts: t + 360000 },
  ];
  assert.equal(pauses(rows, t + 360001).get("B"), t + 660000);
  assert.equal(pauses(rows, t + 660000).get(mint), t + 2160000);
  assert.equal(pauses(rows, t + 2160000).size, 0);
});
test("safety veto persists across missing mark and blocks unrelated entries", () => {
  const b = ledger(":memory:", t);
  b.open(order, t);
  b.flagUnsafe(mint);
  b.update(mint, { units: "500", ts: t, fee: 0.06, proceeds: NaN }, t);
  assert.ok(b.get().positions[mint].unsafe);
  assert.notEqual(b.open({ ...order, mint: "B".repeat(44) }, t), "buy");
  assert.equal(
    b.update(mint, { units: "500", ts: t, fee: 0.06, proceeds: 16.9 }, t),
    "safety",
  );
});
test("separate new performance from carried inventory and count fees once", () => {
  const b = ledger(":memory:", t);
  b.open(order, t);
  monitor(b, t + 5);
  const report = monitor(b, t + 10);
  const q = { units: "500", ts: t + 20, fee: 0.05, proceeds: 15 };
  b.update(mint, q, t + 30);
  assert.equal(report(b.get(), t + 31).pnl, 0);
  assert.equal(b.open({ ...order, strategy: version }, t + 50), "buy");
  const a = report(b.get(), t + 51);
  assert.ok(Math.abs(a.pnl + 0.66) < 1e-7);
  assert.equal(a.carried, 1);
  assert.equal(a.since, t + 5);
  b.update(mint, { ...q, ts: t + 60 }, t + 70);
  const z = report(b.get(), t + 70);
  assert.equal(z.closed, 1);
  assert.equal(z.open, 0);
  assert.ok(Math.abs(z.pnl + 2.11) < 1e-7);
  assert.ok(Math.abs(z.fees - 0.16) < 1e-7);
});
