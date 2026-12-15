# What each Helius-backed model input family is worth to the models

Topic: how much accuracy each family of Helius-backed model inputs buys, so the owner can weigh
credits against it. Repo read at `1156b00` (tree identical to `a712d25`; the brief's `2297c14` plus
PR #1498). Nothing in either repo was changed. Scripts and outputs: `findings/model_value/`
(full path `/tmp/claude-0/s/807032852421/scratchpad/audit/findings/model_value/`).

## 0. Headline

- **No single Helius family has a measurable model-input value.** In a walk-forward test of the
  production GBDT recipe over 12-06..12-15 (6,922 decision rows, 1,037 wins), dropping any one
  family moves AUC by under 0.004 and the top-5% / top-20% 2x rate by under 2.1 points. Every
  one of those intervals contains zero. Reseeding the base model alone moves AUC by 0.002 and the
  top 5% by 0.3 points.
- **All Helius inputs dropped together:** AUC does not fall (0.627 without them, 0.620 with). The
  top-20% rate does not fall either (21.6% against 20.9%). Only the top 5% drops: 23.1% to 18.2%
  (81 to 64 wins of 351). The paired 95% interval for that drop is -0.6 to +8.5 points. The base
  model was ahead on 7 days and tied on 3.
- **That top-5% effect comes from the two flow tapes together, not from the holder families.**
  Dropping the live tape and the curve tape together costs +4.6 points [-0.6, +8.3]. Dropping
  either one alone costs nothing measurable (+2.6 [-1.7, +5.7] and +1.4 [-2.8, +4.3]), so for the
  models each mostly stands in for the other (_inferred_ from those three runs). Dropping the
  wallets, linked, snipers and wallet-book families together costs nothing at all (-2.0 points
  [-4.8, +2.3]; AUC +0.005 better without them).
- **The Helius inputs do carry signal on their own.** A model on the Helius inputs alone reaches
  AUC 0.595, but beside the other inputs most of that is already known (_inferred_ from the
  drops above). For scale, Jupiter's 19 inputs are worth more AUC
  (+0.0075 [-0.0001, +0.0149]) than any Helius family.
- **Most of these reads are not optional for other reasons.** The wallet checks gate every
  decision (`curator.ts:359-363`, `scanJob.ts:831-840`). Wallets, linked and snipers feed the
  safety screen (`rugScreen.ts:186-262`). The curve tape grades 71.5% of training labels. On
  12-12, while credits were out (04:30-15:19), the scan banked **zero** decision rows. Taking an
  input out of the models saves no credits unless its read also stops.
- Owner decision on record (11-11): the Helius-backed model inputs stay. This file adds fresh
  measured evidence only. It proposes no change against that decision.

## 1. What production trains on (and what this replica copies)

| Item        | Production                                                                                                                                                                                                                                                                                                          | Source                                                                           | Replica                                                                                                                                                                                                                                                                                                                                                            |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Rows        | finalized `event` rows in a 21-day window, plus `hourly` background rows up to the 100k cap. `match`/`emission` rows never train ("training on them would teach someone's selection")                                                                                                                               | `curatorTrainingJob.ts:1105-1160` (quote at 1117), `env.ts:969,979`              | `event` rows only: the export has no `hourly` rows (see 6.4)                                                                                                                                                                                                                                                                                                       |
| Row filters | age <= 180 min; outage-tainted rows out; `trainingGradeOf` (a rule-3 row with a rule-4 re-grade becomes rule 4); `trainsOnLabelRule` (rule >= 4); pre-fee-wallet Stonks rows out; `maskKnownBadInputs`, `maskTokenSageXReuseLoss`; `passesWalletSafetyCuts`; `withLaunchAge`; `applyClockFeatures`; `isDecisionRow` | `curatorTrainingJob.ts:1587-1770`; `dataOutages.ts:224-237`; `labels.ts:217-235` | the same functions, imported from the repo's source (`prep_rows.mts`). Outages are the two listed in `/health/worker` (12-12 04:30-15:19 credits-out; 12-13 17:30-12-14 07:00 "recorded"). `Token.launchedAt` is not in the export (passed null; it matters only for rows before 2026-10-16 19:30, `features.ts:1670,1698-1716`, none of which are in this window) |
| Label       | `isWin` = `labelValue > 0`: a clean 2x within 15 min before the -50% stop                                                                                                                                                                                                                                           | `labels.ts:338`, `labels.ts:1-23`                                                | the same; it agrees with `hit2xIn15m` on 99.3% of rows (the rest are re-grades)                                                                                                                                                                                                                                                                                    |
| Inputs      | market seats: `MARKET_LEARNER_FEATURE_NAMES`, 169 of the 365 recorded inputs                                                                                                                                                                                                                                        | `features.ts:1224`, `boosting.ts:1090`                                           | the same 169, dumped from source (`dump_feature_lists.mts`)                                                                                                                                                                                                                                                                                                        |
| Learner     | GBDT: depth 3, lr 0.05, <= 300 trees, min leaf 30, l2 1, row/feature sample 0.8, 32 bins, early stop on the newest 20% (token-disjoint, patience 30), 3-seed bag                                                                                                                                                    | `boosting.ts:177-196,1096-1100`                                                  | LightGBM with the same settings; 9-seed bag (a 3-seed run agrees, 6.1)                                                                                                                                                                                                                                                                                             |
| Weights     | recency half-life 14 d x run weight 0.5 per doubling past 2x                                                                                                                                                                                                                                                        | `trainer.ts:136-157`, `labels.ts:386`, `env.ts:993,1066`                         | the same (run doublings from `labelValue`)                                                                                                                                                                                                                                                                                                                         |

Kept rows: 14,889 of 15,763 event rows (785 outage, 51 label rule, 22 safety cut, 16 not final).
Base rate 15.4%.

**Sanity check (`prod_compare.md`).** On the 5,937 test rows that carry stored seat scores, the
replica ranks at least as well as the live seats did. Mean daily AUC: replica 0.611; Trees 0.587,
Blend 0.598, Forest 0.582, Linear 0.579, scan score 0.603. Top 5%: replica 22.5% (68/302); Trees
20.9%, scan score 22.2%.

## 2. Feature to data-source family (365 recorded inputs; 169 read by the market seats)

`families.py` holds the full list. "Learner" counts the inputs in `MARKET_LEARNER_FEATURE_NAMES`.

| Family                                                           | Helius?                                    | Code that computes it                                                                                                                                                                                                                           | Recorded / learner inputs | Learner inputs                                                                                                                                                                                                                                        |
| ---------------------------------------------------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------: | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| wallets: Empty and Fresh on the top holders                      | yes                                        | `scanSignals.ts:332-358`; `scanJob.ts:3119-3140` (`withApiFeature("wallets")`: `resolveEarliestActivity` = getSignaturesForAddress, `resolveWalletHoldings` = getTokenAccountsByOwnerV2 + gMA); `features.ts:2536-2542`                         |                     4 / 2 | freshTop10WalletPct, emptyTop10WalletPct                                                                                                                                                                                                              |
| linked: funders of the top 25                                    | yes                                        | `scanJob.ts:2583-2597` (`startLinkedWalletStage`); `scanSignals.ts:530-552, 677-689`; `features.ts:94-140, 231-267`                                                                                                                             |                   17 / 13 | linked* (6), cexFundedPct, cexFundedCount, sameTimeFundedPct, sameTimeClusterCount, bundledWalletCount, kolBundledPct, bundledSupplyPct                                                                                                               |
| snipers: the launch read                                         | yes                                        | `scanJob.ts:2540` (`startSniperStage`, gTFA + gMA); `scanJob.ts:1140-1230` (`withLaunchSnipers`, `withBlockZero`); `scanSignals.ts:360`; `scanJob.ts:3229-3232` (`launchBuyers`)                                                                |                   26 / 15 | blockZero* (3), washSoldPct2/washRebuyers2/washHeldPct2, firstBuyersSupplyPct, launchBundledBuyers, devBuySupplyPct, freshLaunchBuyerPct, firstBuyersSeen, firstBuyersHoldingCut, sniperTop10WalletPct, sniperTopHolderCount, sniperTopHoldersChecked |
| walletBook: trade-tape wallet scores on holders and first buyers | yes (the trade tape)                       | `scanSignals.ts:776-806` (`walletRiskSignals`); books from `walletRiskJob.ts:121` (`FROM "TokenTradeTape"`), filled by `tradeTapeJob.ts:38-62` (gTFA)                                                                                           |                    12 / 6 | walletRiskTop10Max, walletRiskScoredTop10, walletWinTop10Max, walletWinFirstBuyersMean, walletWinHighSupplyPct, knownWinnerFirstBuyers                                                                                                                |
| liveTapeFlow: the newest trades before the decision              | yes                                        | `scanJob.ts:2600-2614` (`startLiveTapeStage`, gTFA); `scanJob.ts:3904-3918` (5m flow from the live tape: "on PumpPortal's free tier that is every coin"); `tapeLogsFeed.ts:14-36` (logsSubscribe keeps the page current); `features.ts:491-574` |                   35 / 22 | uniqueBuyers5m, topBuyerShare5m, newBuyerShare5m, netFlow5mToMcap, tradesPerMin5m, shape* (17)                                                                                                                                                        |
| liveTapeBooks: live-page buyers read through the wallet books    | yes (live tape and trade tape)             | `scanSignals.ts:706-770` (`withLiveFlags`); `scanJob.ts:2905-2960`                                                                                                                                                                              |                   43 / 12 | cleanWinner* (6), recentBuyersOwn2xMean, recentBuyersRead, walletScoreRecentBuyersScored, winnerRecentBuyers, winnerRecentSellers, kolRecentBuyers                                                                                                    |
| curveTape                                                        | yes                                        | `scanJob.ts:3941` (`curvePathOf`); worker `jobs/curveTape.ts:22-60` (accountSubscribe + gMA seeds, polls and checks); `features.ts:383-398`                                                                                                     |                   14 / 14 | curve*                                                                                                                                                                                                                                                |
| holderList: top-holder concentration                             | mixed                                      | RugCheck's list, replaced by the chain's top 25 when read: `scanSignals.ts:101-210`, `rugcheck.ts:104-121`, `scanJob.ts:2236-2332`; holder-socket balances `holderTransfers.ts:155-158`                                                         |                     4 / 2 | top10HolderPct, top10WalletsChecked                                                                                                                                                                                                                   |
| devLaunch                                                        | indirect (no Helius call at decision time) | `devLaunchBook.ts:17-60` (DB tables); `devLaunchRiskJob.ts:96-167` (Token.creator, outcomes, `WalletFunder` filled by the linked reads)                                                                                                         |                     7 / 7 | devLaunch*                                                                                                                                                                                                                                            |
| RugCheck holders                                                 | no                                         | `enrich.ts:66-112`, `rugcheck.ts:452`, `features.ts:2500-2534`                                                                                                                                                                                  |                     5 / 0 | (all retired)                                                                                                                                                                                                                                         |
| Jupiter quote                                                    | no                                         | `features.ts:2740-2772`                                                                                                                                                                                                                         |                   20 / 19 | freshGapPct, jup* ...                                                                                                                                                                                                                                 |
| TokenSage ns*                                                    | no                                         | `features.ts:1188, 1224-1227`                                                                                                                                                                                                                   |                   97 / 24 |                                                                                                                                                                                                                                                       |
| DexScreener market and clock                                     | no                                         | `features.ts:2511-2528`, `clockFeatures.ts:37-55`                                                                                                                                                                                               |                   43 / 21 |                                                                                                                                                                                                                                                       |
| scan price path, mkt*, ctx*                                      | no                                         | `scanJob.ts:3929-3940`, `features.ts:1964`                                                                                                                                                                                                      |                   21 / 11 |                                                                                                                                                                                                                                                       |
| other (legacy scores, text, Pump.fun facts)                      | no                                         | `features.ts:2638-2643`; `scanJob.ts:2376-2437`                                                                                                                                                                                                 |                    17 / 1 | preBondSeconds                                                                                                                                                                                                                                        |

Helius-backed learner inputs: **84 of 169** (plus 2 mixed and 7 indirect).

**Corrections to the brief's grouping** (the code wins):

- `freshGapPct` is not a wallet input. It is Jupiter's quote over the scan price
  (`features.ts:2755`).
- `cexFunded*` comes from the linked (funder) reads (`scanSignals.ts:552`), not the wallet-balance
  reads.
- `holderCount` and `holderGrowth*` are RugCheck's count (`enrich.ts:66-93`, `rugcheck.ts:452`),
  not the holder stream, and all of them are retired from the learners (`features.ts:1005-1020`).
- What the holder socket actually feeds:
  - the transfer reading (`transferredSupplyPct`, `transferWalletCount`). It is retired, and it
    reads 0% filled on event rows in the 6 h stats.
  - balance updates on the chain top-25 lists (`holderTransfers.ts:155-158`).
- `cohortCreatorLinked` is a live-tape reading (`scanSignals.ts:727-731`) and is recorded only.
- `knownWinner/DumperFirstBuyers` are wallet-book scores on the launch read's buyers. Only
  `knownWinnerFirstBuyers` is a learner input.

## 3. Credits per family, and what else each read is for

Credits come from `family_credits.py` on `raw/helius_20261215T172525Z.json`. $ a month = credits
a day x 30.4 x $5 / 1M, and is billed only above the 10M plan line.

| Family                                          | Meter labels                                                                                                         | Credits 12-14 | Mean 12-08..14 excl. 12-12 | $/month | Other consumers (not model inputs)                                                                                                                                                                                                     |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------: | -------------------------: | ------: | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| wallets                                         | scan/wallets, entry-fast-path/wallets, scan/walletBackfill                                                           |       122,198 |                    121,610 |    18.5 | decisions wait for it however long it takes (`curator.ts:359-363`, `scanJob.ts:831-840`); Empty/Fresh screen cuts (`rugScreen.ts:141-148, 186-262`); user filters (`scanJob.ts:2619-2624`); owner decision "Empty fresh within 10 min" |
| linked                                          | scan/linkedWallets, entry-fast-path/linkedWallets                                                                    |        84,931 |                     86,246 |    13.1 | screen cuts on linked count and CEX-funded (`rugScreen.ts:158-168, 241-262`); bounded decision wait (`scanJob.ts:783-797`); filters (`scanJob.ts:2561-2574`); bubble maps                                                              |
| snipers                                         | scan/snipers, entry-fast-path/snipers, scan/launchBuyers, entry-fast-path/launchBuyers                               |        61,949 |                     61,462 |     9.3 | Block 0 screen cut (`rugScreen.ts:180-232`); decision wait (`scanJob.ts:815-829`); scan score's holder part (`scorer.ts:357`); dev holding (`scanJob.ts:1172-1181`)                                                                    |
| liveTape (pages + tape-logs socket)             | scan/liveTape, entry-fast-path/liveTape, stream/.../tape-logs                                                        |       144,404 |                    149,845 |    22.8 | the Winners seat decides only on moments with the tape (`contestants.ts:1065`); owner decision "live tape within 3 min"                                                                                                                |
| curveTape (gMA round + curves socket)           | worker-scanner's own getMultipleAccounts (unlabelled before #1498), stream/.../curves, curve-tape/* (#1498's labels) |        67,851 |                     68,622 |    10.4 | grades 71.5% of training labels (section 5); fill target; charts                                                                                                                                                                       |
| tradeTape (wallet books)                        | trade-tape                                                                                                           |       157,609 |                    155,382 |    23.6 | wallet labels and books; stopCause on 4,765 event rows (display; no trainer read); owner decision "reads every called coin"                                                                                                            |
| holderList (chain top holders + holders socket) | scan/onChainHolders, entry-fast-path/onChainHolders, stream/.../holders, scan/staleHolderLists                       |        17,751 |                     12,378 |     1.9 | screen concentration cuts; bubble maps                                                                                                                                                                                                 |

