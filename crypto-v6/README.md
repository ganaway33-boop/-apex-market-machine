# APEX Crypto Trader V6 — Solana Elite

Paper simulator for Node 24+. No wallet, signing, order submission or paid AI calls in the trading loop.

## Run

From this directory, run `node risk.test.cjs && node --test simulator.test.cjs`. Run `node --env-file-if-exists=.env server.cjs` and open http://127.0.0.1:8786/. The default ledger is data/paper.sqlite. Use APEX_DATA for a private directory outside static web roots. Never expose this folder or credentials with a generic file server.

On macOS, alternatively run `python3 launch-mac.py` to copy just the runtime to ~/Library/Application Support/APEX-Solana-V6 and start it under launchd for this login. It requests an idle sleep assertion during monitoring. Keep the lid open, the computer powered and connected. Closing the lid, logout or network failure can interrupt observations. Restart with the same directory to retain the original deadline. Use the emergency button or create STOP in the ledger directory to permanently freeze the session including open inventory. The dashboard stays available after halt or expiry. To unload it run `launchctl bootout gui/$(id -u)/local.apex.solana.v6`. No login item is installed.

Public mainnet RPC is the default. For future starts an optional private .env in this directory may contain HELIUS_API_KEY. Never commit credentials. No Helius verification is claimed without a key.

## Simulation and review

PumpPortal streams Pump.fun launches and migrations. Rotating batches of up to 30 public DEX Screener tokens every 10 seconds include recent launches and Solana profiles. Discovery does not imply every token gets a quote. Sample timestamps measure local receipt or request time, not exchange tick time. The dashboard gap measures batches with liquid observations, not individual mint continuity. API throttling, stale provider caches and missing pools can limit coverage.

Trend, pool, holder, security and execution agents are deterministic independent checks. A rising 30s and 90s trend with volume and buy pressure needs three persistent pool samples above $25k, RugCheck and confirmed mint and holder evidence. Wallet deltas cover sampled top accounts, including possible pool vaults. They do not identify beneficial owners. Unverified evidence vetoes entry.

One $17 USDC input per mint. Jupiter exact-input minimum output models 50 bps slippage each direction plus route fees. Reject large impact or over 6% immediate liquidation loss. Add $0.02 and 25 bps per side plus Jito median tip modeled at $200/SOL when available. The explicit fee counter excludes costs already reflected in quotes. Quotes are hypothetical and cannot guarantee fills. Failed routes leave capital unchanged. The 2% and 10% limits apply at entry. Price gaps can breach them until an exit is quotable. Exits use fresh sell quotes for exposure, safety, 10% stop, 20% target, 4% trail after 8% gain or five minutes. Stop new entries five minutes before expiry. Missing routes leave open positions at their last mark. Review mark age before relying on equity. Drawdown uses sampled marks. Win rate includes only closed trades. Rejected counts are unique mints by latest reason, even if they later qualify.

## Upstream roles

See upstreams.json for reviewed revision identifiers and license metadata. These are protocol integrations, reference policies and optional host adapters. The nine packages are not bundled. Only the deterministic runtime runs by default.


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

## Adapter boundaries

- agents.cjs research(snapshot) provides a read-only Solana Agent Kit plugin object and an elizaOS provider. Pass the host SDK to pump(sdk, record) for createEvent notifications, transfers(helius, wallet) for Helius history, or analyze(mcpClient, mint) for kukapay analysis_token. That MCP service uses Solsniffer. The runtime independently queries RugCheck and uses Solana JSON-RPC including optional Helius transport. Bridge tests use doubles, not authenticated hosts.
- The legacy warp bot allows filter bypass for snipe lists. This simulator adopts repeat pool checks and omits bypasses, signing and automated retries of orders. Jito integration reads public tip statistics only.
- Offline research.py takes a ledger and either --freqtrade-mint MINT for a Freqtrade candle frame or --xai-model MODEL for a separately paid SDK review of aggregate statistics. Install corresponding Python libraries separately. Missing minute volume is encoded as zero. Do not use this export for volume strategies. No model output reaches the ledger. These optional paths require host validation before use.
