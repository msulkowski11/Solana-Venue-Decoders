# solana-venue-decoders

[![tests](https://github.com/msulkowski11/Solana-Venue-Decoders/actions/workflows/test.yml/badge.svg)](https://github.com/msulkowski11/Solana-Venue-Decoders/actions/workflows/test.yml) [![MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Decode launches, trades and graduations on the Solana venues where new coins launch, straight from raw transactions. No dependencies, no web3.js, Node 18+.

| Venue | Program | Events |
| --- | --- | --- |
| pump.fun | `6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P` | launch, trade, graduation, migration |
| PumpSwap | `pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA` | trade, pool |
| Raydium LaunchLab | `LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj` | launch, trade |
| Raydium CPMM | `CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C` | swap |
| Meteora DBC | `dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN` | launch, trade, graduation, migration |
| Meteora DAMM v2 | `cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG` | swap |

Extracted from the decoders behind [Monolith](https://ketos-theta.vercel.app/monolith.html), where they run in production.

## Use

```js
const { parseLogs, parseTransaction } = require('solana-venue-decoders');

// From getTransaction (encoding "json"): everything. Use this when completeness matters.
const tx = await rpc('getTransaction', [signature, { encoding: 'json', maxSupportedTransactionVersion: 1 }]);
for (const e of parseTransaction(tx)) console.log(e.venue, e.type, e);

// From a logsSubscribe notification: fast, no extra request, but log-only. It can't see Meteora
// (self-CPI events), and it misses events in logs an RPC node cut short (see "Cut-off logs").
const events = parseLogs(notification.params.result.value.logs);
```

A pump.fun trade looks like this:

```js
{
  program: '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P',
  venue: 'pump', type: 'trade', side: 'sell',
  mint: '3UfRoFbkxC9ozc3dfVumpbyZtZr8H5RJ7CEYgSeiULgG',
  user: '7bsYAjB3GxRSgv4Xrty2bjwZjbm6ABYSkHXVJdrnuZGZ',
  solAmount: 19470198n, tokenAmount: 684180503228n,
  virtualSolReserves: 30256636295n, virtualTokenReserves: 1063898832007751n,
  realSolReserves: 256636295n, realTokenReserves: 783998832007751n,
  timestamp: 1797015407, signature: 'bBaatu3j…', slot: 480310837
}
```

All token amounts are raw integer units as `bigint`; divide by `10 ** decimals` for display. Every field is listed in [`index.d.ts`](index.d.ts).

`examples/stream.js` prints launches and trades live from the public endpoint (Node 22+, for the built-in WebSocket):

```
node examples/stream.js
```

### Prices

```js
const { sqrtPriceX64ToPrice, reservesToPrice, fillPrice } = require('solana-venue-decoders');

sqrtPriceX64ToPrice(e.sqrtPriceX64, 6, 9);                       // Meteora: SOL per token
reservesToPrice(e.virtualTokenReserves, e.virtualSolReserves, 6, 9); // pump.fun curve: SOL per token
fillPrice(e.baseAmount, e.quoteAmount, 6, 9);                    // what this trade paid
```

## Safety

- **Spoofed logs are ignored.** Any program can print a `Program data:` line that looks like a pump.fun event. An event is only decoded when the program that owns its layout is the one executing at that point in the log, tracked through every `invoke` and `success`/`failed` line.
- **Meteora events are read only from inner instructions** of successful transactions. A self-CPI event has to be signed by the program's own event authority, so a forged one fails the transaction.
- **Failed transactions produce no events.**
- **Truncated or unknown layouts are skipped**, never thrown.

## Cut-off logs

Many RPC nodes stop recording a transaction's log at 10 KB and write `Log truncated`; events after that point are missing from the log. In our tests about 1 transaction in 200 on these venues was affected, and about 1 in 50 on Raydium CPMM, where arbitrage bots chain many swaps. `parseTransaction` recovers them:

- **pump.fun, PumpSwap and LaunchLab** also emit every event as a self-CPI instruction. `parseTransaction` reads those, skipping any the log already carried, so nothing is counted twice. Some newer instructions (PumpSwap `BuyV2`) are recovered this way even when the log is complete.
- **Raydium CPMM** has no self-CPI copy. A swap missing its event is rebuilt from its instruction and the pool vaults' balance changes, marked `rebuilt: true` (with the vaults' token balances before it as `inputVaultBalanceBefore` / `outputVaultBalanceBefore`), only when that is exact: one swap on that pool in the transaction, both vaults moving the right way. Checked equal to the real event on 767 of 767 mainnet swaps. A pool swapped several times in one cut-off transaction can't be rebuilt (only the net change is visible) and is left out.
- **Meteora** events are never in the log, so cut-off logs don't affect them.

## Field notes

- **PumpSwap `quoteAmount`** is what the user actually paid or received, including LP, protocol and creator fees (a trading bot's own fee on top is not included). `poolQuoteAmount` is the pool's own figure before those fees. Normal buys put fees on top of `quote_amount_in`; exact-quote-in buys take them out of it, so the decoder reports the larger of the two fields. `poolBaseReservesBefore`/`poolQuoteReservesBefore` are the vault balances before the trade, exactly.
- **PumpSwap `virtualQuoteReserves`**: some pools price against vault SOL plus this amount, so vault balances alone can read up to 30% low. It is 0 on pools without it.
- **pump.fun `solAmount`** is the curve's side of the trade; fees are paid out separately.
- **Meteora DAMM v2 fees** are charged in one token (`collectFeeMode` 1 = token B) and listed on the event (`lpFee`, `protocolFee`, `compoundingFee`, `referralFee`). `inputAmount` is the full input and `outputAmount` what the trader receives; the referral fee leaves the pool, so the vault moves by `inputAmount − referralFee` when the fee token is sold in, and by `outputAmount + referralFee` when it is bought out.
- **LaunchLab and CPMM events carry no time**: `parseTransaction` fills in the block time, `parseLogs` leaves `timestamp: null`.
- **Events come in log order, then Meteora events in instruction order.** Sort by your own key if you need one order across venues.

## Tests

Every test runs against real mainnet transactions saved in `test/fixtures`, one per event type:

```
npm test
```

Besides a reviewed snapshot of every decoded event, the tests cover every pump.fun trade instruction version, cut-off logs, double counting, and check that decoded amounts equal real token-balance changes in the same transaction, that pump.fun trades keep the curve's product constant, that PumpSwap reserves equal the vault balances before the trade, and that spoofed, truncated and failed inputs produce nothing.

`scripts/soak.js` is the live check: it decodes a sample of recent transactions for every venue and checks each one (every trade instruction produced its event, every amount equals a real balance change, PumpSwap payments equal what the pool and fee accounts received). The last run before release, 11 December 2026: 3,000 transactions, 0 failures.

```
RPC_URL=https://your-rpc node scripts/soak.js 500
```

To refresh the fixtures from mainnet (pass your own RPC for speed):

```
RPC_URL=https://your-rpc npm run fixtures
npm run snapshot   # then review the diff in test/expected.json
```

## Don't want to run the indexer yourself?

[Monolith](https://ketos-theta.vercel.app/monolith.html) runs these decoders against several Solana nodes at once, merges the results, keeps the history and serves it as an API and a live stream, with holder counts and safety checks on top. There's a free key.

## Licence

MIT
