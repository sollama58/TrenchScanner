# Helius audit 2026-12: the plan (ranked savings and the frontier)

Pinned: TrenchScanner `2297c14` (code read at `1156b00`, which adds only labels), TokenSage `9896e8a`.
Every figure is credits a day on 2026-12-14 (an ordinary full day) unless marked "mean" (12-08..12-14
without the 12-12 credits-out day). $ a month = credits a day x 30.4 x $5 per million (10k a day =
$1.52 a month). Sources: `baseline.md`, `inventory.md` and the topic files in `findings/` (each has
its scripts in `scripts/`).

## 0. The shape of the bill, in one paragraph

**Base for this plan: 766k a day** (TrenchScanner 753.5k + TokenSage 12.6k on 12-14; the key is shared).
Most of the bill sits behind budgets that are spent in full: the trade tape's newest-first lane (6 of 6 pages a
run, 452 called coins waiting), live tape (100.3 credits a minute against a ceiling of 100), the shared wallet
balance budget (20 wallets a cycle, never below cap in 15 measured hours), the closing lane (21,702 against
21,600), chart fill (capped at 5k). **Inside a full budget a dedupe buys coverage, not credits**: the
bill only falls when the budget falls with it. So the free savings below are small (~5%), and almost every
large cut is a budget number, which is the owner's decision.

