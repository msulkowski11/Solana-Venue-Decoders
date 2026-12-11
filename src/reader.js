'use strict';
// Little-endian reader for Borsh-encoded Anchor event data.
const { encode } = require('./base58');

class Reader {
  /** @param {Buffer} buf @param {number} offset */
  constructor(buf, offset) { this.b = buf; this.o = offset; }
  u8() { return this.b.readUInt8(this.o++); }
  bool() { return this.u8() !== 0; }
  u16() { const v = this.b.readUInt16LE(this.o); this.o += 2; return v; }
  u64() { const v = this.b.readBigUInt64LE(this.o); this.o += 8; return v; }
  i64() { const v = this.b.readBigInt64LE(this.o); this.o += 8; return v; }
  u128() { const lo = this.b.readBigUInt64LE(this.o), hi = this.b.readBigUInt64LE(this.o + 8); this.o += 16; return (hi << 64n) | lo; }
  i128() { const lo = this.b.readBigUInt64LE(this.o), hi = this.b.readBigInt64LE(this.o + 8); this.o += 16; return (hi << 64n) + lo; }
  key() {
    if (this.o + 32 > this.b.length) throw new RangeError('read past end');
    const v = encode(this.b.subarray(this.o, this.o + 32)); this.o += 32; return v;
  }
  str() {
    const n = this.b.readUInt32LE(this.o); this.o += 4;
    if (this.o + n > this.b.length) throw new RangeError('read past end');
    const s = this.b.toString('utf8', this.o, this.o + n); this.o += n; return s;
  }
  skip(n) { this.o += n; return this; }
  get left() { return this.b.length - this.o; }
}

module.exports = { Reader };
