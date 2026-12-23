# APEX Crypto Trader V6 — Solana Elite

Status: scaffold; paper only. No wallet signing or live orders.

## Integration backlog
- xai-org/xai-sdk-python: optional analyst, never an execution authority.
- sendaifun/solana-agent-kit: evaluate read-only tools.
- rckprtr/pumpdotfun-sdk: evaluate launch discovery compatibility.
- kukapay/rug-check-mcp: risk evidence.
- warp-id/solana-trading-bot: reference only; audit old code.
- helius-labs/helius-sdk: on-chain events and wallet monitoring.
- jito-labs/searcher-examples: research execution simulation; no submission.
- freqtrade/freqtrade: research backtesting; Solana DEX support requires custom integration.
- elizaOS/eliza: optional agent orchestration.

Names transcribed from user screenshots; verify canonical repositories, licenses, versions and security before installing. No dependencies installed yet. API/RPC fees may apply.

## Safety contract
Simulated starting balance $1000; maximum 2% equity per token and 10% gross exposure. Fail closed on missing/stale risk evidence, suspicious mint/freeze authorities, sellability, concentration or liquidity. Include fees, slippage and failed fills. No secrets in this public repository. No live execution. 48 hours minimum initial paper observation after functional deployment, followed by review and out-of-sample validation. Time alone never authorizes live execution; insufficient evidence extends testing. No guarantee of profitability.

## Next steps
Implement provider adapters with provenance and timestamps, deduplicate events, add replay fixtures, simulated ledger, dashboard, kill switch and regression tests. Verify net returns and drawdown; never infer profitability from screenshots.