## 4. Walk-forward family ablation (step 2)

Method:

- 10 folds. Test day d runs from 12-06 to 12-15. Each fold trains on every kept row before d,
  less the tokens that appear on d.
- Test days have 410-935 rows each (training folds 7,961-14,415 rows, `ablation_run_9seed.json`
  meta). 12-12, 12-13 and 12-14 are thinned by the outage exclusion, as production's own rows
  are; 12-15 is a part day.
- Precision is the 2x rate in each day's top 5% / top 20% of scores, pooled over the days
  (k = 351 / 1,387).
- Intervals:
  - AUC and drops: 2,000 paired bootstrap draws of test rows within each day. Both models are
    scored on the same draw.
  - Absolute top-k rates: Wilson 95%.
- A drop is base minus ablation. **Positive means the family helps.**
- Files: `ablation.py`, `evaluate.py`, `eval_table_9seed.md`, `eval_table_extra.md`.

| Config (9-seed bag)                                         |          Inputs removed | AUC [95%]                     | top 5% 2x (wins/351)          | top 20% 2x (wins/1387)        | AUC drop [95%]             | top-5% drop, pts [95%] | top-20% drop, pts [95%] |
| ----------------------------------------------------------- | ----------------------: | ----------------------------- | ----------------------------- | ----------------------------- | -------------------------- | ---------------------- | ----------------------- |
| **base** (169 inputs)                                       |                       0 | 0.620 [0.603-0.637]           | 23.1% (81) [19.0-27.8]        | 20.9% (290) [18.9-23.1]       |                            |                        |                         |
| - wallets                                                   |                       2 | 0.621                         | 23.1% (81)                    | 20.8% (289)                   | -0.0014 [-0.0038, +0.0011] | +0.0 [-2.6, +2.3]      | +0.1 [-0.8, +1.0]       |
| - linked                                                    |                      13 | 0.620                         | 23.9% (84)                    | 21.1% (292)                   | +0.0000 [-0.0040, +0.0040] | -0.9 [-4.0, +2.6]      | -0.1 [-1.1, +1.2]       |
| - snipers                                                   |                      15 | 0.621                         | 23.4% (82)                    | 20.7% (287)                   | -0.0012 [-0.0044, +0.0022] | -0.3 [-2.3, +3.4]      | +0.2 [-0.6, +1.4]       |
| - walletBook                                                |                       6 | 0.622                         | 25.1% (88)                    | 20.8% (288)                   | -0.0021 [-0.0051, +0.0006] | -2.0 [-4.6, +1.1]      | +0.1 [-0.6, +1.3]       |
| - liveTapeFlow                                              |                      22 | 0.624                         | 21.9% (77)                    | 20.5% (284)                   | -0.0037 [-0.0086, +0.0010] | +1.1 [-3.1, +4.3]      | +0.4 [-0.8, +1.6]       |
| - liveTapeBooks                                             |                      12 | 0.622                         | 23.1% (81)                    | 21.0% (291)                   | -0.0023 [-0.0053, +0.0008] | +0.0 [-2.3, +3.1]      | -0.1 [-1.0, +1.1]       |
| - liveTape (flow + books)                                   |                      34 | 0.626                         | 20.5% (72)                    | 20.5% (285)                   | -0.0058 [-0.0110, -0.0008] | +2.6 [-1.7, +5.7]      | +0.4 [-0.9, +1.7]       |
| - curveTape                                                 |                      14 | 0.619                         | 21.7% (76)                    | 19.8% (274)                   | +0.0010 [-0.0043, +0.0060] | +1.4 [-2.8, +4.3]      | +1.2 [-0.5, +2.2]       |
| - trade-tape inputs (walletBook + liveTapeBooks)            |                      18 | 0.621                         | 23.6% (83)                    | 21.3% (296)                   | -0.0007 [-0.0042, +0.0026] | -0.6 [-3.7, +2.0]      | -0.4 [-1.2, +0.8]       |
| - holderList (mixed)                                        |                       2 | 0.621                         | 23.9% (84)                    | 20.4% (283)                   | -0.0006 [-0.0032, +0.0020] | -0.9 [-3.7, +1.7]      | +0.5 [-0.4, +1.4]       |
| - devLaunch (indirect)                                      |                       7 | 0.620                         | 24.2% (85)                    | 21.4% (297)                   | +0.0002 [-0.0027, +0.0034] | -1.1 [-3.4, +2.3]      | -0.5 [-1.2, +0.8]       |
| - holder families (wallets + linked + snipers + walletBook) |                      36 | 0.625                         | 25.1% (88)                    | 21.1% (292)                   | -0.0049 [-0.0104, +0.0003] | -2.0 [-4.8, +2.3]      | -0.1 [-1.2, +1.3]       |
| - flow families (liveTape + curveTape)                      |                      48 | 0.623                         | 18.5% (65)                    | 20.8% (289)                   | -0.0025 [-0.0095, +0.0044] | **+4.6 [-0.6, +8.3]**  | +0.1 [-1.5, +1.6]       |
| - liveTapeFlow + curveTape                                  |                      36 | 0.621                         | 19.1% (67)                    | 20.4% (283)                   | -0.0006 [-0.0076, +0.0061] | +4.0 [-1.1, +7.4]      | +0.5 [-0.6, +2.2]       |
| **- all Helius (pure)**                                     |                      84 | 0.627                         | 18.2% (64) [14.5-22.6]        | 21.6% (299)                   | -0.0065 [-0.0149, +0.0017] | **+4.8 [-0.6, +8.5]**  | -0.6 [-2.0, +1.2]       |
| - all Helius + mixed + indirect                             |                      93 | 0.625                         | 18.5% (65)                    | 21.0% (291)                   | -0.0047 [-0.0131, +0.0031] | +4.6 [+0.0, +9.4]      | -0.1 [-1.4, +1.6]       |
| reference: - TokenSage                                      |                      24 | 0.623                         | 22.8% (80)                    | 20.2% (280)                   | -0.0028 [-0.0057, +0.0002] | +0.3 [-2.8, +3.4]      | +0.7 [-0.5, +1.6]       |
| reference: - Jupiter                                        |                      19 | 0.613                         | 24.8% (87)                    | 20.2% (280)                   | +0.0075 [-0.0001, +0.0149] | -1.7 [-5.1, +2.6]      | +0.7 [-0.7, +2.1]       |
| only Helius (84 inputs, nothing else)                       |                keeps 84 | 0.595 [0.577-0.612]           | 18.8% (66)                    | 19.1% (265)                   | +0.025 [+0.013, +0.037]    | +4.3 [-0.9, +8.5]      | +1.8 [-0.2, +3.7]       |
| only liveTapeFlow / curveTape / snipers / linked            | keeps 22 / 14 / 15 / 13 | 0.577 / 0.594 / 0.580 / 0.548 | 22.2% / 19.9% / 19.7% / 15.1% | 19.8% / 21.2% / 18.9% / 17.2% |                            |                        |                         |

