const test = require("node:test"),
  assert = require("node:assert/strict");
const { ledger, HORIZON, security } = require("./engine.cjs");
const {
  trendAgent,
  vetoes,
  executionAgent,
  research,
} = require("./agents.cjs");
const t = 1700000000000,
  m = "A".repeat(44);
const order = {
  mint: m,
  amount: 17,
  units: "500",
  fee: 0.1,
  liquidation: 16.7,
  timestamp: t,
  quoteTime: t,
  priceTime: t,
  signal: { buy: true },
  risk: {
    mintSafe: true,
    freezeSafe: true,
    sourcesAgree: true,
    liquiditySafe: true,
    concentrationSafe: true,
    sellable: true,
  },
};
const make = () => ledger(":memory:", t);
const q = (proceeds, ts = t) => ({ ts, units: "500", proceeds, fee: 0.1 });
test("net accounting, mark and stop", () => {
  const b = make();
  assert.equal(b.open(order, t), "buy");
  assert.equal(b.update(m, q(14), t), "stop");
  const s = b.get();
  assert.equal(s.closed, 1);
  assert.equal(s.cash, 996.8);
  assert.equal(s.fees, 0.2);
  assert.ok(s.maxDD > 0.003);
});
test("trailing profit and win rate", () => {
  const b = make();
  b.open(order, t);
  b.update(m, q(19), t);
  assert.equal(b.update(m, q(18), t), "trail");
  assert.equal(b.get().wins, 1);
});
test("single mint and aggregate caps", () => {
  const b = make();
  assert.notEqual(
    b.open({ ...order, amount: 20, liquidation: 19.9 }, t),
    "buy",
  );
  for (const c of "ABCDE")
    assert.equal(b.open({ ...order, mint: c.repeat(44) }, t), "buy");
  assert.equal(b.open({ ...order, mint: "F".repeat(44) }, t), "Exposure limit");
  assert.notEqual(b.open(order, t), "buy");
});
test("invalid evidence, timestamps and routes fail closed", () => {
  const b = make();
  for (const change of [
    { risk: {} },
    { timestamp: t + 1 },
    { priceTime: t - 31000 },
    { fee: NaN },
    { units: "0" },
    { liquidation: 10 },
    { signal: { buy: false } },
  ])
    assert.notEqual(b.open({ ...order, ...change }, t), "buy");
  assert.equal(b.get().cash, 1000);
  assert.equal(executionAgent(order, t + 31000), false);
});
test("missing quote never fills exit, kill freezes", () => {
  const b = make();
  b.open(order, t);
  b.update(m, q(11), t + 31000);
  b.halt();
  b.update(m, q(11), t);
  assert.equal(b.get().closed, 0);
  assert.equal(b.open(order, t), "Stopped");
});
test("restart retains position and deadline", () => {
  const fs = require("node:fs"),
    path = require("node:path"),
    d = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "apex-test-")),
    file = path.join(d, "ledger");
  const a = ledger(file, t);
  a.open(order, t);
  a.db.close();
  const b = ledger(file, t + 5000);
  assert.equal(b.get().positions[m].units, "500");
  assert.equal(b.open(order, t + HORIZON), "Stopped");
  b.db.close();
  fs.rmSync(d, { recursive: true });
});
test("trend rejects gaps and thin pool", () => {
  const h = Array.from({ length: 10 }, (_, i) => ({
    ts: t - (9 - i) * 10000,
    price: 1 + i * 0.005,
    pool: m,
    liq: 30000,
    buys: 20,
    sells: 10,
    volume: 2000,
  }));
  assert.ok(trendAgent(h, t).buy);
  assert.equal(
    trendAgent(
      h.filter((_, i) => i < 2 || i > 5),
      t,
    ),
    null,
  );
  h[8].liq = 1;
  assert.equal(trendAgent(h, t).buy, false);
});
test("holder verification and vetoes", () => {
  const owner = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
    token = {
      mintAuthority: null,
      freezeAuthority: null,
      decimals: 6,
      isInitialized: true,
      supply: "1000",
    };
  const account = (info) => ({ owner, data: { parsed: { info } } });
  const topHolders = Array.from("ABCDEFGHIJ", (c) => ({
    owner: c.repeat(44).replaceAll("I", "K"),
    pct: 2,
    insider: false,
  }));
  const report = {
    topHolders,
    risks: [],
    mint: m,
    token,
    tokenProgram: owner,
    rugged: false,
    score_normalised: 10,
  };
  const accounts = topHolders.map((h) =>
    account({ owner: h.owner, mint: m, tokenAmount: { amount: "20" } }),
  );
  const r = security(m, account(token), report, accounts);
  assert.deepEqual(vetoes({ ...r, liquiditySafe: true }), []);
  assert.throws(() => security(m, account(token), report, []));
  r.whales[0].delta = -3;
  assert.ok(vetoes({ ...r, liquiditySafe: true }).length);
});
test("optional integrations expose no orders", async () => {
  const r = research(() => ({ watch: [], closed: 2 }));
  assert.equal(r.kit.methods.apexSnapshot().closed, 2);
  assert.equal((await r.eliza.get()).data.closed, 2);
  assert.equal(r.analyze({ callTool: (x) => x }, m).arguments.token_address, m);
  assert.equal(r.transfers({ getTransfersByAddress: (x) => x }, m), m);
  let seen;
  r.pump({ addEventListener: (k, cb) => cb({ mint: m }) }, (x) => (seen = x));
  assert.equal(seen, m);
});
test("two-way quote integration and failed fill", async () => {
  const f = require("./feeds.cjs"),
    old = global.fetch;
  try {
    global.fetch = async (url) => {
      const params = new URL(url).searchParams,
        token = params.get("inputMint") === f.usd;
      const outAmount = token ? "1000000" : "16600000";
      return Response.json(
        {
          inputMint: params.get("inputMint"),
          outputMint: params.get("outputMint"),
          inAmount: params.get("amount"),
          outAmount,
          otherAmountThreshold: token ? "995000" : "16517000",
          slippageBps: 50,
          routePlan: [{}],
          priceImpactPct: "0.001",
          contextSlot: 100,
        },
        { headers: { Date: new Date().toUTCString() } },
      );
    };
    const now = Date.now(),
      b = ledger(":memory:", now);
    const x = await f.entry(m, { ts: now, price: 17 }, order.signal, {
      ...order.risk,
      slot: 100,
      decimals: 6,
      timestamp: now,
    });
    assert.ok(executionAgent(x, Date.now()));
    assert.equal(b.open(x), "buy");
    global.fetch = async () => new Response(null, { status: 429 });
    await assert.rejects(f.sell(m, x.units), /429/);
    assert.equal(b.get().closed, 0);
  } finally {
    global.fetch = old;
  }
});
