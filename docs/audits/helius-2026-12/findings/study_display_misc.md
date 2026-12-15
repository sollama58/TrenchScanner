# Study: display, viewer and housekeeping reads — extent menus (2026-12-15)

Scope:

- the api's live-trades socket, and the live-curve socket with its live-curves reads;
- Pro trades, `/live/market`, the extension routes and the small api routes;
- the worker's MintSupplies TTL;
- the worker sockets: holders, launches and curves;
- curve-tape pool horizons beyond the approved 30 s idle read;
- chart chain fill, trade-canary, onChainHolders and launch-screen;
- the governor.

Code was read in `/home/user/ts-audit-ro` (origin/main 2d0d3d1). Nothing in any repo was changed, and no
production read was made: every number comes from the saved files or from my scripts.

Units and conventions:

- $ a month = credits a day × 30.4 × $5/M, so 10k a day = $1.52 a month.
- "mean6" = 12-08..12-14 without 12-12.

Scripts are in `/tmp/claude-0/s/807032852421/scratchpad/audit/scripts/study_display_misc/`:

| Script            | What it does                                                   | Output                           |
| ----------------- | -------------------------------------------------------------- | -------------------------------- |
| `extents.py`      | Meter arithmetic for every menu                                | `extents_out.txt`                |
| `meter.py`        | Per-feature tables                                             |                                  |
| `supply_ratio.py` | Implied supply on outcome rows                                 | `supply_deltas.json`             |
| `quote_probe.mjs` | Public RPC, no key: quote coin and supply of 600 decided mints | `quote_probe_out.txt`            |
| `perturb_mcap.py` | Replica run for the MintSupplies cut                           | `perturb_mcap_eval.md` / `.json` |
| `pool_calls.py`   | Asked and graduated pools from the exports                     | `pool_calls_out.txt`             |

I also used `streams/helius_hour_1905.json`, the streams agent's full-hour read (17:00-19:05 UTC), read only.

## 0. Headline

- **About 99% of the api live-trades follows start in the browser extension's bubble map, not on the website.**
  Every follow's first pool read is filed under the route that started it (`liveTrades.ts:377`).
  - Mean6: `api /ext/v1/site/api /tokens/:mintAddress/trades/live` 780 a day, against 7 a day for the
    website's `/tokens/:mintAddress/trades/live`.
  - 17:00-19:05 on 12-15: 110 against 0.
  - The extension embeds the website's map (`TokenMapView.tsx:120` `useLiveShares`), and the map follows the
    coin's trades through `/ext/v1/site` (`extensionSite.ts:24`).
  - So the largest display-only line (19.6k a day mean6, 30.3k on 12-14) is mostly bought for extension
    users' bubble-map shares.
- **The MintSupplies TTL is measurably harmless to the models.**
  - In a replica run, a stale supply moves the cap inputs on 0.5-1.5% of rows, and up to 10% in a stress run.
    No metric moves outside noise: ΔAUC −0.0006 to +0.0004 with every interval containing 0; top 5% ±0.3 points.
  - It saves about 10-14.5k a day at a 5-15 min TTL plus gathered re-reads.
- **Pools: once the free shared tick (F3) and the approved idle read (T2) ship, shorter horizons are worth
  ~0-3k a day.**
  - About 17.3k a day remains whenever one pool is active (one chunk every 5 s).
  - The real lever is the active pools' read interval: 10 s saves 8.6k a day, 15 s saves 11.5k.
- **The chart chain fill's 5k a day is spent by about 01:40 UTC.**
  - On 12-15 the hour grain has no chain-fill row between 03:00 and 17:53. The heartbeat shows
    `creditsToday` 5,000 at 17:24.
  - So charts asked after ~02:00 UTC never get filled. Pacing the budget is free in credits; 0 saves 5.3k.

## 1. Call-site table

Credits a day are given as **12-14 / mean6**. Model inputs are named where one exists; "display" means that no
model input, label, screen rule or training row reads the data (evidence in each section).

