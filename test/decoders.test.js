'use strict';
// Run with: node --test
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { parseLogs, parseTransaction, PROGRAMS, sqrtPriceX64ToPrice, reservesToPrice, base58 } = require('../src');

const DIR = path.join(__dirname, 'fixtures');
const fixtures = fs.readdirSync(DIR).filter((f) => f.endsWith('.json')).map((f) => {
  // venue__type.json, or venue__type-variant.json for extra cases of one event type
  const [venue, rest] = f.replace('.json', '').split('__');
  const type = rest.split('-')[0];
  return { file: f, venue, type, tx: JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')) };
});
const expected = JSON.parse(fs.readFileSync(path.join(__dirname, 'expected.json'), 'utf8'));
const plain = (v) => JSON.parse(JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x)));

// Every raw token-balance change in a transaction, as absolute values.
function tokenDeltas(tx) {
  const m = tx.meta, d = new Map();
  const add = (b, sign) => { const k = `${b.accountIndex}:${b.mint}`; d.set(k, (d.get(k) || 0n) + sign * BigInt(b.uiTokenAmount.amount)); };
  m.preTokenBalances.forEach((b) => add(b, -1n));
  m.postTokenBalances.forEach((b) => add(b, 1n));
  return new Set([...d.values()].map((v) => (v < 0n ? -v : v)));
}

test('every fixture decodes the event it was saved for', () => {
  assert.ok(fixtures.length >= 10, 'fixtures missing: run scripts/fetch-fixtures.js');
  for (const f of fixtures) {
    const events = parseTransaction(f.tx);
    const e = events.find((x) => x.venue === f.venue && x.type === f.type);
    assert.ok(e, `${f.file}: no ${f.venue} ${f.type} event`);
    assert.equal(e.signature, f.tx.transaction.signatures[0]);
    assert.equal(e.slot, f.tx.slot);
    assert.equal(typeof e.timestamp, 'number');
  }
});

test('decoded events match the reviewed snapshot', () => {
  for (const f of fixtures) {
    if (!expected[f.file]) continue;
    assert.deepEqual(plain(parseTransaction(f.tx)), expected[f.file], f.file);
  }
});

test('traded token amounts equal a real token-balance change', () => {
  let checked = 0;
  for (const f of fixtures) {
    const deltas = tokenDeltas(f.tx);
    for (const e of parseTransaction(f.tx)) {
      const amount = e.tokenAmount ?? e.baseAmount ?? e.inputAmount;
      if (amount == null) continue;
      assert.ok(deltas.has(amount), `${f.file}: ${e.venue} ${e.type} amount ${amount} not in balance changes`);
      checked++;
    }
  }
  assert.ok(checked >= 8);
});

test('pump.fun trades keep the bonding curve product constant (every instruction version)', () => {
  const files = fixtures.filter((x) => x.venue === 'pump' && x.type === 'trade');
  assert.ok(files.length >= 4, 'expected trade fixtures for Buy, BuyV3, SellV3 and BuyExactQuoteInV3');
  for (const f of files) {
    const e = parseTransaction(f.tx).find((x) => x.venue === 'pump' && x.type === 'trade');
    const buy = e.side === 'buy';
    // Reserves in the event are after the trade; rebuild the reserves before it.
    const solBefore = buy ? e.virtualSolReserves - e.solAmount : e.virtualSolReserves + e.solAmount;
    const tokBefore = buy ? e.virtualTokenReserves + e.tokenAmount : e.virtualTokenReserves - e.tokenAmount;
    const before = Number(solBefore) * Number(tokBefore), after = Number(e.virtualSolReserves) * Number(e.virtualTokenReserves);
    assert.ok(Math.abs(after / before - 1) < 1e-6, `${f.file}: curve product moved by ${after / before - 1}`);
  }
});

