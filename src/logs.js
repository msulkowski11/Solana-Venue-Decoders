'use strict';
// Events that pump.fun, PumpSwap, Raydium LaunchLab and Raydium CPMM write to the transaction
// log as "Program data: <base64>". An event is only accepted when the program that owns its
// layout is the one currently executing: any program can print a look-alike "Program data:"
// line, so the invoke stack is tracked line by line.
const crypto = require('crypto');
const { Reader } = require('./reader');
const { PROGRAMS } = require('./programs');

const { PUMP, PUMPSWAP, LAUNCHLAB, RAYDIUM_CPMM } = PROGRAMS;

// Anchor event discriminator: first 8 bytes of sha256("event:<Name>").
const disc = (name) => crypto.createHash('sha256').update('event:' + name).digest().subarray(0, 8).toString('hex');
const ts = (v) => Number(v);

// PumpSwap events may end with virtual_quote_reserves (i128, lamports): the AMM prices against
// vault SOL plus this amount, so vault balances alone read low. Older, shorter events have
// none, so a read past the end means 0.
function pumpSwapVirtualQuote(r, isBuy) {
  try {
    r.skip(32 * 5).skip(16);                       // user/protocol accounts + coin_creator; creator fee bps + fee
    if (isBuy) { r.skip(1 + 8 * 5); r.str(); }     // track_volume, volume counters, min_base_amount_out, ix_name
    r.skip(8 * 4);                                 // cashback bps + amount, buyback bps + amount
    if (r.left < 16) return 0n;
    const v = r.i128();
    return v > 0n ? v : 0n;
  } catch { return 0n; }
}

const DECODERS = {
  [PUMP]: {
    [disc('TradeEvent')]: (r) => {
      const mint = r.key(), solAmount = r.u64(), tokenAmount = r.u64(), isBuy = r.bool(), user = r.key(), timestamp = ts(r.i64());
      const virtualSolReserves = r.u64(), virtualTokenReserves = r.u64(), realSolReserves = r.u64(), realTokenReserves = r.u64();
      return { type: 'trade', venue: 'pump', mint, user, side: isBuy ? 'buy' : 'sell', solAmount, tokenAmount,
        virtualSolReserves, virtualTokenReserves, realSolReserves, realTokenReserves, timestamp };
    },
    [disc('CreateEvent')]: (r) => {
      const name = r.str(), symbol = r.str(), uri = r.str(), mint = r.key(), bondingCurve = r.key(), user = r.key();
      let creator = user, timestamp = null;
      if (r.left >= 40) { creator = r.key(); timestamp = ts(r.i64()); }   // older events stop after user
      return { type: 'launch', venue: 'pump', mint, bondingCurve, creator, user, name, symbol, uri, timestamp };
    },
    [disc('CompleteEvent')]: (r) => {
      const user = r.key(), mint = r.key(), bondingCurve = r.key(), timestamp = ts(r.i64());
      return { type: 'graduation', venue: 'pump', mint, bondingCurve, user, timestamp };
    },
    [disc('CompletePumpAmmMigrationEvent')]: (r) => {
      const user = r.key(), mint = r.key(); r.u64(); r.u64(); r.u64(); r.key(); const timestamp = ts(r.i64()); const pool = r.key();
      return { type: 'migration', venue: 'pump', mint, pool, user, timestamp };
    },
  },
  [PUMPSWAP]: {
    [disc('BuyEvent')]: (r) => {
      const timestamp = ts(r.i64()), baseOut = r.u64(); r.skip(8 * 3);
      const poolBase = r.u64(), poolQuote = r.u64(), quoteIn = r.u64(); r.skip(8);
      const lpFee = r.u64(); r.skip(8); const protocolFee = r.u64(); r.skip(8);
      const userQuoteIn = r.u64(), pool = r.key(), user = r.key();
      const virtualQuoteReserves = pumpSwapVirtualQuote(r, true);
      // A normal buy puts fees on top (user_quote_amount_in > quote_amount_in); an exact-quote-in buy
      // takes them out of the amount (quote_amount_in is the total). Either way the larger is what the user paid.
      return { type: 'trade', venue: 'pumpswap', pool, user, side: 'buy', baseAmount: baseOut,
        quoteAmount: userQuoteIn > quoteIn ? userQuoteIn : quoteIn, poolQuoteAmount: quoteIn, lpFee, protocolFee,
        poolBaseReservesBefore: poolBase, poolQuoteReservesBefore: poolQuote, virtualQuoteReserves, timestamp };
    },
    [disc('SellEvent')]: (r) => {
      const timestamp = ts(r.i64()), baseIn = r.u64(); r.skip(8 * 3);
      const poolBase = r.u64(), poolQuote = r.u64(), quoteOut = r.u64(); r.skip(8);
      const lpFee = r.u64(); r.skip(8); const protocolFee = r.u64();
      const quoteOutNet = r.u64(), userQuoteOut = r.u64(), pool = r.key(), user = r.key();
      const virtualQuoteReserves = pumpSwapVirtualQuote(r, false);
      return { type: 'trade', venue: 'pumpswap', pool, user, side: 'sell', baseAmount: baseIn,
        quoteAmount: userQuoteOut || quoteOutNet || quoteOut, poolQuoteAmount: quoteOut, lpFee, protocolFee,
        poolBaseReservesBefore: poolBase, poolQuoteReservesBefore: poolQuote, virtualQuoteReserves, timestamp };
    },
    [disc('CreatePoolEvent')]: (r) => {
      const timestamp = ts(r.i64()); r.u16(); const creator = r.key(), baseMint = r.key(), quoteMint = r.key();
      const baseDecimals = r.u8(), quoteDecimals = r.u8(); r.skip(8 * 7); r.u8(); const pool = r.key();
      return { type: 'pool', venue: 'pumpswap', pool, baseMint, quoteMint, baseDecimals, quoteDecimals, creator, timestamp };
    },
  },
  [LAUNCHLAB]: {
    // TradeEvent (IDL v0.2.0): pool_state, total_base_sell, virtual_base, virtual_quote, real_base_before,
    // real_quote_before, real_base_after, real_quote_after, amount_in, amount_out, fees..., trade_direction, pool_status
    [disc('TradeEvent')]: (r) => {
      const pool = r.key(), totalBaseSell = r.u64(), virtualBase = r.u64(), virtualQuote = r.u64();
      r.skip(16); const realBase = r.u64(), realQuote = r.u64(), amountIn = r.u64(), amountOut = r.u64();
      r.skip(32); const direction = r.u8(), poolStatus = r.u8();
      const isBuy = direction === 0;
      return { type: 'trade', venue: 'launchlab', pool, side: isBuy ? 'buy' : 'sell',
        baseAmount: isBuy ? amountOut : amountIn, quoteAmount: isBuy ? amountIn : amountOut,
        totalBaseSell, virtualBase, virtualQuote, realBase, realQuote, poolStatus, timestamp: null };
    },
    // PoolCreateEvent: pool_state, creator, config, MintParams { decimals, name, symbol, uri }, ...
    [disc('PoolCreateEvent')]: (r) => {
      const pool = r.key(), creator = r.key(), config = r.key();
      const decimals = r.u8(), name = r.str(), symbol = r.str(), uri = r.str();
      return { type: 'launch', venue: 'launchlab', pool, creator, config, decimals, name, symbol, uri, timestamp: null };
    },
  },
  [RAYDIUM_CPMM]: {
    // SwapEvent: pool_id, input_vault_before, output_vault_before, input_amount, output_amount,
    // input/output transfer fee, base_input, input_mint, output_mint, ...
    [disc('SwapEvent')]: (r) => {
      const pool = r.key(), inputVaultBefore = r.u64(), outputVaultBefore = r.u64(), inputAmount = r.u64(), outputAmount = r.u64();
      r.skip(16); r.u8(); const inputMint = r.key(), outputMint = r.key();
      return { type: 'swap', venue: 'raydium-cpmm', pool, inputMint, outputMint, inputAmount, outputAmount,
        inputVaultBefore, outputVaultBefore, timestamp: null };
    },
  },
};