**Model value of the Helius inputs (measured, `findings/model_value.md`).** Walk-forward over 12-06..12-15 (6,922
decision rows, 1,037 wins; production's recipe): dropping any one Helius family moves AUC by < 0.004 and the
top-5% / top-20% 2x rate by < 2.1 points, every 95% interval containing zero. Dropping live tape and curve tape
together costs 4.6 points of top-5% 2x rate [-0.6, +8.3]. But these reads also gate decisions (on 12-12 with
credits out the scan banked zero decision rows), feed the safety screen, grade 71.5% of training labels (curve
tape) and feed the wallet book and Winners seat. Dropping an input from the models saves nothing unless its
read stops too.

**Dollars.** Developer plan ($49, 10M) with autoscaling on, cap 20M-50M extra (owner, 2026-12-15). Today ~23.3M
a month = ~$115. The whole overage is ~$66 a month; that is the most any plan can save.

| Marker        | Credits a day | Saved a day |       $ a month saved |
| ------------- | ------------: | ----------: | --------------------: |
| Today         |          766k |           0 |                     0 |
| -25%          |          575k |        191k |                   $29 |
| -50%          |          383k |        383k |                   $58 |
| 10M plan line |          330k |        436k | $66 (all the overage) |

## 1. Free savings (same data, freshness, inputs and UX)

| #                                     | Change                                                                                                                                    |                                                                                                         Credits a day |    $ a month | Status                                          |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------: | -----------: | ----------------------------------------------- |
| F0                                    | Labels: curve tape (#1498), linked line split and five unlabelled reads (labels PR)                                                       |                                                                                                                     0 |            0 | #1498 merged; labels PR open                    |
| F1                                    | TokenSage reads version 1 transactions (sollama58/TokenSage#117)                                                                          |                                              ~150 (+ restores lineage, X-reuse, wave inputs on ~15% of decided coins) |       ~$0.02 | merged (owner approved)                         |
| F2                                    | TokenSage `created_at` hint from the launch feed (#1499, `TOKENSAGE_LAUNCH_FEED_HINT`)                                                    |                                                                                                          up to ~4,500 | up to ~$0.69 | merged, flag off: owner turns it on             |
| F3                                    | Curve tape pools: pool accounts read at one shared tick, in the round's existing call (streams 2.1)                                       |                                                              ~12,000 (_inferred_ split: needs the pending-pool count) |       ~$1.82 | next PR                                         |
| F4                                    | Curve tape: fold seed and quick-check curve reads into the pool call when they fit (streams 2.2)                                          |                                                                                                               ~14,000 |       ~$2.13 | after F3                                        |
| F5                                    | Trade-tape closing: one ATA per seller, under the mint's own program (gtfa F1)                                                            | ~5,800 **only with** `TRADE_TAPE_CLOSING_CREDITS_PER_RUN` 15 -> 11 (owner env), else +35% closings for the same spend |       ~$0.88 | code is free; the cap is the owner's            |
| F6                                    | api live-trades: one shared 30 s pool tick (streams 2.4)                                                                                  |                                                                                                            ~500-1,500 |       ~$0.15 | queued                                          |
| F7                                    | api live-curve: aligned 60 s checks and 15 s card reads (streams 2.4)                                                                     |                                                                                                            ~500-1,000 |       ~$0.11 | queued                                          |
| F8                                    | Keep called coins' launch tape seeds across restarts (gtfa F2)                                                                            |                                                                                                         <=1,000-4,600 |      <=$0.70 | measure the seed hit rate first                 |
| F9                                    | Persist `rereads`/`deepRead` in LaunchRead (gtfa F3; a migration)                                                                         |                                                                                                               <=1,000 |      <=$0.15 | queued                                          |
| F10                                   | Wallet repeats: re-price a fresh row from stored balances; fast path prices the band; share in-flight reads; one SOL read (wallets F1-F4) |                                             unsized, <=~19,000 upper bound; in the shared lane only with a budget cut |           -- | needs the tier tally (I1, no read change) first |
| F11                                   | TokenSage: skip re-reading a complete copied original's curve; remember walks that cannot succeed                                         |                                                                                                              ~300-500 |       ~$0.06 | queued                                          |
| **Total sized (F1-F7, F11, central)** |                                                                                                                                           |                                                                                                    **~38,000 (5.0%)** |    **~$5.8** |                                                 |

## 2. The frontier: every further cut, in the order I would take them

Running total includes section 1's ~38k. "Cost" is what the owner gives up. Rows marked _unsized_ need the
labels/tally PRs to measure.

| #   | Cut                                                                                      |                                Credits a day | $ a month | Cost to models, freshness, UX                                                                                                         | Rec.                        | Running saved |                     Running % |
| --- | ---------------------------------------------------------------------------------------- | -------------------------------------------: | --------: | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- | ------------: | ----------------------------: |
| 1   | Free savings (section 1)                                                                 |                                       38,000 |       5.8 | none                                                                                                                                  | ship                        |           38k |                          5.0% |
| 2   | Busy samples: one signatures probe before full pages (gtfa T2)                           |                                        2,300 |      0.35 | ~27 uncalled coins a day lose launch-side 1-s candles                                                                                 | yes                         |           40k |                          5.3% |
| 3   | Wallet-name batching: flush at 100 wallets or 60 s (streams T10/wallets T8)              |                                      <=2,600 |    <=0.40 | names up to 60 s later                                                                                                                | yes, after measuring fill   |           43k |                          5.6% |
| 4   | Pools idle 5 min read every 30 s, active every 5 s (streams T2)                          |                       ~8,200 while >50 pools |      1.25 | a revived dead pool up to 30 s late on its chart and exit-lab path                                                                    | yes                         |           51k |                          6.7% |
| 5   | Curve accountSubscribe dataSlice 115/269 B (streams T6)                                  |                                       ~3,200 |      0.49 | none if Helius honours it; test on a non-production key first                                                                         | test                        |           54k |                          7.1% |
| 6   | MintSupplies TTL 60 s -> 5 min in the worker (streams T4)                                |                                 ~5,000-8,000 |      ~1.0 | a burn shows in market cap up to 5 min later; touches `marketCapUsd` input on quote-priced coins                                      | measure re-read share first |           61k |                          7.9% |
| 7   | Trade tape newest lane: 20 pages a busy coin, 4 pages a run (gtfa T5 variant)            |                                      ~22,300 |      3.39 | same number of busy called coins taped a day (288), each with its newest 2,000 trades instead of 3,000                                | yes                         |           83k |                         10.8% |
| 8   | Shared wallet balance budget 20 -> 15 a cycle (wallets T1)                               |                                       14,400 |      2.19 | Empty read for fewer non-contender coins (already unknown on 24-30% of match rows); held filter alerts wait longer                    | after F10 tally             |           97k |                         12.7% |
| 9   | Holder transfers for watched coins only (wallets T5)                                     |      _unsized_ (part of 45.7k sigs + 12k tx) |        -- | bubble-map transfer links for called-but-unwatched coins appear only when opened                                                      | size with labels PR         |          97k+ |                               |
| 10  | Live tape ceiling 10 -> 8 pages a minute (gtfa T3)                                       |                                       28,800 |      4.38 | fewer decisions with a page < 5 min old (90.8% today); the owner's 3-minute rule                                                      | no                          |          126k |                         16.4% |
| 11  | Shared wallet balance budget 15 -> 10                                                    |                                       14,400 |      2.19 | as row 8, deeper                                                                                                                      | no                          |          140k |                         18.3% |
| 12  | Governor display shedding (only while level 1 holds)                                     |                                     prorated |        -- | see section 4                                                                                                                         | settings                    |               |                               |
| 13  | Trade tape newest lane off: busy called coins keep their launch side only                | ~44,600 more (lane ~66.9k, row 7 took 22.3k) |      6.78 | ~224 busy called coins a day keep only launch-side tapes: their late buyers and exits leave the wallet book, stop causes and exit lab | no                          |          185k |                         24.1% |
| 14  | Live tape ceiling 8 -> 6                                                                 |                                       28,800 |      4.38 | as row 10, deeper                                                                                                                     | no                          |      **214k** |      **27.9%** -- passes -25% |
| 15  | Trade tape off entirely (launch-side ~69k + closing 21.7k)                               |                                      ~90,700 |     13.79 | no trade tape: wallet book, early-buyer rows, Winners seat inputs, exit lab, 1-s candles after decision; reopens 11-27                | no                          |          305k |                         39.8% |
| 16  | Shared wallet balance budget 10 -> 0 (contenders' own 30 stay)                           |                                       28,800 |      4.38 | Empty only for contenders: filters capping Empty wait or go unknown                                                                   | no                          |          334k |                         43.6% |
| 17  | Live tape ceiling 6 -> 4                                                                 |                                       28,800 |      4.38 | live tape stale for most decisions                                                                                                    | no                          |          363k |                         47.4% |
| 18  | api live-trades socket off (viewers' live trade list)                                    |                                 ~17,600 mean |      2.68 | viewers lose live trades and flagged-trade marks                                                                                      | no                          |      **381k** |                        ~49.7% |
| 19  | Linked wallets for contenders only (no top-25 lists or transfers for the band)           |              _unsized_, ~30-40k (_inferred_) |      ~5-6 | bubble map and linked readings late for non-contenders; filters on linked wait                                                        | no                          |     **~415k** |           ~54% -- passes -50% |
| 20  | Snipers holdings refresh for non-contenders 900 -> 1,800 s, launch reads contenders only |                            _unsized_, <=~20k |       <=3 | sniper readings late for band coins                                                                                                   | no                          |         ~435k | ~57% -- reaches the plan line |

Reaching the 10M line (~330k a day for both meters) takes rows 1-20: the trade tape gone, live tape at 40% of
today, wallet and linked reads for contenders only, and viewers' live trades off, to save ~$66 a month.
The last ~$37 a month of that (rows 13-20) costs real coverage and the trade tape's training data.

## 3. Reopened decisions (once each, with the evidence)

- **11-27 "the trade tape reads every called coin"** (157.6k a day, 20.6%, the biggest line). Fresh evidence:
  the newest lane is cap-bound with 452 called coins waiting, so "every called coin" is not being met today;
  the trade tape's model inputs show no measurable value (AUC -0.001 [-0.004, +0.003]). Row 7 keeps the same
  coverage for 22k less. Row 13 and 15 are the large cuts.
- **11-11 "the Helius-backed model inputs stay"**: no single family shows measurable model value. Not proposed
  for removal: the reads also gate decisions, the screen and labels.

## 4. Governor (production settings; the owner's step)

- `HELIUS_MONTHLY_CREDITS=10000000`, `HELIUS_CYCLE_START_DAY=<the Helius billing day>`: turns on the
  75/90/97% plan alarms and the projection on `/health/worker`. At today's rate they fire mid-cycle every
  month; that is expected with overage.
- `HELIUS_CYCLE_CEILING_CREDITS=30000000`: today's ~23.3M a month plus ~28% headroom, and below the lowest
  point of the owner's autoscaling range (10M + 20M). Level 1 (display) at a projected 30M; level 2 (training)
  at 37.5M projected or 27M spent. The governor counts TrenchScanner's meter only; TokenSage adds ~0.4M a
  month.
- Websockets: keep the worker's streams (decision inputs; shedding the launch feed would bring back ~36k a day
  of launch-screen reads). Make the api's live-trades and live-curve sockets sheddable at level 1, and treat
  `curve-tape/pools` and `curve-tape/launchLab` as display (streams T5, T5b). That is a code change behind the
  existing governor; an owner question.

## 5. Second-source checks (savings over 2%)

| Row           | First source                                                             | Second source                                                                               |
| ------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| F3+F4 (26k)   | meter hour 18:00 `curve-tape/*` (`findings/streams_polling.md` 2.1)      | heartbeat `curveTape.readCalls` 33 a minute at 17:24; full-hour re-read pending             |
| Row 7 (22k)   | trade-tape lane table (`tables_trade_tape.md`: 6,693 newest pages a day) | heartbeat run 6/6 newest pages, `pendingCalledCoins` 452                                    |
| Rows 8/11/16  | `env.ts:659` budget x 1,440 cycles                                       | hourly meter never below 2,674 calls against 2,400 cap (`scripts/wallets/wallet_regime.py`) |
| Rows 10/14/17 | `env.ts` `LIVE_TAPE_PAGES_PER_CYCLE` 10 x 10 x 1,440                     | meter 100.3 credits a minute on 12-14 (gtfa Q1)                                             |
| Row 15        | meter trade-tape 157,609                                                 | trade-tape lane table and closing `closeCalls` 21,702                                       |

## 6. Owner decisions (2026-12-15) and where they land

The owner chose each cut and its extent from the studies (`findings/study_*.md`). Credits a day are central
estimates against the 766k base; ranges are in the studies. Overlaps are noted where two cuts touch the same reads.

| Cut                                    | Extent chosen                                   |                Credits a day | How it ships                                                   | Status                |
| -------------------------------------- | ----------------------------------------------- | ---------------------------: | -------------------------------------------------------------- | --------------------- |
| TokenSage reads version-1 transactions | ship                                            |   ~150 (and restores inputs) | TokenSage#117                                                  | merged                |
| Launch-time hint to TokenSage          | ship, flag                                      |                       ~4,500 | #1499 + `TOKENSAGE_LAUNCH_FEED_HINT=true`                      | merged; env pending   |
| Pool accounts ride along (free)        | ship                                            |                      ~12,000 | #1502                                                          | merged                |
| Trade tape newest lane                 | 20 pages a coin, 4 a run                        |                      ~22,300 | #1501                                                          | merged                |
| Idle pools                             | every 30 s                                      |       ~8,000 while >50 pools | #1503 + `CURVE_TAPE_IDLE_POOL_SECONDS=30`                      | merged; env pending   |
| Wallet-name batching                   | flush at 100                                    |                      <=2,600 | names PR + `WALLET_NAMES_ASK_NOW_AT=100`                       | in review             |
| Busy samples probe                     | ship                                            |                       ~2,300 | probe PR + `TRADE_TAPE_SAMPLE_PROBE=true`                      | queued                |
| Closing lane                           | 11 a run, with the one-account fix              |                       ~5,800 | closing PR + `TRADE_TAPE_CLOSING_CREDITS_PER_RUN=11`           | queued                |
| Live tape                              | 7 pages a minute, tape-logs feed off            |                      ~44,400 | `LIVE_TAPE_PAGES_PER_CYCLE=7`, `LIVE_TAPE_LOGS_MAX_COINS=0`    | env pending           |
| Token supply re-reads                  | every 15 minutes                                |                      ~12,800 | supply-TTL PR + env                                            | to write              |
| Extension bubble map                   | without live trades                             |                      ~17,000 | map PR + env                                                   | to write              |
| Holder transfers                       | opened maps only                                |           ~15,000 (estimate) | transfers PR + env                                             | to write              |
| Sniper holdings refresh                | 900 -> 1,740 s                                  |                       ~1,200 | `SNIPER_HOLDING_REFRESH_SECONDS=1740`                          | env pending           |
| Sniper launch reads                    | 2 -> 1 a cycle                                  |    <=14,400 (likely ~10,000) | `SNIPER_LAUNCH_LOOKUPS_PER_CYCLE=1` after a day of measurement | env pending           |
| Chart chain fill                       | off                                             |                       ~5,300 | `CANDLE_CHAIN_FILL_CREDITS_PER_DAY=0`                          | env pending           |
| Active pools                           | every 10 s                                      | ~8,600 (overlaps idle pools) | pool-cadence PR + env                                          | to write              |
| Curve stream data slice                | ship after a test                               |                       ~3,200 | needs a test on a Helius key first                             | blocked on a test key |
| Re-read the 299 failed coins of 12-12  | once                                            |      **+40,000-90,000 once** | re-read PR                                                     | to write              |
| Kept as is                             | shared wallet budget 20; governor ceiling unset |                            0 |                                                                |                       |

**Running total once everything is on: about 175k a day (about -23%)**, or about 190k (about -25%) with the two free curve-tape
reads still queued (fold seeds into the pool call, ~14k; api read ticks, ~1-2.5k). That is ~$27-29 a month of
the ~$66 overage. Going further means the cuts the owner kept (wallet budget, deeper live tape, the trade tape
itself), each priced in the studies.
