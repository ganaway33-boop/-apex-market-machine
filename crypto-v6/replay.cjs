"use strict";
// Read-only matched-order review. No order synthesis and no extrapolation
// beyond observed marks. This is a diagnostic, not an out-of-sample test.
const { DatabaseSync } = require("node:sqlite");
const { version, setup, costCheck, exitReason } = require("./momentum.cjs");
function replay(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec("BEGIN");
    const history = db.prepare(
      "SELECT body FROM events WHERE kind='sample' AND mint=? AND ts BETWEEN ? AND ? AND id<? ORDER BY ts",
    );
    const active = new Map(),
      rows = [];
    const cutoff =
      db
        .prepare("SELECT id FROM events WHERE kind=? ORDER BY id LIMIT 1")
        .get(version + "-start")?.id ?? Number.MAX_SAFE_INTEGER;
    const events = db
      .prepare(
        "SELECT * FROM events WHERE kind IN ('buy','mark','sell') AND id<? ORDER BY id",
      )
      .all(cutoff);
    for (const e of events) {
      const v = JSON.parse(e.body),
        m = e.mint,
        p = active.get(m);
      if (e.kind === "buy") {
        const h = history
          .all(m, v.priceTime - 150000, v.priceTime, e.id)
          .map((r) => JSON.parse(r.body));
        const gate =
          setup(h, v.signal, v.priceTime) || costCheck(v, e.ts).reason;
        active.set(m, {
          mint: m,
          opened: e.ts,
          cost: v.amount + v.fee,
          high: v.liquidation,
          gate,
          fee: v.fee,
          initialDrag: v.amount + v.fee - v.liquidation,
        });
      } else if (e.kind === "mark" && p && !p.alternative) {
        p.mark = v.proceeds - v.fee;
        p.high = Math.max(p.high, p.mark);
        const reason = v.unsafe ? "safety" : exitReason(p, e.ts);
        if (reason) p.alternative = { reason, net: p.mark - p.cost };
      } else if (e.kind === "sell" && p) {
        rows.push({
          mint: m,
          exit: v.reason,
          actual: v.net,
          fees: p.fee + v.fee,
          initialDrag: p.initialDrag,
          filter: p.gate,
          alternative: p.alternative || { reason: v.reason, net: v.net },
        });
        active.delete(m);
      }
    }
    const retained = rows.filter((r) => !r.filter);
    const sum = (xs, fn) => xs.reduce((a, r) => a + fn(r), 0);
    return {
      closed: rows.length,
      excludedOpen: active.size,
      actual: sum(rows, (r) => r.actual),
      fees: sum(rows, (r) => r.fees),
      initialDrag: sum(rows, (r) => r.initialDrag),
      exitOnly: sum(rows, (r) => r.alternative.net),
      eligible: retained.length,
      both: sum(retained, (r) => r.alternative.net),
      rows,
    };
  } finally {
    db.close();
  }
}
if (require.main === module)
  console.log(JSON.stringify(replay(process.argv[2])));
module.exports = { replay };