How to read this:

- **Noise floor.** Reseeding the base model (a different 3-seed bag, `eval_table.md`) moved AUC by
  0.0017 and top-5% by 0.3 points.
- **Detectable sizes.** Over 10 days the paired intervals are about +/-0.003 to 0.008 AUC,
  +/-3 to 4.5 points at the top 5% (k = 351), and +/-1 to 1.5 points at the top 20%. Any single
  family's effect is smaller than those.
- **The one consistent effect.** It is the top 5% losing about 4.6-4.8 points when the live tape
  and the curve tape both go: base was ahead on 7 of 10 days and tied on 3 for the all-Helius
  drop (`eval_results_9seed.json` per_day). An earlier 3-seed run gave the same, +4.0
  [-1.1, +8.3]. It sits at the edge of noise. It does not show in AUC or at the top 20%.
- **The holder families' inputs add nothing to the models.** Dropping wallets, linked, snipers and
  the wallet book together leaves every metric the same or better. Their worth is in the screen
  and the decision gate, which this test does not measure.
- **Flat individual inputs.** On their own, the most separating Helius inputs are
  tradesPerMin5m 0.583, shapeBuys1m 0.580, kolBundledPct 0.560, walletRiskTop10Max 0.559 and
  firstBuyersHoldingCut 0.558 (`univariate.md`). The six clean-winner readings sit at 0.476-0.503,
  freshTop10WalletPct at 0.497, linkedCreatorPct at 0.506 and devLaunch* at 0.491-0.510.

