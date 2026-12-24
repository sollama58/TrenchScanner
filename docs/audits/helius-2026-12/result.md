# Helius audit 2026-12: result

Read 2026-12-23 00:30-00:50 UTC, seven full days after the cuts deployed (2026-12-15 23:30 UTC). Every
figure is an aggregate.

Sources:

- the meter: `/stats/ops/api-usage/helius`, day and hour grain;
- TokenSage's `/admin/v1/helius`;
- the `outcomes` (event rows), `alerts`, `screen` and `telegram-sent` exports since 12-07;
- `/stats/ops/worker` (scan latency, two readings), `/stats/ops/diagnostics`,
  `/stats/ops/api-usage?window=7d` and `/stats/ops/env`.

**Before** is 12-08..12-14 without 12-12 (the credits-out), the baseline in `baseline.md`. **After**
is 12-16..12-22. The 48-hour reading is in `checkin-2026-12-18.md` and the 16-hour one in
`report-2026-12-16.md`.

## 1. Credits

| UTC day                         | TrenchScanner | Decided coins | Credits / decided coin |
| ------------------------------- | ------------: | ------------: | ---------------------: |
| baseline mean (6 days)          |   **771,062** |       **799** |                **965** |
| 12-14 (the brief's ~754k)       |       753,506 |           741 |                  1,017 |
| 12-16                           |       599,845 |           638 |                    940 |
| 12-17                           |       603,204 |           651 |                    927 |
| 12-18 (cap from 01:10)          |       547,875 |           690 |                    794 |
| 12-19                           |       451,067 |           502 |                    899 |
| 12-20                           |       540,753 |           581 |                    931 |
| 12-21                           |       587,778 |           698 |                    842 |
| 12-22                           |       620,337 |           715 |                    868 |
| **after, mean of 7 days**       |   **564,408** |       **639** |                **883** |
| **change against the baseline** |    **-26.8%** |    **-20.0%** |              **-8.5%** |

TokenSage's own meter fell from 12.1k a day (last 7 days at 12-15) to 7.35k a day (last 7 days at
12-23, -39%). Its getTransaction errors went from 862 a day to 0 (TokenSage #117).

**Both together: about 572k a day, against about 766k (the brief's 754k plus TokenSage's 12.6k),
-25%.**

| Month (30.4 days)                      | Credits | Over the 10M plan | Cost a month (plan $49 + $5/M) |
| -------------------------------------- | ------- | ----------------: | -----------------------------: |
| Before the audit (about 766k a day)    | 23.3M   |             13.3M |                 **about $115** |
| After, 7-day mean (about 572k a day)   | 17.4M   |              7.4M |                  **about $86** |
| After, 12-22's pace (about 628k a day) | 19.1M   |              9.1M |                  **about $95** |

The bill rests on the meter. The Helius dashboard's usage by method, still owed (`checklist.md`),
would reconcile it.

### Per decided coin

Spend barely moves with volume (`baseline.md` §1): most lines are per-cycle budgets.

- Decided coins fell 20%, from 799 to 639 a day. The drop began on 12-15, before the 23:30 deploy:
  678 that day.
- So the per-coin figure, -8.5%, understates the cut. The absolute figure, -26.8%, overstates it
  only slightly.
- On the days with the most coins, 12-21 and 12-22 (698 and 715 decided), the meter still read
  588k and 620k, against 741-874 coins at 732-804k before.

## 2. By feature: 7-day mean against 12-14

| Feature                       |   12-14 | 12-16..12-22 mean |   Change | Why                                                                                       |
| ----------------------------- | ------: | ----------------: | -------: | ----------------------------------------------------------------------------------------- |
| stream (holders-curves-burns) | 111,196 |            27,938 |  -83,258 | tape-logs off (47.7k); holder stream -83%; live-trades socket off                         |
| trade-tape                    | 157,609 |           112,946 |  -44,663 | newest lane 20 pages / 4 a run, busy samples probe, closing 11 a run                      |
| scan/wallets                  | 102,933 |            93,384 |   -9,549 | fewer coins; no change targeted it                                                        |
| scan/marketRefresh            |   9,070 |             2,208 |   -6,862 | supply TTL 15 min                                                                         |
| scan/linkedWallets            |  74,695 |            68,117 |   -6,578 | transfers for opened maps only, then #1519's contenders (capped by #1548 on 12-18)        |
| scan/snipers                  |  45,347 |            39,641 |   -5,706 | sniper holdings 1,740 s                                                                   |
| api                           |   7,755 |             3,678 |   -4,077 | shared ticks (#1518), wallet-name batching                                                |
| curve-tape (labelled)         |       0 |            30,027 |  +30,027 | the 53.8k unlabelled curve-tape line of 12-14, now labelled and down 44%                  |
| entry-fast-path/linkedWallets |  10,236 |            15,591 |   +5,355 | #1519's contender transfers (fast path); about 15k a day since the cap                    |
| live-curves (api)             |   3,003 |             7,602 |   +4,599 | an always-open feed since 12-20 16:00 (§3)                                                |
| scan/liveTape                 |  89,340 |            91,909 |   +2,569 | 7 pages a minute reads about what 10 a cycle did; the live tape's saving is the logs feed |
| **total**                     | 753,506 |           564,408 | -189,098 |                                                                                           |

### What the new labels show (#1550, since 12-18)

Mean of 12-19..12-22:

| Sniper first-buyer reads (getTransactionsForAddress) |  Scan | Fast path | Total |
| ---------------------------------------------------- | ----: | --------: | ----: |
| launch (`SNIPER_LAUNCH_LOOKUPS_PER_CYCLE`, 2)        | 20.8k |      3.4k | 24.2k |
| contender (`SNIPER_CONTENDER_LOOKUPS_PER_CYCLE`)     | 15.5k |     12.3k | 27.8k |

Cutting the launch budget from 2 to 1 saves at most about 12k a day, about $1.80 a month, while the
budget stays full.

The holder-transfer reads (scan and fast path) came to:

- 73.6k on 12-17, before the cap;
- 23.8k on 12-18 and 33.3k on 12-22, after it.

The contenders' share is held to about 19k a day (800 reads an hour). The rest is opened maps,
which rose with traffic.

## 3. What rose after the 12-18 check

1. **Live curves on the api: about 22k a day since 12-20 16:00 UTC.**
   - The spend is live-curves getMultipleAccounts at about 15.7k, the live-curve socket at about
     5.3k, `/live/market` at about 2.2k and token candles at 2-4.8k.
   - It runs at 750-1,200 credits an hour, night and day.
   - That matches the feed cards' live tick at its 300-card cap: 300 curves every 15 s is about 720
     an hour (`liveCurve.ts` `CARD_READ_EVERY_MS`, `MAX_CARD_FOLLOWED`).
   - No deploy happened that day (main's last merge was 12-18 01:32), so this is a viewer keeping
     a feed of live cards open around the clock.
   - It is spend for what a user sees, so it is the owner's call (§6).
2. **More coins in the pipeline from 12-20 04:00 UTC** (§4, screen). Every per-coin read grew with
   them on 12-21 and 12-22: wallets, snipers, linked and the fast path.

## 4. Guardrails

| Measure                                               | Before                          | 48 h (12-16..12-17)   | 7 days (12-16..12-22)                 | Reading                                                                                                     |
| ----------------------------------------------------- | ------------------------------- | --------------------- | ------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Live tape page age at decision (s)                    | median 19, p90 122              | median 20, p90 125    | median 23, p90 124                    | unchanged                                                                                                   |
| Live tape under 3 min (Wilson 95%)                    | 95.7% [95.0, 96.2], n=4,625     | 96.1% [94.9, 97.0]    | 96.4% [95.9, 96.9], n=4,590           | unchanged                                                                                                   |
| Band to decision, minutes (`minutesSinceFirstInBand`) | median 0.64, p90 15.0           | 0.86 / 33.8 (12-16)   | median 0.81, p90 27.6                 | moved on 12-15 before the deploy (0.96 / 63.2 that day); not the cuts                                       |
| Scan cycle to decision, p50 (worker)                  | 17.2 s (12-15), 18.7 s (12-16)  | -                     | 21.6 s, 21.6 s (12-23, two readings)  | +3-4 s with twice the coins screened since 12-20                                                            |
| Entry fast path, crossing to decision, p50            | 6.9 s (12-15), 8.0 s (12-16)    | -                     | 6.9 s, 5.6 s                          | unchanged                                                                                                   |
| Telegram delay after a call                           | median 2.0 s, p90 4.6 s (12-15) | 1.7-1.9 s / 4.1-4.4 s | median 1.6-1.9 s, p90 4.0-4.5 s daily | unchanged (records start 12-15 04:00)                                                                       |
| Alerted coins a day                                   | 472                             | 19.0 an hour          | 443                                   | -6%, with 20% fewer decided coins                                                                           |
| 2x within 15 min (Wilson 95%)                         | 23.2% [21.7, 24.8], n=2,831     | 23.6% [21.0, 26.5]    | 21.6% [20.1, 23.0], n=3,103           | overlapping; 22.2% [20.0, 24.6] since 12-20 04:00                                                           |
| Rug proxy (1 h drawdown -80% or worse)                | 10.5% [9.4, 11.6]               | 11.3% [9.4, 13.5]     | 9.1% [8.2, 10.2]                      | no rise                                                                                                     |
| Decision rows a day                                   | 849                             | -                     | 691                                   | volume, from 12-15                                                                                          |
| Screen: first screen failed                           | 12.5% of 1,292 a day            | 20-25%                | 44.8% of 1,681 a day                  | a step at 12-20 04:00, outside Helius (below)                                                               |
| Other sources' errors / 429s (7-day windows)          | RugCheck 4.9% / 5,085           |                       | RugCheck 2.3% / 6,132                 | steady or better: DexScreener 0.9% → 0.1%, Jupiter 0.6% → 0.4%, Pump.fun 20% → 13%, GeckoTerminal 59% → 55% |

### Input fill on decision rows, before → after (moves of 5 points or more)

- **Rose:**
  - The TokenSage inputs (lineage, siblings, copy rank, logo reuse, original coin): +11 to +16
    points, from the launch hint and the version-1 fix.
  - `jupHolderCount`: 84.5% → 97.8%.
  - `blockOne*`: 87% → 98%.
  - `transferredSupplyPct` / `transferWalletCount`: 3.6% → 24.9%, from #1519 with the cap: about
    the 20-25% the cap was sized to.
- **New since the baseline:** the 30 s / 2 m live-tape shape inputs (`shapeSellers30s`,
  `shapeFlipShare*`, ...) were added from 12-11, so their rise is new inputs, not more reads. The
  `wash*` inputs were renamed to `wash*2`.
- **Fell; none traces to a Helius setting:**
  - **`holderCount`** (RugCheck): 85.7% → 72.9%. It was 39-52% on 12-17/12-18 and 81-87% from
    12-19: RugCheck's lag of 12-17 (`checkin-2026-12-18.md`), mostly recovered.
  - **`curve*`** (curve tape coverage): 79.5% → 73.3%. It was already 70% on 12-15, before the
    deploy. 12-22 read 66%.
  - **`shapeMedBuySol30s`**: 70% → 64%, and the other trade-count inputs 5-8 points.
    - The step is on 12-19, after three normal days on the 7-page setting (71-77%).
    - Page age did not move (median 20-28 s, p90 119-128 s every day).
    - Buys in the last minute held (median 53-64), but buys in the last 30 s halved (median 16-21
      → 6-11). Coins with 3 or more buys in the last 30 s went from 72-77% to 55-62%.
    - No deploy happened on 12-19. This is the market or a decision-timing change, not the page
      budget. The live tape's settings stay as they are.
  - `nsXViews` (X, not Helius) -8; `devLaunchRisk` -5; `cleanWinnerConvictionMax` -10 (the
    watchdog item of 12-16).

### The screen step at 12-20 04:00 UTC

Within an hour, coins reaching their first screen doubled (about 41 → 86 an hour, 905 a day on 12-19,
then 2,227-2,978). Their first-screen failures went from about 15% to 41-59%, almost all on holder
concentration:

- "largest holder over 10%": 4.7% → 27.0% of first screens;
- "top-10 holders 40% or more": 3.1% → 18.5%.

Both Pump.fun (`...pump`) and other mints rose about 2.5x. Their largest-holder failures went from
11% to 34-39%. The market cap at first screen stayed near $5k.

- Nothing deployed then (main's last merge was 12-18 01:32; the api's uptime runs from 12-18 01:43).
  So it is not a Helius cut.
- Alerts did not move with it: 440 a day and 21.1% 2x before it, 448 and 22.2% after.
- It does raise every per-coin Helius line (§3).

It is for the project, not this audit, to find what changed: more early coins admitted to the
screen, or a holder-list change. It is listed for the owner in §6.

## 5. Settings in production (`/stats/ops/env`, 12-23)

- **`TRADE_TAPE_RETRY_GAVE_UP_WINDOW` is gone.** It is not set on any service, and `main` has no
  reference to it outside `docs/` (#1549). The 299 coins of 12-12 left the lookback on 12-22
  unread, as decided.
- `HOLDER_TRANSFER_CONTENDER_READS_PER_HOUR` (#1548), `LIVE_TAPE_PAGES_PER_MINUTE`, and every other
  setting in `checklist.md` are unset on Render. Production runs the code's defaults, as decided.
- The report lists only the schema's keys, so it can't show whether the renamed
  `LIVE_TAPE_PAGES_PER_CYCLE` is still set on the scanner. The code no longer reads it.

## 6. For the owner

- **Sniper launch lookups 2 → 1:** at most about 12k a day (about $1.80 a month), measured above.
  - Contenders keep their own budget, so called coins and their models keep the figure.
  - Coins that are not yet contenders would get their launch read later or not at all. The screen's
    block-zero rules (4.3% and 3.2% of first screens since 12-20) read that figure.
  - Recommendation: leave it at 2.
- **The always-open live feed:** about 22k a day (about $3.30 a month) since 12-20. It is a
  viewer's live cards, working as designed.
  - Recommendation: leave it. A cheaper card tick (for example 30 s instead of 15 s) would halve it
    and is a UX change.
- **Outside the audit, for the project:**
  - the screen step of 12-20 04:00 (§4);
  - the halving of 30-second buy counts at decision since 12-19;
  - the scan cycle's +3-4 s;
  - from `pipeline-watch` on 12-23: `cleanup` deleting nothing on its last 2 runs, `fdsa-exit-lab`
    out of memory since 12-21, and `winnerRecentBuyers` reading 0 on 94% of rows on 12-22
    06:00-12:00.
- **Still owed:** the Helius dashboard's usage by method, to reconcile the meter with the bill.
  `CURVE_STREAM_DATA_SLICE` (about 3.2k a day) waits on a non-production key.

### Owner decisions, 2026-12-23

| Question                                         | Decision      |
| ------------------------------------------------ | ------------- |
| `SNIPER_LAUNCH_LOOKUPS_PER_CYCLE` 2 -> 1         | Leave it at 2 |
| The always-open live-card feed (about 22k a day) | Leave it      |

No further Helius cut is pending. The audit's settings stand as `checklist.md` lists them.
