# APEX Crypto Trader V6 — Solana Elite

Paper simulator for Node 24+. No wallet, signing, order submission or paid AI calls in the trading loop.

## Run

From this directory, run `node risk.test.cjs && node --test simulator.test.cjs scanner.test.cjs momentum.test.cjs`. Run `node --env-file-if-exists=.env server.cjs` and open http://127.0.0.1:8786/. The default ledger is data/paper.sqlite. Use APEX_DATA for a private directory outside static web roots. Never expose this folder or credentials with a generic file server.

On macOS, alternatively run `python3 launch-mac.py` to copy just the runtime to ~/Library/Application Support/APEX-Solana-V6 and start it under launchd for this login. It requests an idle sleep assertion during monitoring. Keep the lid open, the computer powered and connected. Closing the lid, logout or network failure can interrupt observations. Restart with the same directory to retain the original deadline. Use the emergency button or create STOP in the ledger directory to permanently freeze the session including open inventory. The dashboard stays available after halt or expiry. To unload it run `launchctl bootout gui/$(id -u)/local.apex.solana.v6`. No login item is installed.

Public mainnet RPC is the default. For future starts an optional private .env in this directory may contain HELIUS_API_KEY. Never commit credentials. No Helius verification is claimed without a key.

## Simulation and review

PumpPortal streams Pump.fun launches and migrations. The scanner also collects Solana addresses from DEX Screener profiles, profile updates, community takeovers, boosts, four pages of GeckoTerminal trending pools and high-volume Raydium pairs. These feeds only identify mints. Rankings and paid promotion never count as trade evidence.

Every five seconds, up to 240 mints are requested from DEX Screener in batches of 30 with three concurrent requests. Held positions, up to 150 recently liquid mints sorted by volume and fresh Pump events get priority. The other slots rotate by oldest lookup. Each pass waits for earlier entry checks to finish. Failed batches cannot provide evidence. Incomplete or rate-limited listings are retried separately. Price, account, risk and quote evidence must still meet the 30-second freshness policy.

Up to three distinct momentum candidates can enter security review in parallel per pass. Only the synchronous ledger can commit a fill after rechecking current account limits. Exits use an independent ten-second schedule. The simulator budgets 30 Jupiter quote requests per rolling minute, reserves capacity for exits and requires two quotes before opening a position. A losing or safety exit blocks re-entry into that mint for five minutes, including across restarts. A second stop within 30 minutes extends that pause to 30 minutes. Other mints stay eligible. There is no fill quota.

The dashboard compares the minute before the first expansion with the latest rolling minute. The first minute after deployment is shown as a partial interval. Unique mints include completed price lookups without a priced pool. Liquid mints have at least one sample at or above $25,000. Entry rates use all elapsed minutes on each side of deployment. Net change is measured against equity at deployment and includes changes in carried positions. Fees are already included in P&L. The chart starts at expansion and retains up to 15 minutes on screen. A restart keeps the original deadline and comparison baseline.

Discovery does not imply every token gets a quote. Sample timestamps measure local receipt or request time, not exchange tick time. The dashboard gap measures batches with liquid observations, not individual mint continuity. API throttling, stale provider caches and missing pools can limit coverage.

Trend, pool, holder, security and execution agents are deterministic independent checks. A rising 30s and 90s trend with volume and buy pressure needs three persistent pool samples above $25k, RugCheck and confirmed mint and holder evidence. Wallet deltas cover sampled top accounts, including possible pool vaults. They do not identify beneficial owners. Unverified evidence vetoes entry.

One $17 USDC input per mint. Jupiter exact-input minimum output models 50 bps slippage each direction plus route fees. Reject large impact or over 6% immediate liquidation loss. Add $0.02 and 25 bps per side plus Jito median tip modeled at $200/SOL when available. The explicit fee counter excludes costs already reflected in quotes. Quotes are hypothetical and cannot guarantee fills. Failed routes leave capital unchanged. The 2% and 10% limits apply at entry. Price gaps can breach them until an exit is quotable. Exits use fresh sell quotes for exposure, safety, the Momentum 2 controls below, a 20% target or a five-minute limit. Stop new entries five minutes before expiry. Missing routes leave open positions at their last mark. Review mark age before relying on equity. Drawdown uses sampled marks. Win rate includes only closed trades. Rejected counts are unique mints by latest reason, even if they later qualify.

## Momentum 3 paper experiment

The server continues the existing paper ledger and session deadline. Its Momentum 3 card counts new positions, wins, losses and P&L after modeled costs. A countdown measures the first 15 minutes from the persisted strategy start. At the cutoff the server continues in paper mode and the card keeps updating. A fixed-window report must use the stored start time and the last valid mark before the exclusive cutoff. An open mark is neither a win nor a loss.

Active Solana pools get an additional batch of up to 30 mints halfway between full scans when no previous pass is still running. An entry requires a price higher than its 12-second reference, a recent uptick within six seconds and no downtick on the latest observation. A higher price after a cost-buffer rejection can trigger a fresh review after 2.2 seconds. Every attempt must pass the original setup, security, cooldown, quote, freshness and exposure gates. A faster check is an opportunity to detect a move sooner. It does not prove a better fill.

Reject when the immediate net sell value would be more than 2.5% below all-in entry cost. For an expensive multi-leg quote, optionally request a separate direct two-way quote with a new reservation. It must improve liquidation proceeds and meet all cost and risk limits. The 50 bps slippage per side, explicit fee model, $17 input and prior exit rules are unchanged. Entry cost minus the immediate sell mark is an estimate that already includes fees, and must not be deducted again. The new cap does not limit subsequent market losses.

## Momentum 2 paper experiment

The original 30s and 90s momentum, volume, liquidity and safety gates still apply. Require a positive one-minute move on the same pool, at least 55% buys by five-minute transaction count, and at most a 10% jump over 30 seconds. At fill, the sampled price and both quotes must be at most six seconds old. Compute the recovery hurdle as (input + entry fee) / net immediate sale proceeds − 1. Require the 90-second move to be at least 1.25 times that hurdle and the 30-second move at least half. Historical strength cannot predict the next move. The thresholds are experimental.

Net sell quotes trigger a stop at a 6% loss. After a 1% gain, exit on a return to break-even. After a 3% gain, trail the high by 2.5%. Exit nonpositive positions at or after 90 seconds. A failed risk audit persists until the affected position has an executable exit. Block new entries while that exit is pending. Gaps and rejected routes can cause a loss beyond the stop. No synthetic fills at thresholds.

The account chart includes all positions. The active strategy card only includes positions opened by its rules. Earlier holdings use updated exits but do not contribute to that card. Entry filter counts show screening events, so a mint can appear more than once.

Run `node replay.cjs "/path/to/paper.sqlite"` for a read-only diagnostic on closed trades before the first Momentum 2 deployment. It calculates exit-only results at recorded sell marks and filters previously executed orders by the new signal and cost rules. It excludes carried inventory, does not simulate replacement opportunities or reschedule portfolio exposure, and stops at the original exit. The initial liquidation discount includes modeled friction and is already reflected in trade P&L. Never deduct it again. This small in-sample comparison does not establish a profitable strategy.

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