## 5. Missing rates per family per day (step 3)

From `missingness.md`. "Absent" means every learner input of the family is null, on all
finalized event rows, before masks.

| Day                  |    rows | wallets | linked | snipers | walletBook | liveTapeFlow | liveTapeBooks | curveTape | holderList | devLaunch |
| -------------------- | ------: | ------: | -----: | ------: | ---------: | -----------: | ------------: | --------: | ---------: | --------: |
| 11-24..12-03 (range) | 617-856 |       0 |      0 | 1.2-2.7 |          0 |    18.8-37.6 |     15.9-32.6 | 27.9-45.0 |          0 |     0-7.3 |
| 12-04                |     547 |       0 |      0 |     1.8 |          0 |         11.5 |           6.4 |      29.6 |          0 |       0.4 |
| 12-05                |     475 |       0 |      0 |     2.3 |          0 |          9.1 |           5.5 |      33.1 |          0 |         0 |
| 12-06                |     800 |       0 |      0 |     2.8 |          0 |          9.6 |           7.2 |      19.0 |          0 |         0 |
| 12-07                |     859 |       0 |      0 |     1.6 |          0 |          7.3 |           4.8 |      16.5 |          0 |       0.5 |
| 12-08                |     833 |       0 |      0 |     2.2 |          0 |          7.6 |           4.8 |      19.8 |          0 |       0.5 |
| 12-09                |     781 |       0 |      0 |     1.7 |          0 |         11.7 |           7.0 |      18.7 |          0 |       0.6 |
| 12-10                |     942 |       0 |      0 |     3.6 |          0 |         11.5 |           7.3 |      22.6 |          0 |       0.5 |
| 12-11                |     853 |       0 |      0 |     1.9 |          0 |          8.0 |           6.3 |      21.6 |          0 |       0.2 |
| 12-12                |     527 |       0 |      0 |     1.7 |          0 |         11.8 |           8.2 |      21.3 |          0 |       0.2 |
| 12-13                |     896 |       0 |      0 |     1.0 |          0 |          9.9 |           7.4 |      18.8 |          0 |       0.2 |
| 12-14                |     789 |       0 |      0 |     0.8 |          0 |          4.9 |           4.2 |      21.3 |          0 |       0.5 |
| 12-15 (part)         |     470 |       0 |      0 |     1.7 |          0 |          5.1 |           3.2 |      30.0 |          0 |         0 |

