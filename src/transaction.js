'use strict';
// Decode a whole transaction, as returned by getTransaction with encoding "json".
//
// pump.fun, PumpSwap, LaunchLab and CPMM mostly print their events to the log. Meteora DBC and
// DAMM v2 emit theirs with a self-CPI ("emit_cpi"), so they never appear in the logs, and some
// newer instructions of the log venues do the same (PumpSwap BuyV2). Self-CPI events are read from
// the inner instructions; one the log already carried is skipped, so nothing is counted twice. A self-CPI event must be signed by the program's own event
// authority, so a forged one fails the transaction; failed transactions are skipped outright, and
// only inner instructions are read as events.
const { decode } = require('./base58');
const { Reader } = require('./reader');
const { PROGRAMS } = require('./programs');
const { scanLogs, decodeEvent, LOG_PROGRAMS } = require('./logs');

const { METEORA_DBC: DBC, METEORA_DAMM_V2: DAMM, RAYDIUM_CPMM: CPMM } = PROGRAMS;

const EVENT_CPI_TAG = 'e445a52e51cb9a1d';   // Anchor emit_cpi instruction prefix
// Event discriminators, from Meteora's SDK IDLs (@meteora-ag/dynamic-bonding-curve-sdk, @meteora-ag/cp-amm-sdk).
const EV = { swap: '1b3c15d58aaabb93', swap2: 'bd4233a826507599', init: 'e432f655cb428625', complete: 'e5e756549c864b18' };
// Instruction discriminators. DBC swap accounts: 2 pool, 7 base mint, 8 quote mint, 9 payer.
// DAMM v2 swap accounts: 1 pool, 6 token A mint, 7 token B mint, 8 payer.
const IX = { swap: 'f8c69e91e17587c8', swap2: '414b3f4ceb5b5b88' };
// DBC migration_damm_v2 accounts: 4 DAMM v2 pool, 13 base mint, 14 quote mint.
const MIGRATE_DAMM_V2 = '9ca9e66735e45040';
// Raydium CPMM swap_base_input / swap_base_output. Accounts: 3 pool, 6 input vault, 7 output vault,
// 10 input mint, 11 output mint, 0 payer.
const CPMM_SWAP = new Set(['8fbe5adac41e33de', '37d96256a34ab4ad']);

// Raydium CPMM prints its SwapEvent only to the log and has no self-CPI copy, so a node that cuts the
// log short loses it. Such a swap is rebuilt from its instruction and the pool vaults' balance changes,
// only where that is exact: one swap on the pool in the transaction, and both vaults moved the right
// way (checked equal to the real event on 767 of 767 mainnet swaps).
function rebuildCpmmSwaps(cpmmSwaps, events, tx, keys) {
  const m = tx.meta;
  const bal = (acct, list) => {
    const i = keys.indexOf(acct);
    const b = (list || []).find((x) => x.accountIndex === i);
    return b ? BigInt(b.uiTokenAmount.amount) : null;
  };
  const byPool = new Map();
  for (const s of cpmmSwaps) byPool.set(s.pool, [...(byPool.get(s.pool) || []), s]);
  const out = [];
  for (const [pool, list] of byPool) {
    if (list.length !== 1 || events.some((e) => e.venue === 'raydium-cpmm' && e.pool === pool)) continue;
    const s = list[0];
    const inPre = bal(s.inputVault, m.preTokenBalances), inPost = bal(s.inputVault, m.postTokenBalances);
    const outPre = bal(s.outputVault, m.preTokenBalances), outPost = bal(s.outputVault, m.postTokenBalances);
    if (inPre == null || inPost == null || outPre == null || outPost == null || !(inPost > inPre) || !(outPre > outPost)) continue;
    out.push({ program: CPMM, type: 'swap', venue: 'raydium-cpmm', pool, inputMint: s.inputMint, outputMint: s.outputMint,
      inputAmount: inPost - inPre, outputAmount: outPre - outPost, inputVaultBefore: null, outputVaultBefore: null,
      inputVaultBalanceBefore: inPre, outputVaultBalanceBefore: outPre, user: s.user, rebuilt: true });
  }
  return out;
}

function dbcSwap(ev, r, ix) {
  const pool = r.key(); const config = r.key();
  const direction = r.u8(); const hasReferral = r.bool();
  let input, output, sqrtPriceX64, quoteReserve = null, migrationThreshold = null;
  if (ev === EV.swap2) {
    r.u64(); r.u64(); r.u8();                                     // SwapParameters2
    input = r.u64(); r.u64(); r.u64(); output = r.u64(); sqrtPriceX64 = r.u128(); r.u64(); r.u64(); r.u64();
    quoteReserve = r.u64(); migrationThreshold = r.u64();
  } else {
    r.u64(); r.u64();                                             // SwapParameters
    input = r.u64(); output = r.u64(); sqrtPriceX64 = r.u128();
  }
  if (!ix || ix.pool !== pool) return null;                       // event doesn't belong to the matched instruction
  const isBuy = direction === 1;                                  // 0 BaseToQuote (sell), 1 QuoteToBase (buy)
  return { type: 'trade', venue: 'meteora-dbc', pool, config, baseMint: ix.baseMint, quoteMint: ix.quoteMint, user: ix.user,
    side: isBuy ? 'buy' : 'sell', baseAmount: isBuy ? output : input, quoteAmount: isBuy ? input : output,
    sqrtPriceX64, quoteReserve, migrationThreshold, hasReferral };
}

