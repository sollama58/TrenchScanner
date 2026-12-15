# Study: the live tape (pages, the tape-logs feed) — the extent menu

Code read in `/home/user/ts-audit-ro` (origin/main 2d0d3d1). Nothing in any repo was changed.
Scripts and outputs: `/tmp/claude-0/s/807032852421/scratchpad/audit/scripts/study_live_tape/`.
$ a month = credits a day x 30.4 x $5 / 1M (10k a day = $1.52). "mean6" = 12-08..12-14 without 12-12.

## 0. Headline

- **The live tape is ceiling-bound.** Pages plus the logs feed cost 144,404 credits on 12-14 and 149,845
  mean6 (100.3 / 104.1 credits a minute against a 100-credit ceiling plus a 30-credit first-page reserve).
  On 12-15 the hours ran 5,215-6,610 against 6,000 (`meter_lines.out`; gtfa `live_budget.py`). So a
  saving comes only from lowering `LIVE_TAPE_PAGES_PER_CYCLE` (P). Each page a minute is 14,400 a day,
  less what the first-page reserve picks up.
- **The tape-logs feed is the poor half of the budget for decisions.** Its 10 slots are first-come and
  sticky: a followed coin keeps its slot while it is queued, plus 5 minutes (`tapeLogsFeed.ts:111-146,
251-257`). So the slots hold coins that were already decided. Measured: 3.9% of decisions have a page
  with more than 100 trades, and only 2.0% one with 150 or more (a page the logs kept). The feed's bytes
  come out of the same bucket (`liveTape.ts:151-155, 344-345`), which leaves less for the new
  contenders' pages. Across days, a bigger logs share of the tape goes with fewer fresh pages at
  decisions (r = -0.68, n = 6 days, `day_logs.out`; suggestive only).
- **Cheapest freshness per credit: turn the feed down or off, and lower P with it.** In the simulator,
  P 7 with the logs off saves ~44k a day, and P 6 with the logs off ~58k. Both keep the owner's
  "live tape within 3 minutes" at today's level for decisions: 87.9% and 86.4% of decisions have a page
  under 3 minutes, against 87.2% measured. Cutting P alone with the feed as it is costs far more
  freshness: P 6 alone drops that share to 77.4%.
- **Model effect: within noise for every extent.** On the replica, with masks drawn row by row from the
  simulator, every change in top-5% 2x rate, top-20% 2x rate and AUC has a 95% interval containing
  zero. Point estimates range from -2.3 to +1.0 top-5% points. This holds with the curve tape intact,
  and also with it removed from half the rows that have it.
- **Not affected:** the safety screen (no rule reads the live tape), Telegram text, Pro trades and the
  bubble map. What users lose is limited to: blank flagged/winner/KOL readings on more calls; fewer
  Winners-seat decisions; held "Max flagged buy SOL" filter alerts waiting longer when P is cut with the
  logs on; and fewer flagged marks before a call on the token chart.

### The menu (central = simulator config C1; ranges over the 5 configs; anchored to measured today)