- **Gating families are never absent on decision rows.** Wallets, linked, walletBook and
  holderList read 0% absent because a decision is not banked without them.
- **12-12 credits-out, 04:30-15:19:** **0 event rows**. With Helius out the scan made no
  decisions at all, so there is no natural experiment of "deciding without Helius".
- **Live tape absence fell** from 19-38% (11-24..12-03) to 5-12% from 12-04.
- **Curve tape** is absent on 16.5-45% of rows: coins the tape was not following at the
  decision. The reasons are not broken down here; age explains part of it (all 1,700 kept rows at
  30 minutes or older have none).

Does a missing family predict the label? On the training rows:

| Family        | absent rows | 2x absent [95%]   | 2x present [95%]  | AUC of "absent" alone |
| ------------- | ----------: | ----------------- | ----------------- | --------------------: |
| snipers       |         308 | 10.7% [7.7-14.7]  | 15.5% [15.0-16.1] |                 0.496 |
| liveTapeFlow  |       2,599 | 13.7% [12.5-15.1] | 15.8% [15.2-16.5] |                 0.489 |
| liveTapeBooks |       2,079 | 14.8% [13.4-16.4] | 15.5% [14.9-16.2] |                 0.497 |
| curveTape     |       4,217 | 9.7% [8.9-10.7]   | 17.7% [17.0-18.4] |                 0.438 |
| devLaunch     |         100 | 6.0% [2.8-12.5]   | 15.5% [14.9-16.1] |                 0.498 |

