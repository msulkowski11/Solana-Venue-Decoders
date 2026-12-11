'use strict';
// Price helpers. All amounts in events are raw integer units (bigint); these turn them into
// human prices, quote per base, given each mint's decimals.

const scale = (dec) => 10 ** dec;

/** Price from a Q64.64 sqrt price (Meteora DBC and DAMM v2): token B (quote) per token A (base). */
function sqrtPriceX64ToPrice(sqrtPriceX64, baseDecimals, quoteDecimals) {
  const s = Number(sqrtPriceX64) / 2 ** 64;
  return s * s * scale(baseDecimals - quoteDecimals);
}

/** Price from two reserves (constant-product pools and bonding curves): quote per base. */
function reservesToPrice(baseReserves, quoteReserves, baseDecimals, quoteDecimals) {
  const b = Number(baseReserves) / scale(baseDecimals);
  return b > 0 ? (Number(quoteReserves) / scale(quoteDecimals)) / b : 0;
}

/** Fill price of one trade: quote paid or received per base token. */
function fillPrice(baseAmount, quoteAmount, baseDecimals, quoteDecimals) {
  return reservesToPrice(baseAmount, quoteAmount, baseDecimals, quoteDecimals);
}

module.exports = { sqrtPriceX64ToPrice, reservesToPrice, fillPrice };
