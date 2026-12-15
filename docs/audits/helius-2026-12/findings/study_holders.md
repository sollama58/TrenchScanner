# Study: holder-side reads for coins that are not contenders

Scope: four cuts, each as a menu of extents for the owner to choose from.

- **A.** The shared wallet balance budget (Empty).
- **B.** Linked wallets for non-contenders: top-holder lists, funder reads, holder transfers and
  hot-funder checks.
- **C.** Snipers for non-contenders: launch-buyer reads and the holdings refresh.
- **D.** New Pairs holder checks.

Code is read at `/home/user/ts-audit-ro` (origin/main 2d0d3d1), which is the deployed `2297c14`
plus labels and a flag that is off. Every `file:line` is in that tree. Nothing in any repo was
changed, and no production reads were made (0 of 3).

Scripts are in `/tmp/claude-0/s/807032852421/scratchpad/audit/scripts/study_holders/`, each saved
with its output (`*.out`). The replica variant is in `replica/`.

Conventions:

- $ a month = credits a day × 30.4 × $5 / 1M, so 10k a day = $1.52.
- "12-14" is the last full ordinary day. "Mean" is 12-08..12-14 excluding 12-12.
- Anything not from a script, a saved file or `file:line` is marked _inferred_.

---

## 0. The menu at a glance

Credits are a day. "Upper bound" means the cap or the budget, where the real spend inside it is
not metered yet. The model column is the replica, and every model effect is within noise:
section 1.5 has the intervals.

| Cut                              | Extent (how it ships)                                                             |                                                                  Credits a day |   $ a month | Headline effect                                                                                                                                                                                                                                                                                     | Rec.                                                                                                |
| -------------------------------- | --------------------------------------------------------------------------------- | -----------------------------------------------------------------------------: | ----------: | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| **A** Shared balance budget      | **A1** 20 → 15 (env)                                                              |                                                                         14,400 |        2.19 | Tail and called coins' Empty (exact today on 25-42% of their alerts) is read less often. **Up to ~76 more alerts a day go out with Empty unread**, and **~1.5 a day [0.6-2.4] more of them fall 80% within the hour**. Decisions, held filter alerts and bubble maps of opened coins are unchanged. | **Yes, as the one A step**, if the owner accepts that line; ship with the tally (section 6, item 1) |
|                                  | **A2** 20 → 10 (env)                                                              |                                                                         28,800 |        4.38 | As A1, plus the recent and watched tiers. Up to ~152 more alerts a day without Empty, ~3.0 a day [1.2-4.9] more that fall 80%. An Empty reject can lapse after 60 min and pass unread. Held filter alerts can wait a cycle longer.                                                                  | No, unless the tally shows the tail absorbs it                                                      |
|                                  | **A3** 20 → 1 (env floor) / 0 (code)                                              |                                                                54,720 / 57,600 | 8.32 / 8.76 | Empty for contenders only. Every other alert goes out unscreened on Empty (on 12-12 with credits out, 1% of alerts had Empty). Empty-capped filters wait the full 180 s. Empty rejects lapse. Non-contender "near" decisions wait. Bubble-map Empty tags stop.                                      | No                                                                                                  |
| **B** Linked for non-contenders  | **B1** LINKED_HOLDER_READS 5 → 3 (env)                                            |                                                                         ~4,000 |        0.61 | Non-contender top-25 lists refresh ~40% less often. 76% of alerts carry a chain-list reading today; more would read RugCheck's 19-20 holders. Fresh N/25 is read less often. Decisions are unchanged (contenders go first).                                                                         | Optional; small                                                                                     |
|                                  | **B2** LINKED_HOLDER_READS 5 → 0 (env)                                            |                                                        ~9,900 + most transfers |        ≥1.5 | **Not a non-contender cut.** Contenders lose the chain list too, decisions stop waiting for Linked, and transfers stop.                                                                                                                                                                             | No                                                                                                  |
|                                  | **B3** Holder transfers for watched coins only (code, holderTransfers.ts:262-268) |                                           ~10-25k (_inferred_; read the label) |     1.5-3.8 | Called-but-unopened coins' transfer links appear only when someone opens the map. Linked counts that include transfers change on ~8% of decision rows. HolderTransferEvent loses called coins' transfers (KOL side and multi-wallet flags).                                                         | Size with the label; offer if ≥15k                                                                  |
|                                  | **B4** Holder transfers off (env 0 / 0)                                           |                                                             B3 + watched share |           — | As B3, and opened maps lose transfer links too.                                                                                                                                                                                                                                                     | No (display and flags)                                                                              |
|                                  | **B5** Hot-funder re-check 7 → 30 days (code, linkedWallets.ts:42)                |                                               unsized, likely ≤3k (_inferred_) |       ≤0.46 | A funder's hot/not verdict up to 30 days old.                                                                                                                                                                                                                                                       | Size with the label first                                                                           |
|                                  | **B6** Linked for contenders only (code)                                          |                                                           ~25-45k (_inferred_) |     3.8-6.8 | Non-contender alerts wait 180 s for Linked, then go out unscreened on Linked and CEX (12-12: Linked on 16% of alerts). Maps of unopened coins stop following new holders. The dev-launch funder graph thins.                                                                                        | No                                                                                                  |
| **C** Snipers for non-contenders | **C1** SNIPER_LAUNCH_LOOKUPS 2 → 1 (env)                                          |                                                          ≤14,400 (upper bound) |       ≤2.19 | Never-contender coins' launch reads arrive later. Incomplete re-reads wait first.                                                                                                                                                                                                                   | Only after the per-lane counter                                                                     |
|                                  | **C2** SNIPER_LAUNCH_LOOKUPS 2 → 0 (env; contenders keep 15)                      | ≤28,800 + part of fast path and launchBuyers (most likely ~10-20k, _inferred_) |        ≤4.4 | Block 0 unknown on alerts of coins never a contender (known on 87-90% of tail and recent alerts today). Sniper-capped filters wait 180 s. The screen's Block 0 cut skips them. Unopened maps lose sniper tags.                                                                                      | No; offer C4 instead                                                                                |
|                                  | **C3** Holdings refresh 900 → 1,740 s (env)                                       |                                                      ~1,000-1,500 (_inferred_) |   0.15-0.23 | Band coins' sniper holdings age from a median ~7.5 to ~14.5 min. Must stay under 1,800 s, or readings drop (launchSnipers.ts:147). Contenders and coins held on Block 0 keep 60 s.                                                                                                                  | Optional; tiny                                                                                      |
|                                  | **C4** Launch reads for contenders, held alerts and opened maps only (code)       |                                                              between C1 and C2 |           — | C2 without the filter and map costs. Tail alerts still lose Block 0.                                                                                                                                                                                                                                | Measure first                                                                                       |
| **D** New Pairs holder checks    | **D1** Cap 10k → 7.5k (env or admin panel)                                        |                                                                         ~2,200 |        0.33 | Fewer re-checks of new samples a day; lower-score coins checked later.                                                                                                                                                                                                                              | Owner's call                                                                                        |
|                                  | **D2** Cap → 5k                                                                   |                                                                         ~4,700 |        0.71 | About 80-150 sample checks a day instead of ~430 (_inferred_). More listed coins are never wallet-checked.                                                                                                                                                                                          | Owner's call                                                                                        |
|                                  | **D3** Wallet checks off (code flag, or cap ≈2.5k)                                |                                                                   ~6,600-7,300 |     1.0-1.1 | The New Pairs list's Linked, CEX and Fresh cuts stop. Listed coins show without them.                                                                                                                                                                                                               | No (owner yes 12-11)                                                                                |
|                                  | **D4** Cap → 0                                                                    |                                                                         ~9,100 |        1.39 | Holder samples stop too, so the concentration cuts fall back to Jupiter's audit figure.                                                                                                                                                                                                             | No                                                                                                  |