- **Live tape:** missingness says nothing once age is held. Under 5 minutes old, 16.9% absent
  against 17.5% present.
- **Curve tape:** missingness does carry signal, mostly as age and venue. Under 5 minutes old it
  still reads 12.4% [10.7-14.3] absent against 18.2% [17.4-19.0] present. A young coin with no
  curve tape is a non-Pump.fun or unfollowed curve. A GBDT learns this from the missing values.

## 6. Train/serve skew (step 4)

### 6.1 `raw/stats_ops_trainer_inputs_20261215T173814Z.json`

- **What it is.** The run fit at 2026-12-15 17:37:59 UTC: 41 fits, 29 of them guarded, 27
  inputs held across them. The onset guard holds an input while its fill on the exam span and on
  the newest rows disagree (`featureOnset.ts:1-31`; summary in
  `apps/api/src/routes/statsDiagnostics.ts:408-450`).
  - "waiting" means new and filling in.
  - "fading" means going dead.
  - The guard runs over every recorded input (`trainingRun.ts:382`, `CANDIDATE_FEATURE_NAMES`),
    so some held inputs are retired ones that no market seat reads anyway.
- **Helius market-learner inputs held:** washSoldPct2 / washRebuyers2 / washHeldPct2 (snipers),
  waiting, fill 23.1% to 98.2%, in one seat. That seat fit without them this run.
