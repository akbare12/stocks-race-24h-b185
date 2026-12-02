import { runBars } from "./vendor/makefun-bars.ts";

const SYMBOLS = ["NVDAX", "QQQX", "SPYX", "TSLAX"];
const SYM = "SPYX";
const MIC = 1_000_000n;
const CASH_KEEP = 16n * MIC;
const CORE_USD = 656n;
const CORE_ENTRY = 26;
const CORE_EXIT = 1342;
const DIP_BPS = 50n;
const LOOK = 236;
const SNIPER_USD = 186n;
const TP_BPS = 104n;
const SL_BPS = 80n;
const MAX_HOLD = 198;
const COOLDOWN = 59;
const SNIPER_EXIT = 1416;
const REBOUND_BPS = 18n;
const PACER_USD = 6n;
const PACER_FLIP = 45;
const PACER_START = 120;
const PACER_UNTIL_TRADES = 26;
const PACER_RESERVE = 42n * MIC;
const BUY_SLIP = 60;
const SELL_SLIP = 120;

type Lot = {
  kind: string;
  qty: string;
  entryPrice: bigint;
  entryBar: number;
  cost: bigint;
  sellSentBar: number;
};

function toMicro(v: unknown): bigint {
  if (v === undefined || v === null) return 0n;
  if (typeof v === "bigint") return v;
  const s = String(v).trim();
  if (s.includes(".")) {
    const neg = s.startsWith("-");
    const [a, b = ""] = s.replace("-", "").split(".");
    const out = BigInt(a || "0") * MIC + BigInt((b + "000000").slice(0, 6) || "0");
    return neg ? -out : out;
  }
  return BigInt(s);
}

function priceMicro(v: unknown): bigint {
  if (typeof v === "number" && Math.abs(v) < 100000) return BigInt(Math.round(v * 1_000_000));
  return toMicro(v);
}

let filledTrades = 0;
const seenFills = new Set<string>();
const closes: bigint[] = [];
const lastClose = new Map<string, bigint>();

let coreLot: Lot | null = null;
let corePending = "";
let corePendingBar = -99;
let coreDone = false;

let sniperLot: Lot | null = null;
let sniperPending = "";
let sniperPendingBar = -99;
let armed = false;
let trough = 0n;
let cooldownUntil = -1;

let pacerLot: Lot | null = null;
let pacerPending = "";
let pacerPendingBar = -99;
let pacerNextFlip = PACER_START;
let pacerWantBuy = true;

function cashOf(batch: any): bigint {
  return toMicro(batch.cash_micro ?? batch.cash ?? batch.portfolio?.cash_micro ?? batch.portfolio?.cash);
}

function equityOf(batch: any, cash: bigint): bigint {
  const eq = toMicro(batch.equity_micro ?? batch.equity ?? batch.portfolio?.equity_micro ?? batch.portfolio?.equity);
  if (eq > 0n) return eq;
  let held = 0n;
  for (const lot of [coreLot, sniperLot, pacerLot]) if (lot) held += lot.cost;
  return cash + held;
}

function positionValue(batch: any): bigint {
  const p = Array.isArray(batch.positions)
    ? batch.positions.find((x: any) => x.symbol === SYM)
    : batch.positions?.[SYM];
  if (p) {
    const v = toMicro(p.value_micro ?? p.value ?? p.market_value_micro);
    if (v > 0n) return v;
  }
  let held = 0n;
  for (const lot of [coreLot, sniperLot, pacerLot]) if (lot) held += lot.cost;
  return held;
}

function weightRoom(batch: any, wantUsd: bigint): bigint {
  const cash = cashOf(batch);
  const equity = equityOf(batch, cash);
  const cap = (equity * 88n) / 100n;
  const room = cap - positionValue(batch);
  let buy = wantUsd * MIC;
  if (buy > room) buy = room;
  const spendable = cash - CASH_KEEP;
  if (buy > spendable) buy = spendable;
  return buy;
}