**What the cuts have in common.** Every cut here leaves the model calls alone:

- Decisions wait for Fresh and Empty however long it takes.
- Contenders read on their own budgets first: balances 30, linked 30, launch 15.

So the costs fall on four things, each sized below:

- **User-filter alerts**: Empty, Linked and Block 0 unread at the alert, so the screen's cut on that
  reading is skipped for that alert.
- **Held filter alerts**: how long a match waits for a figure its filter caps.
- **Bubble maps**.
- **Hourly training rows**: train/serve skew.

---

## 1. Shared ground (applies to every cut)

### 1.1 What a decision waits for (confirmed)

**Decisions.**

- **Fresh and Empty.** The decision lane waits for both however long it takes, and an early-stopped
  "atMost" Empty bound does not count (scanJob.ts:870-884, curator.ts:359-363).
- **Contenders read first.** They get their own budgets ahead of the shared ones: balances 30
  (env.ts:666; walletHoldings.ts:363-366), linked 30 (env.ts:391; scanJob.ts:1086-1094) and launch
  15 (env.ts:677; launchSnipers.ts:466-475).
- **Block 0 and Linked.** A decision waits for these only on coins at least 10 minutes old: up to
  90 s for Block 0 (env.ts:683, 688; scanJob.ts:815-829) and up to 60 s for Linked over the chain's
  top 25 (env.ts:566; scanJob.ts:783-797).
- **Most decisions are young.** 81.0% of 6,105 decision rows (12-08..12-15) are on coins under 10
  minutes old, which wait for neither.

**Hourly training rows.** They wait up to 5 minutes for the wallet checks, and a bound counts as
in (scanJob.ts:700, 877-881).

**Measured.** Sources: `decision_speed.out` and the heartbeat.

- Since the scanner's boot at ~12-14 23:55 UTC (17.5 h), holds are 1,738 on walletChecks (99 an
  hour), 1 on linkedWait and 0 on launchReadWait.
- Decision rows carry Empty 100%, Linked 100% and Block 0 98.3%.
- **Band to decision:** median 0.7 min, p10 0.0, p90 18.1. 61.4% of decisions come in the coin's
  first minute in band and 81.9% within 5 minutes.
- **Scan latency:** decided p50 17.2 s, early p50 4.4 s, fast path p50 6.9 s.

### 1.2 Coverage by row kind

Source: `fill_by_kind.out`, from `raw/stats_features_*`, window 12-15 11:38-17:38.

| Input                | event (176) | entry (85) | hourly (562) | match (419) |
| -------------------- | ----------: | ---------: | -----------: | ----------: |
| emptyTop10WalletPct  |       100.0 |      100.0 |     **59.1** |    **64.7** |
| freshTop10WalletPct  |       100.0 |      100.0 |        100.0 |       100.0 |
| linkedWalletCount    |       100.0 |      100.0 |         95.6 |        99.3 |
| cexFundedCount       |       100.0 |      100.0 |         95.9 |        99.5 |
| blockZeroHeldPct     |        98.3 |       92.9 |         97.9 |        97.6 |
| sniperTop10WalletPct |        96.6 |       92.9 |         84.2 |        95.5 |
| transferredSupplyPct |         8.0 |        0.0 |         22.6 |        19.6 |

- The banked Empty is null for an early-stopped "atMost" bound (features.ts:2537-2541;
  scanJob.ts:3977). So a null Empty on an hourly or match row is either a bound, where the screen
  ran and passed, or no reading at all. The saved data cannot tell them apart; tally I1 (section 6, item 1) can.
- On the export's rows (12-08..12-15, `list_source.out`), Linked is over the chain's top 25 on
  85.3% of decision rows and 76.0% of match rows. The rest are over RugCheck's list of 20 or fewer.

### 1.3 The wallet stage's order, and where readings are missing today

Every shared lane serves coins in one order (scanJob.ts:2505-2514): contender (own lane first),
alerted (a match held for a figure), near, recent, watched, rejectHeld, then the rest by churn.

- **near:** passed the pre-gate in the last 15 min.
- **recent:** alerted in the last 6 h.
- **watched:** its map is open.
- **rejectHeld:** an Empty reject held for want of a new reading.
- **The rest by churn:** called coins, which are non-quiet, then quiet coins on the 60-min re-read.

Contenders, alerted, near and watched coins are read whole. The rest are read only until the
screen's cut and the filters' ceilings are settled (scanJob.ts:542-560).

Match rows by tier, 12-01..12-15 (`match_coverage.out`, 15,127 rows). Tiers are proxies:

| Tier proxy at the alert            | Share of alerts | Empty known       | Linked known | Block 0 known |
| ---------------------------------- | --------------: | ----------------- | ------------ | ------------- |
| near: a decision row ±15 min       |           62.2% | 91.5% [90.9-92.0] | 99.7%        | 98.5%         |
| recent: an alert in the 6 h before |           14.5% | 54.5% [52.4-56.6] | 93.4%        | 89.7%         |
| called: a model call in 3 days     |            2.0% | 37.3% [32.0-42.9] | 96.7%        | 93.7%         |
| tail: none of these                |           21.3% | 25.2% [23.7-26.7] | 90.2%        | 87.0%         |
| all                                |            100% | 70.9% [70.2-71.6] | 96.7%        | 94.6%         |

- That is ~1,965 match rows a day (12-08..12-14). On 12-14 the non-near ones were 691: 387 had
  Empty unknown and 304 known.
- Today the shared budget's misses fall on the recent, called and tail alerts, which is where a
  cut lands first.

### 1.4 The safety screen for non-contenders, and the rug path

**When the screen runs.** On every scan cycle (one a minute), for every in-band candidate, on the
readings in hand.

- **An unread wallet figure passes** ("each applies only once measured", rugScreen.ts:174-213).
- **Exceptions:**
  - No Fresh reading at all holds every filter match, with no time limit (matchDispatch.ts:118-129,
    351). Fresh is not touched by these cuts: its budget is 35 and does not bind.
  - An Empty reject stands for 60 min without a new reading (walletPriority.ts:150-183). Then it
    lapses.