- **Helius inputs held that are retired (no seat effect):**
  - blockOne* (snipers), waiting, 25% to 100%, one seat.
  - The nine TRADE_FLIP shape* inputs (live tape), waiting, 13.5-18.9% to 66.5-94.4%, 29 seats.
  - earlyBuyer* and devSoldShare, about 7% and 2.5% on both spans (no source fills them).
- **Non-Helius inputs fading:**
  - market-learner inputs: volumeAccel, px5mFullPct and jupPx5mFullPct (12.7-14% to 3.5-4.4%,
    one seat each), and nsHeat* (4.5% to 2.9%, 28 seats)
  - retired: path*
- **Verdict.** No Helius input is fading. No onset skew shows for the Helius inputs the seats
  read today.

### 6.2 `raw/stats_features_20261215T173814Z.json`

Window 2026-12-15 11:38-17:38 UTC (176 event, 562 hourly, 85 entry, 419 match rows). Mean fill
of each family's market-learner inputs, in % (`skew_fill.py`, output `skew_fill.md`):

| Family        | event (served decisions) | hourly (background training rows) | entry | match |
| ------------- | -----------------------: | --------------------------------: | ----: | ----: |
| wallets       |                    100.0 |                              79.5 | 100.0 |  82.3 |
| linked        |                    100.0 |                              96.0 | 100.0 |  85.8 |
| snipers       |                     96.2 |                              92.9 |  91.9 |  75.8 |
| walletBook    |                     98.7 |                              92.8 |  97.6 |  54.2 |
| liveTapeFlow  |                     86.5 |                              50.5 |  94.1 |  46.9 |
| liveTapeBooks |                     89.0 |                              64.0 |  94.2 |  48.5 |
| curveTape     |                     49.2 |                              24.4 |  50.1 |  26.6 |
| holderList    |                    100.0 |                             100.0 | 100.0 |  77.7 |
| devLaunch     |                     95.7 |                              91.1 |  96.8 |  52.6 |

- **This is the real skew.** Production trains on event rows plus hourly rows, about 3x as many
  in this window (562 against 176). On hourly rows the live tape is half absent and the wallet checks a fifth absent. On the
  decision rows the models score, the live tape is 86-89% present and the wallet checks 100%.
- **Why it happens.**
  - The live tape queues only contenders and held alerts by default (`env.ts:590-601`,
    `LIVE_TAPE_ALL_SCORED` false).
  - The hourly lane bounds its wait for the wallet checks; the decision lane waits however long
    it takes (`scanJob.ts:831-842`).
- **What the models can learn from it.** "Live tape absent" partly means "background row".
- The replica trains on event rows only, so it is free of this skew. It cannot say how much the
  skew costs production (open question 1).
