"""Offline-only research bridges. Never import into the paper decision loop."""
import argparse
import json
import sqlite3
from pathlib import Path


def candles(db, mint):
    # Complete observed minutes only. DEX m5 volume overlaps, so leave volume unknown.
    rows = db.execute("""SELECT ts,json_extract(body,'$.price') FROM events
                          WHERE kind='sample' AND mint=? ORDER BY ts""", (mint,))
    bars = {}
    for ts, price in rows:
        bars.setdefault(ts // 60000 * 60000, []).append((ts, price))
    for t, ticks in bars.items():
        prices = [p for _, p in ticks]
        if len(prices) >= 5 and ticks[-1][0] - ticks[0][0] >= 40000:
            yield [t, prices[0], max(prices), min(prices), prices[-1], 0]


def frame(db, mint):
    from freqtrade.data.converter import ohlcv_to_dataframe
    return ohlcv_to_dataframe(list(candles(db, mint)), "1m", mint + "/USDC",
                              fill_missing=False, drop_incomplete=True)


def review(db, model):
    from xai_sdk import Client
    from xai_sdk.chat import user
    state = json.loads(db.execute("SELECT body FROM state WHERE id=1").fetchone()[0])
    stats = {k: state[k] for k in ("closed", "wins", "net", "maxDD", "fees")}
    chat = Client().chat.create(model=model)
    chat.append(user("Identify statistical limitations of this paper trial. " + json.dumps(stats)))
    return chat.sample().content


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("ledger", type=Path)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--freqtrade-mint")
    group.add_argument("--xai-model")
    args = parser.parse_args()
    conn = sqlite3.connect(args.ledger.resolve().as_uri() + "?mode=ro", uri=True)
    print(frame(conn, args.freqtrade_mint) if args.freqtrade_mint else review(conn, args.xai_model))
