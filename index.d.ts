// Types for solana-venue-decoders. All token amounts are raw integer units (bigint);
// timestamps are Unix seconds.

export type Venue = 'pump' | 'pumpswap' | 'launchlab' | 'raydium-cpmm' | 'meteora-dbc' | 'meteora-damm-v2';
export type Side = 'buy' | 'sell';

interface Base {
  program: string;
  venue: Venue;
  /** Set by parseTransaction; absent from parseLogs output. */
  signature?: string | null;
  slot?: number | null;
  /** Event time, or the block time when the event carries none (null from parseLogs for LaunchLab/CPMM). */
  timestamp: number | null;
}

export interface PumpTrade extends Base { venue: 'pump'; type: 'trade'; mint: string; user: string; side: Side;
  solAmount: bigint; tokenAmount: bigint; virtualSolReserves: bigint; virtualTokenReserves: bigint;
  realSolReserves: bigint; realTokenReserves: bigint; }
export interface PumpLaunch extends Base { venue: 'pump'; type: 'launch'; mint: string; bondingCurve: string;
  creator: string; user: string; name: string; symbol: string; uri: string; }
export interface PumpGraduation extends Base { venue: 'pump'; type: 'graduation'; mint: string; bondingCurve: string; user: string; }
export interface PumpMigration extends Base { venue: 'pump'; type: 'migration'; mint: string; pool: string; user: string; }

export interface PumpSwapTrade extends Base { venue: 'pumpswap'; type: 'trade'; pool: string; user: string; side: Side;
  /** quoteAmount is what the user paid or got; poolQuoteAmount is the pool's own figure (quote_amount_in / quote_amount_out), before the fees on top. */
  baseAmount: bigint; quoteAmount: bigint; poolQuoteAmount: bigint; lpFee: bigint; protocolFee: bigint;
  poolBaseReservesBefore: bigint; poolQuoteReservesBefore: bigint; virtualQuoteReserves: bigint; }
export interface PumpSwapPool extends Base { venue: 'pumpswap'; type: 'pool'; pool: string; baseMint: string; quoteMint: string;
  baseDecimals: number; quoteDecimals: number; creator: string; }

export interface LaunchLabTrade extends Base { venue: 'launchlab'; type: 'trade'; pool: string; side: Side;
  baseAmount: bigint; quoteAmount: bigint; totalBaseSell: bigint; virtualBase: bigint; virtualQuote: bigint;
  realBase: bigint; realQuote: bigint; poolStatus: number; }
export interface LaunchLabLaunch extends Base { venue: 'launchlab'; type: 'launch'; pool: string; creator: string; config: string;
  decimals: number; name: string; symbol: string; uri: string; }

export interface CpmmSwap extends Base { venue: 'raydium-cpmm'; type: 'swap'; pool: string; inputMint: string; outputMint: string;
  inputAmount: bigint; outputAmount: bigint;
  /** Vault balances as the event reports them; null on a rebuilt swap. */
  inputVaultBefore: bigint | null; outputVaultBefore: bigint | null;
  /** True when the log was cut short and the swap was rebuilt from its instruction and the vault balances. */
  rebuilt?: boolean; user?: string;
  /** Rebuilt swaps only: the vaults' token balances before the swap (these include fees not yet claimed, so they can differ slightly from the event's vault values). */
  inputVaultBalanceBefore?: bigint; outputVaultBalanceBefore?: bigint; }

export interface DbcTrade extends Base { venue: 'meteora-dbc'; type: 'trade'; pool: string; config: string; baseMint: string;
  quoteMint: string; user: string; side: Side; baseAmount: bigint; quoteAmount: bigint; sqrtPriceX64: bigint;
  quoteReserve: bigint | null; migrationThreshold: bigint | null; hasReferral: boolean; }
export interface DbcLaunch extends Base { venue: 'meteora-dbc'; type: 'launch'; pool: string; config: string; creator: string; baseMint: string; }
export interface DbcGraduation extends Base { venue: 'meteora-dbc'; type: 'graduation'; pool: string; config: string; }
export interface DbcMigration extends Base { venue: 'meteora-dbc'; type: 'migration'; dammPool: string; baseMint: string; quoteMint: string; }

export interface DammSwap extends Base { venue: 'meteora-damm-v2'; type: 'swap'; pool: string; mintA: string; mintB: string; user: string;
  direction: 'aToB' | 'bToA'; inputAmount: bigint; outputAmount: bigint; sqrtPriceX64: bigint; reserveA: bigint; reserveB: bigint;
  lpFee: bigint; protocolFee: bigint; compoundingFee: bigint; referralFee: bigint; hasReferral: boolean; collectFeeMode: number; }

export type LogEvent = PumpTrade | PumpLaunch | PumpGraduation | PumpMigration | PumpSwapTrade | PumpSwapPool
  | LaunchLabTrade | LaunchLabLaunch | CpmmSwap;
export type VenueEvent = LogEvent | DbcTrade | DbcLaunch | DbcGraduation | DbcMigration | DammSwap;

/** Decode the log events (pump.fun, PumpSwap, LaunchLab, CPMM) in one transaction's meta.logMessages. */
export function parseLogs(logs: string[]): LogEvent[];
/** Decode every supported event in a getTransaction result (encoding "json"). Failed transactions return []. */
export function parseTransaction(tx: unknown): VenueEvent[];

export const PROGRAMS: Readonly<{ PUMP: string; PUMPSWAP: string; LAUNCHLAB: string; RAYDIUM_CPMM: string; METEORA_DBC: string; METEORA_DAMM_V2: string }>;
export const MINTS: Readonly<{ WSOL: string; USDC: string }>;

export function sqrtPriceX64ToPrice(sqrtPriceX64: bigint, baseDecimals: number, quoteDecimals: number): number;
export function reservesToPrice(baseReserves: bigint, quoteReserves: bigint, baseDecimals: number, quoteDecimals: number): number;
export function fillPrice(baseAmount: bigint, quoteAmount: bigint, baseDecimals: number, quoteDecimals: number): number;
export const base58: { encode(bytes: Uint8Array): string; decode(s: string): Uint8Array };