| file:line                                                                                       | method                                                      | meter label                                                                                                                |                                                            credits a day | consumers                                                                                                                                                                                                                                                                                           | cache / TTL / dedupe                                                                                                                                                                     |
| ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | -----------------------------------------------------------------------: | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| api `liveTrades.ts:640-660` (socket), `follow` :357-382                                         | logsSubscribe (curve + pool keys) + slots                   | `stream/live-trades`                                                                                                       |                                                          27,058 / 17,627 | token view's Live trades tab (`LiveTrades.tsx:208`); live holder shares in the bubble map and Top holders (`TokenModal.tsx:838`, `TokenMapView.tsx:120`); chart stream volume (`routes/tokens.ts:383`, `routes/candles.ts:144`); flagged-trade marks (`server.ts:847`). Display.                    | followed while asked within IDLE_MS 30 s (:40); MAX_FOLLOWED 50 (:42); 4 coins an account (:47); socket closes 2 min after the last coin                                                 |
| `liveTrades.ts:499,511-555` round `readPools`                                                   | gMA                                                         | `live-trades`                                                                                                              |                                                            2,098 / 1,180 | quote coin and virtual quote reserve of followed coins                                                                                                                                                                                                                                              | curve read once; pool every 30 s on per-coin phases                                                                                                                                      |
| `liveTrades.ts:377` (in the route's context)                                                    | gMA                                                         | route (ext 1,174 / 780; web 0 / 7)                                                                                         |                                                              1,174 / 787 | the same, at the start of each follow                                                                                                                                                                                                                                                               | one per new follow (skipped while a read is in flight)                                                                                                                                   |
| api `liveCurve.ts:1343` socket; `:1286` round; `seed()`                                         | accountSubscribe + slots; gMA + gPA                         | `stream/live-curve`, `live-curves`, routes `/live/market` (web 877 / 1,369; ext 1,298 / 684), chart routes 309 / 216       |                              1,397 / 1,421; 1,606 / 2,100; ~2.5k / ~2.3k | chart live tail; feed cards' Now (`routes/live.ts:208-268`); curve readings written to `Token.live*` and raising call and match peaks (`routes/live.ts:257`, `withCurveQuotes` :283-310). Display (no curation code reads `Token.live*`).                                                           | chart reads every 5 s, cards every 15 s, checks every 60 s (`liveCurve.ts:70-103`); IDLE 30 s; at most 400 followed / 300 for cards                                                      |
| api `routes/proTrades.ts:577-582`                                                               | gMA (curve quotes + MintSupplies), getTransaction, sigs     | `/pro/trades/pro-trades`                                                                                                   |                                                            1,921 / 2,316 | Pro TRADES panel prices and caps                                                                                                                                                                                                                                                                    | api MintSupplies with a 30 s gather (`server.ts:173,801-803`)                                                                                                                            |
| api `proTrades.ts:248-253`                                                                      | transactionSubscribe + slots                                | `stream/pro-trades`                                                                                                        |                                                                468 / 621 | Pro trade confirmations                                                                                                                                                                                                                                                                             | almost all slot messages                                                                                                                                                                 |
| api small routes                                                                                | various                                                     | `/subscription/*`, `/portfolio/*`, `/mcp`, `/pro/trade/*`, `api` (unlabelled)                                              |                      462 / 876; 300 / 404; 326 / 332; 0 / 503; 377 / 229 | user-driven reads                                                                                                                                                                                                                                                                                   | `/subscription/balance` has a per-wallet TTL cache (`routes/subscription.ts:216-217`)                                                                                                    |
| worker `index.ts:618` `new MintSupplies(helius)` → `mintSupply.ts:99`                           | gMA                                                         | `scan/marketRefresh`, `fast-match`, `scan/viewedRefresh`, `candidate-watch`, `live-price`, `entry-fast-path/marketRefresh` | 15,458 / 16,367 (9,070 / 10,074 marketRefresh; 4,394 / 4,814 fast-match) | **model inputs** `mcapUsd` (`features.ts:2512`), `decisionMcapUsd` (`:2717-2719`), and the cap ratios `netFlow5mToMcap` and `jup5mVolumeToMcap`, for quote-priced pairs (`dexscreener.ts:845`) and GeckoTerminal readings (`geckoterminal.ts:229`); the band filter (`refreshCandidates.ts` inBand) | TTL 60 s (`mintSupply.ts:70`); **no gather** (`refreshEveryMs` 0 at :73; `index.ts:618` passes no options); single-flight                                                                |
| `holderTransfers.ts:321` watch → `heliusAccountStream.ts:766-775`                               | transactionSubscribe (accounts details, failed: false)      | `stream/.../holders`                                                                                                       |                                                           10,651 / 5,393 | bubble-map transfer links ("Display and a recorded stat only", `holderTransfers.ts:44-46`); live balances on cached top-holder lists (`:157-158`)                                                                                                                                                   | coins in `transferReadGroups` (open maps, or called within 3 days: `holderTransfers.ts:262-268`, `linkedWallets.ts:954`); keys linger up to 15 min (`heliusAccountStream.ts:45,656-662`) |
| `discovery/heliusLaunchFeed.ts`                                                                 | logsSubscribe (mint authority)                              | `stream/.../launches`                                                                                                      |                                                            8,923 / 8,595 | launches, Mayhem flags (#1487), TokenSage launch hint (F2)                                                                                                                                                                                                                                          | 8.9 KB a message                                                                                                                                                                         |
| `curveTape.ts:826` (+ :914, :949, :1146)                                                        | accountSubscribe                                            | `stream/.../curves`                                                                                                        |                                                          15,213 / 14,833 | curve features, rule-6 labels, price paths, charts                                                                                                                                                                                                                                                  | bills only on changes                                                                                                                                                                    |
| `curveTape.ts` `poolRound` (pools from `graduate` :583-594 and `followPool`, horizons :705-776) | gMA                                                         | `curve-tape/pools`                                                                                                         |                            45.9k pace (18:00 hour), 27.5k pace at N ≤ 50 | graduated coins' recorded 1-s chart bars (`curveTapeView` :993-997); exit-lab and exit-pricing "pool" path segments (`:836`, `fdsaExitLabJob.ts:135-170`, `alertExitPricing.ts:108`). Display plus exit lab.                                                                                        | balances every 5 s; account every 60 s; pending pools every round for up to 60 rounds                                                                                                    |
| `jobs/candleChainFill.ts`                                                                       | gTFA + gMA                                                  | `candle-chain-fill`                                                                                                        |                                       5,303 / 8,230 (5k cap since 12-12) | stored 1-s chart candles (display)                                                                                                                                                                                                                                                                  | per UTC day (`:100,162`); spent by about 01:40 UTC                                                                                                                                       |
| `jobs/tradeCanaryJob.ts`                                                                        | gMA, getAccountInfo, simulate, blockhash, fee, block height | `trade-canary`                                                                                                             |                                                            2,791 / 2,949 | admin Telegram alert after 2 failed runs                                                                                                                                                                                                                                                            | every 15 min (`env.ts:1811`); 98 runs a day                                                                                                                                              |
| `scanJob.ts:2301` `resolveOnChainHolders`                                                       | getTokenLargestAccounts + gMA                               | `scan/onChainHolders` (+ fast path)                                                                                        |                                                            6,862 / 6,822 | **safety screen**: the holder-concentration cuts (the two rules that reject most: 225 and 196 a 6 h, `screen.md`)                                                                                                                                                                                   | TTLs set by the 2026-10-20 owner decision                                                                                                                                                |
| `index.ts:599-612` LaunchScreen                                                                 | gMA                                                         | `launch-screen`                                                                                                            |                                         2,769 / 906 (pace 5.6k at 18:00) | **Mayhem screen** before a launch crosses the floor                                                                                                                                                                                                                                                 | relay first                                                                                                                                                                              |

## 2. Cut A: the api live-trades socket (19.6k a day mean6, 30.3k on 12-14)

### 2.1 What it buys

- **Who can use it.** Only signed-in subscribers, and only for coins the scanner tracks:
  - `routes/tokens.ts:855` puts `authenticateSubscriber` on every token route;
  - `lookupGate.ts:199-224` gates the read;
  - the extension reaches it through its key as the key's owner (`extensionSite.ts:1-8`).
  - "Followed only for signed-in or paid users" is therefore **today's behaviour already**.
- **Every open token view follows the coin's trades** (user decision 2026-10-24, `HoldersView.tsx:478-486`).
  Users lose four things without it:
  1. the Live trades tab (`LiveTrades.tsx:208`);
  2. the bubble map's and Top holders' shares moving between holder reads (`TokenModal.tsx:838`, `TokenMapView.tsx:120`);
  3. the stream volume on the chart's own candles (`routes/tokens.ts:383`);
  4. the flagged-trade marks saved for charts (`server.ts:847`). Pump.fun's free API still fills the marks for
     stretches nobody watched (`server.ts:852`).
- **Model, label, screen: none.**
  - LiveTrades lives in `apps/api`, and only api routes and api jobs read it: `routes/tokens.ts:383,1556`,
    `routes/candles.ts:144`, `chartFlaggedTrades.ts`, `routes/health.ts:294`.
  - No worker or core code imports `apps/api` (grep finds comments only).
  - Decision inputs come from the worker's own live tape and tape-logs (`model_value.md` §2).
  - No training row, hourly or match, carries anything from it.
- **Viewer counts.** The code's stats report coins, not viewers.
  - At 17:41: `followed` 4, `streamed` 4 (`health_api_*.json`).
  - Since 23:55 the day before: 196,157 messages, 258 MB, an estimated 5,276 credits.
  - The per-account map (`asks`, `liveTrades.ts:188`) is not exposed.
- **When it spends.**
  - 12-15 by hour: 795 and 485 credits (03-04 UTC), then **0 from 07 to 14 UTC**.
  - Then 2,036 (17h), 2,194 (18h), and 1,384 in just 19:00-19:05.
  - 81% of the day's spend so far fell in 17:00-19:05. The spend comes in evening (UTC) bursts on busy coins.
- **Who drives it: the extension.**
  - New follows by origin: ext 780 against web 7 a day (mean6); 110 against 0 in 17:00-19:05.
  - The days with the most extension follows are the days the socket costs most: 12-09 (1,111 follows; 30.6k
    credits) and 12-14 (1,174; 27.1k).
  - At ~25-49 new follows an hour with 4 coins followed at once, a follow lasts ~5-10 min including its 30 s
    linger (_inferred_).

### 2.2 Menu

| Extent                                                                     |                                                        Saves a day (mean6; 12-14) |      $/mo | Freshness                                                                                                                                                                                    | What users see                                                                                                                                                     | Model / screen / speed | Ships as / rollback                                                                                                                                                                                                                                                                                                                                         | Rec.                                                                                                               |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------------: | --------: | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| A0 today                                                                   |                                                          0 (costs 19,594; 30,330) |    (2.98) | trades within ~1 s                                                                                                                                                                           |                                                                                                                                                                    | none                   |                                                                                                                                                                                                                                                                                                                                                             |                                                                                                                    |
| A1 IDLE_MS 30 → 15 s                                                       | ~0.5-0.9k; 0.7-1.4k (_inferred_: a 15 s cut of a 30 s linger on 5-10 min follows) | 0.07-0.14 | none while a page asks (it re-asks every ≤8.75 s: `MAX_WAIT_MS` 8 s + `HELD_GAP_MS` 0.75 s)                                                                                                  | a viewer whose held ask hangs past 15 s (slow network; `FEED_TIMEOUT_MS` 20 s) has the feed restart, with a gap in the list                                        | none                   | constant at `liveTrades.ts:40`; revert the constant                                                                                                                                                                                                                                                                                                         | yes (small)                                                                                                        |
| A2 extension map without live trades: its shares move only at holder reads |            ~14-19.6k (_inferred_ 70-100% of the line from follow origins); 21-30k |   2.1-3.0 | extension map shares update on the map's 30 s holder poll (`bubbleMap.ts:2600`) and the scan's re-reads of open maps (`WATCHED_HOLDERS_REFRESH_SECONDS` 60, `env.ts:418`), not on each trade | **extension users only**: map bubbles and Top holders % stop moving trade by trade. Website token views unchanged; a coin also open on the website stays followed. | none                   | best: have the extension's embed skip the feed (`TokenMapView.tsx:120` passes `kept`, so `useLiveShares` keeps the reading's shares, `HoldersView.tsx:486-500`). Bluntest: drop the `trades/live` entry at `extensionSite.ts:24`, but then the embed's asks are refused and retried with backoff. Either needs an extension version bump. Rollback: revert. | **owner's call: the bulk of the line, and a feature the extension's map was built to match (user ask 2026-10-25)** |
| A3 socket day budget 15k                                                   |                                                   4.6k (binds 2 of 6 days); 12.1k |      0.70 | after the cap: none until 00:00 UTC                                                                                                                                                          | every viewer (web, extension) gets "unavailable" for the rest of the UTC day, i.e. in the evening bursts when most people watch                                    | none                   | code: count the socket's credits per UTC day, seeded across deploys the way the chain fill is (`candleChainFill.ts:98`); flag 0 = off                                                                                                                                                                                                                       | no (hits the busiest hours)                                                                                        |
| A3' day budget 10k                                                         |                                                   7.8k (binds 5 of 6 days); 17.1k |      1.19 | as A3                                                                                                                                                                                        | as A3, on most days                                                                                                                                                | none                   | as A3                                                                                                                                                                                                                                                                                                                                                       | no                                                                                                                 |
| A4 Pro-only (follow only for Pro-mode accounts)                            |                                                  _unsized_ (needs askers by tier) |         — | —                                                                                                                                                                                            | non-Pro subscribers lose all of 2.1                                                                                                                                | none                   | code in `readTokenTradesLive`                                                                                                                                                                                                                                                                                                                               | measure first                                                                                                      |
| A5 MAX_FOLLOWED 50 → 10, or LIVE_TRADES_PER_USER 4 → 2                     |           ~0 (4 coins at 17:41); only the linger of an account's 3rd and 4th coin |        ~0 | —                                                                                                                                                                                            | "busy" refusals: the 11th coin, or an extension user flipping coins faster than 30 s                                                                               | none                   | constants at `:42,:47`                                                                                                                                                                                                                                                                                                                                      | no (A1 saves the same without refusals)                                                                            |
| A6 off                                                                     |                                                                      19.6k; 30.3k |      2.98 | —                                                                                                                                                                                            | everything in 2.1, for every user                                                                                                                                  | none                   | needs its own switch: `CHART_LIVE_CURVES` also turns off the charts' live tail (`server.ts:843`)                                                                                                                                                                                                                                                            | no                                                                                                                 |

### 2.3 Evidence and what is inferred

- The daily series comes from `extents.py`.
- Day budgets: saved = mean over the six days of max(0, socket − cap).
- The extension share is _inferred_. It counts follows started, not bytes: a website viewer keeping one busy
  coin open for hours could weigh more than the counts suggest.

## 3. Cut B: api live curves, `/live/market`, Pro trades, extension routes, small routes

### 3.1 What it buys

- The live-curve socket (1.4k) and the live-curves reads (2.1k) serve the chart's live tail and the feed cards' "Now".
- Seeds and discovery are filed under the routes that ask (streams 2.3):
  - web `/live/market` 1.4k; extension `/live/market` 0.7k; chart routes 0.2k;
  - part of `/pro/trades/pro-trades` (2.3k all methods).
- A card's curve reading also:
  - writes `Token.live*`;
  - raises recorded call and match peaks (`routes/live.ts:257`, `withCurveQuotes` :283-310);
  - feeds the trade-tape closing lane's alive check (`tradeTapeClosing.ts:149`).
- **Model: none.** No file under `packages/core/src/curation` reads `liveMarketCapUsd` or `liveDataAt` (grep).
  The peaks are display (`matchPeaks.ts`, `curatedPeaks.ts`); labels come from `labels.ts` and the curve tape.

### 3.2 Menu

| Extent                                                                                                                         |                                                                    Saves a day (mean6) |      $/mo | What users see                                                                                                                                                                                           | Model                                                                 | Ships as                                                                 | Rec.                                    |
| ------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------: | --------: | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------ | --------------------------------------- |
| B1 free: shared ticks (plan F6/F7) plus the route relabels (streams 2.3)                                                       |                                                                                ~1-2.5k | 0.15-0.38 | nothing                                                                                                                                                                                                  | none                                                                  | code                                                                     | yes (queued)                            |
| B2 cards' Now from DexScreener only (curves followed for open charts only)                                                     | ~2-4k (_inferred_: card seeds 2.05k, plus the card part of live-curves and the socket) |   0.3-0.6 | for curve coins, every feed card's Now runs 45-60 s behind instead of to the block; Stonks and LaunchLab curves (not on DexScreener) show no Now; peaks miss intra-minute highs between worker refreshes | none (the closing lane's alive check falls back to the last scan cap) | code in `routes/live.ts:244-257`                                         | no (visible on every card for ~$0.5)    |
| B3 extension map without its live tick and chart route                                                                         |                                                                                  ~0.9k |      0.14 | extension map loses its live cap pill                                                                                                                                                                    | none                                                                  | the `/live/market` and `/chart` entries in `extensionSite.ts` (:26, :20) | only with A2                            |
| B4 Pro panel: supplies only for held positions (`routes/proTrades.ts:581` asks for every shown position, closed ones included) |                                                                ≤ ~1k (_unsized_ split) |     ≤0.15 | closed positions' market caps from the stored scan cap                                                                                                                                                   | none                                                                  | code                                                                     | small; optional                         |
| B5 small routes (`/subscription`, `/portfolio`, `/mcp`, `/pro/trade/*`)                                                        |                                                                                      — |         — | —                                                                                                                                                                                                        | —                                                                     | —                                                                        | no menu: user-driven, cached, < 1k each |

## 4. Cut C: MintSupplies TTL in the worker (16.4k a day mean6, 15.5k on 12-14)

### 4.1 What it buys

- Every launch-billion or quote-priced market cap is put on the coin's supply now (`mintSupply.ts:1-14`).
- In the worker the supply is read for:
  - DexScreener pairs quoted in another coin that come back without a USD price (`dexscreener.ts:818-860`);
  - every GeckoTerminal reading (`geckoterminal.ts:226-231`; mktSource 4, 0.5% of event rows);
  - Pump.fun's live cap, which is display-only (`curatedAlerts.ts:1226-1231`).
- Those caps become `mcapUsd` and `decisionMcapUsd`, and the denominators of `netFlow5mToMcap` and
  `jup5mVolumeToMcap`. All four are market-learner inputs (`findings/model_value/feature_lists.json`).
  The band filter reads them too. The rug screen does not (`scoring/rugScreen.ts` has no cap).
- **How many coins are quote-priced.** `quote_probe.mjs` read 600 random mints decided since 12-08 through the
  public RPC. 255 of the 567 decoded Pump.fun curves are quoted in another coin: **45% [41-49]**. The quote
  coins are WBTC 100, PUMP 28, ANTBTZ… 24, xStocks, USDC 11 and others. That share is an upper bound for the
  supply path, because DexScreener does give a USD price for some of these quotes.
- **How often supply changes.** `supply_ratio.py` takes the implied supply (anchor cap / anchor price) on two
  rows of the same coin. It changes by more than 0.2% between rows:

  | Gap between rows | Pairs that changed | Rate [95%]        |
  | ---------------- | -----------------: | ----------------- |
  | ≤ 5 min          |        21 of 9,874 | 0.21% [0.14-0.32] |
  | 5-15 min         |        11 of 1,067 | 1.03% [0.58-1.84] |
  | 15-60 min        |          18 of 654 | 2.75% [1.75-4.31] |
  - The changes are small: median 0.67%, p90 5.5%.
  - 92% of them leave the earlier reading higher, which is what a burn does.
  - These rates include DexScreener's own supply lag, so they are upper bounds.

- **Mixed today.** 13% of mktSource-1 event rows already sit off the launch billion. Burns happen; they are
  rarely recent.

### 4.2 Menu

| Extent                                                                              |    Saves a day (mean6) |      $/mo | Supply age (worst) | Decision rows with a pre-burn cap | Model (replica, 10 test days, 6,922 rows)                                                                                                                             | Ships as                                                                                                                                      | Rec.                                           |
| ----------------------------------------------------------------------------------- | ---------------------: | --------: | ------------------ | --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| C0 today: TTL 60 s, no gather                                                       |        0 (costs 16.4k) |    (2.49) | ~1-2 min           | —                                 | base AUC 0.620, top 5% 22.5%, top 20% 20.5%                                                                                                                           |                                                                                                                                               |                                                |
| C1 gather re-reads every 30 s, TTL 60 s (the api's own setting, program audit DS-8) | 2.9-11.9k (_inferred_) | 0.44-1.81 | ~2.5 min           | ≤ 0.1%                            | within noise (bounded by C2)                                                                                                                                          | code: `index.ts:618` `new MintSupplies(helius, { refreshEveryMs })`, ideally behind a new env key in `env.ts` defaulting to today's behaviour | yes, as a first step                           |
| C2 TTL 5 min + gather 60 s                                                          |             10.1-13.4k | 1.54-2.04 | ~7 min             | ≤ 0.5% (45% × 1.03%)              | ttl5/both: ΔAUC −0.0006 [−0.0017, +0.0006]; top 5% +0.3 points [−1.1, +1.7]; top 20% −0.1 [−0.4, +0.6]                                                                | as C1, plus `ttlMs`                                                                                                                           | **yes**                                        |
| C3 TTL 15 min + gather 5 min                                                        |             11.2-14.5k | 1.70-2.20 | ~21 min            | ≤ 1.2-1.5% (45% × 2.75%)          | ttl15/both: +0.0004 [−0.0010, +0.0019]; +0.3 [−2.3, +1.7]; −0.1 [−0.6, +0.6]. ttl15/serve (the skew while stored rows are fresh): −0.0001 [−0.0002, 0.0000]; 0.0; 0.0 | as C2                                                                                                                                         | acceptable; C2 takes most of it                |
| stress check: 10% of rows off by the measured deltas                                |                      — |         — | —                  | 10%                               | −0.0010 [−0.0039, +0.0020]; −2.3 [−6.3, +0.3] (better without); 0.0 [−0.9, +0.9]                                                                                      | —                                                                                                                                             | shows the models barely read sub-5% cap shifts |

- **Savings derivation.**
  - Saved = today's calls C (16.4k) − first reads F − re-reads after the change.
  - F is _inferred_ at 10-30% of C (1.6-4.9k): new quote-priced and GeckoTerminal mints are read at once in every
    extent.
  - Re-reads after the change:
    - C1: 1-3 chunks of 100 per 30 s, i.e. 2.9-8.6k;
    - C2: each mint stale once per 5 min; ≤300 quote-priced tracked mints (600 × 45%, _inferred_) is ≤1 chunk a
      minute, i.e. 1.4k;
    - C3: ≤288 a day.
- **The other dimensions.**
  - Training rows: hourly, event and match rows all read the same market data, so after shipping no input is
    lost and there is no lasting skew. The "serve" run measures the skew in the first 21 days.
  - Screen: none.
  - Decision speed: none. A first read is never delayed, and only stale readings wait for the gather.
  - Users: a burn shows in cards' and alerts' caps up to 7 (C2) or 21 (C3) min later, on quote-priced coins only.
    Cards priced through the api's own MintSupplies are not affected.
- **Rollback.** Set the env key back to 60 s and 0.

## 5. Cut D: the worker's other sockets

### 5.1 Holder stream (5.4k a day mean6; 1.9-10.7k, 2.5 KB a message on 12-14)

- **Correction to the brief.** The stream does not follow contenders.
  - Since owner cut C (2026-11-02, `scanJob.ts:1071-1077`), holder transfers, and so the stream's watches,
    cover only band coins whose bubble map is open or that a model called within 3 days
    (`holderTransfers.ts:262-268`, `linkedWallets.ts:954`).
  - "Unwatch when a coin leaves contenders" therefore becomes "unwatch when it leaves those groups".
  - Today such a key lingers up to 15 min (`UNWATCHED_TTL_MS`, `heliusAccountStream.ts:45`), or 5 min at the key
    cap (`:74`).
- **What it buys.**
  - Bubble-map transfer links: display, and "no filter, safety screen, Linked count or model reads it"
    (`holderTransfers.ts:44-46`).
  - Live balances on the coin's cached top-holder list (`:157-158`). The scan reads that list again only if the
    coin is screened within the list's TTL. A coin that left the groups is not being decided, so the effect on
    `top10HolderPct` or the concentration cut is _inferred_ nil.
  - Signature re-reads it spares (streamSkipped).

| Extent                                                                                  |                                                                                 Saves a day |  $/mo | What users see                                                                                                                                                                                      | Model / screen                                                                          | Ships as                                                                                                        | Rec.                                         |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------: | ----: | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| D1 unwatch the cycle after a coin leaves the transfer groups (or tx-key TTL 15 → 2 min) |   _unsized_: the lingering share of 5.4k (44 tx subscriptions at 17:24; groups not counted) | ≤0.82 | none for viewers: an open map keeps the coin in the groups. A called coin that drops out of the band and comes back within 15 min restarts its cover: one signatures read per account, ~25 credits. | none (_inferred_)                                                                       | code: unwatch in `resolveHolderTransfers`, or a per-kind TTL. First split the meter label (section 10, item 3). | measure, then yes if the share is above ~30% |
| D2 open maps only (no stream or transfer reads for called coins nobody watches)         |                                                                 see wallets T5 (plan row 9) |     — | called coins' transfer links and live top-holder balances appear only once someone opens the map                                                                                                    | screen and holder inputs: a re-decided called coin's list updates at re-reads, not live | code                                                                                                            | the wallets study's call                     |
| D3 stream off                                                                           | negative: signature polling returns (25 accounts × 6 an hour per coin, `ACCOUNT_REREAD_MS`) |     — | —                                                                                                                                                                                                   | —                                                                                       | env `HELIUS_HOLDER_STREAM`                                                                                      | no                                           |

### 5.2 Launch stream (8.6k a day mean6)

Keep it: switching it off costs more than it saves.

- The launch screen's ~25 gMA a minute (~36k a day) would come back (#1487; `streams_polling.md` §4 Q1).
- Mayhem flags from the CreateEvent would go (#1487).
- TokenSage's launch-time hint would go (F2).
- Net, it would add ~+27k a day. No filter narrows a `mentions` logsSubscribe further, and transactionSubscribe
  was rejected on 12-04. **No menu.**

### 5.3 Curve stream (14.8k a day mean6)

| Extent                                               |                                                                           Saves a day | $/mo | Cost                                                                                                                                                                                                                                                     | Rec.                                          |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------: | ---: | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| E1 accountSubscribe dataSlice 115/269 B (streams T6) |                                                                                 ~3.2k | 0.49 | none if Helius honours it                                                                                                                                                                                                                                | test on a non-production key first            |
| E2 `CURVE_TAPE_NEAR_BAND_MINUTES` 120 → 60           | _unsized_: the changes of near-band coins aged 60-120 min (quiet curves cost nothing) |    — | display only. Features stop at 15 min (`curveTape.ts:957-960`), labels at 30 min (`:981-987`, `index.ts:622-626`). Charts of near-band coins lose 1-s bars between 60 and 120 min until asked; this is the "blank before Detected" report of 2026-10-24. | measure by follow reason (section 10, item 5) |
| E3 `PRICE_PATH_FOLLOW_MINUTES` 30 → 15               |                                                                             _unsized_ |    — | **not display**: rule-6 label prints and recorded price paths for entry/exit models and coin-sim end at 15 min                                                                                                                                           | no                                            |
| E4 off                                               |                                                                    14.8k plus polling |    — | curve features, rule-6 labels (71.5% of training labels)                                                                                                                                                                                                 | no                                            |

## 6. Cut E: curve-tape pools beyond the approved 30 s idle read

### 6.1 What it buys and what it does not

- **Buys:**
  - the graduated coins' recorded 1-s chart bars (`curveTapeView`, `curveTape.ts:993-997`, into `curveCandles`);
  - the "pool" price-path segments (`:836`). The exit lab stitches them (`fdsaExitLabJob.ts:135-170`), and so
    does alert exit pricing (`alertExitPricing.ts:108`, which writes `exitReturnPct`).
- **Does not buy:**
  - labels: `curveLabelPrices` reads only the curve `tape`, never `poolTape` (`curveTape.ts:981-987`);
  - curve features: followed curves only (`:957-960`);
  - the open chart's live tail: the api follows the pool's vaults itself while a chart is open (`liveCurve.ts`
    header).
- **Which calls depend on pools.**
  - 1.7% [1.4-2.2] of calls (76 of 4,361 since 12-08) are on coins already graduated at the call.
  - Another 1.9% [1.5-2.4] graduate within the hour (proxy: peak cap ≥ $65k) (`pool_calls.py`).
- **Pool population, from my sizing.**
  - Live Feed matches on graduated coins: 133-166 distinct mints a day (12-12..12-14). That is ~11-14 pools alive
    from the 120-min always window alone, or 21-27 if each match row re-arms the ask.
  - Calls: about 1 pool.
  - The other ~20-40 (of the 46-60+ measured) are near-band and young graduations, chart opens and pending
    lookups. That split is _unknown_.

### 6.2 Cost model after the free fix and the approved one

Taken from streams §5's full 18:00 hour:

- **Today.** Pools ran at a 45.9k a day pace: accounts 14.9k, balances 31.0k. More than 50 pools were followed
  in ~80% of rounds. At 19:00-19:05 there were ≤50 pools, a 27.5k pace.
- **After F3 (shared tick).** Accounts fall to ~2.2k. Balances cost 17.3k a day per 50 active pools at 5 s.
  The second chunk ran in 0-80% of rounds (0-13.8k).
- **After T2 (approved).** Idle pools are read every 30 s, and at ≤50 pools in total they ride in the active
  call. So **~17.3k + ~2.2k remains whenever any pool trades**. Horizons can then only (a) drop idle pools,
  which are almost free, or (b) keep the active count ≤50.

### 6.3 Menu

| Extent                                                                                                                                            |                                        Saves a day (after F3 + T2) |   $/mo | Freshness             | What users see                                                                                                                                                                | Exit lab / model                                                                                                                                   | Ships as                                                                                   | Rec.                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | -----------------------------------------------------------------: | -----: | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| E5 near-band graduations: pool to graduation + 15 min unless asked or trading (today launch + 120 min with no idle check, `curveTape.ts:593,707`) | ~0-3k (_inferred_; 17.3k a step only if it keeps active pools ≤50) | 0-0.46 | —                     | a chart of a near-band graduate opened later lacks 1-s bars from graduation + 15 min until it is opened. The chain fill does not help: launch + 120 min only, ~100 min a day. | a later call on that coin has no covering pool segment (no-path unless a trade-tape path covers): ≤1.7% of calls. Model none.                      | code (`graduate`, `:583-594`)                                                              | only if counters show many idle near-band pools                                |
| E6 asked pools idle-checked after 60 or 30 min (today 120; `CURVE_TAPE_ALERTED_ALWAYS_MINUTES` also drives curves, so it needs a pool-only key)   |                                                              ~0-3k | 0-0.46 | —                     | a match or call on a graduated coin that is quiet for 5 min after 30-60 min loses 1-s bars until someone opens its chart, which is a new ask                                  | the long-window (180 min) replay loses a revival after a ≥5-min lull, for ≤3.6% of calls; the 30-min window is unaffected at 30 or 60. Model none. | code / new env key                                                                         | same as E5                                                                     |
| E7 active pools every 10 s                                                                                                                        |     **8.6k** (half the 17.3k floor), plus half of any second chunk |   1.31 | pool prices ≤10 s old | graduated coins' recorded 1-s bars step every 10 s. The live tail of an open chart is unchanged.                                                                              | pool segments at 10-s resolution for ~3.6% of calls: a sub-10 s wick through a stop or target can be missed (_unmeasured_). Model none.            | new key `CURVE_TAPE_POOL_POLL_SECONDS` (`CURVE_TAPE_POLL_SECONDS` also drives curve polls) | **owner's best pool lever**; measure the lab effect first (section 10, item 6) |
| E7' every 15 s                                                                                                                                    |                                                              11.5k |   1.75 | ≤15 s                 | as E7, coarser                                                                                                                                                                | as E7, coarser                                                                                                                                     | as E7                                                                                      | as E7                                                                          |
| E8 cap of 50 pools by priority (calls, then charts, then matches, then near-band, then young)                                                     |                 0-13.8k today; ~0 after T2 (the same second chunk) | 0-2.10 | —                     | lowest-priority pools dropped while over the cap                                                                                                                              | none                                                                                                                                               | code                                                                                       | only if T2 slips                                                               |
| E9 pools off                                                                                                                                      |                                                             ~19.5k |   2.96 | —                     | no stored 1-s bars after graduation                                                                                                                                           | calls on graduated coins fall back to trade-tape paths (30 min from the first call) or no-path                                                     | code                                                                                       | no                                                                             |

## 7. Cut F: chain fill, trade canary, onChainHolders, launch-screen

### 7.1 Chart chain fill

- **Cost.** Today 5,303 a day (cap 5k + ~300 gMA); mean6 8.2k, because the cap was 10k until 12-12.
- **When it spends.** The cap is a UTC day (`candleChainFill.ts:100,162`). It runs 5 pages a minute (`env.ts:539`),
  so 500 pages is ~100 min: the day's budget goes by ~01:40 UTC. 12-15 shows no row from 03:00 on.
- **What it fills.** Candidates are coins called or charted within 6 h (`:39`). In practice that is coins asked
  between about 18:00 and 01:40 UTC.
- **Model:** none. It writes chart candles (`chainCandles.ts`). The only other reader is the one-time fill-target
  backfill, which writes reporting columns only (`fillTargetBackfill.ts:13-25`; `winTarget.ts:1-17`, "never
  changes what the models learn").

| Extent                            | Saves a day | $/mo | What users see                                                                                                 | Ships as                                                    | Rec.                                             |
| --------------------------------- | ----------: | ---: | -------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------ |
| G0 pace today's 5k across the day |    0 (free) |    0 | charts asked at any hour get some fill, not only those asked 18:00-01:40 UTC                                   | code (pages a run from the budget left over the hours left) | yes, if the fill stays                           |
| G1 2.5k                           |      ~2.65k | 0.40 | ~50 min of fill a day                                                                                          | env `CANDLE_CHAIN_FILL_CREDITS_PER_DAY` (exists)            | owner                                            |
| G2 0                              |        5.3k | 0.81 | stretches before the curve tape followed a coin stay at minute candles: today's state from ~02:00 to 24:00 UTC | same env key, 0                                             | **yes**; the UX loss is small given G0's finding |

### 7.2 Trade canary

- **Cost.** 2,791 a day = 98 runs (one getBlockHeight a run) × ~28.5 credits, on the 15-min default
  (`env.ts:1811`; not set in production).
- **What it guards.** Pro trading: the build routes used 0-35 gMA a day, and the `/pro/trade/*` routes 0 on 12-14.
- **Model:** none.

| Extent          | Saves a day | $/mo | What users see                                                   | Ships as                            | Rec.  |
| --------------- | ----------: | ---: | ---------------------------------------------------------------- | ----------------------------------- | ----- |
| H1 every 30 min |        1.4k | 0.21 | a broken Pro trade path reaches the admins after ~60 min, not 30 | env `TRADE_CANARY_INTERVAL_MINUTES` | yes   |
| H2 every 60 min |        2.1k | 0.32 | after ~2 h                                                       | env                                 | owner |
| H3 off          |        2.8k | 0.43 | the first trader whose click fails is the alarm                  | env `TRADE_CANARY_ENABLED`          | no    |

### 7.3 No menu: onChainHolders and launch-screen

- **`scan/onChainHolders` (6.8k).** It feeds the safety screen's two most-rejecting rules: largest holder > 10%
  and top 10 ≥ 40%, with 225 and 196 rejections in 6 h (`screen.md`). Its recheck cadence was set by the owner
  on 2026-10-20. Any cut slows the moment a coin passes or fails the screen. **No menu.**
- **`launch-screen` (2.8k; 5.6k pace at 18:00).** It gives the Mayhem verdict before a launch crosses the floor
  (`index.ts:599-612`): safety, and decision speed. **No menu.** Why it still runs at 2-4 calls a minute after
  #1487 is a question for the launch feed's coverage (`launchFeed.covered`), not a cut.

## 8. Governor (for later: the ceiling is unset)

- **Should become sheddable at level 1.** These are display, and the governor misses them today:
  - **The api's `stream/live-trades` and `stream/live-curve` sockets.**
    - They are the largest display-only line: 19k a day mean6, 28k on 12-14.
    - No socket is sheddable today: the governor acts at the fetch meter (`heliusGovernor.ts:22`).
    - The change: `follow()` and `ensureRunning()` check `heliusShedLevel() >= 1`, answer "unavailable" and
      close the socket. Charts fall back to candles; bubble maps keep their last reading.
  - **The route-filed seeds and follow reads** (streams 2.3). Relabelled, they fall under the existing
    `live-curves` and `live-trades` display tier.
  - **`curve-tape/pools` and `curve-tape/launchLab`**, as display stages like `TRAINING_STAGES`. Charts lose
    1-s bars and exit-lab paths get a gap while level 1 holds.
- **Already shed at level 1:** `candle-chain-fill` and `wallet-names`.
- **Could go at level 1 at the owner's choice:** `trade-canary`. It is not display, but Pro trading is rarely
  used.
- **Should stay "keep":** MintSupplies (a model input), `scan/onChainHolders` and `launch-screen` (safety), and
  the worker's curves and launches streams (inputs, labels, and the cost of the launch-screen fallback).
- **Holder stream:** only its lingering part is a fair candidate.

## 9. Free savings

Nothing new beyond what is already queued:

- plan F6/F7 (api shared ticks, ~1-2.5k);
- the streams 2.3 relabels (0 credits; they make the governor complete).

**Free UX fix (same credits): G0, pacing the chain fill.**

Near-free, but a freshness change, so listed as tradeoffs:

- C1 (gather MintSupplies re-reads, the api's own pattern);
- A1 (`IDLE_MS` 15 s).

## 10. Open questions and what would settle them

1. **Live trades by origin.**
   - Add per-follow origin (web, extension, utility) and record coin-seconds and bytes per origin.
   - Add bytes received after a coin's last ask (the linger) and `askers` by access tier to `liveTrades.stats()`
     (`/health`).
   - One day of data settles A1, A2 and A4.
2. **MintSupplies counters.** First reads against re-reads, mints per call, and stale mints per gather, per
   caller (`marketRefresh`, `fast-match`, ...), in the scan heartbeat. Settles C1-C3's range.
3. **Holder stream split.** The meter's label function (`index.ts:425-446`) can file tx messages as
   `holders/watched`, `holders/called` or `holders/lingering`, by whether the mint was in this cycle's
   `transferGroups`. Zero credits. Settles D1 and D2.
4. **Pool population** (streams Q1). Add `poolsByReason`, `poolsIdle5m` and second-chunk rounds to `poolRound`.
   Settles E5, E6 and E8.
5. **Curve stream by follow reason** (young, held launch, near-band, asked): messages and bytes. Settles E2.
6. **Exit lab sensitivity to pool resolution.** The trainer's lab can replay the calls whose stitched path uses
   "pool" segments, with those segments downsampled to 10 or 15 s. It needs database reads only. Report the
   change in the tuned plan's return and in `exitReturnPct`. Settles E7.
7. **Card share of live-curves.** Count chart follows against card follows, and their reads, in
   `liveCurves().stats()`. Settles B2.
