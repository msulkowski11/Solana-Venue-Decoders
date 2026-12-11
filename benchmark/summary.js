#!/usr/bin/env node
'use strict';
// Recomputes a run's headline figures from its raw data, so every published number can be checked.
// Usage: node benchmark/summary.js benchmark/data/2026-12-09.json
const fs = require('fs');

const file = process.argv[2];
if (!file) { console.error('usage: node benchmark/summary.js <run.json>'); process.exit(1); }
const d = JSON.parse(fs.readFileSync(file, 'utf8'));
const q = (a, p) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };

// ---- New coins: who reported each coin born during the run, and who reported it first.
const L = d.launches;
const sources = [...new Set(L.flatMap((c) => Object.keys(c.by)))];
const launches = Object.fromEntries(sources.map((s) => {
  const caught = L.filter((c) => c.by[s] != null);
  const first = caught.filter((c) => c.by[s] === Math.min(...Object.values(c.by)));
  const afterBlock = caught.filter((c) => c.block != null).map((c) => c.by[s] - c.block);
  return [s, { caught: caught.length, caughtPct: Math.round((caught.length / L.length) * 100), first: first.length,
    afterBlockP50s: afterBlock.length ? +(q(afterBlock, 0.5) / 1000).toFixed(1) : null }];
}));

// ---- Price moves: for each change in Monolith's price, how long until each other source showed a
// price on the new side of the old one (within 3% of the new price). Same rule as the original moves.js.
const mono = d.price.Monolith;
const moves = mono.slice(1).map(([at, price], i) => ({ at, price, from: mono[i][1] }));
const lastAt = Math.max(...Object.values(d.price).flat().map(([t]) => t));
const priceLag = {};
for (const [s, h] of Object.entries(d.price)) {
  if (s === 'Monolith') continue;
  const lag = []; let missed = 0;
  for (const mv of moves.filter((x) => x.at < lastAt - 30_000)) {
    const up = mv.price > mv.from;
    const hit = h.find(([at, p]) => at >= mv.at - 1000 && (up ? p > mv.from : p < mv.from) && Math.abs(p / mv.price - 1) < 0.03);
    if (hit) lag.push(hit[0] - mv.at); else missed++;
  }
  priceLag[s] = { matched: lag.length, missed, behindMonolithP50s: lag.length ? +(q(lag, 0.5) / 1000).toFixed(1) : null };
}

// ---- Response time of each price lookup.
const speed = Object.fromEntries(Object.entries(d.speed).map(([s, pts]) => [s, { lookups: pts.length, p50ms: q(pts.map((x) => x[1]), 0.5), p90ms: q(pts.map((x) => x[1]), 0.9) }]));

console.log(JSON.stringify({ run: d.at, seconds: d.secs, coin: d.coin.symbol, newCoins: L.length, launches, monolithPriceMoves: moves.length, priceLag, speed }, null, 2));
