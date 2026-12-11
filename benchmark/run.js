// One 6-minute run that keeps the moment-by-moment data behind the Ketos comparison charts:
//  - launches: when each source first reported each new pump.fun coin (+ block time from Monolith)
//  - prices:   one busy coin's price over time as each source showed it
//  - speed:    the response time of every price lookup, per source
// Same sources and free-tier-safe polling paces as launches.js and moves.js.
//
// Usage: MONOLITH_KEY=mk_... node benchmark/run.js [secs] [out.json]
// MONOLITH_URL defaults to the hosted gateway; the published runs used a Monolith on the same
// machine (http://127.0.0.1:8899), which leaves network time out of Monolith's response times.
// Needs Node 22+ (built-in WebSocket).
const SECS = Number(process.argv[2] || 360), OUT = process.argv[3] || `benchmark/data/${new Date().toISOString().slice(0, 10)}.json`;
const BASE = (process.env.MONOLITH_URL || 'https://gw.mantascan.app').replace(/\/$/, '');
const KEY = process.env.MONOLITH_KEY || '';
const WS_BASE = BASE.replace(/^http/, 'ws');
const withKey = (u) => (KEY ? `${u}${u.includes('?') ? '&' : '?'}api-key=${KEY}` : u);
const mono = (path) => withKey(BASE + path);
const t0 = Date.now();
const j = async (u, o) => { const t = performance.now(); const r = await fetch(u, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(8000), ...o }); const b = await r.json(); return { b, ms: performance.now() - t, ok: r.ok }; };