- "Dead" on event rows in the 6 h window: transferredSupplyPct, transferWalletCount (the holder
  socket's transfer reading) and launchSameSizeWallets. All are recorded only.

### 6.3 Backfills

- `winnerFollowBackfill.ts:39,244` and `walletScoreBackfill.ts:29-31,187` rewrite trade-tape
  readings into stored rows after the fact. They skip a row that already carries the key.
- Every event row in this window carries `recentBuyersRead` and `walletScoreRecentBuyersScored`
  (13,598 values, 2,165 nulls, 0 absent). The backfills do not touch this window.

### 6.4 Not testable here

The export has no `hourly`, `entry` or `second` rows. The replica's training population is
therefore narrower than production's.

## 7. Training-only uses of Helius data (step 5)

- **The curve tape grades the labels.**
  - Rule 6 folds the curve tape's 5-second smoothed prints into the 2x, the stop and the peaks
    (`labels.ts:29-35, 75`).
  - 10,647 of the 14,889 kept training rows (**71.5%**) are rule 6, every one with curve coverage.
    Their 2x rate is 16.6% [15.9-17.3], against 12.6% [11.6-13.6] for rule 4.
  - The fill target is graded from the same tape: fillSource "tape" on 8,954 event rows and
    "bars-1s" (the tape's 1-second candles, `fillTargetBackfill.ts:13-24`; only fill columns are
    written, not the labels) on 2,869.
  - So the ~68.6k credits a day of the curve tape buy label resolution as well as 14 model inputs.
  - Without the tape a row is graded on the minute sample alone (`labels.ts:33-34`), and the 2x
    rate moves with whether the tape was watching (`env.ts:1109-1112`, which keeps rule-5 rows in
    the fit by default).
- **The trade tape is not training-only.** It builds the wallet books the scan reads live
  (walletBook, liveTapeBooks).
  - stopCause (4,765 event rows) is read by no trainer code (grep: `tradeTapeJob.ts`,
    `adminWallets.ts`, `wallets/tradeTape.ts` only).
  - Its point-in-time backfills are dormant in this window (6.3).
- **No Helius-backed input is computed only for training rows.** Every model input is built on
  the scored token at decision time (`buildCandidateFeatures`, `features.ts:2437`).

## 8. Free savings

None from this topic. Taking an input out of the models saves credits only if the read stops, and
each family's read has a consumer outside the models (section 3). The recorded-only Helius inputs
(blockOne*, mix*, cohort*, flagged*, sameSize*, TRADE_FLIP shape*, transfers) ride on reads that
are made anyway ("no new call", `features.ts:426-605`), so dropping them saves nothing.

## 9. Tradeoffs (measured; the owner decides)

### T1. Live tape (~150k a day, $22.8 a month)

- **Model value:**
  - Alone: top 5% -2.6 points [-1.7, +5.7], AUC _better_ without by 0.006 [0.001, 0.011].
  - With the curve tape also gone: top 5% -4.6 points [-0.6, +8.3].
- **Other costs of a cut:**
  - the Winners seat (it requires the tape)
  - the owner's "live tape within 3 min" freshness (on record)
  - users' order-flow figures
- **Recommendation: no change.** Record the evidence that, for the models, the live tape and the
  curve tape substitute for each other. If the owner ever revisits the 3-minute rule, the measured
  model loss from a slower or thinner live tape is within noise while the curve tape stays.

### T2. Trade tape (~155k a day, $23.6 a month)

- **Model value:** the 18 inputs that need it show none measurable: -0.6 points [-3.7, +2.0] at
  the top 5% and -0.0007 AUC. The 8 clean-winner readings are flat on their own.
- **Recommendation: no change** (owner decision 11-27, "reads every called coin"). The wallet
  books' other users (wallet labels, risk tags, KOL side) need their own audit before any cut.

### T3. Wallets, linked, snipers (~269k a day, $41 a month)

- **Model value:** none measurable (-2.0 points [-4.8, +2.3] for all four holder families
  together).
- **Recommendation:** their value is in the screen and the decision gate, a screen-rule question
  this test does not measure. Nothing to cut on model grounds.

### T4. Curve tape (~68.6k a day, $10.4 a month)

- **Model value:** alone within noise.
- **Recommendation: keep.** It is half of the one effect seen (T1), and it grades 71.5% of the
  labels.

## 10. Open questions and what would settle them

1. **How the hourly rows change this.** Production fits on event plus hourly rows, and the
   Helius-input fill differs sharply between them (6.2). Settle it by rerunning `ablation.py` on
   an export that includes `hourly` rows (same window), or by having the trainer log a per-family
   permutation importance on its own exam.
2. **Whether the top-5% flow-tape effect (+4.6 points, interval touching 0) is real.** The
   interval needs to halve: about 4x the test rows, i.e. ~40 days (_inferred_: interval width
   scales with 1/sqrt(n)). Alternatively, a live shadow
   seat could be trained without liveTape + curveTape and compared on its calls.
3. **Seat-specific dependence.** This tests the default market recipe. The Narrative seat reads
   SAFETY_FEATURES, and the Winners seat requires `recentBuyersRead`. Their loss without a family
   is untested.
4. **Outages older than 12-01.** Only the outages in `/health/worker` (12-01..12-15) were applied.
   An older one (credits out from 2026-11-22 20:24 UTC for over a day, `curatorTrainingJob.ts:1622-1624`,
   `dataOutages.ts:8`) could taint a few early 11-24 rows that look back up to 3 h.

## Scripts (all under `findings/model_value/`)

`dump_feature_lists.mts` (feature lists from source), `prep_rows.mts` (trainer row pipeline),
`families.py` (map), `ablation.py` (walk-forward; args `"1,...,9" _9seed` and `... _extra extra`),
`evaluate.py`, `prod_compare.py`, `missingness.py`, `univariate.py`, `label_sources.py`,
`family_credits.py`, `skew_fill.py` (section 6.2, output `skew_fill.md`). Python runs in `venv/` (lightgbm 4.x, scikit-learn, pandas). `event_rows.jsonl`
and `*.npz` hold production rows and stay in scratch.