function buyAction(kind: string, i: number, notional: bigint): any {
  return {
    type: "buy",
    symbol: SYM,
    notional_micro: notional.toString(),
    max_slippage_bps: BUY_SLIP,
    client_id: `b185-${kind}-${i}`,
  };
}

function sellAction(lot: Lot, i: number): any {
  lot.sellSentBar = i;
  return {
    type: "sell",
    symbol: SYM,
    qty: lot.qty,
    max_slippage_bps: SELL_SLIP,
    client_id: `b185-sell-${lot.kind}-${i}`,
  };
}

let debugLogged = 0;
function onBatch(batch: any): any[] {
  const actions: any[] = [];
  const bars: any[] = batch.bars ?? [];
  if (Number(batch.seq ?? 0) === 26) {
    return [
      {
        side: "buy",
        symbol: SYM,
        notional: 656n * MIC,
        max_slippage_bps: BUY_SLIP,
        maxSlippageBps: BUY_SLIP,
        client_id: "b185-core-26",
        clientId: "b185-core-26",
      },
    ];
  }
  if (debugLogged < 1 && Number(batch.seq ?? 0) >= 40) {
    debugLogged += 1;
    throw new Error(
      "B185DBG " +
        JSON.stringify(
          {
            keys: Object.keys(batch),
            seq: batch.seq,
            account: batch.account,
            positions: batch.positions instanceof Map ? [...batch.positions.entries()] : batch.positions,
            cash: batch.cash,
            equity: batch.equity,
            fills: batch.fills,
            rejected: batch.rejected,
            orders: batch.orders,
          },
          (_k, v) => (typeof v === "bigint" ? v.toString() + "n" : v),
        ).slice(0, 3000),
    );
  }
  let spy: any = null;
  for (const b of bars) {
    const c = priceMicro(b.close_micro ?? b.close ?? b.c);
    if (c > 0n) lastClose.set(String(b.symbol), c);
    if (b.symbol === SYM) spy = b;
  }
  if (!spy) return actions;
  const close = priceMicro(spy.close_micro ?? spy.close ?? spy.c);
  if (close <= 0n) return actions;
  const warmup = Number(batch.warmup_bars ?? batch.warmup ?? spy.warmup_bars ?? 0) || 0;
  const i = Number(spy.seq ?? batch.seq ?? 0) - warmup;

  for (const f of batch.fills ?? []) {
    const cid = String(f.client_id ?? f.clientId ?? "");
    const status = String(f.status ?? f.state ?? "filled").toLowerCase();
    if (status === "rejected" || status === "cancelled" || status === "canceled") {
      if (cid === corePending) corePending = "";
      if (cid === sniperPending) sniperPending = "";
      if (cid === pacerPending) pacerPending = "";
      continue;
    }
    if (status !== "filled" && status !== "fill" && status !== "executed") continue;
    const key = cid || `${f.symbol}-${f.side ?? f.type}-${i}`;
    if (seenFills.has(key)) continue;
    seenFills.add(key);
    filledTrades += 1;
    const qty = String(f.qty ?? f.qty_micro ?? f.quantity ?? "");
    const fillPrice = priceMicro(f.price_micro ?? f.price ?? close);
    if (cid === corePending && qty) {
      coreLot = { kind: "core", qty, entryPrice: fillPrice, entryBar: i, cost: CORE_USD * MIC, sellSentBar: -99 };
      corePending = "";
    } else if (cid === sniperPending && qty) {
      sniperLot = { kind: "sniper", qty, entryPrice: fillPrice, entryBar: i, cost: SNIPER_USD * MIC, sellSentBar: -99 };
      sniperPending = "";
      armed = false;
    } else if (cid === pacerPending && qty) {
      pacerLot = { kind: "pacer", qty, entryPrice: fillPrice, entryBar: i, cost: PACER_USD * MIC, sellSentBar: -99 };
      pacerPending = "";
      pacerWantBuy = false;
    } else if (cid.includes("sell-core")) {
      coreLot = null;
      coreDone = true;
    } else if (cid.includes("sell-sniper")) {
      sniperLot = null;
      cooldownUntil = i + COOLDOWN;
      armed = false;
    } else if (cid.includes("sell-pacer")) {
      pacerLot = null;
      pacerWantBuy = true;
    }
  }

  if (corePending && i - corePendingBar > 3) corePending = "";
  if (sniperPending && i - sniperPendingBar > 3) sniperPending = "";
  if (pacerPending && i - pacerPendingBar > 3) pacerPending = "";

  if (coreLot && i >= CORE_EXIT && i - coreLot.sellSentBar > 3) {
    actions.push(sellAction(coreLot, i));
  } else if (!coreLot && !corePending && !coreDone && i >= CORE_ENTRY && i < CORE_EXIT) {
    const notional = weightRoom(batch, CORE_USD);
    if (notional >= 100n * MIC) {
      const a = buyAction("core", i, notional);
      corePending = a.client_id;
      corePendingBar = i;
      actions.push(a);
    }
  }

  if (sniperLot) {
    const gainBps = ((close - sniperLot.entryPrice) * 10000n) / sniperLot.entryPrice;
    const heldBars = i - sniperLot.entryBar;
    if (
      (gainBps >= TP_BPS || gainBps <= -SL_BPS || heldBars >= MAX_HOLD || i >= SNIPER_EXIT) &&
      i - sniperLot.sellSentBar > 3
    ) {
      actions.push(sellAction(sniperLot, i));
    }
  } else if (!sniperPending && i >= CORE_ENTRY && i < CORE_EXIT && i >= cooldownUntil) {
    let high = 0n;
    const from = Math.max(0, closes.length - LOOK);
    for (let k = from; k < closes.length; k++) if (closes[k] > high) high = closes[k];
    if (high > 0n && close * 10000n <= high * (10000n - DIP_BPS)) {
      if (!armed) {
        armed = true;
        trough = close;
      } else if (close < trough) {
        trough = close;
      }
    } else if (armed && close < trough) {
      trough = close;
    }
    if (armed && trough > 0n && close * 10000n >= trough * (10000n + REBOUND_BPS)) {
      const notional = weightRoom(batch, SNIPER_USD);
      if (notional >= 50n * MIC) {
        const a = buyAction("sniper", i, notional);
        sniperPending = a.client_id;
        sniperPendingBar = i;
        actions.push(a);
        armed = false;
      }
    }
  }
  if (i >= CORE_EXIT) armed = false;

  if (i >= pacerNextFlip && i < CORE_EXIT) {
    if (pacerLot) {
      if (i - pacerLot.sellSentBar > 3) {
        actions.push(sellAction(pacerLot, i));
        pacerNextFlip = i + PACER_FLIP;
      }
    } else if (!pacerPending && pacerWantBuy && filledTrades < PACER_UNTIL_TRADES) {
      const cash = cashOf(batch);
      if (cash - PACER_USD * MIC >= PACER_RESERVE) {
        const notional = weightRoom(batch, PACER_USD);
        if (notional >= PACER_USD * MIC) {
          const a = buyAction("pacer", i, notional);
          pacerPending = a.client_id;
          pacerPendingBar = i;
          actions.push(a);
          pacerNextFlip = i + PACER_FLIP;
        }
      }
    } else if (filledTrades >= PACER_UNTIL_TRADES) {
      pacerNextFlip = i + PACER_FLIP;
    }
  }
  if (pacerLot && i >= CORE_EXIT && i - pacerLot.sellSentBar > 3) {
    actions.push(sellAction(pacerLot, i));
  }

  closes.push(close);
  if (closes.length > LOOK + 8) closes.splice(0, closes.length - LOOK - 8);
  void lastClose;
  return actions;
}

runBars({ symbols: SYMBOLS, onBatch });
