#!/usr/bin/env node
'use strict';
// Soak test: decodes a large sample of recent mainnet transactions for every venue and checks each one.
//   1. decoding never throws
//   2. coverage: every successful Buy/Sell/Swap/Create instruction of a venue produced an event for it
//   3. every traded amount equals a real balance change (token or native SOL) in the same transaction
//   4. field sanity: addresses are base58, sides are buy/sell, amounts are non-negative, times are recent
// Usage: RPC_URL=https://your-rpc node scripts/soak.js [transactions per venue]
const fs = require('fs');
const path = require('path');
const { parseTransaction, PROGRAMS } = require('../src');

const RPC = process.env.RPC_URL || 'https://api.mainnet-beta.solana.com';
const PER = Number(process.argv[2] || 200);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const VENUE = { [PROGRAMS.PUMP]: 'pump', [PROGRAMS.PUMPSWAP]: 'pumpswap', [PROGRAMS.LAUNCHLAB]: 'launchlab',
  [PROGRAMS.RAYDIUM_CPMM]: 'raydium-cpmm', [PROGRAMS.METEORA_DBC]: 'meteora-dbc', [PROGRAMS.METEORA_DAMM_V2]: 'meteora-damm-v2' };
// Instructions that must emit an event we decode, per venue (name as printed in "Program log: Instruction: X").
// Venues add versioned instructions (pump.fun has BuyV2, SellV3, BuyExactQuoteInV3...), so match by prefix.
const MUST = {
  pump: /^(Buy|Sell|Create)\w*$/,
  pumpswap: /^(Buy|Sell|CreatePool)\w*$/,
  launchlab: /^(Buy|Sell|Initialize)\w*$/,
  'raydium-cpmm': /^Swap\w*$/,
  'meteora-dbc': /^(Swap\w*|InitializeVirtualPool\w*|MigrationDammV2)$/,
  'meteora-damm-v2': /^Swap\w*$/,
};
const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

async function rpc(method, params) {
  for (let i = 0; i < 6; i++) {
    const res = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(20_000) }).catch(() => null);
    if (res?.ok) { const j = await res.json(); if (!j.error) return j.result; }
    await sleep(600 * (i + 1));
  }
  return null;
}

// Which venue instructions ran successfully, from the logs: [{ venue, name }].
function venueInstructions(logs) {
  const out = [], stack = [];
  for (const l of logs) {
    let m = /^Program (\w{32,44}) invoke/.exec(l);
    if (m) { stack.push({ program: m[1], names: [] }); continue; }
    m = /^Program (\w{32,44}) (success|failed)/.exec(l);
    if (m) { const f = stack.pop(); if (f && m[2] === 'success' && VENUE[f.program]) for (const n of f.names) out.push({ venue: VENUE[f.program], name: n }); continue; }
    m = /^Program log: Instruction: (\w+)/.exec(l);
    if (m && stack.length) stack[stack.length - 1].names.push(m[1]);
  }
  return out;
}

// Every balance change in the transaction: token accounts, and native SOL (with and without the
// transaction fee, which the fee payer pays on top). Native SOL matters because a trade against
// unwrapped SOL moves lamports, not a token balance.
function balanceDeltas(tx) {
  const m = tx.meta, d = new Map();
  const add = (b, s) => { const k = `${b.accountIndex}:${b.mint}`; d.set(k, (d.get(k) || 0n) + s * BigInt(b.uiTokenAmount.amount)); };
  (m.preTokenBalances || []).forEach((b) => add(b, -1n));
  (m.postTokenBalances || []).forEach((b) => add(b, 1n));
  const out = new Set([...d.values()].map((v) => (v < 0n ? -v : v)));
  const fee = BigInt(m.fee || 0);
  m.preBalances.forEach((pre, i) => {
    const v = BigInt(m.postBalances[i]) - BigInt(pre), a = v < 0n ? -v : v;
    out.add(a); if (i === 0) { out.add(a - fee); out.add(a + fee); }
  });
  return out;
}

function sane(e, blockTime) {
  const bad = [];
  for (const [k, v] of Object.entries(e)) {
    if (/^(program|mint|pool|user|creator|bondingCurve|config|baseMint|quoteMint|inputMint|outputMint|mintA|mintB|dammPool)$/.test(k) && !B58.test(v)) bad.push(`${k} not an address`);
    if (typeof v === 'bigint' && v < 0n && k !== 'virtualQuoteReserves') bad.push(`${k} negative`);
  }
  if (e.side && !['buy', 'sell'].includes(e.side)) bad.push('side');
  if (e.timestamp != null && blockTime && Math.abs(e.timestamp - blockTime) > 120) bad.push(`timestamp ${e.timestamp} vs block ${blockTime}`);
  return bad;
}