**Filter holds** (matchDispatch.ts:330-353; FILTER_WALLET_MAX_WAIT_SECONDS 180, env.ts:792):

- **Linked:** every filter waits for a Linked reading left behind the cycle (holdForLinked,
  scanJob.ts:3202), up to 180 s.
- **A capped figure** (Empty, Fresh, snipers, Block 0, Linked, CEX, transfers...): a filter that
  caps it waits for it up to 180 s (awaitsWalletFigure, matchDispatch.ts:58-117).
- **Everything else** goes out at once.
- **So an alert whose filter does not cap Empty never waits for Empty.** If Empty is unread, the
  screen's Empty cut does not apply to that alert. A later reading of 80% or more rejects the coin
  and stops further alerts, but the first one has gone.

**The rules these cuts touch** (`findings/screen.md`, 6 h window):

| Rule            | Rejections | Alone, of ~85 failing in 150 recent rows (two windows) |
| --------------- | ---------: | ------------------------------------------------------ |
| Empty ≥80%      |        156 | 19 / 20                                                |
| Block 0 ≥10%    |         34 | 1 / 2                                                  |
| Linked          |         27 | 1 / 0                                                  |
| Exchange-funded |          7 | 2 / 1                                                  |
| Fresh           |         32 | 5 / 2                                                  |

**The rug proxy, measured** (`tail_risk.out`).

- On match rows not near a decision, an alert with Empty unknown fell 80% or more within the hour
  **+2.0 points [+0.8, +3.2] more often** than one with Empty known. That is age-standardised, with
  1,000 bootstrap draws over 5,310 finalized rows.
- The gap is largest on tail coins under 10 minutes old: 6.1% (n=1,415) against 1.6% (n=549).
- 2x rates are about equal (10.5% against 9.8%).
- This is an association, not a cause. A null Empty includes screen-settled bounds, which dilutes
  it.

**The 12-12 natural experiment** (`outage_1212.out`): every Helius budget at 0, 04:30-15:19.

- Of 384 alerts, 1% had Empty, 16% Linked, 4% Block 0 and 99% Fresh.
- Alerts in that window fell 38% against the same hours on 12-11 (623) and 12-13 (629).
- Those that went out fell 80% within the hour 13.3% of the time, against 7.4% on 12-11 and 12.6%
  on 12-13. **Inconclusive.**

### 1.5 Model effect (the replica)

**Method.** `replica/study_ablation.py` reuses `findings/model_value`:

- The same 14,889 kept event rows and the 10 walk-forward test days 12-06..12-15.
- The production GBDT settings and a 9-seed bag, single-threaded.

Instead of dropping a family, each variant blanks the inputs on chosen rows.

- **Training rows only**, because decisions wait and served decision rows keep the input. This is
  the train/serve skew a cut adds.
- Production trains on event plus hourly rows, about 1:3.2 in the 6 h window (176 : 562).
- Today's hourly Empty fill of 59.1% means ~31% of production training rows lack Empty.
- The linear upper-bound projections (section 2) put that at ~43% for A1, ~53% for A2 and ~74% for
  A3. Those are the masks at 30 / 45 / 60 / 75%.
- Masks nest: a fixed per-row random number, so the 45% mask contains the 30% one.
- "Tail rows" masks the rows of coins with no alert in the 6 h before the decision (67% of rows),
  the order a shared cut follows.
- One sniper variant also blanks 10% of young test rows, as a pessimistic C2 case where an in-cycle
  read misses the stage.

Results (`replica/eval_vs_base.md`, `replica/eval_vs_E30.md`):

- 6,922 test rows and 1,037 wins.
- 2,000 paired bootstrap draws within each day.
- A drop is base minus the variant, so **positive means the variant is worse**.
- The base reproduces `model_value` exactly: AUC 0.620, top 5% 81/351.

| Variant (inputs blanked on which rows)               | Maps to                      | AUC                 | top 5% 2x (wins/351) | top 20% 2x (wins/1387) | AUC drop [95%]             | top-5% drop, pts [95%] | top-20% drop, pts [95%] |
| ---------------------------------------------------- | ---------------------------- | ------------------- | -------------------- | ---------------------- | -------------------------- | ---------------------- | ----------------------- |
| base                                                 |                              | 0.620 [0.603-0.637] | 23.1% (81)           | 20.9% (290)            |                            |                        |                         |
| Empty, 30% of training rows                          | today's skew                 | 0.620               | 21.9% (77)           | 21.0% (291)            | -0.0001 [-0.0011, +0.0009] | +1.1 [-1.4, +2.0]      | -0.1 [-0.5, +0.6]       |
| Empty, 45%                                           | A1                           | 0.620               | 23.4% (82)           | 20.8% (288)            | +0.0005 [-0.0007, +0.0016] | -0.3 [-2.6, +1.7]      | +0.1 [-0.4, +0.8]       |
| Empty, 60%                                           | A2                           | 0.619               | 22.5% (79)           | 20.3% (282)            | +0.0006 [-0.0005, +0.0017] | +0.6 [-0.9, +2.8]      | +0.6 [-0.2, +1.0]       |
| Empty, 75%                                           | A3                           | 0.620               | 22.5% (79)           | 20.5% (285)            | +0.0002 [-0.0011, +0.0014] | +0.6 [-1.7, +2.3]      | +0.4 [-0.4, +0.8]       |
| Empty, tail rows (rule; 67.7%)                       | A, by the cut's order        | 0.620               | 21.9% (77)           | 21.0% (291)            | +0.0002 [-0.0007, +0.0011] | +1.1 [-0.9, +2.8]      | -0.1 [-0.6, +0.6]       |
| Linked (13 inputs), 15%                              | B1 / B3                      | 0.620               | 23.6% (83)           | 20.7% (287)            | -0.0001 [-0.0028, +0.0027] | -0.6 [-3.7, +2.6]      | +0.2 [-0.5, +1.2]       |
| Linked, 40%                                          | B6 (mid)                     | 0.621               | 21.1% (74)           | 20.8% (288)            | -0.0008 [-0.0039, +0.0023] | +2.0 [-1.4, +4.6]      | +0.1 [-0.9, +1.1]       |
| Snipers (15 inputs), 15%                             | C1                           | 0.620               | 22.8% (80)           | 20.5% (285)            | +0.0002 [-0.0022, +0.0027] | +0.3 [-3.1, +2.6]      | +0.4 [-0.7, +1.0]       |
| Snipers, 40%                                         | C2                           | 0.621               | 22.2% (78)           | 20.9% (290)            | -0.0005 [-0.0035, +0.0024] | +0.9 [-2.6, +3.4]      | +0.0 [-0.7, +1.2]       |
| Snipers, 10% of young rows, train **and test**       | C2, pessimistic              | 0.621               | 21.9% (77)           | 21.0% (291)            | -0.0015 [-0.0039, +0.0010] | +1.1 [-1.7, +3.4]      | -0.1 [-0.9, +1.1]       |
| Empty 45% + Linked 40% + Snipers 40%, training       | A1 + B6 + C2 together        | 0.621               | 20.2% (71)           | 20.4% (283)            | -0.0006 [-0.0049, +0.0037] | +2.8 [-1.1, +5.7]      | +0.5 [-0.4, +1.7]       |
| Linked, 65% (second run, `replica/eval2_vs_base.md`) | B6, upper bound (12-12-like) | 0.620               | 21.4% (75)           | 21.1% (292)            | +0.0001 [-0.0037, +0.0039] | +1.7 [-2.6, +4.6]      | -0.1 [-1.2, +1.1]       |
| Snipers, 60% (second run)                            | C2, upper bound              | 0.619               | 22.2% (78)           | 21.1% (293)            | +0.0012 [-0.0033, +0.0057] | +0.9 [-2.3, +4.3]      | -0.2 [-1.1, +1.2]       |

