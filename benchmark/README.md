# Benchmark: how quickly and completely Solana launch data is reported

A repeatable test of how fast public data services report new Solana coins and price moves, compared with Monolith. The raw data of every published run is in `data/`; `summary.js` recomputes every headline figure from it.

## Runs

| Run | New coins | Monolith caught | First to report | DexScreener behind on price (p50) | Price lookup p50: Monolith / DexScreener |
| --- | --- | --- | --- | --- | --- |
| [2026-12-09](data/2026-12-09.json) | 141 in 6 min | 136 (96%) | 117 | 14.7 s | 2 ms / 29 ms |

Other sources in the same run: Jupiter caught 132 (94%), GeckoTerminal 67 (48%), PumpPortal's free feed 26 (18%).

```
node benchmark/summary.js benchmark/data/2026-12-09.json
```

## Method

One script, `run.js`, watches every source at the same time, from the same machine, for 6 minutes.

**New coins.** Every source reports new pump.fun coins as it learns of them: Monolith's stream, PumpPortal's free websocket, Jupiter's recent-tokens list (polled every 3 s) and GeckoTerminal's new-pools list (every 6 s, its free-tier pace). A coin counts only if the first source saw it at least 15 s into the run, so the backlog in the first polls doesn't count. "First to report" means first among the sources; ties go to every source that tied.

**Price moves.** The test picks Monolith's busiest liquid Solana coin that every source can price. Monolith streams its trades; Jupiter and DexScreener are polled every 2 s and GeckoTerminal every 6 s. For each change in Monolith's price, a source counts as caught up at its first update on the new side of the old price and within 3% of the new one. Moves in the last 30 s are left out.

**Lookup speed.** The round-trip time of every price request made above.

## Limits, stated plainly

- **Monolith ran on the same machine as the test.** Its lookup times include no network time; the other services' do. Over the internet, add your own round trip to Monolith's figure.
- **One 6-minute run on one day.** Launch rates and service load change through the day. Runs will be repeated monthly and added to the table.
- **Polling pace limits the polled services.** Jupiter and DexScreener can't look faster than their 2 s polls, and GeckoTerminal than 6 s. These are the paces their free tiers allow, which is what most small apps use; paid tiers and websockets would do better.
- **Only pump.fun launches** are counted for new coins.
- **Monolith built this test.** The scripts and raw data are here so anyone can rerun or challenge it.

## Run it yourself

Needs Node 22+ and a Monolith key (free at [ketos-theta.vercel.app/monolith.html](https://ketos-theta.vercel.app/monolith.html)):

```
MONOLITH_KEY=mk_... node benchmark/run.js 360
node benchmark/summary.js benchmark/data/<today>.json
```

`MONOLITH_URL` points it at another Monolith, such as a self-hosted one.