test('Meteora DAMM v2 fees reconcile with the pool vault', () => {
  const f = fixtures.find((x) => x.file === 'meteora-damm-v2__swap.json');
  const e = parseTransaction(f.tx).find((x) => x.venue === 'meteora-damm-v2');
  const deltas = tokenDeltas(f.tx);
  // Fee token (B, collectFeeMode 1) bought out: the vault pays the output plus the referral fee.
  assert.equal(e.collectFeeMode, 1);
  assert.equal(e.direction, 'aToB');
  assert.ok(deltas.has(e.outputAmount + e.referralFee), 'vault change is not output + referral fee');
});

test('PumpSwap pool reserves are the vault balances before the trade', () => {
  const f = fixtures.find((x) => x.file === 'pumpswap__trade.json');
  const m = f.tx.meta;
  const pre = new Set(m.preTokenBalances.map((b) => BigInt(b.uiTokenAmount.amount)));
  for (const e of parseTransaction(f.tx).filter((x) => x.venue === 'pumpswap' && x.type === 'trade')) {
    assert.ok(pre.has(e.poolBaseReservesBefore) && pre.has(e.poolQuoteReservesBefore), `${e.pool}: reserves are not pre-trade balances`);
  }
});

// ---- Log-spoofing protection

const pumpTradeData = () => {
  const f = fixtures.find((x) => x.file === 'pump__trade.json');
  return f.tx.meta.logMessages.find((l) => l.startsWith('Program data: ') &&
    Buffer.from(l.slice(14), 'base64').subarray(0, 8).equals(crypto.createHash('sha256').update('event:TradeEvent').digest().subarray(0, 8)));
};

test('an event printed by another program is ignored', () => {
  const fake = '11111111111111111111111111111112';
  const logs = [`Program ${fake} invoke [1]`, pumpTradeData(), `Program ${fake} success`];
  assert.deepEqual(parseLogs(logs), []);
});

test('the same event printed by the real program is decoded', () => {
  const logs = [`Program ${PROGRAMS.PUMP} invoke [1]`, pumpTradeData(), `Program ${PROGRAMS.PUMP} success`];
  assert.equal(parseLogs(logs).length, 1);
});

test('an event printed after the real program returns is ignored', () => {
  const logs = [`Program ${PROGRAMS.PUMP} invoke [1]`, `Program ${PROGRAMS.PUMP} success`, pumpTradeData()];
  assert.deepEqual(parseLogs(logs), []);
});

test('truncated event data is skipped, not thrown', () => {
  const full = pumpTradeData().slice(14);
  const cut = Buffer.from(full, 'base64').subarray(0, 40).toString('base64');
  const logs = [`Program ${PROGRAMS.PUMP} invoke [1]`, `Program data: ${cut}`, `Program ${PROGRAMS.PUMP} success`];
  assert.deepEqual(parseLogs(logs), []);
});

test('events survive logs cut off by the RPC node (read from the self-CPI copy)', () => {
  const f = fixtures.find((x) => x.file === 'pumpswap__trade-buyv2.json');
  const tx = structuredClone(f.tx);
  const logs = tx.meta.logMessages;
  // Many nodes stop logging at 10 KB: drop everything from the event line on, as they do.
  const at = logs.findIndex((l, i) => i > logs.findIndex((x) => /Instruction: BuyV2/.test(x)) && l.startsWith('Program data: '));
  tx.meta.logMessages = [...logs.slice(0, at), 'Log truncated'];
  assert.equal(parseLogs(tx.meta.logMessages).filter((e) => e.venue === 'pumpswap').length, 0);
  const full = parseTransaction(f.tx).filter((e) => e.venue === 'pumpswap');
  const cut = parseTransaction(tx).filter((e) => e.venue === 'pumpswap');
  assert.equal(cut.length, 1);
  assert.deepEqual(plain(cut), plain(full));
});

