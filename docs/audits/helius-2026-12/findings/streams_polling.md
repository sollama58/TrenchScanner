# Polling and websocket Helius spend, and the `api` process (audit 2026-12-15)

Scope: curve tape round (curves, graduated pools, LaunchLab, Mayhem screen), the worker socket's
streams (tape-logs, curves, holders, launches, slots), the api's sockets and every api feature,
scan/marketRefresh and other periodic getMultipleAccounts (gMA), unlabelled reads, governor.

Repo read at `1156b00` (merge of #1498; tree equal to `a712d25`). Nothing in either repo was
changed. Prices: $5 per million credits, so 10k credits/day = $1.52/month (30.4 days).

## Sources

All scripts are in `/tmp/claude-0/s/807032852421/scratchpad/audit/streams/`.

- `usage_tables.py` (modes `ws`, `api`, `apitotal`, `market`, `unlabelled`) reads the day-grain
  meter `raw/helius_20261215T172525Z.json`. Outputs are saved as `out_*.txt`. "mean6" is the mean
  of 12-08..12-14 without 12-12, which is a partial day (deploys; every row is about 60% of its
  neighbours).
- `ws_daily.py` gives messages, credits and bytes per message per stream per day
  (`out_ws_daily.txt`).
- `hourly.py` reads the hour grain `raw/helius_hour_20261215T175324Z.json` (03:00-17:53 UTC).
- `hour_curvetape.py` reads `raw/helius_hour_20261215T181226Z.json`, the coordinator's read after
  #1498's labels went live at about 17:5x. It covers 18:00-18:12:27, which is 12.45 minutes.
  `hour_curvetape_1905.txt` (section 5) is my own full-hour read.
- `alerted_pools.py` sizes the graduated pools of alerted coins from `exports/alerts_21d.jsonl.gz`.
  It prints aggregates only.
- `probe/zstd_probe.mjs` and `probe/ws_probe.mjs` use the public mainnet RPC and websocket, with no
  key: 25 recent alerted mints, 75 s.
- Worker heartbeat: `raw/worker_20261215T172535Z.json` (scan at 17:24:47). Api health:
  `raw/health_api_20261215T174115Z.json`.
- Helius billing docs (helius.dev/docs/billing/credits, fetched 12-15) say: "2 credits per 0.1 MB
  of streamed data (uncompressed)" and "Billing for data streaming products is based on
  uncompressed message size".

---

## 1. Call-site table

Credits/day: **12-14 / mean6**. When a label only appeared today, the pace is the 18:00-18:12 hour
read scaled to a day (marked _pace_: 12.45 minutes of data, ×115.7). For websockets, "calls" in the
meter are messages and credits are bytes.

### Worker: curve tape round (`apps/worker/src/jobs/curveTape.ts`, every 5 s)

Until #1498 deployed (about 17:5x today), all of these were the unlabelled `worker-scanner` gMA:
52,638 / 53,789. Unlabelled gPA was 1,130 / 1,707.

| file:line                                                                       | method    | meter label (from #1498)  | credits/day                                                          | consumers                                                                                                                                                               | cache / dedupe                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------------------------------------- | --------- | ------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| curveTape.ts:1214 → helius.ts:2215 `getCurveStatesBatch` (base64, slice 0..269) | gMA       | `curve-tape/curves`       | _pace_ 18,050 (156 calls in 12.45 min, 142 requests)                 | tape → curvePathOf features (curveRet10s etc.), curvePriceOf (entry watch), curveLabelPrices (labels), price path recorder, curveCandles (1-s chart bars)               | A streamed curve is read once as its seed, then every 10 min as a check (VERIFY_EVERY_MS), or every 60 s while the stream looks broken. An unstreamed curve is polled only if rank < 100 (`pollMaxMints`). Completed or null curves are dropped and never read again (`done` set, NULL_READ_GRACE_MS 3 min). |
| curveTape.ts:1402 → helius.ts:2339 `getPoolVaultsBatch` (slice 0..253)          | gMA       | `curve-tape/pools`        | _pace_ ~14,100 (≈122 of 271 requests; _inferred_ split, section 2.1) | the pool's vault addresses and its virtual quote reserve                                                                                                                | Each pool is read once a minute (POOL_ACCOUNT_READ_MS 60 s, :408), on its own phase. A pool not found yet is read every round, up to 60 rounds (POOL_MISS_LIMIT, :329).                                                                                                                                      |
| curveTape.ts:1434 → helius.ts:2458 `getTokenAmountsBatch` (slice 0..72)         | gMA       | `curve-tape/pools`        | _pace_ ~25,500 (≈220 calls; _inferred_ split)                        | poolTape → chart "pool" bars (curveCandles), **and price path segments `"pool"` (curveTape.ts:836, :853-866) that the exit lab stitches (fdsaExitLabJob.ts:135, :160)** | Every polled pool, every round, 50 pools per call                                                                                                                                                                                                                                                            |
| curveTape.ts:1182 `launchLabRound`                                              | gMA + gPA | `curve-tape/launchLab`    | _pace_ 2,430 gMA + 1,160 gPA                                         | LaunchLab chart bars only                                                                                                                                               | Pool found once per coin                                                                                                                                                                                                                                                                                     |
| curveTape.ts:1178 `screen(unseen)` → mayhemMode.ts:264                          | gMA       | `curve-tape/mayhemScreen` | _pace_ ~700                                                          | Mayhem screen (relay first)                                                                                                                                             | relay `taken 87 / checked 5` per heartbeat                                                                                                                                                                                                                                                                   |
| (left over)                                                                     | gMA       | `worker-scanner`          | _pace_ ~580 (5 calls in 12.45 min)                                   | candidates: curveCandles.ts:250 → quotePrice → `getMintDecimals` (helius.ts:3268)                                                                                       | Decimals are cached only after a read succeeds (quotePrice.ts:46-63)                                                                                                                                                                                                                                         |

The curve-tape pace sums to ~62k/day. That is above the 52.6k of 12-14, because the pool count
crossed 50 in about half the rounds of that window (section 2.1).

### Worker: socket `stream/holders-curves-burns` (apps/worker/src/index.ts:395-445; core heliusAccountStream.ts)

| subscription                                                              | file:line                                  | credits/day                                                    | msgs 12-14 | bytes/msg | what / why                                                                                                                                    |
| ------------------------------------------------------------------------- | ------------------------------------------ | -------------------------------------------------------------- | ---------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| logsSubscribe `mentions` (confirmed): `tape-curve:` and `tape-pool:` keys | tapeLogsFeed.ts (follow ← liveTape.ts:344) | 47,654 / 62,262                                                | 1,528,893  | 1,558     | Trade tape of up to 10 contenders and held alerts (LIVE_TAPE_LOGS_MAX_COINS). Failed transactions are delivered and billed. IDLE_MS is 5 min. |
| accountSubscribe base64 (confirmed): `curve:` keys                        | curveTape.ts:826 (`watch` each cycle)      | 15,213 / 14,833                                                | 1,323,019  | 575       | Every followed curve: 763 at 17:24, all streamed, polled 0                                                                                    |
| transactionSubscribe jsonParsed, `accounts`                               | holderTransfers.ts:321                     | 10,651 / 5,393                                                 | 211,092    | 2,523     | Contender holders: live holder list and signature cover. There is no unwatch; the 15-min TTL lets keys go (UNWATCHED_TTL_MS).                 |
| logsSubscribe on the Pump.fun mint authority                              | discovery/heliusLaunchFeed.ts              | 8,923 / 8,595                                                  | 50,167     | 8,893     | New launches, plus Mayhem flags via CreateEvent (#1487)                                                                                       |
| slotSubscribe                                                             | heliusAccountStream.ts:686                 | 1,148 / 1,162                                                  | 399,297    | 144       | Slot times (stamping); the liveness heartbeat for checkIdle (IDLE_TIMEOUT_MS 60 s)                                                            |
| control / burns / accounts                                                |                                            | 79 / 96; 2 / 7; 0                                              |            |           |                                                                                                                                               |
| accountSubscribe `curve-pool:` (pools)                                    | curveTape.ts:629-633                       | 0 since 12-13 (46,658 / 50,283 / 43,597 / 41,712 on 12-08..11) | 0          | was 576   | Off since #1488 (CURVE_TAPE_POOL_STREAM false)                                                                                                |

### Worker: other periodic gMA

| label                                            | credits/day                  | what (file:line)                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------------------------ | ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scan/marketRefresh`                             | 9,070 / 10,074               | `MintSupplies` reads (mintSupply.ts:99), reached through DexScreener quote-priced pairs (dexscreener.ts:845) and the GeckoTerminal fallback `onCurrentSupplies` (geckoterminal.ts:229). These are the only Helius paths in refreshCandidates.ts:90-170. TTL is 60 s (mintSupply.ts:70), the same as the scan cycle, and the worker does not gather re-reads (`refreshEveryMs` 0: index.ts:614 passes none). Hourly rate 224-546 calls/h. |
| `fast-match`                                     | 4,394 / 4,814                | Same MintSupplies, through DexScreener (_inferred_: fastMatchJob makes no direct Helius call)                                                                                                                                                                                                                                                                                                                                            |
| `launch-screen`                                  | 2,769 / 906 (0 before 12-12) | index.ts:598-612 `withOwnApiFeature("launch-screen")`                                                                                                                                                                                                                                                                                                                                                                                    |
| `trade-canary` (gMA, getAccountInfo, and others) | ~3.6k all methods            | Out of my scope                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `scan/viewedRefresh`                             | 773 / 967                    | MintSupplies (_inferred_)                                                                                                                                                                                                                                                                                                                                                                                                                |
| `candidate-watch`                                | 591 / 237                    | MintSupplies (_inferred_)                                                                                                                                                                                                                                                                                                                                                                                                                |
| `live-price`                                     | 556 / 218                    |                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `scan/pumpLaunch` getAssetBatch                  | 0 / 17 (10 credits a call)   | scanJob.ts:2168 `resolveQuoteSymbols`, :2171 `void backfillQuoteSymbols`. Mislabelled to whichever stage is next.                                                                                                                                                                                                                                                                                                                        |

### Api process (`trenchscanner-api`). Total 45,682 on 12-14; mean6 35,188.

| file:line                                                                                         | method                                                                  | label                                                                                                                                                                                                                                                  | credits/day                            | consumers                                                      | cache / dedupe                                                                                                                           |
| ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| liveTrades.ts:640-660 `HeliusAccountStream(...).metered("stream/live-trades")`; follow() :379-381 | logsSubscribe (`trades-curve:` and `trades-pool:` keys) + slotSubscribe | `stream/live-trades`                                                                                                                                                                                                                                   | **27,058 / 17,627** (daily 8.8k-30.6k) | live trades list, flagged-trade marks, stream volume on charts | Followed while a visible page polls (web liveTrades.ts:185). IDLE_MS 30 s, MAX_FOLLOWED 50, SOCKET_IDLE_MS 2 min. 1.26M msgs at 1,072 B. |
| liveTrades.ts:575 round → :499 `readPools` → readDue                                              | gMA                                                                     | `live-trades`                                                                                                                                                                                                                                          | 2,098 / 1,180                          | quote and virtual quote of followed coins                      | Curve read once; pool account every 30 s (POOL_READ_MS :63), each coin on its own phase                                                  |
| liveTrades.ts:377 `void this.readPools(now)` in follow()                                          | gMA                                                                     | **route**: `/ext/v1/site/api /tokens/:mintAddress/trades/live`                                                                                                                                                                                         | 1,174 / 780                            | same as above                                                  | **Mislabel**: runs in the route's context                                                                                                |
| liveCurve.ts:1286 `withOwnApiFeature("live-curves", tick)`                                        | gMA                                                                     | `live-curves`                                                                                                                                                                                                                                          | 1,606 / 2,100                          | chart live tail, card "Now"                                    | Chart reads every 5 s (READ_EVERY_MS :72), cards every 15 s (:78), checks every 60 s (:102), each curve on its own phase                 |
| liveCurve.ts:389, :431 → `seed()` :609-617 → seedRound :620                                       | gMA + gPA                                                               | **routes**: `/live/market` 767 / 1,151 (+gPA 110 / 218); `/ext/v1/site/api /live/market` 1,028 / 568 (+gPA 270 / 117); `.../tokens/:mintAddress/chart` 309 / 204; `/pro/trades/pro-trades` 1,555 / 1,981 (proTrades.ts:578 quotes + :582 mintSupplies) | ~3.6k / 4.0k gMA + 0.4k gPA            | first answer for a newly followed curve                        | **Mislabel**: seeds, discovery and gPA are filed to the route                                                                            |
| liveCurve.ts:1343 `.metered("stream/live-curve")`                                                 | accountSubscribe + slotSubscribe                                        | `stream/live-curve`                                                                                                                                                                                                                                    | 1,397 / 1,421                          | chart live tail (needs slots: CARRY_SILENCE_MS, slotTime)      | 298,633 msgs at 234 B                                                                                                                    |
| proTrades.ts:248-253 LazyTradeStream `.metered("stream/pro-trades")`                              | transactionSubscribe + slotSubscribe                                    | `stream/pro-trades`                                                                                                                                                                                                                                    | 468 / 621                              | Pro trade confirmations                                        | 160,314 msgs at 146 B: almost all slot notifications                                                                                     |
| walletIdentity.ts:322 flush `withOwnApiFeature("wallet-names")`                                   | Wallet API batch-identity (100 a call)                                  | `wallet-names`                                                                                                                                                                                                                                         | 5,300 / 3,650 (53 calls on 12-14)      | wallet names on trades                                         | TTL 30 days; batchWaitMs 60 s, flushes early at 20 (askNowAt)                                                                            |
| chartFlaggedTrades.ts:88 `setInterval(() => void this.pass())`                                    | gMA (through `priced()`: MintSupplies, quotePrice)                      | `api` (unlabelled)                                                                                                                                                                                                                                     | 377 / 229 (all unlabelled api gMA)     | flagged-trade marks saved                                      | **Unlabelled**                                                                                                                           |
| `/mcp`                                                                                            | gMA                                                                     | route                                                                                                                                                                                                                                                  | 326 / 332                              |                                                                |                                                                                                                                          |
| `/pro/trades`                                                                                     | getTransaction 314 / 182, gMA 268 / 356, gSFA 50 / 70, gPA 60 / 12      | route                                                                                                                                                                                                                                                  |                                        |                                                                |                                                                                                                                          |
| `/subscription/balance`                                                                           | getBalance 231 / 437, getTokenAccountsByOwner 231 / 437                 | route                                                                                                                                                                                                                                                  |                                        |                                                                |                                                                                                                                          |
| `/portfolio/held`                                                                                 | gTABO V2 150 / 202, gMA 75 / 101, getBalance 75 / 101                   | route                                                                                                                                                                                                                                                  |                                        |                                                                |                                                                                                                                          |
| other routes (`/matches`, `/pro/trade/*`, buddy, search)                                          | various                                                                 | route                                                                                                                                                                                                                                                  | < 100 each on 12-14                    |                                                                |                                                                                                                                          |

The api's MintSupplies runs with `refreshEveryMs` 30 s (SUPPLY_REFRESH_EVERY_MS, api server.ts:173,
:802). Its reads are filed under whichever route or feature asks first.

---

## 2. Free savings (same data, ranked by credits)

### 2.1 Pools: one read per round. Saves ~12k credits/day (≈$1.8/month); 8.3 calls/min.

**Sizing the pool poll (#1488)**, as the coordinator asked:

- **Which pools.** Three kinds are followed:
  - A followed young curve that completes gets its pool via `graduate()` (curveTape.ts:583-594),
    kept until max(the curve's horizon, graduation + 15 min). For a near-band coin the horizon is
    launch + 120 min (CURVE_TAPE_NEAR_BAND_MINUTES; :760). For a young coin it is launch + 30 min.
  - Asked coins whose curve is done: calls (`recentlyAlertedCoins`, scanJob.ts:4277), Live Feed
    filter matches, and chart opens (`recentlyAskedCoins`, candleStore.ts:287, reason
    call/match/chart). Each is followed for at least 120 min from the ask
    (CURVE_TAPE_ALERTED_ALWAYS_MINUTES), then while it traded within 5 min, up to 360 min
    (curveTape.ts:722-773).
  - A pool not found yet is read every round for up to 60 rounds, then remembered in `noPool`.
    This covers a coin just completed (migration pending) and a non-Pump coin asked about, whose
    derived PumpSwap address (`pumpSwapPoolOf`, :610) never exists.
- **How many.** 46 at 17:24, with `poolsStreamed` 0 (heartbeat). In the 18:00 read, 71 of the 271
  pool requests carried two chunks, so more than 50 pools (2 vaults × 50 = 100 keys) were followed
  in about half the rounds.
  - Alerted coins are about one of them. `alerted_pools.py` finds 492 distinct mints first alerted
    on 12-14, 14-23 of them graduated (peak ≥ $60-100k, _proxy_), and 0.5-1.0 pools alive on
    average.
  - The other ~45-55 are near-band and young graduations, match and chart asks, and pending
    lookups. The split is _unknown_ (open question 1).
- **How often.** Every 5 s round (index.ts:615-650, pollSeconds 5):
  - One `getTokenAmountsBatch` of 2 vaults × N pools: ceil(2N/100) calls.
  - One `getPoolVaultsBatch` whenever **any** pool's minute is up or any pool is pending.
  - Each pool's account minute runs on its own phase, from whenever it was first read. With 46
    phases spread over 12 round slots, almost every round has an account read. The 12-12 test
    (`curveTape.test.ts`, "polls the vaults each round and the pool account once a minute") checks
    one pool, so it never saw this.
- **Measured** (`hour_curvetape.py`, 18:00-18:12:27): 342 calls and 271 requests, 27.5 calls/min,
  ≈ **39.6k credits/day**. There were ~149 rounds, so ~149 balance requests, leaving ≈122
  account-read requests (9.8/min, ≈14.1k/day) and ≈220 balance calls (17.7/min, ≈25.5k/day).
  _Inferred split_: it assumes one balance request per round.
- **The 12-12 expectation was wrong.** env.ts:480-484 says "about one credit a round", which would
  be 12/min (17.3k/day). The measured rate is 2.3 calls a round. #1488 swapped a 42-52k/day stream
  for ~40k/day of polling (35-40k at 46-60 pools), so the **net saving was ~6-12k/day, not ~45k**.
- **Dead or finished.** An AMM pool never finishes. A pool whose coin stopped trading is still read
  every round until its fixed horizon:
  - ≥15 min after graduation;
  - launch + 120 min for a near-band coin, _with no idle check_;
  - ≥120 min after an ask.

  The data this repeats is identical each read, but you cannot know that without the read (see
  tradeoffs T1 and T2).

- **Overlap with other reads of the same pool.** These are all small next to the 40k:
  - The api's live-curves reads or streams a charted graduated coin's vaults while the chart is
    open (api total live-curves 1.6k/day).
  - The api's live-trades reads the same pool account every 30 s and logs-subscribes the pool
    (`trades-pool:`) for viewed coins.
  - The worker's tape-logs logs-subscribes `tape-pool:` for ≤10 contenders and held alerts.
  - ownOverhangJob.ts:344-351 reads own positions' pools.

  No other worker loop polls these pools.

**Change** (curveTape.ts `poolRound`, :1366-1450):

- Read every polled pool's account at one shared minute tick (a module-level `poolAccountsReadAt`)
  instead of per-pool phases.
- Put the due and pending pool-account keys in the **same** getMultipleAccounts as the vault
  balances, with slice {0, 253}. `decodeTokenAmount` and `decodePoolVaults` check only a minimum
  length (pumpSwapPool.ts:78, :98), so a longer slice decodes the same.
- A second call is made only in a round where a pool's vaults were just learned, for that pool's
  first balances, as today.

**Same data.** Every pool's balances are still read every 5 s. Every pool's virtual quote is still
≤60 s old (the shared tick reads each pool at most 60 s after the previous tick, which is the same
bound as today). Pending pools are still asked every round. The balances and the account then come
from one slot instead of two, which is if anything more consistent.

**Credits.** Account reads fall from ~9.8 calls/min to ≤1 extra chunk a minute (once a minute the
N account keys are added: ceil(3N/100) − ceil(2N/100) ≤ 1) plus ~0.5 first-read calls/min for new
pools (_inferred_ from 46 pools living 30-120 min). Net ≈ −8.3 calls/min ≈ **−12.0k/day
(≈$1.8/month)**. Balance calls are unchanged.

**Risk.** Low to medium. A failed combined call loses both reads for that round (next round
retries). The `readCalls` heartbeat accounting changes.

**Test.** A fake reader with N = 46 and N = 60 pools spread over 12 phases. Assert:

- ≤13 (N = 46) or ≤25 (N = 60) gMA calls per 60 s of rounds;
- every pool's `accountReadAt` is never older than 65 s;
- `recordPool` ticks equal those of the current code on the same scripted balances.

### 2.2 Fold the curve tape's seed and quick-check reads into that call. ~14k credits/day (≈$2.2/month) more.

**Change.**

- curveTape.ts:1183-1215: append the round's `toRead` curve keys (seeds, quick checks, polls) to
  2.1's call while they fit in the last chunk's spare keys, using slice {0, 269}. That is the
  current `getCurveStatesBatch` slice (max of CURVE_READ_BYTES 115 and LAUNCHLAB_READ_BYTES 269),
  so the curve decode is unchanged.
- Keys that do not fit go in their own call as today. This rule means **no round ever costs more
  calls than today**.
- The 10-min check sweep (763 curves, 8 chunks) stays separate.

**Same data.** The same curves are read in the same round, at the same slice. The reads go out a few
hundred ms earlier, because they no longer wait for the pool calls.

**Credits.**

- `curve-tape/curves` is 12.6 calls/min (_pace_). Seeds are 69/min (heartbeat) ≈ 6 a round, so
  about one call a round.
- They fit whenever 2N + 6 ≤ 100 (N ≤ 47) or 100 < 2N ≤ 194 (51 ≤ N ≤ 97).
- That removes ~10/min outside the sweep and bursts ≈ **−14k/day (≈$2.2/month)**, on top of 2.1.

**Costs.** The meter can no longer split `curve-tape/curves` from `curve-tape/pools` (#1498's split).
Keep per-kind key counts in the heartbeat instead.

**Risk.** Medium (more code in one place). A pool-side failure now also costs that round's seeds;
they are retried next round, 5 s later.

**Test.** Rounds with 6 seeds and N in {40, 47, 60, 97}. Assert:

- calls per round ≤ today's;
- each seed's decoded `CurveState` is equal to today's;
- seeds are never deferred.

### 2.3 Labels that change no read

Zero credits, but they make the next audit and the governor see the truth.

| where                                                                                  | today                                                                                                | change                                                                                                                                                      |
| -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| apps/api/src/liveTrades.ts:377 `void this.readPools(now)` (in `follow`, route context) | 1,174 / 780 a day under `/ext/... /tokens/:mintAddress/trades/live`                                  | `void withOwnApiFeature("live-trades", () => this.readPools(now))`                                                                                          |
| apps/api/src/liveCurve.ts:609-617 `seed()` (called from answer :389 and quotes :431)   | ~3.6k gMA + 0.4k gPA a day under `/live/market`, ext `/live/market`, chart, `/pro/trades/pro-trades` | wrap `this.seedRound(asked)` in `withOwnApiFeature("live-curves", …)`                                                                                       |
| apps/api/src/chartFlaggedTrades.ts:88                                                  | part of `api` 377 / 229                                                                              | `setInterval(() => void withOwnApiFeature("chart-flagged-trades", () => this.pass()), …)`                                                                   |
| apps/worker/src/jobs/curveCandles.ts:250                                               | residual `worker-scanner` ≤ ~580                                                                     | `void withOwnApiFeature("curve-candles", () => flushCurveCandles())`                                                                                        |
| apps/worker/src/jobs/scanJob.ts:2168, :2171                                            | getAssetBatch under `scan/pumpLaunch` or a later stage                                               | `withApiFeature("quoteSymbols", …)` around both. The `void` one completes later and otherwise lands in whichever stage `lap()` releases next.               |
| packages/core/src/mintSupply.ts:99 `reader.getMintSupplies`                            | filed under the first asker (marketRefresh, fast-match, routes)                                      | optional: `withApiFeature("mint-supply", …)` (nesting keeps the asker as the prefix). Do not use `withOwnApiFeature` here: it would drop the stage tallies. |

**Governor (why this matters).** heliusGovernor.ts sheds by the first label segment. Today the
route-labelled live-curves and live-trades reads (~5k/day) count as "keep" and would not be shed at
level 1, although they are the same display reads as `live-curves` and `live-trades`.

### 2.4 Smaller free items in the api

- **liveTrades.ts:511-520 `readPools`.** Each coin's 30 s pool read runs on its own phase, so with k
  coins followed the api makes up to min(k, 30) calls per 30 s. Read every due-or-not coin's pool at
  one shared 30 s tick (≤50 coins = 1 call). Each coin's virtual quote stays ≤30 s old.
  - Credits: `live-trades` + route gMA was 3.3k on 12-14 and 1.96k mean6. The aligned ceiling is
    2,880/day while any coin is followed all day, and the socket is open only part of the day
    (0 credits 07-14 UTC on 12-15, `hourly.py`).
  - Saving ≈ 0.5-1.5k/day on heavy days (_inferred_: follow-time share unknown).
  - Test: k = 10 coins followed at random times; assert ≤ 2 calls per 30 s and each coin's
    `poolReadAt` ≤ 31 s old.
- **liveCurve.ts:1047-1075 checks (60 s) and card reads (15 s).** Same per-curve phases. Aligning
  them to shared ticks batches them. A part of `live-curves` 1.6-2.1k/day; ≤ ~0.5-1k/day
  (_inferred_).

**Not free (moved to tradeoffs).** The curve `accountSubscribe` dataSlice (T6) is the same data on
paper, but the worker's whole curve stream (15k/day plus every model input it carries) depends on
Helius accepting the parameter.

---

## 3. Tradeoffs

$/month = credits/day × 30.4 × $5/1M.

| #   | change                                                                                                                                                                                                                            | credits/day saved                                                                                                                                                                      | $/month   | cost (freshness, coverage, what users see)                                                                                                                                                                                                                                                                          | view                                                                                                                                    |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| T1  | Pools: balances every 10 s instead of 5 s (CURVE_TAPE_POLL_SECONDS covers curves too; would need its own key)                                                                                                                     | ~12.7k (half of 25.5k balance calls)                                                                                                                                                   | ~$1.9     | Graduated charts get 10-s steps instead of 5-s. **Exit lab "pool" path segments** (fdsaExitLabJob.ts:160) lose resolution after graduation for called coins (user ask 12-09 "track it till it dies"). env.ts:480-481 says "no input or label" reads pools; that has been out of date since the 12-09 path segments. | Owner. Do 2.1 first: it is free and of similar size.                                                                                    |
| T2  | Pools idle 5 min (no balance change) read every 30 s, active ones every 5 s                                                                                                                                                       | Up to 12 calls/min while N > 50: measured ~5.7 calls/min ≈ **8.2k** at 18:00, 0 while N ≤ 50                                                                                           | ~$1.25    | A revived dead pool shows up to 30 s late on its chart and in its exit-lab path                                                                                                                                                                                                                                     | Worth it if T3's counts show many idle pools                                                                                            |
| T3  | Shorter fixed pool horizons: near-band graduations to graduation + 15 min unless asked or trading (today launch + 120 min with no idle check, curveTape.ts:760 and :593); asked pools idle-checked after 30-60 min instead of 120 | Unknown until counters exist. Each 50 pools removed = 12 calls/min = 17.3k/day at the chunk boundary                                                                                   | —         | 1-s bars stop sooner for dead graduated coins. Charts opened later fall back to candles.                                                                                                                                                                                                                            | Measure first (open question 1)                                                                                                         |
| T4  | MintSupplies in the worker: gather stale re-reads (`refreshEveryMs` 30 s as in the api), or TTL 60 s → 5 min                                                                                                                      | Up to ~half of marketRefresh + fast-match + viewedRefresh + candidate-watch (9.1 + 4.4 + 0.8 + 0.6 = 14.9k on 12-14; 16.3k mean6) ≈ 5-8k (_inferred_: first reads vs re-reads unknown) | ~$0.8-1.2 | A burn's effect on market cap shows later. Model input `marketCapUsd` for GeckoTerminal- or quote-priced coins rescales later, so this touches **model inputs**.                                                                                                                                                    | Measure the re-read share first: counters in `MintSupplies` (first reads, re-reads, keys per call)                                      |
| T5  | Governor sheds api sockets at level 1                                                                                                                                                                                             | live-trades socket 17.6k (27k on 12-14) + live-curve socket 1.4k, only while level 1 holds                                                                                             | prorated  | Viewers lose the live trades list, flagged-trade marks and stream volume; charts fall back to candles; card "Now" goes stale                                                                                                                                                                                        | Make them sheddable. Today **no websocket is sheddable** and the governor is inert (HELIUS_CYCLE_CEILING_CREDITS unset).                |
| T5b | Governor: treat `curve-tape/pools` and `curve-tape/launchLab` as display at level 1 (a stage set; today they are "keep" by first segment)                                                                                         | ~20-40k while level 1 (less after 2.1/2.2)                                                                                                                                             | prorated  | Graduated and LaunchLab charts lose 1-s bars during level 1; exit-lab pool paths have a gap                                                                                                                                                                                                                         | Reasonable                                                                                                                              |
| T6  | Curve `accountSubscribe` with `dataSlice` {0, 115} ({0, 269} for LaunchLab)                                                                                                                                                       | ~3.2k (15.2k × 21%: 572 → 452 B per message, `ws_probe.mjs`, 5 messages each over 25 curves)                                                                                           | ~$0.49    | None if Helius honours it. The public node accepted it and `decodeCurve` reads bytes 0..115 only (core curation/curveTape.ts:49). If Helius refuses it, every curve falls back to polling (≫ the saving).                                                                                                           | Test on a non-production key; ship with fallback to unsliced on refusal. `watch()` needs a per-key option (heliusAccountStream.ts:705). |
| T7  | `base64+zstd` for curve accountSubscribe                                                                                                                                                                                          | 0 to ~2.5k (zstd 473 B vs 572 B in the probe)                                                                                                                                          | 0-$0.38   | None. Helius docs bill uncompressed size, so the likely answer is 0.                                                                                                                                                                                                                                                | Low priority; T6 dominates. Test as in open question 3.                                                                                 |
| T8  | Holder stream: unwatch a coin when it leaves contenders (today keys linger to the 15-min TTL)                                                                                                                                     | Unknown share of 10.7k (12-14) / 5.4k mean6                                                                                                                                            | —         | The live holder list for a coin just out of contention goes stale sooner                                                                                                                                                                                                                                            | Measure: count tx messages per key after it leaves contenders                                                                           |
| T9  | Tape-logs IDLE_MS 5 min → 2 min                                                                                                                                                                                                   | Unknown share of 47.7k / 62.3k                                                                                                                                                         | —         | The live tape of a coin that drops out and comes back has a gap                                                                                                                                                                                                                                                     | Owner (live tape within 3 min is on record)                                                                                             |
| T10 | wallet-names: flush at 100 wallets or 60 s (askNowAt 20 flushes early)                                                                                                                                                            | Up to most of 5.3k if batches are small (_unknown fill_)                                                                                                                               | ≤ $0.8    | Names appear up to 60 s later                                                                                                                                                                                                                                                                                       | Measure wallets per call first                                                                                                          |
| T11 | Relay the worker's tape-logs trades to the api (Postgres NOTIFY) for coins both follow                                                                                                                                            | Overlap unmeasured; ≤ the api socket's 17.6k mean6                                                                                                                                     | —         | New infrastructure; handover when either side stops following                                                                                                                                                                                                                                                       | Measure the overlap first (open question 4)                                                                                             |
| T12 | Replace slotSubscribe on api `pro-trades` and `live-trades` sockets with a cheaper keepalive                                                                                                                                      | pro-trades ≈ 0.47-0.74k (almost all slots); live-trades ≤ ~1k                                                                                                                          | ≤ $0.27   | The slot feed is the checkIdle heartbeat and keeps Helius from closing an idle socket at 10 min (heliusAccountStream.ts:684-686). Removing it needs another liveness signal.                                                                                                                                        | Small; only with T5 work                                                                                                                |
| T13 | Re-enable the pool stream (CURVE_TAPE_POOL_STREAM)                                                                                                                                                                                | −2k to −20k (a loss)                                                                                                                                                                   | —         |                                                                                                                                                                                                                                                                                                                     | No. After 2.1 + 2.2, polling pools costs ~12-25k/day vs the stream's 42-52k.                                                            |

---

## 4. Answers to the questions

**Q1. Curve tape vs curves websocket.**

- **Coverage.** The tape follows young Pump curves (≤30 min), near-band coins (≤120 min) and asked
  coins (≤360 min), up to 1,000 (curveTape.ts:746-776). Every followed curve is subscribed on the
  worker socket.
- **No overlap.** A streamed curve is RPC-read only as its seed (owner kept seed reads) and as the
  10-min check, or the 60 s quick check while a stream looks broken (curveTape.ts:1183-1210).
  Heartbeat 17:24: following 763, streamed 763, polled 0, seeded 69, checked 0. So no curve is both
  polled and streamed.
- **Curves that can't change.** Completed and null curves are never re-read. Dead streamed curves
  cost no stream bytes and one check read per 10 min per 100 curves (~1.1k/day).
- **Overlap credits.** Seeds plus checks ≈ 18.1k/day, which is the `curve-tape/curves` pace.
- **Why the pool stream went to 0 while gMA didn't rise.** #1487 (12-12 16:03) moved the launch
  screen's ~25 gMA/min (≈36k/day, per its commit) out of the unlabelled line, into `launch-screen`
  at 2.7k/day. #1488 (16:26, the same day) added ~35-40k/day of pool polling into the same
  unlabelled line. The two cancelled out.
- **Brief correction.** The pre-12-12 unlabelled ~54k was launch screen + curve tape, not the
  curve tape alone.

**Q2. Socket bytes.** Covered by the table in section 1.

- **Duplicates.**
  - The api live-curve stream and the worker curve stream both subscribe a charted young curve.
    The duplicate is ≤ the api stream's 1.4k/day, slots included.
  - The api live-trades and worker tape-logs both logs-subscribe a coin that is viewed and also a
    contender or held alert. Not measured.
  - A pool key on a curve-stage coin costs nothing until the pool trades.
- **Failed transactions.** logsSubscribe delivers and bills failed transactions (about 23% of
  messages in the 12-04 measurement, tapeLogsFeed.ts comment). logsSubscribe has no filter for
  them; transactionSubscribe was rejected 12-04 (6.4 KB vs 3.0 KB per swap).
- **zstd.** See T7. Helius bills uncompressed bytes.

**Q3. api live-trades.**

- **What drives spikes.** Viewers on busy coins. Messages rose to 1.26-1.39M a day at a steady
  ~1.1 KB each.
  - 12-15 hourly: 795 credits at 03h, 0 at 07-14h, 2,033 at 17h with 4 coins followed
    (93,708 msgs).
  - Health at 17:41: 196,157 logs messages and 258 MB since 12-14 23:55.
- **Billed twice?** Only for coins that are both viewed and in the worker's ≤10 tape-logs coins.
  The overlap is not measured: viewers mostly watch big or graduated runners, while the worker
  follows contenders (_inferred_ small).
- **Can one feed the other?** Only through new infrastructure (T11).

**Q4. marketRefresh.** 9.1k (12-14) / 10.1k (mean6) are MintSupplies re-reads at TTL 60 s = one scan
cycle (section 1). Together with fast-match, viewedRefresh and candidate-watch, ~15-16k/day goes to
supplies that change only on burns. Lengthening the TTL is a tradeoff (T4).

**Q5. Unlabelled reads.** See 2.3. After #1498, the residual unlabelled worker gMA is ~5 calls per
12 min (≈580/day).

**Q6. Governor view.**

- Keep the streams that carry decision inputs: curves, tape-logs, holders, launches, slots.
  Shedding launches would cost more than it saves: the launch screen's gMA would return to
  ~36k/day.
- Make the api `live-trades` and `live-curve` sockets sheddable at level 1 (T5). On a 27k day they
  are the biggest display-only item on the meter.
- Add `curve-tape/pools` and `curve-tape/launchLab` to level-1 display shedding (T5b).
- Fix the route mislabels (2.3) so that what the governor sheds is complete.

---

## 5. Full-hour check of the 12-minute pace

My one production read: `/stats/ops/api-usage/helius?grain=hour&from=17:00Z`, taken at
19:05:31. Saved in `streams/helius_hour_1905.json`; table in `streams/hour_curvetape_1905.txt`.

**The full 18:00 hour** (the first hour wholly under #1498's labels):

| label                                      |    calls | requests | credits | per day at this pace |
| ------------------------------------------ | -------: | -------: | ------: | -------------------: |
| `curve-tape/pools` gMA                     |    1,914 |    1,341 |   1,914 |            **45.9k** |
| `curve-tape/curves` gMA                    |      727 |      680 |     727 |            **17.4k** |
| `curve-tape/launchLab` gMA + gPA           | 140 + 16 | 140 + 16 |     300 |                 7.2k |
| `curve-tape/mayhemScreen` gMA              |       22 |       22 |      22 |                 0.5k |
| `worker-scanner` (residual unlabelled) gMA |       77 |       77 |      77 |                 1.8k |
| `launch-screen` gMA                        |      232 |      232 |     232 |                 5.6k |
| **curve tape total**                       |          |          |   3,040 |              **73k** |

**Pools in this hour.** There are 720 five-second rounds in an hour, so about 720 of the requests
are balance requests and about 621 are account reads. _Inferred_: this assumes one balance request
per round and no rounds skipped by the `busy` guard.

- The account reads come to **10.4 calls/min, ≈14.9k/day**. This is the part 2.1 removes.
- The balance reads come to 1,293 calls, 21.6/min, ≈31.0k/day. 573 of them are second chunks: more
  than 50 pools were followed in about 80% of the rounds.

**Updated figures:**

- **2.1** saves 10.4 → ~1.5 calls/min, **≈ −12.8k/day (≈$1.95/month)**.
- **2.2** is unchanged at ≈ −14k/day. Curves ran at 12.1 calls/min, and 2N + 6 seeds fit in 2
  chunks for N up to 97.
- **T1** (balances every 10 s) ≈ 15.5k/day.
- **T2** (idle pools read every 30 s, which keeps 2N ≤ 100) ≈ 13.8k/day (≈$2.1/month) in an hour
  like this one.

**The pool count swings.** The 19:00-19:05 slice has 105 pool calls in 105 requests, so there were
no second chunks and N ≤ 50 again (19.1 calls/min). The curve tape costs about 52k/day at N ≤ 50
and about 73k/day at N ≈ 50-100. That swing is the strongest reason to want open question 1's
counters.

**The residual unlabelled 1.8k/day.** This is higher than the 12-minute pace. It is the target of
the curveCandles and scanJob labels in 2.3.

---

## 6. Open questions and what would settle them

1. **Pool population.** How many pools there are, which kind (young graduation, near-band
   graduation, call, match, chart, pending, no-pool), and how many are idle. Settle with heartbeat
   counters in `poolRound`: `poolsByReason`, `poolsPending`, `poolsIdle5m`, `poolAccountCalls`,
   `poolBalanceCalls`. Or with SQL on `CandleBackfill` grouped by reason over the last 6 h, joined
   to coins whose curve is complete. This sizes T2 and T3.
2. **Pool call split.** The account vs balance split above is inferred from calls vs requests. The
   counters in question 1 settle it.
3. **Helius `dataSlice` and `zstd` on accountSubscribe.**
   - Do they accept them?
   - Is billing on the sliced or decompressed bytes?

   Settle without touching production: a free-plan Helius key (standard websockets are on every
   plan), one hour on 25 busy curves, one socket per config. Compare the dashboard's credits with
   the bytes counted.

4. **Overlap of api live-trades with worker tape-logs.** Settle by having the worker heartbeat list
   its tape-logs mints and the api's /health report the intersection with its followed set and
   that set's message share.
5. **MintSupplies.** First reads vs re-reads and keys per call, per asker. Settle with counters in
   `MintSupplies`. This sizes T4.
6. **wallet-names batch fill.** Wallets per call. Settle with a counter at walletIdentity.ts's
   flush. This sizes T10.
7. **Holders transactionSubscribe uses `maxSupportedTransactionVersion: 0`**
   (heliusAccountStream.ts ~705). getTransaction elsewhere moved to 1, so a v1 transaction may not
   reach the holder stream. This is a correctness question, not a cost one; it is for the owner or
   the holders' maintainer.
