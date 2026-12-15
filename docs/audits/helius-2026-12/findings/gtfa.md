# getTransactionsForAddress (gTFA): every credit

Scope: every gTFA call site, plus the trade tape's closing lane (signatures and getTransaction).
Repo: `/home/user/TrenchScanner` at the deployed commit `2297c14cab8e` (from the env and heartbeat files). Read only.

**Sources.** Scripts are under `/tmp/claude-0/s/807032852421/scratchpad/audit/gtfa/`, run on the saved files in `raw/` and `exports/`:

| Script                           | What it gives                                                     |
| -------------------------------- | ----------------------------------------------------------------- |
| `gtfa_by_feature.py`             | Credits by feature and method                                     |
| `live_budget.py`                 | liveTape pages plus the logs feed, against the ceiling            |
| `tape_pages.py`, `tape_lanes.py` | Trade-tape meter calls against the pages stored in TokenTradeTape |
| `tape_features.py`               | Live-page facts at decisions, with Wilson 95% intervals           |
| `boots.py`                       | Scanner boots a day                                               |

Conventions:

- "6d" is the mean of 12-08..12-14, excluding 12-12.
- Money is at $5 per million credits: 10k credits a day ≈ $1.52 a month.
- Any number without a source is marked _inferred_.

**Headline.** gTFA cost 302,970 credits on 12-14 (291,808 6d), about $46 a month. The API process spent 0, and there were 0 gTFA errors in the 6 days.

Most of the spend sits behind a budget that is already full, so a dedupe inside those lanes buys more coverage, not fewer credits:

- liveTape: pages plus the logs feed run at 100.3 credits a minute against a ceiling of 100.
- The newest-first trade-tape lane: 6 of 6 pages a run.
- Closing: 21,702 credits a day against a cap of 21,600.
- Candle chain fill: its 5,000 a day is spent before 03:00 UTC.

The free credit savings that are actually there are small, ≈7-12k a day in total. The large items are all tradeoffs.

## 1. Call sites

