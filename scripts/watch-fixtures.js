#!/usr/bin/env node
'use strict';
// Listens to the live log stream and saves a fixture for each rare log event (pump.fun graduations
// and migrations, PumpSwap pool creation, LaunchLab launches) as it happens.
// Usage: WS_URL=wss://... RPC_URL=https://... node scripts/watch-fixtures.js [minutes]
const fs = require('fs');
const path = require('path');
const { parseLogs, parseTransaction, PROGRAMS } = require('../src');

const WS = process.env.WS_URL || 'wss://api.mainnet-beta.solana.com';
const RPC = process.env.RPC_URL || 'https://api.mainnet-beta.solana.com';
const MINUTES = Number(process.argv[2] || 20);
const OUT = path.join(__dirname, '..', 'test', 'fixtures');
const WANT = ['pump/graduation', 'pump/migration', 'pumpswap/pool', 'launchlab/launch'];
const have = () => new Set(fs.readdirSync(OUT).map((f) => f.replace('.json', '').replace('__', '/')));

async function getTx(sig) {
  for (let i = 0; i < 8; i++) {
    const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTransaction', params: [sig, { encoding: 'json', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }] }) })
      .then((x) => x.json()).catch(() => null);
    if (r?.result) return r.result;
    await new Promise((ok) => setTimeout(ok, 1500));
  }
  return null;
}

// Public endpoints drop a socket every minute or two: reconnect and resubscribe each time.
function connect() {
  const ws = new WebSocket(WS);
  ws.onopen = () => [PROGRAMS.PUMP, PROGRAMS.PUMPSWAP, PROGRAMS.LAUNCHLAB].forEach((p, i) =>
    ws.send(JSON.stringify({ jsonrpc: '2.0', id: i + 1, method: 'logsSubscribe', params: [{ mentions: [p] }, { commitment: 'confirmed' }] })));
  ws.onmessage = async (m) => {
    const j = JSON.parse(m.data);
    if (j.method !== 'logsNotification' || j.params.result.value.err) return;
    const { signature, logs } = j.params.result.value;
    const got = have();
    const wanted = parseLogs(logs).map((e) => `${e.venue}/${e.type}`).filter((k) => WANT.includes(k) && !got.has(k));
    if (!wanted.length) return;
    const tx = await getTx(signature);
    if (!tx) return;
    for (const e of parseTransaction(tx)) {
      const k = `${e.venue}/${e.type}`;
      if (!WANT.includes(k) || have().has(k)) continue;
      fs.writeFileSync(path.join(OUT, k.replace('/', '__') + '.json'), JSON.stringify(tx, null, 1));
      console.log('saved', k, signature);
    }
    if (WANT.every((k) => have().has(k))) { console.log('all rare event types saved'); process.exit(0); }
  };
  ws.onclose = () => setTimeout(connect, 1000);
  ws.onerror = () => {};
}
connect();
setTimeout(() => { console.log('time up; missing:', WANT.filter((k) => !have().has(k)).join(', ')); process.exit(0); }, MINUTES * 60_000);