(async () => {
  const report = { perVenue: {}, failures: [] };
  const fail = (venue, sig, what) => { report.failures.push({ venue, sig, what }); };
  for (const [program, venue] of Object.entries(VENUE)) {
    const r = report.perVenue[venue] = { txs: 0, events: 0, mustInstructions: 0, covered: 0, amountChecks: 0, amountMatches: 0, byType: {} };
    let before; const sigs = [];
    while (sigs.length < PER) {
      const page = await rpc('getSignaturesForAddress', [program, { limit: 1000, before }]);
      if (!page?.length) break;
      before = page[page.length - 1].signature;
      // Spread the sample across the page so one busy bot doesn't fill it.
      const ok = page.filter((s) => !s.err);
      const step = Math.max(1, Math.floor(ok.length / Math.min(PER - sigs.length, ok.length)));
      for (let i = 0; i < ok.length && sigs.length < PER; i += step) sigs.push(ok[i].signature);
    }
    for (let i = 0; i < sigs.length; i += 10) {
      const txs = await Promise.all(sigs.slice(i, i + 10).map((s) => rpc('getTransaction', [s, { encoding: 'json', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }])));
      for (const [k, tx] of txs.entries()) {
        const sig = sigs[i + k];
        if (!tx || tx.meta?.err) continue;
        r.txs++;
        let events;
        try { events = parseTransaction(tx); } catch (e) { fail(venue, sig, `threw: ${e.message}`); continue; }
        const mine = events.filter((e) => e.venue === venue);
        r.events += mine.length;
        for (const e of mine) r.byType[e.type] = (r.byType[e.type] || 0) + 1;
        // Coverage
        const must = venueInstructions(tx.meta.logMessages).filter((x) => x.venue === venue && MUST[venue].test(x.name));
        r.mustInstructions += must.length;
        const got = mine.filter((e) => e.type !== 'migration' || venue === 'meteora-dbc').length;
        r.covered += Math.min(must.length, got);
        if (got < must.length) fail(venue, sig, `${must.length} instructions (${must.map((x) => x.name).join(',')}) but ${got} events`);
        // Amounts and sanity
        const deltas = balanceDeltas(tx);
        // Two or more trades on one pool in one transaction (arbitrage, sandwiches) only show their net
        // change in the balances, so their individual amounts can't be checked this way.
        const perPool = {}; for (const e of mine) if (e.pool) perPool[e.pool] = (perPool[e.pool] || 0) + 1;
        // PumpSwap buys: the payment is split between the pool vault and its fee accounts, so it must equal
        // the sum of what they received in the quote token. The quote token is found from the vault, whose
        // balance before the trade is in the event. Trading bots often add their own fee on top, paid to an
        // account of theirs: one extra recipient is allowed for that.
        const psBuys = mine.filter((e) => e.venue === 'pumpswap' && e.side === 'buy');
        if (psBuys.length === 1 && mine.length === 1) {
          const e = psBuys[0], m = tx.meta;
          const vault = (m.preTokenBalances || []).find((b) => BigInt(b.uiTokenAmount.amount) === e.poolQuoteReservesBefore);
          if (vault) {
            const inflows = (m.postTokenBalances || []).filter((b) => b.mint === vault.mint).map((b) => {
              const pre = (m.preTokenBalances || []).find((x) => x.accountIndex === b.accountIndex);
              return BigInt(b.uiTokenAmount.amount) - BigInt(pre ? pre.uiTokenAmount.amount : 0);
            }).filter((d) => d > 0n);
            const total = inflows.reduce((a, b) => a + b, 0n);
            r.paymentChecks = (r.paymentChecks || 0) + 1;
            if (total === e.quoteAmount || inflows.some((x) => total - x === e.quoteAmount)) r.paymentMatches = (r.paymentMatches || 0) + 1;
            else fail(venue, sig, `buy paid ${e.quoteAmount} but pool and fee accounts received ${total}`);
          }
        }
        if (tx.meta.logMessages.some((l) => /^Log truncated/.test(l))) r.truncatedLogs = (r.truncatedLogs || 0) + 1;
        for (const e of mine) {
          for (const b of sane(e, tx.blockTime)) fail(venue, sig, `${e.type}: ${b}`);
          const amt = e.tokenAmount ?? e.baseAmount ?? e.inputAmount;
          if (amt == null || amt === 0n) continue;
          if (perPool[e.pool] > 1) { r.netted = (r.netted || 0) + 1; continue; }
          r.amountChecks++;
          // DAMM v2: the referral fee leaves the pool from the input when the fee token is sold in.
          const alt = e.referralFee ? amt - e.referralFee : null;
          if (deltas.has(amt) || (alt != null && deltas.has(alt))) r.amountMatches++; else fail(venue, sig, `${e.type}: amount ${amt} not in balance changes`);
        }
      }
    }
    console.log(venue.padEnd(16), JSON.stringify(r));
  }
  const out = path.join(__dirname, '..', 'soak-report.json');
  fs.writeFileSync(out, JSON.stringify(report, null, 1));
  const counts = {};
  for (const f of report.failures) { const k = `${f.venue}: ${f.what.replace(/\d{6,}/g, 'N').replace(/\([^)]*\)/, '(..)')}`; counts[k] = (counts[k] || 0) + 1; }
  console.log(`\n${report.failures.length} failures`);
  for (const [k, n] of Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 25)) console.log(String(n).padStart(5), k);
})();