Against today's skew (Empty 30% as the reference), the deeper Empty masks move:

- AUC by +0.0003 to +0.0007, every interval containing 0;
- the top 5% by -1.4 to +0.0 points, every interval containing 0.

**Reading.** **Every variant is within noise.** For scale:

- Reseeding alone moves AUC by 0.002 and the top 5% by 0.3 points (model_value 4).
- The full family drops (train _and_ test) were already nil (model_value 4: -wallets, -linked,
  -snipers, and all three with the wallet book together).

So for the models these cuts cost nothing measurable, and their cost is the screen and UX lines
below.

**Not covered by the replica:**

- It cannot test production's hourly rows themselves: the export has none (model_value 6.4). The
  masks stand in for them.
- It cannot test value _shifts_: Linked over RugCheck's 19-20 (B1, B2), and Linked without transfer
  links (B3, B4).
- The Narrative and Winners seats (model_value 10.3).

---

## 2. Cut A: the shared wallet balance budget (WALLET_BALANCE_LOOKUPS_PER_CYCLE 20, env.ts:659)

### 2.1 What it buys today

**Spend.**

- 20 wallets × 2 getTokenAccountsByOwnerV2 calls × 1,440 cycles = **57,600 credits a day**.
- It is spent in full: the hour minimum was 2,674 calls against the 2,400 cap (wallet_regime.py).
  The backfill gets only the leftover (scanJob.ts:3165-3183; 642 a day mean).

**Consumers.**

- **The Empty reading** of every non-contender coin: the screen's 80% cut, users' Max Empty
  filters, the alert cards' Empty and "Not checked", the holder list's Empty tags on bubble maps,
  and the hourly and match training rows.
- **Decisions use it only indirectly.** A non-contender "near" coin, one that passed the pre-gate
  on scored figures but not on the pre-scoring figures that make a contender, is read on this lane,
  third in line.

**Fast path.** The fast path's scans each take the same budget for their one coin
(scanJob.ts:3127). A coin needs 10 wallets at most, so 15 and 10 change nothing there.

### 2.2 Menu

| Extent                                                                          |                                  Credits a day |   $ a month | Which coins lose Empty                                                                                                                                                                                                                                                                                                                                                                                            | Coverage (upper bound, linear in the budget, _inferred_)                                                                                                                                             | Screen and rug path                                                                                                                                       | Held filter alerts and Telegram                                                                                                                                                                                           | Bubble map                                                       | Decisions                                                                                             | Model                                                  |
| ------------------------------------------------------------------------------- | ---------------------------------------------: | ----------: | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| **A1** 15 (env, `WALLET_BALANCE_LOOKUPS_PER_CYCLE=15`)                          |                                         14,400 |        2.19 | The last 5 of 20 slots: the churn tail first (quiet and called coins), then rejectHeld and watched if the tail takes fewer than 5                                                                                                                                                                                                                                                                                 | Non-near alerts with Empty known: 304 → ≥228 a day (**≤76 more unread**). Hourly rows' exact Empty: 59% → ≥44%. Decision and entry rows stay at 100%.                                                | ≤76 more alerts a day skip the Empty cut. At +2.0 points [0.8, 3.2], that is **≤1.5 [0.6-2.4] more alerts a day that fall 80% in an hour**.               | No added wait (_inferred_): the alerted tier is second in line, and a held coin needs ≤10 wallets whole                                                                                                                   | Opened maps are 5th in line; expect no change at 15 (_inferred_) | No change (contenders have their own 30; near is third)                                               | Training-row skew at the ~45% mask: within noise (1.5) |
| **A2** 10 (env)                                                                 |                                         28,800 |        4.38 | As A1, plus the recent tier (alerted in the last 6 h; Empty on 64% of its alerts on 12-14), watched, and **rejectHeld**: a coin held on an Empty reject that is not re-read within 60 min passes unread when the hold lapses (walletPriority.ts:150-183). That is the path the 11-27 audit measured: 159 of 418 Empty-only rejects "passed" later unread and fell 50% within the hour 14% of the time against 3%. | Non-near Empty known: ≥152 a day (**≤152 more unread**). Hourly: ≥30%.                                                                                                                               | **≤3.0 [1.2-4.9] a day** fall 80%, plus lapsed rejects                                                                                                    | **+≤1 cycle (~60 s)** when two or more held or near coins need whole reads in one cycle (10 slots fit one coin whole). A match that waits past 180 s goes out with Empty unknown, and its Telegram message waits as long. | Opened maps' Empty tags refresh later                            | Non-contender near decisions can wait an extra cycle (_inferred_)                                     | ~55-60% mask: within noise                             |
| **A3** 1 (env floor: the schema refuses 0, env.ts:659 `.positive()`) / 0 (code) | 54,720 / 57,600 (less a partial offset, below) | 8.32 / 8.76 | All non-contender coins. Groups are all-or-nothing, so at 1 a coin needing two or more reads never fits (walletHoldings.ts:363-366).                                                                                                                                                                                                                                                                              | Non-near Empty known: about 0 (12-12: 1%), **~290-390 more unread alerts a day (_inferred_: the 304 known non-near, plus near alerts on coins that are not contenders)**. Hourly: ≈ contenders only. | **~5.8 [2.3-9.2] a day** fall 80%, plus every lapsed reject. The screen's most effective sole-reason rule (19-20 of 85) then applies to model calls only. | **Every Empty-capped match on a non-contender waits the full 180 s**, then goes out unknown. Telegram is 180 s later for those.                                                                                           | Empty tags stop for unopened and non-contender opened coins      | Near-but-not-contender decisions hold until they turn contender. 1,738 wallet holds since boot today. | ~75% mask: within noise                                |

**Notes on A3.**

- **Code change needed for 0:** `.nonnegative()` at env.ts:659. The change check also needs
  `budget > 0` widened at walletHoldings.ts:321 to `(budget > 0 || contender budget > 0)`.
  Otherwise contenders' due wallets lose the free re-pricing and the contender lane spends more.
