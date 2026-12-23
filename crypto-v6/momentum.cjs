"use strict";
// Experimental controls for the paper simulator. Never use the size of a
// past move as a forecast of profit. All decision inputs arrive before entry.
const version = "momentum-3";
const maxDrag = 0.025;

// This is an extra veto. The 30/60/90-second confirmations are mandatory.
function impulse(h, at) {
  const p = h.at(-1),
    prev = h.at(-2);
  if (!prev || p.ts > at || at - p.ts > 6000 || p.price < prev.price)
    return null;
  const anchor = h.findLast((y) => y.ts <= p.ts - 12000);
  const low = h.findLast(
    (y) => y.ts >= at - 6000 && y.ts < p.ts && y.price < p.price,
  );
  if (
    !anchor ||
    !low ||
    p.ts - anchor.ts > 20000 ||
    anchor.pool !== p.pool ||
    low.pool !== p.pool ||
    !(anchor.price > 0)
  )
    return null;
  const change = p.price / anchor.price - 1;
  return Number.isFinite(change) && change > 0 ? change : null;
}
function drag(o) {
  const total = o.amount + o.fee;
  return 1 - o.liquidation / total;
}
function affordable(o) {
  return Number.isFinite(drag(o)) && drag(o) >= 0 && drag(o) <= maxDrag + 1e-12;
}
const minute = 60000;
function setup(history, signal, at) {
  if (!signal?.buy) return "No momentum";
  const p = history.at(-1);
  if (!p || p.ts > at || at - p.ts > 6000) return "Delayed price sample";
  if (
    !Number.isFinite(signal.short) ||
    !Number.isFinite(signal.long) ||
    signal.short < 0.003 ||
    signal.long < 0.01 ||
    signal.long > 0.25
  )
    return "Invalid momentum";
  if (signal.short > 0.1) return "Rapid price spike";
  if (
    !Number.isFinite(p.buys) ||
    !Number.isFinite(p.sells) ||
    p.buys < 5 ||
    p.sells < 0 ||
    p.buys / (p.buys + p.sells) < 0.55
  )
    return "Buy share below 55%";
  const anchor = history.findLast((x) => x.ts <= at - minute);
  if (
    !anchor ||
    at - anchor.ts > 80000 ||
    anchor.pool !== p.pool ||
    !(anchor.price > 0) ||
    !(p.price > anchor.price)
  )
    return "No one-minute confirmation";
  return null;
}

function costCheck(o, at) {
  const cost = o.amount + o.fee;
  if (
    !Number.isFinite(cost) ||
    cost <= 0 ||
    !Number.isFinite(o.liquidation) ||
    o.liquidation <= 0 ||
    o.liquidation > cost
  )
    return { reason: "Invalid round trip" };
  const hurdle = cost / o.liquidation - 1;
  if (
    ![o.priceTime, o.quoteTime, o.back?.ts].every(
      (t) => t > 0 && t <= at && at - t <= 6000,
    )
  )
    return { hurdle, reason: "Delayed entry quote" };
  if (!(o.signal?.long >= 1.25 * hurdle && o.signal?.short >= 0.5 * hurdle))
    return { hurdle, reason: "Momentum below cost buffer" };
  return { hurdle, reason: null };
}

// All marks are for the actual units and already include the modeled exit fee.
function exitReason(p, now) {
  if (p.mark <= p.cost * 0.94) return "stop";
  if (p.mark >= p.cost * 1.2) return "target";
  if (p.high >= p.cost * 1.03 && p.mark <= p.high * 0.975) return "trail";
  if (p.high >= p.cost * 1.01 && p.mark <= p.cost) return "giveback";
  if (now - p.opened >= 90000 && p.mark <= p.cost) return "stalled";
  return null;
}

function pauses(rows, now) {
  const stops = new Map(),
    out = new Map();
  for (const { mint, ts, reason, net } of rows) {
    if (ts > now) continue;
    let delay = 0;
    if (reason === "stop") {
      delay =
        ts - (stops.get(mint) ?? -Infinity) <= 30 * minute
          ? 30 * minute
          : 5 * minute;
      stops.set(mint, ts);
    } else if (net < 0 || reason === "safety") delay = 5 * minute;
    const until = ts + delay;
    if (until > now && until > (out.get(mint) || 0)) out.set(mint, until);
  }
  return out;
}

function monitor(book, now = Date.now()) {
  const db = book.db;
  const get = (kind) =>
    db
      .prepare("SELECT ts,body FROM events WHERE kind=? ORDER BY id LIMIT 1")
      .get(kind);
  const label = version + "-start";
  if (!get(label)) {
    const s = book.get();
    book.event(now, label, "", {
      equity: book.totals(s).equity,
      fees: s.fees,
      net: s.net,
      carried: Object.keys(s.positions).length,
      startingState: s,
    });
  }
  const row = get(label),
    base = JSON.parse(row.body);
  return (s, at) => {
    const closed = db
      .prepare(
        "SELECT count(*) n,coalesce(sum(json_extract(body,'$.net')>0),0) wins,coalesce(sum(json_extract(body,'$.net')<0),0) losses,coalesce(sum(json_extract(body,'$.net')),0) net FROM events WHERE kind='sell' AND ts>=? AND json_extract(body,'$.strategy')=?",
      )
      .get(row.ts, version);
    const open = Object.values(s.positions).filter(
      (p) => p.strategy === version,
    );
    const reasons = db
      .prepare(
        `SELECT json_extract(body,'$.reason') reason,count(*) n
       FROM events WHERE kind='filter' AND ts>=? GROUP BY reason ORDER BY n DESC LIMIT 4`,
      )
      .all(Math.max(row.ts, at - 60000));
    return {
      version,
      since: row.ts,
      delta: book.totals(s).equity - base.equity,
      fees: s.fees - base.fees,
      carried: base.carried,
      closed: closed.n,
      wins: closed.wins,
      losses: closed.losses,
      testEnd: row.ts + 900000,
      maxDrag,
      open: open.length,
      realized: closed.net,
      pnl: closed.net + open.reduce((n, p) => n + p.mark - p.cost, 0),
      reasons,
    };
  };
}
module.exports = {
  impulse,
  drag,
  affordable,
  version,
  setup,
  costCheck,
  exitReason,
  pauses,
  monitor,
};
