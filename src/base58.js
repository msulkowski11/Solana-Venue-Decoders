'use strict';
// Base58 (Bitcoin alphabet), enough for 32-byte Solana addresses and instruction data.

const ALPHA = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const MAP = Object.fromEntries([...ALPHA].map((c, i) => [c, BigInt(i)]));

/** @param {Uint8Array} buf @returns {string} */
function encode(buf) {
  let n = BigInt('0x' + (Buffer.from(buf).toString('hex') || '0'));
  let out = '';
  while (n > 0n) { out = ALPHA[Number(n % 58n)] + out; n /= 58n; }
  for (const b of buf) { if (b !== 0) break; out = '1' + out; }
  return out;
}

/** @param {string} str @returns {Buffer} */
function decode(str) {
  let n = 0n;
  for (const c of str) {
    const v = MAP[c];
    if (v === undefined) throw new Error('invalid base58 character');
    n = n * 58n + v;
  }
  let hex = n.toString(16);
  if (hex.length % 2) hex = '0' + hex;
  const body = n === 0n ? Buffer.alloc(0) : Buffer.from(hex, 'hex');
  let zeros = 0;
  for (const c of str) { if (c !== '1') break; zeros++; }
  return Buffer.concat([Buffer.alloc(zeros), body]);
}

module.exports = { encode, decode };