| #   | Extent (env)                      | Credits saved a day [range] |   $ a month | Decisions with a page <=3 min (owner rule; today 87.2% [86.2-88.1]) | <=5 min (today 90.8%) | No page <=15 min (today 6.2%) | Hourly training rows: flow / books fill (today 50.5% / 64.0%) | Top-5% 2x drop, pts [95%]    | Rec.                                   |
| --- | --------------------------------- | --------------------------: | ----------: | ------------------------------------------------------------------- | --------------------- | ----------------------------- | ------------------------------------------------------------- | ---------------------------- | -------------------------------------- |
| A1  | P 10 -> 8                         |      26,408 [25,768-27,411] |        4.01 | 83.1% [81.8-85.6]                                                   | 87.4%                 | 9.5% [6.4-9.8]                | 37% / 50%                                                     | -0.4 [-4.6, +2.0]            | no: take B2 instead                    |
| A2  | P 10 -> 6                         |      50,672 [49,400-53,095] |        7.70 | 77.4% [75.6-83.5]                                                   | 82.3%                 | 14.5% [6.8-15.4]              | 26% / 34%                                                     | +0.4 [-4.3, +3.7]            | no: take B4 instead                    |
| A3  | P 10 -> 4                         |      71,518 [70,290-75,440] |       10.87 | 68.9% [68.3-79.5]                                                   | 73.9%                 | 22.9% [9.8-24.0]              | 12% / 17%                                                     | -1.0 [-5.1, +3.1] (C4: +0.1) | no                                     |
| B1  | logs cap 10 -> 5 or 0, P stays 10 |               1,304 / 2,109 | 0.20 / 0.32 | 89.1% / 91.4%                                                       | 92.3% / 94.0%         | 4.9% / 3.6%                   | 56% / 69%; 65% / 77%                                          | (fresher; not run)           | freshness gain, ~0 credits             |
| B2  | P 8 + logs cap 5                  |      28,861 [28,861-29,461] |        4.39 | 86.2% [84.6-87.1]                                                   | 90.3%                 | 6.5% [5.7-6.5]                | 42% / 56%                                                     | -1.5 [-5.7, +1.1]            | **yes, first step**                    |
| B3  | P 7 + logs off                    |      44,440 [43,845-45,591] |        6.75 | 87.9% [85.1-89.8]                                                   | 91.6%                 | 5.3% [3.7-6.2]                | 44% / 58%                                                     | (between B2 and B4)          | **yes, if B2 holds**                   |
| B4  | P 6 + logs off                    |      58,173 [57,954-59,325] |        8.84 | 86.4% [82.5-88.3]                                                   | 90.6%                 | 6.1% [4.6-6.6]                | 35% / 49%                                                     | -2.3 [-5.1, +1.1]            | owner's call; meets the rule centrally |
| B5  | P 4 + logs off                    |      84,364 [84,364-85,847] |       12.82 | 82.1% [77.0-84.7]                                                   | 87.1%                 | 9.5% [5.9-9.5]                | 19% / 31%                                                     | -0.7 [-4.6, +2.6]            | no, unless the 3-min rule is relaxed   |
| C1  | logs IDLE 5 -> 2 min (code)       |            ~0 (-169 to +36) |           0 | 87.2%                                                               | 90.8%                 | 6.4%                          | 52% / 65%                                                     | n/a                          | no: no effect                          |
| C2  | first-page reserve 3 -> 0         |         2,468 [1,020-3,620] |        0.38 | 79.7%                                                               | 83.0%                 | 14.2%                         | 50% / 64%                                                     | n/a                          | no                                     |

In this table a negative model drop means the masked model scored slightly better. Every model interval
contains zero.

Other effects:

- Decision speed: a decision that loses its page leaves the early wave and waits for the barrier. That
  affects 3.3 / 8.3 / 16.7 points of decisions for A1 / A2 / A3, and about 0 for B2-B4 (section 3.5).
