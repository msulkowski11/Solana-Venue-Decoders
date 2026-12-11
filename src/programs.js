'use strict';
// Program addresses of the venues this package decodes. Each one was checked on-chain
// (an executable program account owned by the BPF upgradeable loader).

const PROGRAMS = Object.freeze({
  PUMP: '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P',          // pump.fun bonding curve
  PUMPSWAP: 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA',      // PumpSwap AMM (pump.fun graduations)
  LAUNCHLAB: 'LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj',     // Raydium LaunchLab (LetsBonk and others)
  RAYDIUM_CPMM: 'CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C',  // Raydium CPMM (LaunchLab graduations)
  METEORA_DBC: 'dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN',   // Meteora Dynamic Bonding Curve
  METEORA_DAMM_V2: 'cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG', // Meteora DAMM v2 (DBC graduations)
});

const MINTS = Object.freeze({
  WSOL: 'So11111111111111111111111111111111111111112',
  USDC: 'EPjFWdd5AufqSSqeM2qFLWYzaq8V5mzZmxe2Rvf9pYPU',
});

module.exports = { PROGRAMS, MINTS };