test('Raydium CPMM swaps lost to a cut-off log are rebuilt exactly from the vaults', () => {
  const f = fixtures.find((x) => x.file === 'raydium-cpmm__swap.json');
  const real = parseTransaction(f.tx).filter((e) => e.venue === 'raydium-cpmm');
  const tx = structuredClone(f.tx);
  // Drop the CPMM event lines, as a node that cuts the log short would.
  const swapDisc = crypto.createHash('sha256').update('event:SwapEvent').digest().subarray(0, 8);
  tx.meta.logMessages = tx.meta.logMessages.filter((l) => !(l.startsWith('Program data: ') && Buffer.from(l.slice(14), 'base64').subarray(0, 8).equals(swapDisc)));
  const rebuilt = parseTransaction(tx).filter((e) => e.venue === 'raydium-cpmm');
  assert.equal(rebuilt.length, real.length);
  for (const [i, e] of rebuilt.entries()) {
    assert.equal(e.rebuilt, true);
    for (const k of ['pool', 'inputMint', 'outputMint', 'inputAmount', 'outputAmount']) assert.equal(e[k], real[i][k], k);
    // Vault balances include fees not yet claimed, so they sit at or just above the event's own vault values.
    assert.ok(e.inputVaultBalanceBefore >= real[i].inputVaultBefore, 'input vault balance');
    assert.ok(e.outputVaultBalanceBefore >= real[i].outputVaultBefore, 'output vault balance');
    assert.ok(e.outputVaultBalanceBefore - real[i].outputVaultBefore < real[i].outputVaultBefore / 100n, 'within 1%');
  }
});

test('an event both logged and self-CPI emitted is counted once', () => {
  for (const f of fixtures.filter((x) => ['pump', 'pumpswap'].includes(x.venue))) {
    const fromLogs = parseLogs(f.tx.meta.logMessages).length;
    const fromTx = parseTransaction(f.tx).filter((e) => ['pump', 'pumpswap', 'launchlab', 'raydium-cpmm'].includes(e.venue)).length;
    assert.equal(fromTx, fromLogs, f.file);
  }
});

test('failed transactions produce no events', () => {
  const f = fixtures.find((x) => x.file === 'pump__trade.json');
  const failed = { ...f.tx, meta: { ...f.tx.meta, err: { InstructionError: [0, 'Custom'] } } };
  assert.deepEqual(parseTransaction(failed), []);
});

test('Meteora events are only read from inner instructions', () => {
  const f = fixtures.find((x) => x.file === 'meteora-dbc__trade.json');
  const tx = structuredClone(f.tx);
  // Move every inner instruction out to the top level: the self-CPI events must no longer count.
  tx.transaction.message.instructions.push(...tx.meta.innerInstructions.flatMap((s) => s.instructions));
  tx.meta.innerInstructions = [];
  assert.equal(parseTransaction(tx).filter((e) => e.venue === 'meteora-dbc' && e.type === 'trade').length, 0);
});

test('jsonParsed transactions are refused with a clear error', () => {
  const tx = { slot: 1, meta: { err: null }, transaction: { signatures: ['x'], message: { accountKeys: [{ pubkey: 'a' }], instructions: [] } } };
  assert.throws(() => parseTransaction(tx), /encoding "json"/);
});

// ---- Helpers

test('price helpers', () => {
  // sqrt(2) in Q64.64 is a price of 2 at equal decimals.
  const sqrt2 = BigInt(Math.round(Math.SQRT2 * 2 ** 32)) << 32n;
  assert.ok(Math.abs(sqrtPriceX64ToPrice(sqrt2, 6, 6) - 2) < 1e-6);
  assert.ok(Math.abs(sqrtPriceX64ToPrice(sqrt2, 6, 9) - 0.002) < 1e-9);
  assert.equal(reservesToPrice(1_000_000n, 2_000_000_000n, 6, 9), 2);
  assert.equal(reservesToPrice(0n, 5n, 6, 9), 0);
});

test('base58 round-trips addresses', () => {
  for (const a of Object.values(PROGRAMS)) assert.equal(base58.encode(base58.decode(a)), a);
  assert.equal(base58.encode(Buffer.alloc(32)), '11111111111111111111111111111111');
});