- Later decisions (a coin's second decision, an hour or more after its first) with no page: today 22%.
  A1 29%, A2 32%, A3 37%; B2 27%, B3 28%, B4 30%, B5 35%.

## 1. What the read buys today

### 1.1 Call sites

| file:line                                                                                                                     | Method                          | Meter label                           |           Credits 12-14 |  mean6 | Consumers                                                   | Cache / TTL / dedupe in front                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------- | ------------------------------------- | ----------------------: | -----: | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `liveTape.ts:401` `getMintTransactionsPage(mint, {newest:true})`, from `scanJob.ts:2600-2614` (`startLiveTapeStage`, 957-990) | gTFA newest page (10 credits)   | scan/liveTape                         |    89,340 (8,934 pages) | 79,427 | section 1.3                                                 | Page map of 2,000 coins, dropped 60 min after its last refresh (`liveTape.ts:74-114`). Re-read once >= `LIVE_TAPE_REFRESH_SECONDS` 180 (`env.ts:589`, `liveTape.ts:380`). Shared bucket of P = 10 pages a minute; the logs are charged against it at 10 credits a page, debt floor -P (`liveTape.ts:127-160`). Missing pages are read before stale ones, both in queue order (384-388). Reserve of 3 first pages a minute, for contenders with no page only (`env.ts:588`, `liveTape.ts:172-186, 389-392`). A page the logs covered is extended instead of re-read (362-376). |
| same call via the entry fast path (scan pass "entry", `shared=false`)                                                         | gTFA                            | entry-fast-path/liveTape              |             7,410 (741) |  8,157 | same                                                        | same bucket and map                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `tapeLogsFeed.ts:143-144` `stream.watch(...,"logs")`: logsSubscribe on the coin's curve and its PumpSwap pool                 | websocket, 2 credits per 0.1 MB | stream/holders-curves-burns/tape-logs | 47,654 (1.53M messages) | 62,262 | keeps followed coins' pages current (`liveTape.ts:362-376`) | At most `LIVE_TAPE_LOGS_MAX_COINS` 10 coins (`env.ts:618`, unset in production). First-come and kept while asked. Let go after `IDLE_MS` 5 min (code constant, `tapeLogsFeed.ts:46`). Ceiling P x 10 credits a minute: the heaviest coins are let go and held off for 10 min (264-289). Its bytes are charged to the page bucket.                                                                                                                                                                                                                                             |

Production env (`raw/env_*.json`): `LIVE_TAPE_PAGES_PER_CYCLE` is set to 10 on the scanner (on Render).
`LIVE_TAPE_FIRST_PAGES_PER_CYCLE`, `LIVE_TAPE_LOGS_MAX_COINS` and `LIVE_TAPE_REFRESH_SECONDS` are unset,
so they read their defaults: 3, 10 and 180.

### 1.2 How the budget behaves (and corrections to the brief)

- **The heartbeat's 167 is not the queue.** `liveTape.coins` is `pages.size` (`liveTape.ts:275`): coins
  whose page was refreshed in the last 60 minutes. The queue in that cycle was about 41: `logsCoins`
  10 plus `logsCapped` 31, the coins the feed turned away at its cap (`tapeLogsFeed.ts:117-120`;
  `raw/worker_*` scan heartbeat 17:24).
- **The queue** (`scanJob.ts:2521-2535, 2602`) is the screen-passed coins that are contenders (pass the
  candidate pre-gate) or alerts held for a wallet figure. Contenders come first, then by churn.
- **First decisions are most decisions.** 93.4% of decisions are a coin's first (4,760 of 5,094). Those
  coins take their first page as "missing", ahead of every re-read, or from the reserve. That is why
  67.2% of decisions have a page under 1 minute old (`page_age.out`). Re-reads mostly go to coins
  already decided.
- **The logs feed and the pages trade one for one in credits.** On 12-09 the logs took 88.5k and the
  pages 68.2k (156.7k). On 12-14 the logs took 47.7k and the pages 96.8k (144.4k)
  (`day_logs.out`). The total stays near the ceiling.
- **`IDLE_MS` and the coin cap do not save credits while the bucket binds.** Freed bytes become pages,
  and a freed slot is refilled at once.
- **The feed spends on coins nobody asks about.** In the simulator, 15-22% of the logs' credits go to
  coins already out of the queue during the 5-minute idle window (`validate.out`; _inferred_).

### 1.3 Consumers

Model inputs (market learners, `findings/model_value/families.py`):

- **liveTapeFlow**: 22 inputs, the 5m flow and shape*. They need a page <= 5 min old
  (`liveTape.ts:583-612`; `scanJob.ts:2941, 3913`).
- **liveTapeBooks**: 12 inputs (cleanWinner*, recentBuyers*, winner/kol recent). They need a page
  <= 15 min old (`livePageOf`, `liveTape.ts:431-434`; `scanJob.ts:2905-2960`).
- **Recorded only**: mix*, cohort*, sameSize*, flagged*, TRADE_FLIP shape*.

Seats:

- **Winners** decides only when `recentBuyersRead` is present (`contestants.ts:1065`).
- **Order Flow and Momentum** read the 5m flow (`contestants.ts:331-347`).

Decisions:

- An early decision needs a page (`ownReadsIn`, `scanJob.ts:1838-1856, 3031`). Without one the coin is
  decided at the wallet-stage barrier, within the same cycle (`scanJob.ts:3222`, budget 15 s at 467).
- No decision hold waits on the tape (`decisionHolds.ts:6-30`).
- Hourly samples wait for a page only in the first 120 s after a boot (`scanJob.ts:731-744`).

Users:

- **Filters with "Max flagged buy SOL"** (`matchFilters.ts:248-250`) hold a match until `flaggedBuySol`
  is known (`matchDispatch.ts:105`), for at most 180 s (`env.ts:792`). The held coin queues behind
  contenders and gets no reserve page.
- **Model gates** with that ceiling decide only once the figure is measured (`modelGate.ts:47, 236`).
  Gate contents are in the DB and were not read.
- **Snapshots** carry flaggedBuyers, flaggedSellers, flaggedTrades and kol/winnerRecentBuyers
  (`snapshotData.ts:98-130`). They feed:
  - the optional "Flagged traders" chip on cards (`scopeChips.ts:322-339`; not in the default chips
    at 641);
  - flagged marks on the token chart (`routes/tokens.ts:484-490`, 60 snapshots);
  - the extension's "KOL buyers" overlay (off by default) and MCP;
  - the AI judge's prompt lines (`aiReview.ts:578-652`).
- **Not live-tape:**
  - safety screen: `rugScreen.ts` and `screenCuts.ts` read no tape field;
  - Telegram text (`telegram/format.ts`);
  - Pro and live trades, which use the api's own socket;
  - the bubble map.

## 2. Evidence

### 2.1 Measured (outcomes export, 5,094 decisions on 6 full days)

Page age at decision:

- <= 1 min: 67.2%
- <= 3 min: 87.2% [86.2, 88.1]
- <= 5 min: 90.8% [90.0, 91.6]
- 5-15 min: 3.0%
- none within 15 min: 6.2% [5.6, 6.9]

Median 27 s and p90 247 s over all decisions (`page_age.py`, `age_quantiles.py`).

| Decisions in the hour | <20   | 20-29 | 30-39 | 40-49 | 50+   |
| --------------------- | ----- | ----- | ----- | ----- | ----- |
| <= 3 min              | 91.7% | 89.4% | 88.7% | 87.6% | 84.5% |
| No page               | 2.0%  | 4.4%  | 5.2%  | 6.3%  | 9.0%  |

This is the load curve, the natural experiment the simulator is checked against (`hourly_load.out`).

- **First vs later decisions:** none 5.1% for first decisions and 21.6% for later ones
  (`age_first.out`).
- **Curve tape and the live tape:** rows without the curve tape already have the worst live tape (none
  12.2%, 5-15 min 8.4%), against 4.7% and 1.6% where the curve tape is present.

### 2.2 Simulator (`tapesim2.py`; validation in `validate.out`)

**What it is.** A minute-step simulation that follows the code exactly:

- the bucket and its debt floor;
- the reserve;
- missing pages before stale ones, in queue order;
- refresh at 180 s;
- the 5- and 15-minute windows;
- the feed: sticky slots, 5-minute idle, ceiling P x 10, heaviest coins let go and held 10 min.

**Inputs it cannot measure** (no saved data, so they are varied as configs C1-C5):

- arrivals into the queue (A = 3, or 2 in C3), shaped by the measured hour-of-day profile of first
  decisions (`profile.json`);
- dwell times and the wait from queue entry to decision;
- burstiness: in C2 the extra no-page decisions in busy hours are treated as independent of the budget;
- per-coin logs cost: C4 runs the mean6 logs level, 40 credits a minute;
- C5 is a stress config in which the logs serve 4% of decisions.

**Calibration (C1 against measured):**

- page <= 1 / 3 / 5 min: .640 / .865 / .907 against .672 / .872 / .908;
- no page: .067 against .062;
- load curve <= 3 min: .94 / .90 / .89 / .86 / .82 against .92 / .89 / .89 / .88 / .85;
- heartbeat at 17h: queue 39, capped 31, logs covered 6, page map 164, against about 41, 31, 6 and
  167;
- logs 32.4 credits a minute against 33.1;
- hourly rows <= 5 / 15 min: .51 / .64 against the 6 h stats' .505 / .640;
- decisions on a logs-kept page: .018 against >= .020 measured. So the simulator, if anything,
  understates the feed's decision value. C5 is the correction for that.

**How the menu numbers are anchored.**

- Credits = (10 - P') x 14,400 minus the simulated change in reserve pages. This holds because the
  bucket binds. The simulator's own total change is lower (for example 22.3k for A1 and 46.5k for B4),
  because it under-fills quiet hours; treat it as the floor.
- Freshness = measured today plus the simulated change (`menu.py`).

### 2.3 Model replica (`mask_run.py`, `mask_eval.py`, `mask_eval.out`)

**Setup.**

- The rows and walk-forward of `findings/model_value` (14,889 kept event rows, test days 12-06..12-15,
  6,922 test rows), with production's GBDT settings and a 3-seed bag.
- Each row's page state today (shapeAgeSec, or before 11-28 the 5m flow, and recentBuyersRead) moves
  to a state drawn from the simulator's per-decision transition matrix (`transitions.json`):
  - to "none": all 34 live-tape learner inputs are nulled;
  - to "5-15 min": the 22 flow inputs are nulled;
  - still <= 5 min: shapeAgeSec is shifted.
- 3 mask draws. Intervals are paired bootstrap, pooled over the draws.
- "Steady": training and test rows both carry the cut. "Skew": test rows only, the first weeks.

**Base:** AUC 0.620; top 5% 22.5% (79/351) [18.4-27.2]; top 20% 20.5%.

| Scenario                                  | AUC drop [95%]             | Top-5% drop, pts [95%]                | Top-20% drop, pts [95%] |
| ----------------------------------------- | -------------------------- | ------------------------------------- | ----------------------- |
| A1 P8                                     | -0.0013 [-0.0055, +0.0028] | -0.4 [-4.6, +2.0]                     | -0.3 [-1.4, +1.2]       |
| A2 P6                                     | -0.0012 [-0.0069, +0.0040] | +0.4 [-4.3, +3.7]                     | -0.1 [-1.2, +1.4]       |
| A3 P4 (C1 / C4 masks)                     | -0.0033 / -0.0028          | -1.0 [-5.1, +3.1] / +0.1 [-5.1, +3.1] | -0.5 / -0.0             |
| A2 / A3 skew (test rows only)             | -0.0006 / -0.0018          | +0.6 [-3.4, +3.1] / +0.3 [-3.7, +3.1] | -0.6 / -0.3             |
| B2 P8 + logs 5                            | -0.0014                    | -1.5 [-5.7, +1.1]                     | -0.3                    |
| B4 P6 + logs off                          | -0.0019                    | -2.3 [-5.1, +1.1]                     | +0.0                    |
| B5 P4 + logs off                          | -0.0015                    | -0.7 [-4.6, +2.6]                     | -0.1                    |
| Curve tape on half its rows (vs base)     | +0.0020                    | +0.1 [-4.3, +3.7]                     | +0.2                    |
| ... then A2 P6 (vs that)                  | -0.0036                    | +0.6 [-3.4, +4.3]                     | -0.4                    |
| ... then A3 P4                            | -0.0029                    | +0.1 [-4.6, +4.3]                     | -0.5                    |
| ... then no live tape at all              | -0.0061                    | +0.8 [-3.1, +4.8]                     | -0.6                    |
| Reference: no live tape (curve intact)    | -0.0055 [-0.0115, +0.0005] | +0.6 [-4.0, +4.6]                     | -0.4                    |
| Reference: no live tape and no curve tape | -0.0030                    | +3.4 [-1.4, +7.1]                     | +0.1                    |

**Reading.**

- **Reproduction.** The references reproduce the earlier study's pattern: +2.6 for the live tape alone
  and +4.6 for both tapes, 9-seed removal.
- **Size.** No extent comes near that, because every extent leaves most rows' inputs as they are: 5.5%
  (A1), 11.6% (A2) and 20% (A3) of rows change state.
- **By curve-tape stratum** (`mask_eval.out`), removing the whole live tape:
  - curve-absent rows: AUC +0.008 [-0.001, +0.018] and top 20% +1.7 [-1.0, +3.4];
  - curve-present rows: AUC -0.0105 [-0.018, -0.003], so the inputs hurt AUC there.
  - So the live tape's value sits on the coins without the curve tape (graduated or older), within
    noise.
  - The extents' curve-absent effects are all within noise: AUC +0.001 to +0.004.

**Limitations.**

- Older readings can't be rebuilt from the export; only shapeAgeSec is shifted.
- Rows the logs-off extents would improve keep today's values. This is pessimistic for B3-B5.
- Busy followed coins lose the logs' fuller 5-minute window. This affects <= 3.9% of decisions
  (shapeTrades > 100) and is not simulated.
- No hourly rows are in the export.

### 2.4 Training rows and skew

- **Event rows:** the "no page" share above.
- **Hourly rows** (production trains on about 3 hourly rows per event row): the flow fill falls from
  50.5% to:

| Extent           | A1  | A2  | A3  | B2  | B3  | B4  | B5  |
| ---------------- | --- | --- | --- | --- | --- | --- | --- |
| Hourly flow fill | 37% | 26% | 12% | 42% | 44% | 35% | 19% |

- **Skew.** Today's gap is 86.5% (event) against 50.5% (hourly) (`model_value.md` 6.2). Every extent
  widens it: B4 to about 91% against 35%. A missing tape then marks "background row" more strongly.
  This cannot be tested here.
- **Match rows** do not train.
- **Entry rows** take first pages, which are protected (_inferred_).

### 3.5 Decision speed

- **Heartbeat (17:24):**
  - early decisions median 8.2 s after cycle start;
  - liveTape stage 3.2 s, wallets stage 6.4 s, cycle 12.5 s;
  - fast path cross-to-decision 6.7 s (n = 1).
- **A decision that loses its page:**
  - It is decided at the barrier in the same cycle: at most about 7 s later, and never a cycle later
    (_inferred_ from the code above).
  - It is about 28 / 70 / 142 decisions a day for A1 / A2 / A3, and about 0 for B2-B4.
- **The fast path's page read** runs in parallel with its longer wallet reads. With no token granted it
  reads nothing, so its latency is unchanged (_inferred_).

### 3.6 User experience per extent

Volume: about 850 decisions a day.

- **Calls with blank flagged / winner / KOL readings**, which also means no Winners-seat decision:

|             | Today | A1  | A2   | A3   | B2  | B3  | B4  | B5  |
| ----------- | ----- | --- | ---- | ---- | --- | --- | --- | --- |
| Calls a day | ~53   | ~81 | ~123 | ~195 | ~55 | ~45 | ~52 | ~81 |

- **Held "Max flagged buy SOL" filter alerts** (Live Feed, Telegram and push timing).
  - A extents: after the logs' charge, the shared budget falls to about 4.7 / 2.7 / 0.7 pages a minute,
    so these alerts reach the 180 s cap more often and then go out with the figure unknown.
  - B extents: the shared budget is no longer drained by the logs, so these alerts get their pages
    sooner (_inferred_).
  - How many filters use this ceiling is unknown.
- **Token chart:** fewer flagged marks before a call on coins that wait in the queue. Under B3-B5, the
  followed coins no longer get every trade. Marks after the call (trade tape, api follower) are
  unaffected.

### 3.7 Ship and roll back

- **P:** `LIVE_TAPE_PAGES_PER_CYCLE` on the scanner's Render dashboard. It is set there today; env.ts
  alone will not change it. Takes effect on restart; roll back by setting it to 10.
- **Logs cap:** `LIVE_TAPE_LOGS_MAX_COINS`, where 5 or 0 turns the feed down or off (`env.ts:618`).
  Roll back by unsetting it.
- **Both are env-only.** No code is needed.
- **`IDLE_MS`** would need a PR. It is not worth one.
- **Order:** take B2 for a week, check, then B3.

## 4. Recommendation

1. **B2** (P 8, logs cap 5): -28.9k a day, $4.39 a month. The 3-minute rule moves by about 1 point;
   the model effect is within noise.
2. **If the export holds** (decisions with a page <= 3 min at or above 85%, no page at or below 7%),
   **B3** (P 7, logs off): -44.4k a day, $6.75 a month.
3. **B4** (P 6, logs off): -58.2k a day, $8.84 a month. It meets the rule centrally, but in the
   logs-heavy stress config (C5) it falls to 82.5%. Owner's call.
4. **Do not cut P while keeping the feed at 10 coins** (A1-A3): every A extent is worse than the B
   extent of similar credits.
5. **B5, IDLE and the reserve cut:** no.

This reverses part of the 11-02 decision ("Helius logs, no PumpPortal key"). It does not reverse the
rejected transactionSubscribe swap.

## 5. What would settle it

1. **Queue counters on the heartbeat.** Add `queued`, `queuedContenders`, `missing`, `stale`, `due`
   and `reserved` to `takeLiveTapeStats` (`liveTape.ts:255-287`). This replaces the simulator's
   assumed arrivals and dwell.
2. **Page source at decision.** A recorded-only `tapeSource` (Helius / reserve / logs) on event rows,
   or a heartbeat counter. Today's 2.0-3.9% is a lower bound.
3. **A one-day A/B, credit-neutral.** Set `LIVE_TAPE_LOGS_MAX_COINS=0` at P 10 for 24 h, then compare
   the export's shapeAgeSec distribution with the days before. The simulator predicts about 91% of
   decisions with a page <= 3 min and about 4% with none; a result below 87% / above 6% refutes it.
   Then set P 7.
4. **Filters and gates.** Count active filters with `maxFlaggedBuySol`, and ModelGate rows that cap
   it.
5. **Hourly rows.** Rerun the replica on an export with hourly rows (model_value open question 1).