| #   | gTFA request (file:line)                                                                                                                                          | Meter label                                                                                           |                          Credits 12-14 |    Credits 6d | Consumers                                                                                                                                                                                             | Cache, TTL, dedupe and budget in front of it                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------------: | ------------: | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `tradeTapeJob.ts:1028` → `helius.ts:2759` `getMintTransactionsPage`. From the launch: asc, 100 full txs, `status: succeeded`. Newest-first: desc from window end. | trade-tape                                                                                            |                 135,690 (13,569 calls) |       133,225 | TokenTradeTape and TokenWalletActivity, feeding the wallet book (early buyers `walletRiskJob.ts:107`), stop causes and labels; 1-s candles (`finish` `tradeTapeJob.ts:808-812`, hand-off `1083-1089`) | Budget `TRADE_TAPE_HELIUS_PAGES_PER_RUN` 20 a 1-min run (`env.ts:700`). Newest-first lane ≤6 a run (`tradeTapeJob.ts:113-120`, 978). Samples 50 a day (157). Seeded from the launch read for contenders only: memory, 150 seeds, 6 h (`launchTapeSeed.ts:35-37`, `tradeTapeJob.ts:324, 886`). Progress saved on shutdown. Busy hand-off kept in memory (20) and in DB `handoff:<tokenId>` (1110-1135).                                                                        |
| 2   | `liveTape.ts:401` → `getMintTransactionsPage({newest:true})`: one page, desc                                                                                      | scan/liveTape                                                                                         |                                 89,340 |        79,427 | Decision readings: window flow, shape, winners and flagged wallets; contender retries; samples; UI (`scanJob.ts` 2811-2958, 3031, 3913-3916, 4175)                                                    | Module page map: 2,000 coins, kept 60 min (`liveTape.ts:74-81`). Re-read only when ≥180 s old (`LIVE_TAPE_REFRESH_SECONDS`, `env.ts:589`; `liveTape.ts:378`). Shared bucket of 10 pages = 100 credits a minute, **charged with the logs feed** (`chargeLogs` 151-155), plus 3 first pages a minute for contenders with no page (174-188). Pages extended from the logs feed instead of re-read (361-374). Cycle and fast path never claim one coin at once (`scanClaims.ts`). |
| 2b  | same call                                                                                                                                                         | entry-fast-path/liveTape                                                                              |                                  7,410 |         8,157 | as above                                                                                                                                                                                              | the same map and bucket                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 3   | `launchSnipers.ts:485` → `helius.ts:2597/2613` `getLaunchBuyersBatch`: asc, 100 full, ≤3 pages (`LAUNCH_MAX_PAGES`, `helius.ts:417`)                              | scan/snipers                                                                                          |                                 40,060 |        38,193 | Sniper figures (block 0/1, wash, first buyers), then a gMA holdings refresh; tape seed                                                                                                                | Entries map of 5,000 (`launchSnipers.ts:93`) plus LaunchRead in the DB: complete reads kept while the Token exists, incomplete ones 3 days (`cleanupJob.ts:33, 1046-1059`). In-flight sharing on `mint\|n\|seed\|deep` (`helius.ts:2604-2610`). Incomplete re-read 5→60 min, 2 min for contenders (`launchSnipers.ts:142-145`). One deep read per contender (129-140). Budgets of 2 and 15 a cycle (`env.ts:673, 677`).                                                       |
| 3b  | same                                                                                                                                                              | entry-fast-path/snipers                                                                               |                                 12,990 |        14,617 | as above                                                                                                                                                                                              | shared with 3                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 4   | `candleChainFill.ts:259` → `getMintTransactionsPage(from/until)`                                                                                                  | candle-chain-fill                                                                                     |                                  5,000 |         7,983 | 1-s chart candles, first 120 min                                                                                                                                                                      | `CANDLE_CHAIN_FILL_CREDITS_PER_DAY` 5,000 (`env.ts:538`); only uncovered seconds                                                                                                                                                                                                                                                                                                                                                                                              |
| 5   | `linkedWallets.ts:214` → `helius.ts:1786` `getFundersBatch` → `fundersOfBusyWallets` (`helius.ts:1968-1990`)                                                      | scan/linkedWallets                                                                                    |                                  4,770 |         5,022 | Funder links                                                                                                                                                                                          | Stored funder (`knownOf`); a 1-credit signatures page first; gTFA only for wallets past one page; per-cycle caps                                                                                                                                                                                                                                                                                                                                                              |
| 5b  | same, via `newPairsWalletChecks.ts`                                                                                                                               | newpairs-holders                                                                                      |                                  4,830 |         2,148 | New-pairs holder checks                                                                                                                                                                               | the same, capped                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 5c  | same                                                                                                                                                              | entry-fast-path/linkedWallets                                                                         |                                  1,030 |           940 |                                                                                                                                                                                                       |                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 6   | `walletFreshness.ts:188` → `helius.ts:1631` → `earliestViaGetTransactionsForAddress` (3106)                                                                       | scan/wallets 1,070; scan/launchBuyers 510; fp/launchBuyers 140; fp/wallets 80; scan/walletBackfill 20 |                                  1,820 |         2,088 | Wallet age                                                                                                                                                                                            | Signatures first, gTFA only for busy wallets; in-flight shared; cached                                                                                                                                                                                                                                                                                                                                                                                                        |
| 7   | `newPairsJob.ts:65` → `helius.ts:2825`                                                                                                                            | newpairs                                                                                              |                                     30 |             8 | Discovery                                                                                                                                                                                             | `NEWPAIRS_HELIUS_DAILY_CREDITS` 10,000                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 8   | API Asyl: `chain.ts:158, 655`, `paid.ts`, `between.ts:238`                                                                                                        | (api)                                                                                                 |                                      0 |             0 | Asyl pages                                                                                                                                                                                            |                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| C   | Closing lane, not gTFA (`tradeTapeClosing.ts`): holders at 393 (gMA plus gPA V2), seller signatures at 421, getTransaction at 458                                 | trade-tape                                                                                            | sigs 13,193; getTx 7,937; holders ≈572 | 13,504; 7,842 | Sellers after the window folded into the tape                                                                                                                                                         | `TRADE_TAPE_CLOSING_CREDITS_PER_RUN` 15 (`env.ts:713`) as a balance: capped at 5 runs' worth and allowed into debt (`tradeTapeClosing.ts:79, 493-516`)                                                                                                                                                                                                                                                                                                                        |

