"use strict";
const { security, address, valid } = require("./engine.cjs");
const usd = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const key = process.env.HELIUS_API_KEY;
const rpc = key
  ? "https://mainnet.helius-rpc.com/?api-key=" + encodeURIComponent(key)
  : "https://api.mainnet-beta.solana.com";
const health = {};
const pauseUntil = new Map();
async function read(name, url, body, maxAge = 30000) {
  const host = new URL(url).hostname;
  if ((pauseUntil.get(host) || 0) > Date.now())
    throw Error(name + " cooling down");
  const ts = Date.now();
  try {
    const r = await fetch(url, {
      redirect: "error",
      signal: AbortSignal.timeout(6000),
      ...(body
        ? {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          }
        : {}),
    });
    if (r.status === 429) {
      const v = r.headers.get("retry-after");
      const wait =
        Number(v) > 0 ? 1000 * Number(v) : Date.parse(v) - Date.now();
      pauseUntil.set(host, Date.now() + Math.max(10000, wait || 30000));
    }
    if (!r.ok) throw Error("HTTP " + r.status);
    const date = Date.parse(r.headers.get("date"));
    if (
      !Number.isFinite(date) ||
      Date.now() - date > maxAge ||
      Number(r.headers.get("age")) * 1000 > maxAge
    )
      throw Error("stale");
    const v = await r.json();
    if (!v || v.error) throw Error("invalid");
    health[name] = { ts, status: "OK" };
    return v;
  } catch (e) {
    const status = /^(HTTP \d+|stale|invalid)$/.test(e.message)
      ? e.message
      : "unavailable";
    health[name] = { ts, status };
    throw Error(name + " " + status);
  }
}
// Listings only supply addresses. No rank, promotion or price in this
// metadata can authorize a fill. Trade evidence always uses the 30s limit.
const lists = {
  Profiles: "token-profiles/latest/v1",
  Updates: "token-profiles/recent-updates/v1",
  Boosts: "token-boosts/latest/v1",
  Communities: "community-takeovers/latest/v1",
};
async function listings(name) {
  let tokens = [];
  if (name === "Raydium") {
    const a = await read(
      name,
      "https://api-v3.raydium.io/pools/info/list?poolType=all&poolSortField=volume24h&sortType=desc&pageSize=100&page=1",
      null,
      300000,
    );
    tokens = a.data.data.flatMap((p) => [p.mintA?.address, p.mintB?.address]);
  } else if (/^Trending [1-4]$/.test(name)) {
    const a = await read(
      name,
      "https://api.geckoterminal.com/api/v2/networks/solana/trending_pools?page=" +
        name.at(-1),
      null,
      300000,
    );
    tokens = a.data
      .map((p) => p.relationships?.base_token?.data?.id)
      .filter((s) => s?.startsWith("solana_"))
      .map((s) => s.slice(7));
  } else {
    const a = await read(name, "https://api.dexscreener.com/" + lists[name]);
    tokens = a.filter((x) => x.chainId === "solana").map((x) => x.tokenAddress);
  }
  return [...new Set(tokens.filter((m) => address(m) && m !== usd))];
}
const profiles = () => listings("Profiles");
async function prices(ms) {
  const ts = Date.now(),
    out = new Map();
  const pairs = await read(
    "DEX",
    "https://api.dexscreener.com/tokens/v1/solana/" + ms.join(","),
  );
  for (const p of pairs) {
    const m = p.baseToken?.address,
      liq = +p.liquidity?.usd;
    if (
      p.chainId !== "solana" ||
      !ms.includes(m) ||
      !valid(+p.priceUsd) ||
      !valid(liq) ||
      !address(p.pairAddress) ||
      liq <= (out.get(m)?.liq || 0)
    )
      continue;
    out.set(m, {
      ts,
      price: +p.priceUsd,
      liq,
      pool: p.pairAddress,
      volume: p.volume?.m5,
      buys: p.txns?.m5?.buys,
      sells: p.txns?.m5?.sells,
    });
  }
  return out;
}
async function verify(m) {
  const timestamp = Date.now();
  const report = await read(
    "RugCheck",
    "https://api.rugcheck.xyz/v1/tokens/" + m + "/report",
  );
  if (!Array.isArray(report.topHolders) || report.topHolders.length < 10)
    throw Error("RugCheck missing top ten holders");
  const keys = [m, ...report.topHolders.slice(0, 10).map((h) => h?.address)];
  if (!keys.every(address) || new Set(keys).size !== keys.length)
    throw Error("Invalid accounts");
  const name = key ? "Helius" : "Solana public";
  const { result } = await read(name, rpc, {
    jsonrpc: "2.0",
    id: 1,
    method: "getMultipleAccounts",
    params: [keys, { encoding: "jsonParsed", commitment: "confirmed" }],
  });
  const [mint, ...accounts] = result.value;
  return {
    ...security(m, mint, report, accounts),
    timestamp,
    slot: result.context.slot,
    score: report.score_normalised,
    liquiditySafe: report.totalMarketLiquidity >= 25000,
  };
}
async function quote(input, output, amount, direct = false) {
  const ts = Date.now();
  const q = await read(
    "Jupiter",
    "https://api.jup.ag/swap/v1/quote?inputMint=" +
      input +
      "&outputMint=" +
      output +
      "&amount=" +
      amount +
      "&slippageBps=50" +
      (direct ? "&onlyDirectRoutes=true" : ""),
  );
  if (
    q.inputMint !== input ||
    q.outputMint !== output ||
    q.slippageBps !== 50 ||
    q.inAmount !== amount ||
    !q.routePlan?.length ||
    (direct && q.routePlan.length !== 1) ||
    q.priceImpactPct == null ||
    !valid(+q.otherAmountThreshold) ||
    +q.otherAmountThreshold > +q.outAmount ||
    Math.abs(+q.priceImpactPct || 0) > 0.02 ||
    !Number.isFinite(+q.priceImpactPct) ||
    !valid(q.contextSlot)
  )
    throw Error("Unsafe route");
  return {
    ts,
    min: q.otherAmountThreshold,
    slot: q.contextSlot,
    impact: +q.priceImpactPct,
    hops: q.routePlan.length,
  };
}
let tip = 0;
async function tips() {
  const [v] = await read(
    "Jito",
    "https://bundles.jito.wtf/api/v1/bundles/tip_floor",
  );
  if (valid(v?.landed_tips_50th_percentile))
    tip = v.landed_tips_50th_percentile;
}
const fee = (n) => 0.02 + n * 0.0025 + tip * 200;
async function sell(m, units, permit, direct = false) {
  permit?.take();
  const q = await quote(m, usd, units, direct),
    proceeds = +q.min / 1e6;
  return { ...q, units, proceeds, fee: fee(proceeds) };
}
async function entry(m, price, signal, risk, permit, direct = false) {
  permit?.take();
  const q = await quote(usd, m, "17000000", direct),
    back = await sell(m, q.min, permit, direct);
  const liquidation = back.proceeds - back.fee;
  const sellable =
    Math.abs(q.slot - back.slot) < 50 &&
    Math.abs(risk.slot - q.slot) < 65 &&
    Math.abs(((+q.min / 10 ** risk.decimals) * price.price) / 17 - 1) < 0.04;
  return {
    mint: m,
    route: direct ? "direct" : "default",
    amount: 17,
    fee: fee(17),
    units: q.min,
    liquidation,
    quoteTime: q.ts,
    priceTime: price.ts,
    timestamp: risk.timestamp,
    risk: { ...risk, sellable },
    signal,
    q,
    back,
  };
}
function pump(record) {
  let ws,
    timer,
    done = false,
    last;
  function connect() {
    last = Date.now();
    ws = new WebSocket("wss://pumpportal.fun/api/data");
    ws.onopen = () => {
      for (const method of ["subscribeNewToken", "subscribeMigration"])
        ws.send(JSON.stringify({ method }));
    };
    ws.onmessage = (e) => {
      last = Date.now();
      health.Pump = { ts: last, status: "OK" };
      let v;
      try {
        v = JSON.parse(e.data);
      } catch {
        return;
      }
      if (address(v.mint))
        record(
          v.mint,
          "Pump " + (v.txType === "create" ? "launch" : "migration"),
        );
    };
    ws.onerror = () => ws.close();
    ws.onclose = () => {
      health.Pump = { ts: Date.now(), status: "disconnected" };
      if (!done) timer = setTimeout(connect, 5000);
    };
  }
  connect();
  const watchdog = setInterval(() => {
    if (Date.now() - last > 60000) ws.close();
  }, 10000);
  return () => {
    done = true;
    clearTimeout(timer);
    clearInterval(watchdog);
    ws.close();
  };
}
module.exports = {
  profiles,
  listings,
  prices,
  verify,
  entry,
  sell,
  pump,
  health,
  tips,
  quote,
  usd,
};
