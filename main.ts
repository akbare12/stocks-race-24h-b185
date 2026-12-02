import { runBars } from "./vendor/makefun-bars.ts";

const SYMBOLS = ["NVDAX", "QQQX", "SPYX", "TSLAX"];
const SYM = "SPYX";
const MIC = 1_000_000n;
const CASH_KEEP = 16n * MIC;
const SLEEVE_USD = 656n;
const ENTRY_START = 26;
const ENTRY_END = 1342;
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
  qty: bigint;
  entryPrice: bigint;
  entryBar: number;
  cost: bigint;
};

type Pending = {
  kind: string;
  sentBar: number;
  qtyBefore: bigint;
  notional: bigint;
};

let filledTrades = 0;
const closes: bigint[] = [];
const lastClose = new Map<string, bigint>();

let coreLot: Lot | null = null;
let coreDone = false;
let sniperLot: Lot | null = null;
let pacerLot: Lot | null = null;
let pendingBuy: Pending | null = null;
let pendingSell: Pending | null = null;
let armed = false;
let trough = 0n;
let cooldownUntil = -1;
let pacerNextFlip = PACER_START;
let pacerWantBuy = true;

function posQty(batch: any): bigint {
  const p = batch.positions instanceof Map ? batch.positions.get(SYM) : batch.positions?.[SYM];
  if (!p) return 0n;
  return typeof p.qty === "bigint" ? p.qty : BigInt(String(p.qty ?? "0"));
}

function positionValue(batch: any, close: bigint): bigint {
  return (posQty(batch) * close) / 1_000_000_000n;
}

function weightRoom(batch: any, close: bigint, wantUsd: bigint): bigint {
  const cash: bigint = batch.cash ?? 0n;
  const equity: bigint = batch.equity ?? cash;
  const maxWeightBps = BigInt(batch.hello?.caps?.max_weight_bps ?? 5000);
  const weightCap = (equity * maxWeightBps) / 10000n;
  const sleeveCap = SLEEVE_USD * MIC;
  const cap = weightCap < sleeveCap ? weightCap : sleeveCap;
  const room = cap - positionValue(batch, close);
  let buy = wantUsd * MIC;
  if (buy > room) buy = room;
  const spendable = cash - CASH_KEEP;
  if (buy > spendable) buy = spendable;
  return buy;
}

function buyAction(kind: string, i: number, notional: bigint): any {
  return {
    side: "buy",
    symbol: SYM,
    notional_quote_units: notional.toString(),
    max_slippage_bps: BUY_SLIP,
    client_id: `b185-${kind}-${i}`,
  };
}

function sellAction(lot: Lot, i: number): any {
  return {
    side: "sell",
    symbol: SYM,
    qty: lot.qty,
    max_slippage_bps: SELL_SLIP,
    client_id: `b185-sell-${lot.kind}-${i}`,
  };
}

