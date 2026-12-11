#!/usr/bin/env node
'use strict';
// Saves one real mainnet transaction for every event type this package decodes, as test fixtures.
// Usage: RPC_URL=https://your-rpc node scripts/fetch-fixtures.js [pages]
// Defaults to the public Solana endpoint, which is rate limited: pass your own RPC for speed.
const fs = require('fs');
const path = require('path');
const { parseTransaction, PROGRAMS } = require('../src');

const RPC = process.env.RPC_URL || 'https://api.mainnet-beta.solana.com';
const PAGES = Number(process.argv[2] || 6);
const OUT = path.join(__dirname, '..', 'test', 'fixtures');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const WANT = [
  'pump/trade', 'pump/launch', 'pump/graduation', 'pump/migration',
  'pumpswap/trade', 'pumpswap/pool',
  'launchlab/trade', 'launchlab/launch',
  'raydium-cpmm/swap',
  'meteora-dbc/trade', 'meteora-dbc/launch', 'meteora-dbc/graduation', 'meteora-dbc/migration',
  'meteora-damm-v2/swap',
];

async function rpc(method, params) {
  for (let i = 0; i < 6; i++) {
    const res = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(20_000) }).catch(() => null);
    if (res && res.ok) { const j = await res.json(); if (!j.error) return j.result; }
    await sleep(800 * (i + 1));
  }
  return null;   // skipped (e.g. a transaction version the endpoint can't serve)
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const found = new Set(fs.readdirSync(OUT).filter((f) => f.endsWith('.json')).map((f) => f.replace('.json', '').replace('__', '/')));
  for (const program of Object.values(PROGRAMS)) {
    let before;
    for (let page = 0; page < PAGES && WANT.some((w) => !found.has(w)); page++) {
      const sigs = await rpc('getSignaturesForAddress', [program, { limit: 1000, before }]);
      if (!sigs?.length) break;
      before = sigs[sigs.length - 1].signature;
      // A sample of each page; rare events (graduations) come from scripts/watch-fixtures.js.
      for (const s of sigs.filter((x) => !x.err).slice(0, page === 0 ? 120 : 60)) {
        const tx = await rpc('getTransaction', [s.signature, { encoding: 'json', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }]);
        for (const e of parseTransaction(tx)) {
          const k = `${e.venue}/${e.type}`;
          if (!WANT.includes(k) || found.has(k)) continue;
          found.add(k);
          fs.writeFileSync(path.join(OUT, k.replace('/', '__') + '.json'), JSON.stringify(tx, null, 1));
          console.log('saved', k, s.signature);
        }
        if (WANT.every((w) => found.has(w))) break;
      }
    }
  }
  const missing = WANT.filter((w) => !found.has(w));
  console.log(missing.length ? `missing: ${missing.join(', ')}` : 'all event types saved');
})();
