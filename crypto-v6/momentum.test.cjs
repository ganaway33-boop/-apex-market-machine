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

test("fresh impulse rejects flat, reversing, delayed and cross-pool observations", () => {
  const { impulse } = require("./momentum.cjs");
  const rows = [1, 1.02, 1.03].map((price, i) => ({
    ts: t + [-13000, -2700, 0][i],
    price,
    pool: mint,
  }));
  assert.ok(impulse(rows, t) > 0);
  assert.equal(impulse(rows, t + 6100), null);
  assert.equal(
    impulse(
      rows.map((x) => ({ ...x, price: 1 })),
      t,
    ),
    null,
  );
  assert.equal(
    impulse([rows[0], rows[1], { ...rows[2], price: 1.01 }], t),
    null,
  );
  assert.equal(
    impulse([{ ...rows[0], pool: "elsewhere" }, ...rows.slice(1)], t),
    null,
  );
});
test("cost limit includes both sides and does not loosen the momentum buffer", () => {
  const { affordable } = require("./momentum.cjs");
  assert.ok(!affordable(order));
  const cheaper = { ...order, liquidation: 16.7 };
  assert.ok(affordable(cheaper));
  assert.equal(costCheck(cheaper, t).reason, null);
  assert.ok(
    costCheck({ ...cheaper, signal: { short: 0.002, long: 0.01 } }, t).reason,
  );
  assert.ok(!affordable({ ...cheaper, liquidation: 18 }));
});
test("priority checks remain a single batch of liquid, fresh mints", () => {
  const { fastList } = require("./scanner.cjs");
  const rows = Array.from({ length: 36 }, (_, m) => ({
    m,
    ts: t,
    volume: 2000,
    buys: 12,
    sells: 7,
    liq: 30000,
  }));
  rows[0].liq = 1;
  rows[1].ts = t - 30001;
  rows[2].volume = 1;
  rows[35].signal = { buy: true };
  const picks = fastList(rows, t);
  assert.equal(picks.length, 30);
  assert.equal(picks[0], 35);
  assert.ok(!picks.some((m) => m < 3));
});
test("direct quote requires a single route, unchanged slippage and both permits", async () => {
  const f = require("./feeds.cjs"),
    original = global.fetch;
  let requests = 0,
    spent = 0,
    hops = 1;
  try {
    global.fetch = async (url) => {
      const p = new URL(url).searchParams;
      assert.equal(p.get("onlyDirectRoutes"), "true");
      assert.equal(p.get("slippageBps"), "50");
      requests++;
      const buying = p.get("inputMint") === f.usd;
      return Response.json(
        {
          inputMint: p.get("inputMint"),
          outputMint: p.get("outputMint"),
          inAmount: p.get("amount"),
          outAmount: buying ? "1000000" : "16900000",
          otherAmountThreshold: buying ? "995000" : "16815500",
          slippageBps: 50,
          routePlan: Array(hops).fill({}),
          priceImpactPct: "0.001",
          contextSlot: 100,
        },
        { headers: { Date: new Date().toUTCString() } },
      );
    };
    const run = () =>
      f.entry(
        mint,
        { ts: Date.now(), price: 17 },
        order.signal,
        { slot: 100, decimals: 6 },
        {
          take() {
            spent++;
          },
        },
        true,
      );
    const x = await run();
    assert.equal(spent, 2);
    assert.equal(requests, 2);
    assert.equal(x.risk.sellable, true);
    assert.equal(x.route, "direct");
    hops = 2;
    await assert.rejects(run(), /Unsafe route/);
  } finally {
    global.fetch = original;
  }
});