The C figures check out exactly: sigs + getTx + holders = 21,702 on 12-14, equal to that day's `closeCalls` sum, against 15 × 1,440 = 21,600.

## 2. Answers to the six questions

### Q1. Overlap and dedupe

- **liveTape is not incremental.** Each read is the newest 100 transactions, and it replaces the page (`liveTape.ts:401-411`). An incremental read would still be one call at ≥10 credits, so it saves nothing under per-call billing. The incremental path already exists for free in the logs feed (`extendPage`, 361-366).
- **liveTape is ceiling-bound** (`live_budget.py`):
  - Pages plus logs ran at 144,404 credits on 12-14, or 100.3 a minute; the 6d mean is 104.1 a minute. The ceiling is 100, plus a 30-credit first-page reserve.
  - Hourly totals on 12-15 were 5,117-6,610 against 6,000.
  - The heartbeat cycle shows 167 coins queued, 9 pages (90 credits) and 16 log credits (`raw/healthworker_*`).
  - So any dedupe in liveTape becomes more coins refreshed. It only lowers credits if `LIVE_TAPE_PAGES_PER_CYCLE` is lowered (tradeoff T3).
- **Fast path vs scan.** They share the page map, the bucket (`liveTape.ts:87, 127-155`), the snipers entries and LaunchRead, and gTFA in-flight sharing (`helius.ts:2604`). Claims keep the two off the same coin at once. The residual overlap is ≈0, and it is inside budgets anyway.
- **liveTape vs snipers.** A whole-history newest page holds the same transactions as launch-read page 1. That happened on 331/4,569 decisions = 7.2% [6.5, 8.0], about 55 coins a day (`tape_features.py`). So the overlap is ≤550 credits a day, and liveTape is bound. Not worth code.
- **Snipers vs trade tape (the seed).**
  - The tape starts after the pages a _contender's_ launch read paid for (`launchTapeSeed.ts`; `tradeTapeJob.ts:886-921`).
  - There is no seed when:
    - the coin's launch read ran before it became a contender: complete reads are not redone (`launchSnipers.ts:453-461`), and `tapeSeeds` is contenders only (485);
    - a restart fell between the read and the tape: seeds live in memory only, and there were ~10.8 boots a day in 6d, 3-4 a day on 12-13 and 12-14 (`boots.py`);
    - the seed was evicted: 150 seeds, 6 h.
  - Upper bound: ~450 coins a day read from the launch × ≤3 pages ≈ ≤13.5k credits a day re-paid. The hit rate is not in the saved files (_open question 1_).
- **Trade tape newest-first vs liveTape.** These are different time ranges: the window end is ≥30 min after the anchor (`tradeTape.ts:21`). No overlap.
- **Chain fill vs tape.** Both can read the first 120 min of a called coin. Chain fill is cap-bound (5,000 a day), so removing the overlap gives no credits unless the cap drops.
- **Immutable pages.** Complete launch reads are cached for good (memory plus DB). Trade-tape pages are stored as the tape. Hand-offs are kept. liveTape pages are deliberately not immutable: they are the newest page.

### Q2. Busy called coins

- **Partial tapes.** 224.3 a day, storing 29.8 newest-first pages each: 6,693 pages a day (`tape_lanes.py`).
- **Launch-side hand-off.** About 13-15 pages per busy coin (_inferred_: the unexplained meter remainder is 3,431.8 pages a day, ≤15.3 per partial; `tape_pages.py`).
- **Total.** ≈9.7-10.1k pages ≈ 97-101k credits a day, about 74% of the trade tape.
- **Are the launch-side pages kept and used? Yes**, for every busy called coin the newest lane reaches:
  - `keepHandoff` saves them to memory and to the DB (`tradeTapeJob.ts:1110-1125`).
  - When the newest read meets them, the two halves make a whole tape (1188-1192).
  - Otherwise they are put in front of the partial (`withLaunchSide` 1160-1164, 1193-1196).
  - Their early buyers feed the wallet book's early-2x credit; that is why they are kept (comment at 1099-1105).
  - There is **no free saving** here: the same final tape needs those pages.