- **Offset at 1 or 0:** reads that today warm the cache for future contenders (the near tier) move
  into the contender lane, so the net saving is lower by that much. Unmeasured; tally I1 sizes it.

### 2.3 Evidence and what is inferred

- **Credits.** The budget arithmetic (env.ts:659 × 2 calls, helius.ts:3189-3203) × 1,440 cycles is
  exact while the lane is spent in full (the wallets.md hour series). The backfill shrinks with it;
  it is ≤642 a day, ignored.
- **Coverage.**
  - The per-tier coverage today is measured (`match_coverage.out`).
  - The projection is _inferred_: Empty-known on non-near alerts and hourly rows scaled by
    budget/20. That is an **upper bound on the loss**, because part of today's known share comes
    from contenders' full reads of shared wallets.
  - The lower bound is ~0 at 15: if the slots cut were all going to quiet coins that never match.
- **Rug proxy.** `tail_risk.out` gives an association: +2.0 points [0.8, 3.2]. Multiplying it by
  the projected newly-unread alerts gives the "fall 80%" counts. They are _inferred_ upper bounds.
- **Not measurable from saved data:**
  - the split of the 20 slots by tier;
  - how many alerts a day are held for Empty, and for how long, because the filter list is not
    saved;
  - the share of null Empty that is a bound rather than unread.
    Tally I1 (section 6, item 1) gives all three.

### 2.4 How it ships and rolls back

- **A1 and A2:** one env var on `trenchscanner-worker` (render.yaml); takes effect at the next
  restart. Roll back by unsetting it, which returns the env.ts default of 20.
- **A3 at 1:** env.
- **A3 at 0:** a code change (schema and the change-check gate), behind no flag.
- **Risk:**
  - more user alerts without the Empty cut;
  - for A2 and A3, lapsed Empty rejects;
  - for A3, Empty-capped filters always delayed 180 s.

**Recommendation.**

- **A1** is the most a no-regret balance cut can be, _if_ the owner accepts the A1 row's alert line
  as its cost. Ship it with the I1 tally, so the next decision rests on the measured split.
- **A2:** only if I1 shows the churn tail takes 10 or more of today's 20 slots.
- **A3:** no.

---

## 3. Cut B: linked wallets for non-contenders

### 3.1 What the line buys, part by part

**Total.** scan/linkedWallets is 74,695 on 12-14 (mean 75,740), plus entry-fast-path/linkedWallets
10,236 (mean 10,506). Sources: `meter_lines.out` and code caps.

| Part                    | Methods (12-14)                                                                                    | Budget in front (code)                                                                                                                                                                                                                                                                                             | Non-contender share                                                                                                                                                                                                                                          | Consumers                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Top-holder lists        | gPA V2 8,859; native-SOL gMA 3,347 (0.38 per list read, reused 5 min, linkedWallets.ts:649-710)    | LINKED_HOLDER_READS 5 a cycle, contenders first (env.ts:400; scanJob.ts:1044, 1055-1072). It binds: exactly 300 an hour in 7 of 15 hours. Above-cap hours (369-429 an hour) are opened maps (WATCHED_HOLDER_READS 10, env.ts:417), ~1,660 a day.                                                                   | ~4.2-4.7 of the 5 (_inferred_: contenders need ≤1 list per 10 min each, ~0.3-0.8 a cycle)                                                                                                                                                                    | The chain's top 25 for Linked, CEX, same-time and bundles; Fresh over the top 25 (screen and filters "N/25"); the screen's concentration cuts while the list is under 15 min old (CURRENT_HOLDERS_MAX_AGE_MS, linkedWallets.ts:426-436), else RugCheck's list; transfers (need the list's accounts); the bubble map                                                                                                                                                     |
| New-wallet funder reads | Signature page (1) + ≤4 getTransaction walk, or one gTFA (10) for a busy wallet: 4,770 = 477 calls | Contender extra 30 plus shared 5 a cycle (env.ts:385, 391). The waited pass (contenders, held alerts, or every coin while a Linked-capped filter is active, scanJob.ts:2560-2576) draws on both. Opened maps and called coins draw on the shared 5. Every other band coin gets **no** new reads (scanJob.ts:1102). | ≤5 wallets a cycle ≈ ≤18k a day at ~2.5 credits a wallet (_inferred_), plus held alerts' draw on the extra (unknown)                                                                                                                                         | Linked, CEX and the rest for held alerts, opened maps and called coins; WalletFunder for every later coin those wallets hold; dev-launch funder graph (devLaunchRiskJob)                                                                                                                                                                                                                                                                                                |
| Hot-funder checks       | Signature pages                                                                                    | One per new or 7-day-stale funder, capped at each pass's new-lookup budget and not charged to it (linkedWallets.ts:283-301; FUNDER_RECHECK_MS 7 d, :42)                                                                                                                                                            | Unknown                                                                                                                                                                                                                                                      | The hot verdict. A Linked reading is null while any funder's verdict is unknown (linkedWallets.ts:1250-1255).                                                                                                                                                                                                                                                                                                                                                           |
| Holder transfers        | Signatures + getTransaction                                                                        | 60 signatures + 30 transactions a cycle for the whole cycle (env.ts:407-408; scanJob.ts:1053-1054), only for opened and model-called coins (holderTransfers.ts:262-268). The holder stream skips re-reads (holderTransfers.ts:325-337).                                                                            | All of it is non-contender, unless a contender is also called or opened. One heartbeat cycle: 8 signatures, 0 transactions, 5 stream-skipped, 11 deferred, against 11 + 1 for funders and hot checks. ≈11.5k a day if typical (_inferred_, n=1); cap 129.6k. | `transferredSupplyPct` / `transferWalletCount` (recorded only, not a learner input; 8% of decision rows); Linked counted with transfers on those coins (scanJob.ts:2709-2731, which changes linkedWalletCount and the Linked screen cut there); HolderTransferEvent → the KOL Possible Side and Multi-Wallet-Bundle flags (holderTransfers.ts:458-466); the map's transfer links; filter and gate `maxTransferredSupplyPct` (matchFilters.ts:228; modelGate.ts:58, 235) |

**Hour by hour** (`hour_regress.out`, 14 hours on 12-15), linked signatures go with activity:

- per decision an hour: +94 [60, 129], R² 0.71;
- the hour range is 540-3,114.
  So most of the line is demand-driven: the contender lane plus the transfers of called coins. It is
  not one budget spent in full.

### 3.2 Menu