function onBatch(batch: any): any[] {
  const actions: any[] = [];
  const latest: Map<string, any> = batch.latest instanceof Map ? batch.latest : new Map();
  for (const sym of SYMBOLS) {
    const b = latest.get(sym);
    if (b?.c) lastClose.set(sym, BigInt(String(b.c)));
  }
  const spy = latest.get(SYM);
  if (!spy?.c) return actions;
  const close = BigInt(String(spy.c));
  if (close <= 0n) return actions;
  const i = Number(batch.seq ?? 0) - Number(batch.warmupBars ?? 0);
  const qtyNow = posQty(batch);
  const cash: bigint = batch.cash ?? 0n;

  if (pendingBuy && qtyNow > pendingBuy.qtyBefore) {
    const lot: Lot = {
      kind: pendingBuy.kind,
      qty: qtyNow - pendingBuy.qtyBefore,
      entryPrice: close,
      entryBar: i,
      cost: pendingBuy.notional,
    };
    if (pendingBuy.kind === "core") {
      coreLot = lot;
    } else if (pendingBuy.kind === "sniper") {
      sniperLot = lot;
      armed = false;
    } else {
      pacerLot = lot;
      pacerWantBuy = false;
    }
    filledTrades += 1;
    pendingBuy = null;
  } else if (pendingBuy && i - pendingBuy.sentBar > 3) {
    if (pendingBuy.kind === "sniper") cooldownUntil = i + COOLDOWN;
    pendingBuy = null;
  }

  if (pendingSell && qtyNow < pendingSell.qtyBefore) {
    if (pendingSell.kind === "core") {
      coreLot = null;
      coreDone = true;
    } else if (pendingSell.kind === "sniper") {
      sniperLot = null;
      cooldownUntil = i + COOLDOWN;
      armed = false;
    } else {
      pacerLot = null;
      pacerWantBuy = true;
    }
    filledTrades += 1;
    pendingSell = null;
  } else if (pendingSell && i - pendingSell.sentBar > 3) {
    pendingSell = null;
  }

  if (coreLot && !pendingSell && i >= ENTRY_END) {
    actions.push(sellAction(coreLot, i));
    pendingSell = { kind: "core", sentBar: i, qtyBefore: qtyNow, notional: 0n };
  } else if (!coreLot && !coreDone && !pendingBuy && i >= ENTRY_START && i < ENTRY_END) {
    const reserve = (SNIPER_USD + PACER_USD) * MIC;
    const room = weightRoom(batch, close, SLEEVE_USD) - reserve;
    const notional = room < SLEEVE_USD * MIC ? room : SLEEVE_USD * MIC;
    if (notional >= 100n * MIC) {
      actions.push(buyAction("core", i, notional));
      pendingBuy = { kind: "core", sentBar: i, qtyBefore: qtyNow, notional };
    }
  }

  if (sniperLot && !pendingSell) {
    const gainBps = ((close - sniperLot.entryPrice) * 10000n) / sniperLot.entryPrice;
    const heldBars = i - sniperLot.entryBar;
    if (gainBps >= TP_BPS || gainBps <= -SL_BPS || heldBars >= MAX_HOLD || i >= SNIPER_EXIT) {
      actions.push(sellAction(sniperLot, i));
      pendingSell = { kind: "sniper", sentBar: i, qtyBefore: qtyNow, notional: 0n };
    }
  } else if (!sniperLot && !pendingBuy && i >= ENTRY_START && i < ENTRY_END && i >= cooldownUntil) {
    let high = 0n;
    const from = Math.max(0, closes.length - LOOK);
    for (let k = from; k < closes.length; k++) if (closes[k] > high) high = closes[k];
    if (high > 0n && close * 10000n <= high * (10000n - DIP_BPS)) {
      if (!armed || close < trough) {
        armed = true;
        trough = close;
      }
    } else if (armed && close < trough) {
      trough = close;
    }
    if (armed && trough > 0n && close * 10000n >= trough * (10000n + REBOUND_BPS)) {
      const notional = weightRoom(batch, close, SNIPER_USD);
      if (notional >= 50n * MIC) {
        actions.push(buyAction("sniper", i, notional));
        pendingBuy = { kind: "sniper", sentBar: i, qtyBefore: qtyNow, notional };
        armed = false;
      }
    }
  }
  if (i >= ENTRY_END) armed = false;

  if (!pendingBuy && !pendingSell && actions.length === 0) {
    if (pacerLot && (i >= ENTRY_END || i >= pacerNextFlip)) {
      actions.push(sellAction(pacerLot, i));
      pendingSell = { kind: "pacer", sentBar: i, qtyBefore: qtyNow, notional: 0n };
      pacerNextFlip = i + PACER_FLIP;
    } else if (
      !pacerLot &&
      pacerWantBuy &&
      i >= pacerNextFlip &&
      i < ENTRY_END &&
      filledTrades < PACER_UNTIL_TRADES &&
      cash - PACER_USD * MIC >= PACER_RESERVE
    ) {
      const notional = weightRoom(batch, close, PACER_USD);
      if (notional >= PACER_USD * MIC) {
        actions.push(buyAction("pacer", i, notional));
        pendingBuy = { kind: "pacer", sentBar: i, qtyBefore: qtyNow, notional };
        pacerNextFlip = i + PACER_FLIP;
      }
    }
  }

  closes.push(close);
  if (closes.length > LOOK + 8) closes.splice(0, closes.length - LOOK - 8);
  void lastClose;
  return actions;
}

runBars({ symbols: SYMBOLS, onBatch });