- **The estimate.** `HELIUS_ESTIMATE_AFTER_PAGES` 10 and the margin 2 (106-108, 272-280, 1069-1072) decide at page ≥10, from the pace of the last 5 pages.
- **Could busyness be detected for less?**
  - One 10-credit signatures page (asc, `status: succeeded`, limit 1000) holds exactly the transactions of full pages 1-10, so it reproduces `heliusPagesLeft` at page 10 exactly. A second page does the same through page 20.
  - It only saves credits if the launch side is then cut short, which is tradeoff T1.
- **`markFailed`** (575) overwrites the row with `calls` = launch-side pages and `source` `helius:busy`, with retry 0 (1090). The Pump.fun lane then takes the coin first and fails on it: these are the `called/helius:busy/failed` rows, 74 a day at 3 calls each. They are Pump.fun's calls, not Helius pages.
- **The newest lane picks busy called coins oldest-first** (853-875), after traded coins.
- **The newest lane looks cap-bound:**
  - The heartbeat run used 6/6 newest pages with `pendingCalledCoins` 452.
  - Busy called rows last touched on 12-09 (57), 12-10 (53) and 12-11 (85) were still unread at export (`tape_lanes.py`).
  - So some busy called coins may reach the 10-day lookback unread. Their hand-off pages then produced only candles (_open question 4_).

### Q3. Busy samples

- **Size.** 27.3 a day × 11.1 pages = 303.8 pages = **3,038 credits a day** (`tape_pages.py`).
- **Never finished:**
  - `nextNewestCoin` only takes `called` busy coins (`tradeTapeJob.ts:853-875`, busy pick at 869).
  - `pendingSampleCoin` skips coins with any TokenTradeTape row (475).
- **What the partial read feeds:**
  - Launch-side 1-s candles (1083-1089).
  - The 50-a-day sample quota, which it counts against (924-936).
  - A hand-off row nobody reads. It lingers until the next process start deletes rows >10 days old (1146-1153): ~270 rows of a few hundred KB each (_inferred_).
- There is **no strictly free credit fix**, because the candles are an output. The probe is tradeoff T2 (near-free). Dropping the hand-off row for samples is free, but it saves storage, not credits.

### Q4. Closing lane

- **The cap is a long-run balance, not a per-run cap.** Each run adds 15, the balance is capped at 75, and a coin's cost is subtracted after it is read, so the balance can go into debt (`tradeTapeClosing.ts:493-516`). The 167-credit run is by design. The daily total is 21,702 against 21,600, so the lane is cap-bound. Closings a day: 345, 340, 325, 298, 298 and 286.
- **Per coin it reads:**
  - Holders: gMA plus gPA V2, counted as 2 (393-395).
  - Signatures for each seller account (up to 40 sellers), 1 credit each (414-422).
  - getTransaction for each post-window signature, 1 each, ≤100 a coin (436-459).
  - That is ≈46 signature reads per coin on 12-14.
- **What is repeated:**
  - A coin with any failed read is redone whole 30 min later (425-432, 474-478).
  - A seller with no current account gets **both** token programs' ATAs read (`associatedAccountsOf` 350-356, used at 417). The ATA under the program the mint is not on can never exist, so that read is always empty. The heartbeat run had 43 sellers in 2 coins, and with 46 signature reads per coin that suggests most sellers have no account left. Waste ≈1.7k-6.6k, point estimate ≈6k credits a day (_inferred_, n=2 coins; see F1).

### Q5. Snipers

- **Complete reads are cached for good:** memory, plus LaunchRead for as long as the Token lives.
- **Not re-read per cycle or per fast-path pass:** `needsRead` (`launchSnipers.ts:453-461`) is true only when:
  - there is no entry;
  - the read is incomplete and past its back-off;
  - the coin is a contender whose wash is unknown (one deep read).