| Extent                                                                                                                                                                               |                                                                                                   Credits a day | $ a month | Which coins lose which reading                                                                                              | Coverage                                                                                                                                                                                              | Screen and rug path                                                                                                                                                                       | Held filter alerts                                                                          | Bubble map                                                              | Decisions                                                  | Model                                                                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------: | --------: | --------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **B1** LINKED_HOLDER_READS 5 → 3 (env)                                                                                                                                               |                                                         2,880 gPA + ~1,100 gMA (0.38 per list read) ≈ **4,000** |      0.61 | Non-contender coins' chain top 25 is re-read ~40% less often. Lists already run past 10 min because 5 binds.                | Match rows on the chain's list (76%) fall. More Linked over RugCheck's 19-20, and more Fresh over the top 10 instead of N/25. Linked known stays ~unchanged, because funders are cached (_inferred_). | Concentration cuts on RugCheck's list more often for non-contenders. Linked and CEX cuts on 19-20 holders (the count cut scales, countCutFor).                                            | No change                                                                                   | Unopened maps' lists older. Opened maps have their own 10.              | None: contenders first. Linked waits since boot: 1.        | Linked inputs over 19-20 on more hourly rows (a value shift, not a blank). Not simulated; bounded by the family drop (−linked: AUC +0.0000 [−0.0040, +0.0040]).                     |
| **B2** 5 → 0 (env)                                                                                                                                                                   |                                   7,200 gPA + ~2,700 gMA + most transfers (opened maps keep their own 10 reads) |      ≥1.5 | Everyone, contenders included                                                                                               | Linked over RugCheck's list on every row. Decisions stop waiting for Linked (`readsOn` false, scanJob.ts:902).                                                                                        | As B1, for model calls too                                                                                                                                                                | —                                                                                           | No chain lists; transfers stop                                          | Faster for coins over 10 min (no 60 s wait). Inputs shift. | Not a non-contender cut. **No.**                                                                                                                                                    |
| **B3** Transfers for opened coins only (code: drop `called` at holderTransfers.ts:267)                                                                                               |                                                      Transfers × the share not opened ≈ **10-25k** (_inferred_) |   1.5-3.8 | Model-called coins nobody has open                                                                                          | transferredSupplyPct on hourly and match rows (23% / 20%) falls toward the opened share                                                                                                               | Linked counted with transfers on called coins reverts to funding alone. That is a lower count on coins whose holders passed coins between them, so the Linked cut catches fewer of those. | Filters capping transferredSupplyPct wait 180 s, then pass unknown                          | Called coins' transfer links come only once opened, with one read lag   | None                                                       | Recorded-only input. Linked inputs on ~8% of decision rows (called coins re-decided) lose the transfer links. Not simulable from the export (no "without transfers" values banked). |
| **B4** Transfers off (env HOLDER_TRANSFER_SIGNATURE_READS_PER_CYCLE=0, HOLDER_TRANSFER_TX_READS_PER_CYCLE=0)                                                                         |                                                                                       B3 + the opened-map share |         — | All coins                                                                                                                   | transferred* null everywhere                                                                                                                                                                          | As B3, for every coin                                                                                                                                                                     | As B3                                                                                       | No transfer links at all                                                | None                                                       | As B3; and HolderTransferEvent stops feeding the KOL side and multi-wallet flags, which kolBundledPct reads over time                                                               |
| **B5** Hot-funder re-check 7 → 30 days (code: FUNDER_RECHECK_MS, linkedWallets.ts:42)                                                                                                | Unsized; likely ≤3k (_inferred_: re-checks only of funders seen again after 7 days; first checks are unchanged) |     ≤0.46 | —                                                                                                                           | Verdicts up to 30 days old                                                                                                                                                                            | A funder that turned exchange-like within 30 days still counts as a link (more Linked, safer) or the reverse                                                                              | —                                                                                           | —                                                                       | —                                                          | Negligible                                                                                                                                                                          |
| **B6** Linked for contenders only (code: waited pass = contenders; opened and called passes get no new funder reads; top-holder reads for contenders and opened maps; transfers off) |            ~**25-45k** (_inferred_: B1-style list reads 8.3-9.4k + transfers 10-25k + shared funder reads ≤18k) |   3.8-6.8 | Held alerts, opened maps and called coins lose new-holder funders. Every non-contender coin reads from stored funders only. | Linked known on non-near alerts (90-97% today) falls toward cache-only. The 12-12 floor is 16%.                                                                                                       | Non-contender alerts wait 180 s (holdForLinked), then **go out without the Linked and CEX cuts**. Those cuts catch 1-3 of ~85 failing coins alone.                                        | **Every non-contender match whose Linked is unread waits up to 180 s**, then alerts unknown | Unopened maps stop following new holders, and opened maps' clusters lag | None (contenders keep 30 + 5)                              | Hourly-row skew (linked missing). The `L train 40%` and `65%` masks are within noise (1.5), and the full drop costs nothing.                                                        |

### 3.3 Evidence and what is inferred

- **Measured:** the method totals by day and hour, the gPA cap binding, the chain-list share, and
  Linked known by tier.
- **_Inferred_:**
  - every split of signatures and getTransaction among funders, hot checks and transfers. The
    one-cycle heartbeat ratio is n=1.
  - the contender share of list reads;
  - the ~2.5 credits per new wallet (env.ts:374-377 says two 1-credit calls, 11 for a 1,000+
    transaction wallet, plus one per new funder; the fast-path line's ratio of getTransaction to
    signatures is 0.56).
- **Open: is a Linked-capped filter active?** If one is (scanJob.ts:2560-2576), every coin is
  "waited". It then draws on the contender extra too, and holdForLinked holds nothing, so B6 needs
  the waited pass split by contender in code. The admin filter list settles it.

**Once the coordinator's labels are live, read these:**

- `scan/linkedWallets/topHolders` (gPA V2 + gMA). gPA V2 above 7,200 a day is opened-map reads.
  While the 5 still binds, B1 saves 2/5 of the rest plus its native-SOL gMA. The contender part,
  which B6 keeps, needs a counter (section 6, item 3).
- `scan/linkedWallets/holderTransfers`: B4 is the whole of it. B3 is it times the share of
  transfer groups that are called but not opened (add `transferGroups: {watched, calledOnly}` to
  `holderTransferCalls`).
- `scan/linkedWallets/hotFunders`: the B5 ceiling. Add the verdict's age at re-check to split first
  checks from 7-day re-checks.
- The remainder `scan/linkedWallets` (funder pages, walks, busy gTFA): split it by lane with an
  `onLookups` counter (contender extra / shared, scanJob.ts:1089-1094).
- The same four under `entry-fast-path/linkedWallets/*`.

### 3.4 Ship and roll back

- **B1, B2, B4:** env, rolled back by unsetting.
- **B3, B5, B6:** code, behind a flag whose default is today's behaviour, e.g.
  `HOLDER_TRANSFER_SCOPE=watched|called` and `LINKED_NON_CONTENDER_READS=true`.
- **Recommendation:**
  - B1 if the owner wants the last ~4k;
  - B3 once the label shows transfers at 15k or more;
  - B2, B4 and B6: no.

---

## 4. Cut C: snipers for non-contenders

### 4.1 What it buys

**Launch-buyer reads.** One 10-credit gTFA page, with up to 3 pages deep only for contenders
(launchSnipers.ts:477-486).

