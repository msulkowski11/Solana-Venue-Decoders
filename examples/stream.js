#!/usr/bin/env node
'use strict';
// Prints pump.fun, PumpSwap and LaunchLab launches and trades live, straight from the log stream.
// Usage: node examples/stream.js [wss://your-rpc]   (defaults to the public endpoint)
const { parseLogs, PROGRAMS } = require('..');

const WS = process.argv[2] || 'wss://api.mainnet-beta.solana.com';
const watch = [PROGRAMS.PUMP, PROGRAMS.PUMPSWAP, PROGRAMS.LAUNCHLAB];
const sol = (lamports) => (Number(lamports) / 1e9).toFixed(4);

function connect() {
  const ws = new WebSocket(WS);
  ws.onopen = () => watch.forEach((p, i) => ws.send(JSON.stringify({
    jsonrpc: '2.0', id: i + 1, method: 'logsSubscribe', params: [{ mentions: [p] }, { commitment: 'confirmed' }] })));
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.method !== 'logsNotification' || msg.params.result.value.err) return;
    for (const e of parseLogs(msg.params.result.value.logs)) {
      if (e.type === 'launch') console.log(`launch  ${e.venue.padEnd(9)} ${e.symbol} ${e.mint || e.pool}`);
      else if (e.venue === 'pump' && e.type === 'trade') console.log(`${e.side.padEnd(7)} pump      ${sol(e.solAmount)} SOL  ${e.mint}`);
      else if (e.type === 'graduation') console.log(`graduated ${e.venue} ${e.mint}`);
    }
  };
  ws.onclose = () => setTimeout(connect, 1000);   // public endpoints drop sockets every minute or two
  ws.onerror = () => {};
}
connect();
