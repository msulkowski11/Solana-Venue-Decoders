#!/usr/bin/env node
'use strict';
// Rewrites test/expected.json from the current decoder output. Review the diff before committing:
// the snapshot is only worth something if every change in it was checked by hand.
const fs = require('fs');
const path = require('path');
const { parseTransaction } = require('../src');

const DIR = path.join(__dirname, '..', 'test', 'fixtures');
const out = {};
for (const f of fs.readdirSync(DIR).filter((x) => x.endsWith('.json')).sort()) {
  const tx = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'));
  out[f] = JSON.parse(JSON.stringify(parseTransaction(tx), (_, v) => (typeof v === 'bigint' ? v.toString() : v)));
}
fs.writeFileSync(path.join(__dirname, '..', 'test', 'expected.json'), JSON.stringify(out, null, 1) + '\n');
console.log(`wrote ${Object.keys(out).length} snapshots`);