- **Spend:** scan/snipers gTFA 40,060 (4,006 calls) and entry-fast-path/snipers 12,990.
- **Budget:** 2 non-contender reads a cycle and 15 for contenders (env.ts:673, 677). Within each,
  first reads go ahead of re-reads of incomplete lists (launchSnipers.ts:466-475).
- **A complete read is immutable** and kept while the Token lives.
- **Incomplete lists** (under 25 buyers) are re-read on a back-off of 5 → 60 min, or 2 min for a
  contender (launchSnipers.ts:106-145).

**Holdings refresh.** gMA, 5,287 a day in the scan.

- Band coins every 900 s; contenders and coins held on Block 0 every 60 s (env.ts:728-729;
  launchSnipers.ts:525-543).
- At most 500 accounts a cycle.
- **A reading whose holdings are over 30 min old is dropped whole**, figures and all
  (launchSnipers.ts:147, 266).

**Consumers.**

- Block 0 for the screen's cut (34 rejections in 6 h; 1-2 of ~85 alone).
- The decision wait for coins 10 minutes or older.
- Users' Max snipers and Block 0 filters.
- 15 learner inputs.
- The scan score's holder part.
- Dev holding.
- The bubble map's sniper tags (opened coins are third in the sniper order, scanJob.ts:2534-2538).
- The launch-buyer freshness (scan/launchBuyers 2,304), which runs on the launches read.

**The non-contender share is not metered.**

- Upper bound: 2 × 1,440 × 10 = 28,800 a day in the scan. The scan's gTFA ran 88-212 calls an hour
  on 12-15, against a 120-an-hour non-contender cap.
- Hour by hour it goes with decisions: +4.05 [1.49, 6.62] calls an hour per decision, intercept 38
  [−26, 102] (`hour_regress.out`). That is consistent with first reads tracking new coins rather
  than a full budget.
- Most likely ~10-20k (_inferred_). The gtfa.md counter of pages by reason, split by contender,
  settles it.

### 4.2 Menu