(async () => {
  // ---- launches
  const seen = {}; // mint -> { source: ms }
  const mark = (src, mint) => { if (!mint || !/pump$/.test(mint)) return; (seen[mint] ||= {}); if (!seen[mint][src]) seen[mint][src] = Date.now(); };
  const monoWs = new WebSocket(withKey(`${WS_BASE}/stream`));
  const pp = new WebSocket('wss://pumpportal.fun/api/data');
  pp.onopen = () => pp.send(JSON.stringify({ method: 'subscribeNewToken' }));
  pp.onmessage = (m) => { try { const x = JSON.parse(m.data); if (x.txType === 'create') mark('PumpPortal', x.mint); } catch {} };

  // ---- the coin for the price chart: Monolith's busiest liquid Solana coin right now
  const rows = (await j(mono('/market/memecoins?chain=solana&sort=volume&limit=100'))).b;
  // A coin every source can price, so each one has a line on the chart.
  const cands = rows.filter((r) => r.lastTradeAt && Date.now() - r.lastTradeAt < 30_000 && r.liquidityUsd > 20_000 && r.priceUsd > 0).slice(0, 10);
  const jp = (await j(`https://lite-api.jup.ag/price/v3?ids=${cands.map((c) => c.address).join(',')}`)).b;
  const ds = (await j(`https://api.dexscreener.com/tokens/v1/solana/${cands.map((c) => c.address).join(',')}`)).b;
  const coin = cands.find((c) => jp[c.address]?.usdPrice > 0 && (Array.isArray(ds) ? ds : []).some((p) => p.baseToken?.address === c.address)) || cands[0];
  const solUsd = (await j(mono(`/market/live/solana/${coin.address}?trades=1&limit=1`))).b.solUsd;
  const price = { Monolith: [], Jupiter: [], DexScreener: [], GeckoTerminal: [] };
  const speed = { Monolith: [], Jupiter: [], DexScreener: [], GeckoTerminal: [] };
  const note = (s, p) => { if (p > 0) { const a = price[s]; if (!a.length || a[a.length - 1][1] !== p) a.push([Date.now() - t0, p]); } };

  // Trades for the price chart on a second connection: a trade subscription filters out launches.
  const monoT = new WebSocket(withKey(`${WS_BASE}/stream`));
  monoT.onopen = () => monoT.send(JSON.stringify({ subscribe: ['trades'], mints: [coin.address], chains: ['solana'] }));
  monoT.onmessage = (m) => { const e = JSON.parse(m.data); if (e.type === 'trade' && e.mint === coin.address && e.priceNative && solUsd) note('Monolith', e.priceNative * solUsd); };
  monoWs.onmessage = (m) => {
    const e = JSON.parse(m.data);
    if (e.type === 'launch' && e.chain === 'solana') mark('Monolith', e.mint);
  };

  const every = (ms, fn) => { const go = async () => { try { await fn(); } catch {} }; go(); return setInterval(go, ms); };
  const timers = [
    // launch sources (as launches.js)
    every(6000, async () => { const r = await j('https://api.geckoterminal.com/api/v2/networks/solana/new_pools?page=1'); for (const p of r.b.data || []) mark('GeckoTerminal', p.relationships?.base_token?.data?.id?.replace('solana_', '')); }),
    every(3000, async () => { const r = await j('https://lite-api.jup.ag/tokens/v2/recent'); for (const t of Array.isArray(r.b) ? r.b : []) mark('Jupiter', t.id); }),
    // price + speed (as moves.js); each poll's response time is recorded
    every(2000, async () => { const r = await j(mono(`/market/live/solana/${coin.address}?trades=1&limit=1`)); speed.Monolith.push([Date.now() - t0, Math.round(r.ms)]); }),
    every(2000, async () => { const r = await j(`https://lite-api.jup.ag/price/v3?ids=${coin.address}`); speed.Jupiter.push([Date.now() - t0, Math.round(r.ms)]); note('Jupiter', r.b[coin.address]?.usdPrice); }),
    every(2000, async () => {
      const r = await j(`https://api.dexscreener.com/tokens/v1/solana/${coin.address}`); speed.DexScreener.push([Date.now() - t0, Math.round(r.ms)]);
      let best = null; for (const p of Array.isArray(r.b) ? r.b : []) if (!best || (p.liquidity?.usd || 0) > (best.liquidity?.usd || 0)) best = p;
      note('DexScreener', Number(best?.priceUsd));
    }),
    every(6000, async () => { const r = await j(`https://api.geckoterminal.com/api/v2/networks/solana/tokens/${coin.address}`); speed.GeckoTerminal.push([Date.now() - t0, Math.round(r.ms)]); note('GeckoTerminal', Number(r.b.data?.attributes?.price_usd)); }),
  ];

  setTimeout(async () => {
    timers.forEach(clearInterval); monoWs.close(); monoT.close(); pp.close();
    let block = {}; try { for (const r of (await j(mono('/market/launches?limit=400'))).b) block[r.address] = r.createdAt; } catch {}
    // Only coins born during the run (skip the first polls' backlog), as launches.js does.
    const born = Object.entries(seen).filter(([, s]) => Math.min(...Object.values(s)) > t0 + 15000)
      .map(([mint, s]) => ({ mint, first: Math.min(...Object.values(s)) - t0, block: block[mint] ? block[mint] - t0 : null, by: Object.fromEntries(Object.entries(s).map(([k, v]) => [k, v - t0])) }))
      .sort((a, b) => a.first - b.first);
    const res = { at: new Date(t0).toISOString(), secs: SECS, coin: { symbol: coin.symbol, name: coin.name, mint: coin.address }, launches: born, price, speed };
    require('fs').writeFileSync(OUT, JSON.stringify(res));
    const caught = Object.fromEntries(['Monolith', 'PumpPortal', 'GeckoTerminal', 'Jupiter'].map((s) => [s, born.filter((c) => c.by[s] != null).length]));
    console.log(JSON.stringify({ coins: born.length, caught, pricePoints: Object.fromEntries(Object.entries(price).map(([k, v]) => [k, v.length])), speedPoints: Object.fromEntries(Object.entries(speed).map(([k, v]) => [k, v.length])) }));
    process.exit(0);
  }, SECS * 1000);
})();
