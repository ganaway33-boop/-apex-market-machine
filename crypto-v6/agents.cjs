"use strict";
const { address, momentum, fresh } = require("./engine.cjs");
// Agents produce independent evidence. Only the ledger can alter paper capital.
function poolAgent(h) {
  return (
    h.length >= 3 &&
    h.slice(-3).every((x) => x.liq >= 25000 && x.pool === h.at(-1).pool)
  );
}
function trendAgent(h, now) {
  const signal = momentum(h, now);
  return signal && { ...signal, buy: signal.buy && poolAgent(h) };
}
function securityAgent(r) {
  return ["mintSafe", "freezeSafe", "sourcesAgree", "liquiditySafe"].filter(
    (k) => r[k] !== true,
  );
}
function whaleAgent(r) {
  return !r.concentrationSafe ||
    r.whales.some((w) => w.delta != null && w.delta < -2)
    ? ["holder concentration or distribution"]
    : [];
}
function vetoes(r) {
  return [...securityAgent(r), ...whaleAgent(r)];
}
function executionAgent(order, now) {
  return (
    fresh(order.quoteTime, now) &&
    order.risk.sellable &&
    order.liquidation >= order.amount * 0.94
  );
}
// Optional host integrations only receive a sanitized snapshot or public mint.
function research(snapshot) {
  const summary = () => {
    const s = snapshot();
    return {
      closed: s.closed,
      pnl: s.pnl,
      maxDD: s.maxDD,
      watch: s.watch.map((x) => ({ mint: x.m, signal: x.signal })),
    };
  };
  return {
    kit: {
      name: "apex-paper",
      methods: { apexSnapshot: summary },
      actions: [],
      initialize() {},
    },
    eliza: {
      name: "APEX_PAPER",
      description: "Solana paper observations",
      get: async () => ({ text: JSON.stringify(summary()), data: summary() }),
    },
    pump: (sdk, record) =>
      sdk.addEventListener("createEvent", (e) => {
        const m = e.mint.toString();
        if (address(m)) record(m, "Pump SDK");
      }),
    analyze: (client, m) => {
      if (!address(m)) throw Error("Invalid address");
      return client.callTool({
        name: "analysis_token",
        arguments: { token_address: m },
      });
    },
    transfers: (helius, wallet) => {
      if (!address(wallet)) throw Error("Invalid address");
      return helius.getTransfersByAddress(wallet);
    },
  };
}
module.exports = { trendAgent, vetoes, executionAgent, research };