| Extent                                                                                                                                |                                                                                              Credits a day | $ a month | Which coins lose which reading                                                            | Coverage                                                                                                                                                                           | Screen and rug path                                                                                                                                       | Held filter alerts                                                | Bubble map                                      | Decisions                                                                                                                                                                                                                                                                                                                                                                   | Model                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------: | --------: | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| **C1** SNIPER_LAUNCH_LOOKUPS_PER_CYCLE 2 → 1 (env)                                                                                    |                                     ≤14,400 (the real figure is the non-contender reads above one a cycle) |     ≤2.19 | Never-contender coins: first reads queue longer, and incomplete re-reads wait behind them | Block 0 on tail and recent alerts (87-90% today) lower by the queue delay                                                                                                          | Block 0 cut later on those alerts                                                                                                                         | Sniper-capped filters can hit the 180 s limit more often          | Opened maps' tags later (third in line)         | None                                                                                                                                                                                                                                                                                                                                                                        | Within noise (`S train 15%`)                                    |
| **C2** 2 → 0 (env; contenders keep 15, scanJob.ts:668-670)                                                                            | ≤28,800 + the fast path's non-contender reads + part of launchBuyers; **most likely ~10-20k** (_inferred_) |     ≤4.38 | **Coins never contenders never get a launch read**                                        | Block 0 on non-near alerts → ~0 for never-contender coins (12-12: 4%). Near alerts keep ~98%. Hourly rows' sniper inputs fall.                                                     | **The Block 0 cut is skipped on those alerts.** Block 0 is a rare sole reason (1-2 of 85), but it is the 67mas-type washed bundle (rugScreen.ts:216-231). | Filters capping snipers or Block 0 wait 180 s, then alert unknown | Unopened, never-contender coins: no sniper tags | **Young contenders (81% of decisions) don't wait for Block 0.** Their launch read now runs in the decision cycle (inside the 15 s stage budget, scanJob.ts:3189-3193) instead of earlier: Block 0 unknown when it misses the stage (_inferred_ small, since 61% of decisions are at band entry, already read in the fast path today). Coins 10 minutes or older wait ≤90 s. | `S young 10% train+test`, `S train 40%` and `60%`: within noise |
| **C3** SNIPER_HOLDING_REFRESH_SECONDS 900 → 1,740 (env)                                                                               |            ~1,000-1,500 (_inferred_: the band's part of 217 gMA an hour, intercept 142 [109, 175], halved) | 0.15-0.23 | Non-contender band coins not held on Block 0                                              | Holdings age: median ~7.5 → ~14.5 min, p90 ~13.5 → ~26 min (cadence, _inferred_). **Stop below 1,800 s**, or readings expire at 30 min and the whole figure goes unknown for gaps. | Block 0 holders mostly only sell, so a staler reading reads Block 0 high or equal, which is conservative. Coins at the cut refresh every 60 s anyway.     | Sniper filters read older holdings                                | Tags older                                      | None                                                                                                                                                                                                                                                                                                                                                                        | Holding inputs on hourly rows staler (not simulated; small)     |
| **C4** Launch reads for contenders, held alerts and opened maps (code: the non-contender slice takes only `alerted`/`watched` groups) |                                                                                          Between C1 and C2 |         — | Tail coins only                                                                           | Tail alerts lose Block 0. Filters and maps keep it.                                                                                                                                | As C2, for tail alerts                                                                                                                                    | No added wait                                                     | Unchanged for opened maps                       | As C2                                                                                                                                                                                                                                                                                                                                                                       | As C2                                                           |

**Ship and roll back.**

- C1-C3: env.
- C4: code, behind a flag.
- The env.ts comment at 670 ("0 turns the chain read off") is stale: since the contender budget
  (sniperReadsOn), 0 turns off only non-contender reads.

**Recommendation.**

- Do not choose C1 or C2 until the per-lane counter has run for a day. If the non-contender share
  is near the cap, C4 keeps filters and maps whole for most of C2's saving.
- C3 is low-risk but tiny.

---

## 5. Cut D: New Pairs holder checks (NEWPAIRS_HELIUS_DAILY_CREDITS 10,000, env.ts:233; admin panel can lower it)

**What it buys.** Since 12-11 (owner's yes), every listable New Pairs coin's latest holder sample
gets the alert screen's wallet checks over its top 25: Linked, CEX-funded and Fresh
(newPairsWalletChecks.ts:16-30). A coin failing them is unlisted (`linked_wallets`, `cex_funded`,
`fresh_wallets`; safety.ts:142-157). Until it is read, the coin is listed without those cuts
(walletReason returns null).

**Order and limits.**

- **Order:** never-read coins first, then best score; 30 samples a run, 60 new lookups per kind.
- **The run only starts** with 1,260 credits left under the cap, less a 600 discovery reserve
  (newPairsWalletChecks.ts:32-36, 70-74, 119; holders.ts:31).
- **Holder samples come first:** the same job reads them before the wallet checks
  (newPairsJob.ts:143-149). They feed the concentration, whale and fake-holder cuts.

**Spend** (`meter_lines.out`).

- 12-13: 9,116; 12-14: 9,124, which is cap-bound in the evening (_inferred_).
- By method on 12-14:
  - gTFA 4,830, signatures 1,959 and getTransaction 494: the wallet checks, ~7,300.
  - gMA 1,211 and gPA V2 630: holder samples and extensions, ~1,840.
- Heartbeat: 152 credits a run for ~9 samples, ≈17 credits a sample check, so ≈430 checks a day at
  ~7.3k (_inferred_).
- It uses its own HeliusClient, so it gets no 10-min page reuse with the scanner (index.ts:1524-1530).

| Extent                                                                                                 | Credits a day saved (vs 12-14) | $ a month | Effect                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------ | -----------------------------: | --------: | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **D1** cap 7,500                                                                                       |                         ~2,200 |      0.33 | ~250-300 sample checks a day instead of ~430 (_inferred_: cap − 600 reserve − ~1,840 holder samples − up to 1,260 start margin, ÷ ~17 a check). Re-checks of new samples drop first, since never-read coins go first. |
| **D2** cap 5,000                                                                                       |                         ~4,700 |      0.71 | ~80-150 checks a day. Lower-score listed coins go unchecked for longer or never.                                                                                                                                      |
| **D3** wallet checks off (code flag on `walletChecks`, or a cap ≈2,500 that leaves the holder samples) |                   ~6,600-7,300 |   1.0-1.1 | No Linked, CEX or Fresh cuts on the New Pairs list. Listed coins show without them, as before 12-11.                                                                                                                  |
| **D4** cap 0                                                                                           |                         ~9,100 |      1.39 | Holder samples stop too. Concentration cuts fall back to Jupiter's `topHoldersPercentage` (safety.ts:128-136).                                                                                                        |

**Not measurable here:** how many New Pairs coins the wallet checks unlist. A read-only count of
`NewPairToken` rows whose `unlistedReason` is `linked_wallets`, `cex_funded` or `fresh_wallets`
since 12-11, against those checked (`NewPairHolderSample.walletsReadAt` not null), settles it.

**Recommendation.** D1 or D2 is the owner's call: a list-quality trade on graduated coins, with no
scanner or model effect. Not D3 or D4 without that count.

---

## 6. What would settle what could not be measured

1. **I1 (wallets.md 4), a wallet-read tally by tier and path.** It settles A outright.
   - Counts per tier and path: groups seen, cache hits, coverage misses, SOL-unchanged, skipped for
     budget, early-stopped, wallets read (shared / contender).
   - Plus the **bound rate**: Empty readings that are an atMost bound, against unread.
   - Expose it on the heartbeat as a since-boot sum. One day gives each A extent's exact coverage
     loss.
2. **A held-alert counter in resolveAlertTargets** (matchDispatch.ts:337-353): holds started, by
   reason (Fresh, Linked pending, Empty cap, sniper cap...), how they ended (figure landed / timed
   out at 180 s), and the hold time. This gives "how many alerts a day wait and how much longer"
   under each extent.
3. **Linked labels (coordinator)** plus two counters: `onLookups` split contender, shared and
   watched/called; `transferGroups` opened vs called-only. The verdict's age on hot-funder
   re-checks (3.3).
4. **Snipers by lane:** `sniperReads` split contender / non-contender × first / incomplete / deep
   (launchSnipers.ts:488-516), as since-boot sums. One day settles C1, C2 and C4.
5. **Filter list (admin, read-only):** the count of active filters capping Max Empty, Max Fresh, any
   Linked figure, snipers or Block 0. This tells whether `walletFiltersActive` and
   `linkedFiltersActive` are true, which changes B6's code shape and the held-alert volume.
6. **Rug proxy, cause rather than association:** a one-day A/B at A1 (flip the env for 24 h), then
   compare the fall-80% rate and the Empty-unread share on tail alerts against the day before and
   after.
7. **New Pairs:** the unlist count above.

## 7. Where the brief or comments are off

- **Sniper holdings.** The brief's band refresh "900 s" can only be stretched to just under
  1,800 s. Past it, a reading is dropped whole (launchSnipers.ts:147, 266), figures included.
- **Shared balance budget "0".** The schema refuses it (env.ts:659 `.positive()`). 1 is the env
  floor, and 0 needs the change-check gate fixed (2.2).
- **LINKED_HOLDER_READS_PER_CYCLE 0** is not a non-contender cut. Contenders read from the same 5
  first, and 0 also turns off the decisions' Linked wait (scanJob.ts:902).
- **Stale comments:**
  - env.ts:670 on SNIPER_LAUNCH_LOOKUPS_PER_CYCLE 0.
  - env.ts:383 ("~30k credits a day together"; the line is ~75k).
  - env.ts:403-404 (transfers "contenders only"; it is opened and called coins since 11-02).

## 8. Evidence index

All under `/tmp/claude-0/s/807032852421/scratchpad/audit/scripts/study_holders/`, each with its
`.out`:

| Script                                                    | What it gives                                                                                                                                                                                                                                                  |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fill_by_kind.py`                                         | Holder-input fill by row kind, from the saved stats_features file (1.2)                                                                                                                                                                                        |
| `match_coverage.py`                                       | Match rows by tier proxy: Empty, Linked, CEX, Block 0 and Fresh known with Wilson intervals; by day; outcomes by known/unknown. Run with no argument it covers 12-01..12-15; with `2026-11-24` it covers the whole export, but match rows start only on 12-07. |
| `tail_risk.py`                                            | Age-standardised fall-80% excess for Empty-unknown non-near alerts, with a bootstrap interval (1.4)                                                                                                                                                            |
| `outage_1212.py`                                          | 12-12 credits-out: readings and outcomes of alerts inside and outside the window (1.4)                                                                                                                                                                         |
| `decision_speed.py`                                       | Band-to-decision time, age mix, Block 0 and Linked on young and old decisions, boot time and holds per hour (1.1)                                                                                                                                              |
| `list_source.py`                                          | Linked over the chain's top 25 against RugCheck's list, by row kind (1.2)                                                                                                                                                                                      |
| `meter_lines.py`                                          | Per-day and per-hour credits for every holder-side label (3, 4, 5)                                                                                                                                                                                             |
| `hour_regress.py`                                         | Hourly calls against decisions an hour: intercepts and slopes (3.1, 4.1). 14 points: context, not a split.                                                                                                                                                     |
| `replica/study_ablation.py`, `replica/study_ablation2.py` | Masked-input replica variants. Predictions are in `study_preds*.npz`, which hold production rows and stay in scratch.                                                                                                                                          |
| `replica/rebase.py` + `findings/model_value/evaluate.py`  | Paired metrics: `eval_vs_base.md`, `eval_vs_E30.md`, `eval2_vs_base.md`                                                                                                                                                                                        |

Reused: `scripts/wallets/wallet_regime.py` (shared lane spent in full, gPA cap binding) and
`findings/screen.md` (rule counts).