/**
 * Decode one event payload (8-byte event discriminator + Borsh body) emitted by `program`.
 * @returns {object|null}
 */
function decodeEvent(program, buf) {
  const table = DECODERS[program];
  const fn = table && table[buf.subarray(0, 8).toString('hex')];
  if (!fn) return null;
  try { return { program, ...fn(new Reader(buf, 8)) }; } catch { return null; }   // truncated or unknown layout version
}

// Log events with their raw payloads, so parseTransaction can tell which self-CPI events it has already seen.
function scanLogs(logs) {
  const out = [];
  const stack = [];
  for (const l of logs || []) {
    if (l.startsWith('Program data: ')) {
      const program = stack[stack.length - 1];
      if (!DECODERS[program]) continue;
      const buf = Buffer.from(l.slice(14), 'base64');
      const event = decodeEvent(program, buf);
      if (event) out.push({ event, payload: program + ':' + buf.toString('hex') });
      continue;
    }
    let m = /^Program (\w{32,44}) invoke/.exec(l);
    if (m) { stack.push(m[1]); continue; }
    m = /^Program (\w{32,44}) (success|failed)/.exec(l);
    if (m) stack.pop();
  }
  return out;
}

/**
 * Decode every supported event in one transaction's log messages.
 * Some newer instructions (PumpSwap BuyV2, for one) emit their event only as a self-CPI and print
 * nothing to the log: use parseTransaction to catch those too.
 * @param {string[]} logs  meta.logMessages
 * @returns {object[]} events, in log order, each with `program`
 */
function parseLogs(logs) {
  return scanLogs(logs).map((x) => x.event);
}

const LOG_PROGRAMS = new Set(Object.keys(DECODERS));

module.exports = { parseLogs, scanLogs, decodeEvent, LOG_PROGRAMS };