- **Incomplete** means the history ended before 25 buyers, i.e. a young coin (`helius.ts:2729-2735`). The re-read starts again from page 1, which is usually one page anyway.
- **Immutable once complete:** buyers, block 0/1, wash, figures, create slot, launch time, supply.
- **Changes per cycle:** holdings, read with gMA (not gTFA), every 15 min, or 1 min for contenders and coins held on Block 0.
- **Not persisted:** `rereads` and `deepRead` (`loadStored` 420-432 → `entryOf(..., undefined)`, 403-404). A restart resets the back-off and can repeat a deep read whose wash stayed unknown (F3).
- **Calls per launch.** ≈5,305 snipers calls a day over ≈1,734 distinct launches read (cleanup's `deletedLaunchReads`) gives ≈3.1 calls a launch (_inferred_). The split between pages 2-3, deep reads and incomplete re-reads is not metered (_open question 2_).

### Q6. Anything else

- **Page sizes.** All full-transaction reads use the 100 maximum; signature reads use 1,000.
- **Early stops are all in place:**
  - liveTape reads one page.
  - Snipers stop at 25 buyers, the end of history, or 3 pages.
  - The tape stops at the window end, at the busy estimate, or at the 100-page cap.
  - The newest-first read stops at 30 pages, at the hand-off, or at the launch.
- **Failures:**
  - gTFA errors were 0, and failed responses are free.
  - Heavy pages are not retried on timeout (`helius.ts:386-390`).
  - A from-launch read that fails 3 times is marked `helius` and restarts from page 1 30 min later, re-paying the pages already read (`tradeTapeJob.ts:1040-1052`). The second time, the coin goes to `helius:failed`.
  - On 12-12, 299 called coins went to `helius:failed` (`tape_lanes.py` listing). They are now eligible only for the Pump.fun lane, whose routes are failing (`pumpfunList` 404, `raw/healthworker_*`), so they may never get a tape. This loses data, not credits. The owner should know.
- **Possible correctness issue, not credits.** A partial tape with a kept launch side saves candle cover from the launch to the window end (`finish` 808-812 with `withLaunchSide`), across the gap it never read. That could mark unread seconds as covered and keep chain fill off them. Check `chainCandles.ts` cover semantics before acting.
- **The PumpPortal trade stream is dead** (`tradesLastHour` 0, `tradesRefused` 1). So the liveTape `quietSince` and `streamed` paths (`liveTape.ts:352-358, 380`) never fire. No credits are lost, since liveTape is bound, but those comments describe behaviour that is not happening.
- **Mint pages are mostly not trades:**
  - Decision pages hold a median of 34 trades per 100 transactions: p10 7, p90 99, n=4,569 (`tape_features.py`).
  - Done tapes hold 47-59 trades a page, partial tapes 33-40 (`tape_pages.py`).
  - See T4.

## 3. Free-saving candidates, ranked

Same data, freshness, model inputs and UX. Each one only lowers the bill if its lane is not cap-bound, or if the cap is lowered with it.

**F1. Closing: read the ATA under the mint's own program only. ≈6k credits a day (_inferred_; range 1.7-6.6k), ≈$0.9 a month.**

- **Change:**
  - Add `program` to `TopHoldersResult`. It is already known as `programOf` (`helius.ts:281, 1364-1399`).
  - In `closeCoin`, derive one ATA, `associatedTokenAddress(wallet, mint, program)`, in place of `associatedAccountsOf`'s two (`tradeTapeClosing.ts:350-356, 417`).
- **Identical data.** An ATA is derived from (wallet, token program, mint), and a mint's token accounts can only belong to the mint's own program. The other program's ATA never exists, so its signature list is always empty and adds nothing to `sigs` (440-447). Dropping it also removes a needless failure point (425-432).
- **Credits.** Today's ≈72 credits per coin would fall by ≈20, so to keep closings a day where they are today, set `TRADE_TAPE_CLOSING_CREDITS_PER_RUN` from 15 to 11: −4 × 1,440 = **−5,760 a day**. At 15 the lane is cap-bound, so it would close ≈35% more coins for the same spend and save nothing. The cap change is a production env change: owner.
- **Risk.** A mint whose program lookup came from the cache (`MINT_ACCOUNT_REUSE_MS`) carries the cached program, which is correct, because a mint's program never changes.
- **Test.** In the `tradeTapeClosing` tests: a seller with no current account; assert `getAccountSignaturesBatch` gets exactly one address per seller and that the stored close trades equal those of the two-address version (fixture: the wrong-program read returns empty).
- **Settle the size.** Log the number of derived-ATA reads per run for a day.

**F2. Persist the launch tape seeds of called coins across restarts. ≤~1-4.6k a day (_inferred_), ≤$0.7 a month.**

- **Change.** At shutdown, save the seeds whose mint has a CuratedAlert in the last 6 h to TradeTapeProgress (lane `seed:<mint>`, as hand-offs are saved), and restore them at start. That is ~20 seeds × ≤300 txs at a time.
- **Identical data.** The seed is the same call with the same filters and order that the tape would make (`launchTapeSeed.ts:1-16`). Chain data is immutable.
- **Credits.** Called coins read from the launch: ≈450 a day. Share whose read-to-tape span (~35-60 min) crosses a restart: 10.8 boots × 0.75 h / 24 h ≈ 34% at 6d boot rates, ≈12% at 12-14's 4 boots. Pages each: ~1-3. That gives 50-460 pages, i.e. 0.5-4.6k a day, and less now that boots have fallen.
- **Risk.** Shutdown time and the DB write (~6 MB).
- **Test.** Restart test as for hand-offs: seed, simulate a restart, assert the tape's first call starts at the seed's token and `seeded` counts it.
- **Before building:** measure the `seeded` share first (open question 1). The same measurement shows whether the bigger gap, a launch read made before the coin was a contender (never seeded), is worth anything.

**F3. Persist `rereads` and `deepRead` in LaunchRead. ≤~1k a day (_inferred_), ≤$0.15 a month.**

- **Change.** Add the two columns (a migration with guarded adds) and read them in `loadStored` (`launchSnipers.ts:420-432`) and `launchReadStore.ts`.
- **Identical data.** The back-off and the one-deep-read rule already intend this. A restart currently breaks it (403-404).
- **Test.** Load a stored deep-read entry with wash unknown; assert `wantsDeepRead` is false and `incompleteRetryMs` uses the stored count.

**F4. Drop the hand-off row for samples.** This saves 0 credits; it is storage only (~270 lingering rows). Skip `keepHandoff` when `p.coin.reason === "sample"` (`tradeTapeJob.ts:1081`). Candles are unchanged.

**Not a saving: liveTape in-flight dedupe or whole-page reuse.** The lane is ceiling-bound, so this yields 0 credits.

## 4. Tradeoffs

**T1. Busy coins: a signatures probe, plus a launch side capped at 3 full pages. ≈17-23k a day, $2.6-3.5 a month.**

- **Change.**
  - In the from-launch read, after page 3, read one or two gTFA signature pages (limit 1000, same filters, blockTime ≥ page 3's end).
  - Run `heliusPagesLeft` on the 100-signature slices.
  - Hand busy coins off at once with 3 pages kept.
- **Saves** ≈(13.6 − 3 − 1.5) ≈ 9 pages for each of ≥224 busy coins (≈2,000 pages). Non-busy called coins pay +1-2 probe pages each (≈198 × 1.3 ≈ 260 pages). Net ≈1.7-2.3k pages a day.
- **Cost:**
  - Early buyers from transaction 301 to ~1,000 of every busy coin, i.e. wallet-book early-2x/early-4x rows (`walletRiskJob.ts:107`).
  - Fewer whole tapes, because the newest read meets a hand-off less often.
  - These are exactly the rows the 2026-11-01 data-uses evaluation asked to keep (`tradeTapeJob.ts:1099-1105`).
- **Recommendation: do not ship** without first counting how many early credits come from launch-side trades past the first 300.

**T2. Busy samples: skip them with a probe. ≈2.3k a day net, ≈$0.35 a month.**

- **Change.** For `reason: "sample"`, read signature page 1 (and page 2 if needed) before any full page. Mark `helius:busy` when the exact `heliusPagesLeft` test fires by page 20.
- **Credits.** 303.8 pages, minus ≈44 probe pages for busy samples, minus ≈27 extra probe pages for done samples, leaves ≈233 pages.
- **Cost.** About 27 uncalled coins a day lose their launch-side 1-s candles (UX), unless chain fill, which is cap-bound, reads them.
- **Recommendation: ship** if the owner accepts the candle loss; it is otherwise data-identical. Test: a fixture coin busy at page 10 is marked busy after one signature call, and the quota is still counted.

**T3. liveTape ceiling (`LIVE_TAPE_PAGES_PER_CYCLE` 10).**

- Each page a minute is 14,400 credits a day ($2.19 a month), shared with the logs feed.
- The queue is 167 coins against 10 pages a minute. Decisions with a page under 5 min old: 4,625/5,094 = 90.8% [90.0, 91.6].
- Lowering the ceiling costs freshness. **Recommendation: keep**, under the owner's 3-minute live-tape rule.
- Slowing re-reads only in the 60-min post-event window (`env.ts:878-882`) also buys coverage, not credits, unless the ceiling drops. The share of such re-reads is unmeasured.

**T4. Read the curve or pool address instead of the mint (liveTape and tape). Potentially tens of thousands of credits a day; unmeasured.**

- Mint pages carry ~34-59 trades per 100 transactions.
- **Cost:**
  - Transfers would be lost. They are kept today at 0 SOL (`tradeTape.ts` `tradesFromChainTransactions`) and move holdings at the anchor.
  - Trades on other venues would be lost.
  - Graduated coins have several pools.
- **Recommendation: measure first** (open question 5). It changes model inputs.

**T5. Newest-first lane.**

- It is cap-bound at 6 pages a run.
- Going from `HELIUS_NEWEST_MAX_PAGES` 30 to 20 saves **0 credits** while the backlog lasts. It reads ~50% more busy coins at 2,000 trades each instead of 3,000. That may suit the owner's "the trade tape reads every called coin" decision better.
- Cutting the lane's share (6 → 4 a run) would save 28.8k a day ($4.4 a month). That conflicts with the 11-27 decision, so it is **not proposed**.

**T6. Chain fill: skip coins pending a tape.** 0 credits unless `CANDLE_CHAIN_FILL_CREDITS_PER_DAY` drops; the 1-s chart then arrives later. Not recommended.

## 5. Open questions

1. **Seed hit rate.** Compare `seeded` in the worker's "trade tapes read" log lines (run meta, `tradeTapeJob.ts:1414-1429`) for a day against from-launch starts (done + handedOff). This sizes F2 and the bigger non-contender gap.
2. **Snipers pages by reason.** Add heartbeat counters for pages 1/2/3, deep reads and incomplete re-reads. This settles the ≈3.1 calls per launch (_inferred_).
3. **Closing ATA waste.** Log the derived-ATA reads per run for a day. This pins F1 within 1.7-6.6k.
4. **Busy called coins never reached** by the newest lane within the 10-day lookback, and the 299 `helius:failed` coins from 12-12. Query TokenTradeTape (`source in (helius:busy, helius:failed)`, `status failed`, call older than 10 days). Each unreached busy coin spent ~13 launch-side pages for candles only. If the count is large, the owner's "read every called coin" decision is not being met.
5. **Non-trade share of mint pages.** Classify a local sample of mint pages by program. This sizes T4.
6. **Does the newest lane stay cap-bound all day?** An hourly `heliusNewestPages` series, or the log lines, would show it.
7. **Partial-tape candle cover across the unread gap** (Q6). Check `chainCandles.ts`.

## 6. Where the brief is off

- The `called/helius:busy/failed` rows (74 a day, 3 calls each) are Pump.fun-lane failures, not Helius pages.
- Busy called coins' launch-side pages are kept and used (hand-off), not thrown away. They are wasted only for coins the newest lane never reaches, and for samples.
- entry-fast-path/snipers gTFA is 12,990. The brief's 13,779 includes 789 gMA.
- The 167-credit closing run is the balance working as designed; the daily total equals the cap within 0.5%.
- liveTape is ceiling-bound once the logs feed is counted. Its ~6.7 pages a minute is the gTFA share of a full 10-page bucket, not spare room.