function dammSwap(r, ix) {
  const pool = r.key(); const direction = r.u8(); const collectFeeMode = r.u8(); const hasReferral = r.bool();
  r.u64(); r.u64(); r.u8();                                        // SwapParameters2
  const inputAmount = r.u64(); r.u64(); r.u64(); const outputAmount = r.u64(); const sqrtPriceX64 = r.u128();
  const lpFee = r.u64(), protocolFee = r.u64(), compoundingFee = r.u64(), referralFee = r.u64();
  r.u64(); r.u64(); r.u64(); r.u64();                              // transfer-fee amounts, current_timestamp
  const reserveA = r.u64(), reserveB = r.u64();
  if (!ix || ix.pool !== pool) return null;
  // Fees are charged in one token, set by collectFeeMode (1 = token B). The referral fee leaves the pool:
  // off the input when that token is sold in, on top of the output when it is bought out.
  return { type: 'swap', venue: 'meteora-damm-v2', pool, mintA: ix.mintA, mintB: ix.mintB, user: ix.user,
    direction: direction === 0 ? 'aToB' : 'bToA', inputAmount, outputAmount, sqrtPriceX64, reserveA, reserveB,
    lpFee, protocolFee, compoundingFee, referralFee, hasReferral, collectFeeMode };
}

/**
 * Decode every supported venue event in one transaction.
 * @param {object} tx  getTransaction result, encoding "json", maxSupportedTransactionVersion >= 0
 * @returns {object[]} events; each carries program, signature, slot and timestamp (block time when the event has none)
 */
function parseTransaction(tx) {
  if (!tx || !tx.meta || tx.meta.err) return [];
  const msg = tx.transaction.message;
  if (!Array.isArray(msg.accountKeys) || typeof msg.accountKeys[0] !== 'string') {
    throw new TypeError('parseTransaction expects getTransaction with encoding "json"');
  }
  const signature = tx.transaction.signatures?.[0] ?? null;
  const slot = tx.slot ?? null;
  const blockTime = tx.blockTime ?? null;
  const keys = [...msg.accountKeys, ...(tx.meta.loadedAddresses?.writable || []), ...(tx.meta.loadedAddresses?.readonly || [])];
  const stamp = (e) => ({ ...e, signature, slot, timestamp: e.timestamp ?? blockTime });

  const logged = scanLogs(tx.meta.logMessages);
  const events = logged.map((x) => stamp(x.event));
  const seen = new Map();   // payload -> times printed to the log, consumed as self-CPI copies are found
  for (const x of logged) seen.set(x.payload, (seen.get(x.payload) || 0) + 1);

  // Instructions in execution order: each outer instruction, then its inner instructions.
  const ixs = [];
  msg.instructions.forEach((ix, i) => {
    ixs.push({ ix, inner: false });
    for (const set of tx.meta.innerInstructions || []) if (set.index === i) for (const inner of set.instructions) ixs.push({ ix: inner, inner: true });
  });

  const dbcSwaps = [], dammSwaps = [];   // swap instructions, matched in order to the events they emit
  const cpmmSwaps = [];
  for (const { ix, inner } of ixs) {
    const program = keys[ix.programIdIndex];
    if (program === CPMM) {
      try {
        const d = decode(ix.data).subarray(0, 8).toString('hex');
        const acc = (n) => keys[ix.accounts[n]];
        if (CPMM_SWAP.has(d)) cpmmSwaps.push({ pool: acc(3), inputVault: acc(6), outputVault: acc(7), inputMint: acc(10), outputMint: acc(11), user: acc(0) });
      } catch { /* not a swap */ }
    }
    if (LOG_PROGRAMS.has(program)) {
      if (!inner) continue;
      let data; try { data = decode(ix.data); } catch { continue; }
      if (data.subarray(0, 8).toString('hex') !== EVENT_CPI_TAG) continue;
      const payload = data.subarray(8);
      const k = program + ':' + payload.toString('hex');
      if (seen.get(k) > 0) { seen.set(k, seen.get(k) - 1); continue; }   // same event already read from the log
      const e = decodeEvent(program, payload);
      if (e) events.push(stamp(e));
      continue;
    }
    if (program !== DBC && program !== DAMM) continue;
    const data = decode(ix.data);
    const d = data.subarray(0, 8).toString('hex');
    const acc = (n) => keys[ix.accounts[n]];
    try {
      if (d === IX.swap || d === IX.swap2) {
        if (program === DBC) dbcSwaps.push({ pool: acc(2), baseMint: acc(7), quoteMint: acc(8), user: acc(9) });
        else dammSwaps.push({ pool: acc(1), mintA: acc(6), mintB: acc(7), user: acc(8) });
        continue;
      }
      if (program === DBC && d === MIGRATE_DAMM_V2) {
        events.push(stamp({ program, type: 'migration', venue: 'meteora-dbc', dammPool: acc(4), baseMint: acc(13), quoteMint: acc(14) }));
        continue;
      }
      if (d !== EVENT_CPI_TAG || !inner) continue;
      const ev = data.subarray(8, 16).toString('hex');
      const r = new Reader(data, 16);
      let e = null;
      if (program === DBC) {
        if (ev === EV.swap || ev === EV.swap2) e = dbcSwap(ev, r, dbcSwaps.shift());
        else if (ev === EV.init) {
          const pool = r.key(), config = r.key(), creator = r.key(), baseMint = r.key();
          e = { type: 'launch', venue: 'meteora-dbc', pool, config, creator, baseMint };
        } else if (ev === EV.complete) {
          const pool = r.key(), config = r.key();
          e = { type: 'graduation', venue: 'meteora-dbc', pool, config };
        }
      } else if (ev === EV.swap2) e = dammSwap(r, dammSwaps.shift());
      if (e) events.push(stamp({ program, ...e }));
    } catch { /* truncated or unknown layout version */ }
  }
  for (const e of rebuildCpmmSwaps(cpmmSwaps, events, tx, keys)) events.push(stamp(e));
  return events;
}

module.exports = { parseTransaction };
