# Wallet reads in TrenchScanner: Helius credit audit, 2026-12

Topic: every Helius read made about a wallet. That covers the Empty check (balances), the Fresh
check (first activity), the linked and CEX funders, holder transfers, sniper holdings, New Pairs
wallet checks and wallet names.

Code: TrenchScanner at 1156b00. It is the same as the pinned 2297c14 apart from curveTape.ts, so
every `file:line` below holds for 2297c14.

Data sources:

- The saved meter: `raw/helius_20261215T172525Z.json` (day grain) and
  `raw/helius_hour_20261215T175324Z.json` (hour grain).
- The heartbeat: `raw/worker_20261215T172535Z.json`.
- `raw/stats_ops_lookups_*`, `raw/stats_ops_screen*_*`, `raw/env_*`.
- `exports/outcomes_21d.jsonl.gz`.

Scripts are in `scripts/wallets/`:

- `wallet_lines.py`: meter table, errors, hour profile.
- `wallet_regime.py`: budget binding, repeat bound, recent-tier saturation.
- `recent_share.py`: share of decided coins that were recent or called.
- `outcome_wallet_coverage.py`: wallet-input fill on outcome rows.
- `screen_nulls.py`: null wallet figures in the saved screen samples.

Conventions:

- "6-day mean" is the mean of 12-08..12-14 excluding 12-12.
- $ a month = credits a day × 30.4 × $5 / 1M.
- Production settings come from `raw/env_*`:
  - SCAN_INTERVAL_MINUTES=1, so there are 1,440 cycles a day.
  - WALLET_FRESHNESS_MAX_LOOKUPS_PER_CYCLE=35.
  - ENTRY_FAST_PATH_MAX_PER_MINUTE=30.
  - NEWPAIRS_HELIUS_DAILY_CREDITS=10000.
  - Every balance and linked budget is unset, so the env.ts default applies.
- Anything not derived from a script, a saved file or `file:line` is marked _inferred_.

No production reads were made (0 of 3), and nothing in either repo was modified.

---

## 0. Headline

1. **The balance line is set by a budget, not by demand.**
   - `scan/wallets` getTokenAccountsByOwnerV2 was 90,312 calls on 12-14.
   - Of that, 57,600 a day is the shared budget: WALLET_BALANCE_LOOKUPS_PER_CYCLE 20 wallets
     (env.ts:659) × 2 calls (one per token program, helius.ts:3189-3203) × 1,440 cycles.
   - Hour by hour on 12-15 (hours 03-17), the line never fell below 2,674 calls against the
     shared cap of 2,400 an hour. The backfill that gets the leftover (scanJob.ts:3165-3183)
     spent about 0 in most hours (`wallet_regime.py`). So the shared budget is spent in full
     almost every cycle.
   - The rest, **at least 32,712 calls a day**, is the contenders' own budget (30 wallets,
     env.ts:666). That is about 11.4 of the 30 wallets a cycle, so that budget does not bind.
   - Consequence: a free saving inside the shared lane does not lower the bill. It lets the
     same 20 slots reach further down the queue, which is more coverage. It turns into credits
     only together with a budget cut (T1).
   - Savings in the contender lane, the fast path (`entry-fast-path/wallets` 18,241 a day) and
     the linked funder reads lower the bill directly, because those lines are demand-driven.
2. **At least 28% of full balance reads in one hour were repeats of a wallet already read that
   hour.**
   - In 16:38-17:38 on 12-15 there were about 2,490 full reads against 1,805 distinct wallets
     touched (`wallet_regime.py`).
   - Many of these repeats are legitimate: a contender's or recent coin's wallet whose SOL moved
     is re-read at the 10-minute TTL.
   - Others are not: coverage misses, and the same wallet read on two paths at once.
   - The meter cannot tell them apart. Section 4 gives the tally that would, with no change to
     any read.
3. **Free candidates, all aimed at the repeats:**
   - F1: re-price a fresh row from its stored balances when it lacks a newly relevant coin.
   - F2: let the fast path price the band's coins too, so its readings cover them.
   - F3: share an in-flight balance read between paths.
   - F4: one SOL read instead of two where both fit in one call.
   - None can be sized from the saved data. The upper bounds and the tally to size them are
     below.
4. **Linked side, 45,737 getSignaturesForAddress a day:**
   - Each new wallet costs one 1000-row signature page (helius.ts:456, 1038-1077). That page is
     shared for 10 minutes with the Fresh check and the hot-funder check (helius.ts:477;
     index.ts:559-562).
   - The funder walk is at most 4 getTransaction calls (core wallets/linkedWallets.ts:122). A
     busy wallet instead takes one 10-credit getTransactionsForAddress (helius.ts:1964-2011).
   - The answer is cached: in the database and in memory until the wallet's newest transaction
     plus 7 days. After that, the stored answer is checked again with a 1-credit page and no
     walk (linkedWallets.ts:145-191; helius.ts:1867).
   - The same wallet is **not** walked again for another coin.
   - The line also carries hot-funder pages (linkedWallets.ts:294-304) and holder-transfer
     pages (holderTransfers.ts:304-405) under the same label. The meter cannot split those.
     Section 4, item I2 gives the split.

The lines in scope cost **226,840 credits on 12-14, about $34.5 a month**:

| Line                          | Credits |
| ----------------------------- | ------: |
| scan/wallets                  | 102,933 |
| entry-fast-path/wallets       |  18,241 |
| scan/linkedWallets            |  74,695 |
| entry-fast-path/linkedWallets |  10,236 |
| newpairs-holders              |   9,124 |
| scan/snipers holdings gMA     |   5,287 |
| wallet-names                  |   5,300 |
| scan/walletBackfill           |   1,024 |

---

## 1. Call-site table

Credits are from `wallet_lines.py`. "12-14" is the day; "mean" is the 6-day mean.

| #   | Call site (file:line)                                                                                                                                | Method                                      | Meter label                   |                                                                     12-14 |                      Mean | What consumes it                                                                                                                                                                                                                                                                                    | Cache / TTL / dedupe in front                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------: | ------------------------: | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | walletValuation.ts:196-199 → helius.ts:3184 `getTokenBalancesBatch` (one call per token program, 5 wallets a POST, helius.ts:675)                    | getTokenAccountsByOwnerV2                   | scan/wallets                  |                                                                    90,312 |                    87,997 | **Empty** (`emptyTop10WalletPct`): model input (features.ts:661), the safety screen's cut ("N% of top-10 holders are empty", rugScreen), user filters `maxEmptyTop10WalletPct`, the holder list's Empty tags                                                                                        | WalletHoldingsCache TTL 10 min (env.ts:740). Quiet coins 60 min (walletHoldings.ts:173, scanJob.ts:514). SOL change check (walletHoldings.ts:315-336; env.ts:748, 751). Coverage rule (walletHoldings.ts:284-303). Unique per call (walletHoldings.ts:241). Early stop off the full-read coins (walletHoldings.ts:345-357; scanJob.ts:542-560). Budgets: shared 20, contender 30. Failure back-off (walletHoldings.ts:25). Deferred balances kept 5 min (walletValuation.ts:101-103). **No in-flight sharing.** |
| 2   | walletHoldings.ts:328 and 394 → helius.ts:3289 `getLamportsBatch`; walletValuation.ts:234 and 286 → helius.ts:3268 `getMintDecimals`                 | getMultipleAccounts                         | scan/wallets                  |                                                                     4,804 |                     5,146 | The SOL change check; decimals for valuation                                                                                                                                                                                                                                                        | SOL is read twice per call: due stored rows first, then the wallets about to be fully read. Decimals are cached in memory only (walletValuation.ts:85), so they are lost on restart. 4,804 calls in 4,484 requests is about 3.3 a cycle.                                                                                                                                                                                                                                                                        |
| 3   | walletFreshness.ts → helius.ts:1631 `getEarliestActivityBatch` (cheap page, then the 1000-row page, then getTransactionsForAddress for busy wallets) | getSignaturesForAddress / gTFA              | scan/wallets                  |                                                             6,747 / 1,070 |             5,639 / 1,365 | **Fresh** (`freshTop10WalletPct`, model input features.ts:660, screen cut, filters), Fresh over the top 25                                                                                                                                                                                          | WalletActivityCache plus `settledActivity` memory (50k), valid until newest activity + 7 days (walletFreshness.ts:84-132). Budget 35 a cycle (env.ts:367), which does not bind (about 4.7 a cycle, _inferred_ from 6,747 / 1,440). Indeterminate back-off 20 min. Page reuse 10 min (helius.ts:477).                                                                                                                                                                                                            |
| 4   | Same as 1-2 on a fast scan (scanJob.ts:3119-3144 with `cycle=false`)                                                                                 | TABO V2 / gMA / sigs / gTFA                 | entry-fast-path/wallets       |                                        14,794 / 2,438 / 929 / 80 (18,241) |                    20,810 | Empty and Fresh for a coin entering the band, for decision speed                                                                                                                                                                                                                                    | The same caches. One coin a scan, so `mintsOfInterest` = that coin (walletHoldings.ts:244). At least 740 scans a day (14,794 ÷ 20 calls for a whole top 10), _inferred_. gMA is about 2.7-3.3 per scan.                                                                                                                                                                                                                                                                                                         |
| 5   | scanJob.ts:3165-3183 `startWalletBackfill`                                                                                                           | TABO V2 etc.                                | scan/walletBackfill           |                                                                     1,024 |                       642 | Empty and Fresh for coins not waited on                                                                                                                                                                                                                                                             | Leftover of the shared budget only. Governor tier "training" (heliusGovernor.ts:45).                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 6   | linkedWallets.ts:209-212 → helius.ts:1786 `getFundersBatch` (page of 1000, helius.ts:456; walk ≤4 getTransaction, core linkedWallets.ts:122)         | getSignaturesForAddress + getTransaction    | scan/linkedWallets            |                                                 part of 45,737 and 11,982 | part of 46,411 and 11,717 | **Linked/CEX/same-time-funded** (`linkedWalletPct`, `linkedClusterCount`, `linkedLargestClusterPct`, `linkedCreatorPct`, `cexFundedCount`, `sameTimeFunded*`; learner inputs, features.ts:88-98, 126, 140, 203), Linked and CEX screen cuts, filters, bubble map                                    | WalletFunder table plus `settledFunders` memory (100k), valid until newest activity + 7 days (linkedWallets.ts:65, 145-191). After that, 1-credit re-check with no walk (`knownOf`). In-flight sharing keyed wallet\|known\|walk (helius.ts:1810). Page reuse 10 min. Budgets 5 shared + 30 contender (env.ts:385, 391). Whole groups only.                                                                                                                                                                     |
| 7   | helius.ts:1964-2011 (funder of a busy wallet, sorted ascending)                                                                                      | gTFA (10 each)                              | scan/linkedWallets            |                                                         4,770 (477 calls) |                     5,022 | Same as 6                                                                                                                                                                                                                                                                                           | Stored as found afterwards. A "busy" row is re-read only once gTFA is usable again (linkedWallets.ts:168-176).                                                                                                                                                                                                                                                                                                                                                                                                  |
| 8   | linkedWallets.ts:294-304 → helius.ts:2018 `getFunderActivityBatch` (hot-funder check)                                                                | getSignaturesForAddress                     | scan/linkedWallets            |                                                            part of 45,737 |            part of 46,411 | Hot-funder verdict for the linked reading                                                                                                                                                                                                                                                           | FunderActivity verdict for 7 days (linkedWallets.ts:42). Capped at `maxNewLookups` per pass, but **not** charged to it (linkedWallets.ts:296-301).                                                                                                                                                                                                                                                                                                                                                              |
| 9   | scanJob.ts:1076-1088 → holderTransfers.ts:304 `resolveHolderTransfers`                                                                               | getSignaturesForAddress + getTransaction    | scan/linkedWallets            |                                                 part of 45,737 and 11,982 |                         — | `transferredSupplyPct` / `transferWalletCount`: **recorded only** for the learners since 10-26 (features.ts:1159-1165). Bubble-map transfer links. Filter and gate criterion (matchFilters.ts:228-230, modelGate.ts:58). Read only for watched and model-called coins (holderTransfers.ts:262-268). | Token accounts re-read every 10 min (holderTransfers.ts:60), skipped or deferred while the holder stream covers them (holderTransfers.ts:325-337). Caps 60 signatures + 30 transactions a cycle (env.ts:407-408).                                                                                                                                                                                                                                                                                               |
| 10  | linkedWallets.ts:492-709 `readTopHolders`                                                                                                            | getProgramAccountsV2                        | scan/linkedWallets            |                                                                     8,859 |                     8,883 | Top 25 for linked, transfers and the bubble map                                                                                                                                                                                                                                                     | Refresh 10 min (old coins 30 min), quiet coins keep their list. LINKED_HOLDER_READS_PER_CYCLE 5 (env.ts:400) **binds**: exactly 300 an hour in 7 of 15 hours on 12-15, more only from watched reads (env.ts:417).                                                                                                                                                                                                                                                                                               |
| 11  | linkedWallets.ts (`rememberNativeSol`, within 492-709)                                                                                               | getMultipleAccounts                         | scan/linkedWallets            |                                                                     3,347 |                     3,699 | Holders' SOL on the bubble map                                                                                                                                                                                                                                                                      | Reused for 5 min.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 12  | Same as 6-11 on a fast scan                                                                                                                          | sigs / getTransaction / gMA / gTFA / gPA V2 | entry-fast-path/linkedWallets |                              4,156 / 2,315 / 1,819 / 1,030 / 916 (10,236) |                    10,506 | Linked reading of the entering coin                                                                                                                                                                                                                                                                 | The same caches. Full budgets for one coin.                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 13  | newPairsWalletChecks.ts (run from newPairsJob.ts:143-149)                                                                                            | gTFA / sigs / gMA / gPA V2 / getTransaction | newpairs-holders              | 9,124 (gTFA 4,830; sigs 1,959; gMA 1,211; gPA V2 630; getTransaction 494) |                     4,665 | New Pairs list's wallet checks                                                                                                                                                                                                                                                                      | Its **own** HeliusClient (index.ts:1518-1527), so no 10-min page reuse with the scanner. Shares the database caches. Capped at 10k a day (owner decision, shipped). Ramped up since 12-11.                                                                                                                                                                                                                                                                                                                      |
| 14  | launchSnipers.ts:525-570 → `getTokenAccountBalances`                                                                                                 | getMultipleAccounts                         | scan/snipers                  |                                                    5,287 (1,423 requests) |                     5,032 | Snipers still holding, Block 0 held (screen cut), dev holding                                                                                                                                                                                                                                       | Refresh every 900 s in band and 60 s for contenders or coins held on Block 0 (env.ts:728-729; owner decision). At most 500 accounts a cycle (env.ts:732).                                                                                                                                                                                                                                                                                                                                                       |
| 15  | apps/api/src/walletIdentity.ts:263-300 (batch identity, up to 100 wallets a call, core walletIdentity.ts:87)                                         | Wallet API batch-identity (100 credits)     | wallet-names                  |                                                          5,300 (53 calls) |                     3,650 | Wallet names in the UI (display)                                                                                                                                                                                                                                                                    | 30-day cache in memory and the database (walletIdentity.ts:20). Batches flush on the oldest waiting 60 s, 100 queued, or a list with ≥20 misses (walletIdentity.ts:124-125, 293-299). Per-user caps. Governor tier "display".                                                                                                                                                                                                                                                                                   |

Errors and 429s on these labels over the 8 days in the file: scan/wallets 1, entry-fast-path/wallets 1,
scan/linkedWallets 0, entry-fast-path/linkedWallets 2, newpairs-holders 0 (`wallet_lines.py`).
**There is no failed-read waste worth a line.**

---

## 2. The questions

### Q1. Spend split by why a wallet is read

The balance path decides who reads in one queue, sorted at scanJob.ts:2505-2514. The order is:

1. contender
2. alerted (held for a wallet figure)
3. near (passed the pre-gate in the last 15 min)
4. recent (alerted in the last 6 h)
5. watched
6. rejectHeld
7. churn

Contenders pay from their own 30 first (walletHoldings.ts:362-365). Everyone else shares the 20
(walletHoldings.ts:362-371).

| Lane                                                            |          Credits a day (12-14) | Source                 | Binding?                                                 |
| --------------------------------------------------------------- | -----------------------------: | ---------------------- | -------------------------------------------------------- |
| Shared lane (alerted, near, recent, watched, rejectHeld, other) |              57,600 TABO (cap) | env.ts:659 × 2 × 1,440 | **Yes** (`wallet_regime.py`: hour minimum 2,674 > 2,400) |
| Contender lane                                                  | ≥32,712 TABO (90,312 − 57,600) | Same                   | No (about 11.4 of 30 wallets a cycle)                    |
| Fast path                                                       |                         18,241 | Meter                  | Demand (about 740-916 scans a day, _inferred_)           |
| Backfill                                                        |                          1,024 | Meter                  | Leftover only                                            |
| Fresh (first activity)                                          |            7,817 (sigs + gTFA) | Meter                  | Demand (budget 35 does not bind)                         |
| SOL check + decimals                                            |                          4,804 | Meter                  | Demand                                                   |

**What the meter cannot give** is the split of the shared lane by tier. Some evidence:

- **Recent tier.**
  - In each 6-hour window, 175-420 distinct coins had a user-filter match row (RECENT_ALERT_MS,
    walletPriority.ts:98). In-band coins at the heartbeat: 98.
  - 61.9% [60.6-63.3] of decided coins (n=5,094) had a match or a model call in the prior 6 h.
    - Match: 55.1% [53.7-56.5].
    - Model call: 22.9% [21.7-24.0].
    - Source: `recent_share.py`.
  - So "recent" and "called" (the 3-day non-quiet window, linkedWallets.ts:954; scanJob.ts:500)
    cover most of the band. The recent tier ranks most coins rather than singling a few out.
  - Model-called coins are already non-quiet through `called`. So the recent flag changes
    quietness only for coins alerted by user filters alone.
- **Quiet coins** (scanJob.ts:514; 60-min re-read) are last in line and early-stopped. While the
  budget binds they likely get little of the shared 20 (_inferred_).
- **Marginal cost of a tier is 0 credits while the lane binds.** The recent tier, the quiet
  period and the 3-day called window decide _who_ gets the 20 slots, not _how many_. Their cost
  appears only if the budget is cut (T1).
- **Correction to the brief.** A recently alerted coin is not simply "re-read every 10 min":
  - It becomes _eligible_ at the 10-minute TTL.
  - The SOL check spares wallets that have not moved (walletHoldings.ts:315-336).
  - It is early-stopped, because `recent` is not in `fullMints` (scanJob.ts:542-560).
  - It is reached only if the shared lane gets that far.
- **Coverage evidence.**
  - Empty is known on only **70-76%** of user-filter match rows (58% on 12-12), against 100% of
    event rows (`outcome_wallet_coverage.py`, n about 1,700-2,400 match rows a day, e.g. 12-14:
    74% [72-76], n=1,925).
  - In the last 150 screened rows of each saved sample, Empty is null in 58.7% [50.7-66.2] and
    63.3% [55.4-70.6] (`screen_nulls.py`, n=150 each).
  - Those nulls mix the early stop (designed: a bound, no exact %), budget skips and holder
    lists not yet in. The tally in section 4 would separate them.

Instrumentation that would give the tier split is in section 4, item I1.

### Q2. Caching of what cannot change

| Fact                           | Cached where                                                                          | How long                                                                                                                        | Re-read cost after                                                                                                | Re-read for another coin? |
| ------------------------------ | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------- |
| Funder (first funding)         | WalletFunder plus memory (linkedWallets.ts:145-191)                                   | Until newest tx + 7 d (linkedWallets.ts:65). Rows kept 90 d by `checkedAt`, which is not re-stamped on use (cleanupJob.ts:1063) | 1-credit page; the walk is skipped unless revived (helius.ts:1867; REVIVED_FUNDING_WITHIN_MS 24 h, helius.ts:226) | **No**                    |
| Creation time (first activity) | WalletActivityCache plus memory                                                       | Until newest tx + 7 d (walletFreshness.ts:100); re-stamped at 45 d (walletFreshness.ts:302-315); kept 90 d                      | One page                                                                                                          | **No**                    |
| Cluster as of an alert         | Frozen at alert from caches (freezeAtAlert; wide-map readings read the database only) | For good                                                                                                                        | 0                                                                                                                 | No                        |
| Hot-funder verdict             | FunderActivity                                                                        | 7 d (linkedWallets.ts:42)                                                                                                       | One page                                                                                                          | No                        |
| Mint decimals (immutable)      | **Memory only** (walletValuation.ts:85)                                               | Until restart                                                                                                                   | gMA per 100 mints                                                                                                 | Shared within the process |
| Wallet name                    | Memory plus the database                                                              | 30 d                                                                                                                            | 100 credits a batch                                                                                               | No                        |

The linked side's 45.7k getSignaturesForAddress:

- **What it walks.**
  - New wallets: one page of up to 1000 signatures each (helius.ts:456), shared with the Fresh
    read and the hot-funder check for 10 min (helius.ts:1038-1077; index.ts:559-562), with
    in-flight sharing (helius.ts:988-1027).
  - Hot-funder checks: one page per new funder.
  - Holder transfers: one page per holder token account, re-read after 10 min, newer signatures
    only.
- **Pages per wallet: one.** There is no second page. A busy wallet (full page) goes to
  getTransactionsForAddress sorted ascending, 10 credits (helius.ts:1964-2011).
- **Cached: yes**, as above. The same wallet's history is not walked again for another coin.
- **Measuring repeats.** The saved data has no WalletFunder count, so funder re-reads cannot be
  counted.
  - Indirect evidence that the 10-min page sharing works: 18,152 WalletActivityCache rows were
    stamped in 24 h (`stats_ops_lookups`), against about 7.9k Fresh-labelled pages and
    getTransactionsForAddress calls. The rest came from pages paid under the linked label, or
    from 45-day re-stamps. Weak evidence, _inferred_.
- **One repeat path.**
  - Take a holder whose newest transaction is older than 7 days, for example one that got the
    coin by transfer without signing.
  - Every pass that reaches it re-checks it through `knownOf`. Its new row's `validUntil` is
    still in the past (linkedWallets.ts:180-185, 240-245), so the check repeats.
  - It costs 1 credit per 10 min at most, because the page is reused, but it takes a lookup slot
    every cycle.
  - Not sizable from saved data. Section 4, item I2 counts it.

### Q3. Dedupe across the fast path and the scan, and across coins

- **Across coins in one call:** one read per wallet (walletHoldings.ts:241, 345-373).
- **Across calls and paths:** the WalletHoldingsCache row (10-min TTL) serves the other path, but
  only if it covers every coin the wallet is a top-10 holder of in that call, or is complete
  (walletHoldings.ts:284-303).
  - A reading that stopped early is common: a wallet already worth ≥$25 outside the coins of
    interest, or with unpriced mints, or more than 100 priced mints (walletValuation.ts:341-380).
  - Such a reading lists only the coins of interest _at read time_.
  - On a fast scan, the coins of interest are just the one coin (walletHoldings.ts:244).
  - So a fast-scan reading of a busy wallet does not cover its other band coins, and the next
    cycle reads it again in full.
  - The reverse also happens: the entering coin was not in the cycle's coins of interest.
- **Concurrent reads:** claims (scanClaims.ts) keep a cycle and a fast scan off the _same coin_,
  not off the _same wallet_. getTokenBalancesBatch has no in-flight sharing (helius.ts:3184-3261),
  while signature pages do (helius.ts:1048).
- **SOL change check hit rate:** **not measurable from saved data.**
  - The counts `solChecked` and `repriced` are only logged (walletHoldings.ts:506-520), not
    on the heartbeat or the meter.
  - Render logs would settle it without code. Otherwise use section 4, item I1.
- **Read on both paths within the freshness window:**
  - Balances: yes, when the row does not cover the other path's coin, as above.
  - Signature pages: no within the scanner process; the 10-min reuse covers cycle, fast path,
    Fresh and linked.
  - New Pairs: yes, its own client (index.ts:1522-1527) re-pays pages the scanner read in the
    last 10 min. This is bounded by its 1,959 signatures a day.

### Q4. Failed or wasted reads

- **Failed reads:** errors and 429s are about 0 (section 1).
- **Deferred wallets:** balances are kept 5 min (walletValuation.ts:96-103). Fixed already.
- **Over the 15-s stage budget:** reads continue in the background and are written
  (scanJob.ts:3145-3163). Not wasted.
- **Wallets with more than 300 mints or a truncated page:** they keep no stored balances and are
  read in full whenever due (walletHoldings.ts:526-536). This is by design.
- **Waste that is not failure:** the coverage-miss and concurrent re-reads (F1-F3), and the
  dormant re-check (Q2).
- **Reads with a narrow consumer:**
  - Holder transfers are recorded only for the learners.
  - They are filled only for watched and called coins, so a filter's `maxTransferredSupplyPct`
    is "skipped while unknown" on most coins (types.ts:724).
  - That is a tradeoff (T5), not waste.

---

## 3. Free-saving candidates, ranked by upper bound

All four save credits directly only on the demand-driven lanes: the contender lane, the fast path
and the backfill. In the shared lane the freed slots go to the next coin in line, which is more
coverage. To bank them, lower WALLET_BALANCE_LOOKUPS_PER_CYCLE by the slots they free (T1).

### F1. Re-price a fresh but uncovered row from its stored balances instead of a full read

**Change.**

- In walletHoldings.ts:291-296, coverage fails and the row is skipped (`continue`), so the
  wallet is read in full.
- Instead, when `row.balancesReadAt > freshCutoff` (balances read in full within the 10-min TTL)
  and `parseStoredBalances(row.balances)` is not null, add the address and its balances to
  `unchanged` (walletHoldings.ts:320).
- It then costs 0 in the budget loop (walletHoldings.ts:360), goes to `known`
  (walletHoldings.ts:401) and is priced by `valueWalletsFromBalances` against this call's
  `mintsOfInterest`, with no Helius read.
- The write path already leaves `balancesReadAt` alone for a re-pricing (walletHoldings.ts:445-452).

**Why it is identical.**

- Within the TTL, a covered row from that same read would be served as is
  (walletHoldings.ts:284-303).
- The coverage rule exists to stop a total that _includes_ a coin from being netted against a
  per-coin figure that _lacks_ it (walletHoldings.ts:291-295). Re-pricing computes both the total
  and the new coin's figure from the same stored balances, so they cannot disagree.
- Prices come from the same in-process quote cache a full read would use (PRICE_TTL 10 min,
  walletValuation.ts:35).
- If the wallet bought the coin after the stored read, the result is "as of the read", which is
  exactly the staleness the TTL already accepts for every cached row.
- This version is confined to rows whose balances were read within the TTL, so it needs no SOL
  check. The 60-minute version is T4.

**Credits.**

- Unsized. The saving is the coverage-miss re-reads of rows with stored balances.
- These are a subset of the repeats: at least 685 an hour (28% of full reads) in the one hour
  measured (`wallet_regime.py`). That figure is a floor on repeats _of every cause_, legitimate
  ones included.
- Each re-read avoided saves 2 credits. Per 1,000 wallets a day: 2,000 credits a day, $0.30 a
  month.
- If 20% of the repeats were F1 cases, that would be about 3.3k wallets, about 6.6k credits a
  day (_inferred_, illustration only).

**Risk.**

- The stored balances list at most 300 mints (walletHoldings.ts:528); a wallet with more is read
  in full as now.
- A wallet with more than 150 mints is priced on the first 150 (walletValuation.ts:37), as a full
  read would be.

**Test.** In walletHoldings.test.ts:

- A fresh incomplete row with stored balances read 5 min ago, plus a new group adding coin M:
  assert getTokenBalancesBatch is not called and `perMintUsd[M]` comes from the stored amount.
- With `balancesReadAt` 15 min ago: assert a full read, as now.
- Ship with item I1 to see the count.

### F2. Fast scans value the band's coins too

**Change.**

- Add `alsoValue?: ReadonlySet<string>` to WalletHoldingsOptions (walletHoldings.ts:43-84).
- At walletHoldings.ts:244: `mintsOfInterest = new Set([...groups.map(g => g.mintAddress), ...(opts.alsoValue ?? [])])`.
- In scanJob.ts, keep the last cycle's `walletGroups` mints (built at 2474-2514). Pass those of
  them whose quote is already cached as `alsoValue` on fast scans (the call at 3127).

**Why it is identical** (walletValuation.ts:341-380):

- The fast scan's own figure does not change:
  - `otherHoldingsUsd` is the total of every priced holding, whatever `interesting` is.
  - `perMintUsd[thisCoin]` is the same.
  - `complete` does not depend on `interesting`.
- What changes: an early-stopped reading now also lists the other band coins it holds. Within
  the TTL, the cycle's coverage rule then accepts the row instead of reading it again.
- Restricting `alsoValue` to coins with a cached quote is necessary. Otherwise `unknownInterest`
  (walletValuation.ts:368) would make the scan wait for a price, which is a latency change.
- Band quotes are seeded every cycle (seedQuotes, scanJob.ts:2516), so this drops almost nothing.

**Credits.**

- Unsized. Upper bound: the cycle re-reading every fast-scanned wallet, 14,794 credits a day
  (≤$2.25 a month).
- The real figure is the share of fast-scanned busy wallets that are also top-10 holders of
  another band coin within 10 min. Item I1's "previous full read < TTL ago, by path" counter
  gives it.

**Risk.**

- Ranking: band coins move from rank 1 to rank 0 (walletValuation.ts:222-223). The first 150
  mints change only for wallets holding more than 150 cached-quote mints; those are truncated
  either way.
- Rows grow by the non-zero band entries only (compactPerMint, walletHoldings.ts:586-596).

**Test.**

- A fast-scan call with `alsoValue={B}` for a wallet holding A and B, stopping early: assert
  `perMintUsd` has B.
- A following cycle call with groups A and B: assert no balance read.

### F3. Share an in-flight balance read between paths

**Change.**

- Add a module-level `Map<address, Promise<BalanceReading>>` in walletValuation.ts around
  196-199.
- Addresses already in flight await that promise instead of joining `toRead`.
- They are still recorded in `readings` and written as full reads.

**Why it is identical:** the same answer, from the same request, seconds apart.

**Credits.**

- Unsized, likely small.
- A fast scan's stage overlaps a cycle's wallet stage about 22% of the time (cycle
  `stagesMs.wallets` 6.4 s, fast-scan cross-to-decision 6.7 s, one cycle a minute; heartbeat,
  n=1, _inferred_). Only wallets in both coins' top 10 and unread repeat.
- Probably under 1k credits a day (_inferred_).

**Risk:** a shared failure fails both callers, each with its own back-off.

**Test:** two concurrent `resolveWalletHoldings` calls sharing one wallet, with a delayed stub:
assert one getTokenBalancesBatch for it.

### F4. One SOL read instead of two when everything fits in one call

**Change.**

- In walletHoldings.ts:315-336 and 389-400, when the due stored rows plus every unread address
  of `groups.slice(0, lookupGroups)` number ≤100, read their SOL in one getLamportsBatch before
  the budget loop.
- Use it both for the change check and as the pre-read SOL.

**Why it is identical:**

- getMultipleAccounts bills per call of up to 100 accounts.
- The SOL is still read before the balances, which is what the comment at
  walletHoldings.ts:387-388 requires.

**Credits.**

- At most 1 a call. On fast scans (one coin, at most 10 wallets) that is about ≤900 a day.
- On cycles, only when the set is small, so ≤1,440 a day.
- Upper bound about 2.3k a day, $0.35 a month.

**Risk:** none beyond the code; low value.

Also free but negligible:

- Persist mint decimals, which are immutable, so a restart does not re-read them.
- Restart re-reads are some tens of gMA calls (_inferred_).

**Not proposed:**

- Checking balances on one token program first (rejected by the owner).
- Merging the two balance calls per wallet. Credits are per call, and the two programs need two
  calls.

---

## 4. Instrumentation (no read change)

Ship these first. Every number marked unsized above comes from them.

**I1. Wallet-read tally per tier and path** (walletHoldings.ts plus the heartbeat).

- Add `opts.tierOf?: (mint) => Tier` and `opts.path?: "cycle" | "fast" | "backfill"`.
  - Tier is the first of contender, alerted, near, recent, watched, rejectHeld, quiet, other: the
    sort keys at scanJob.ts:2505-2514 plus `quietMints`.
- Count per path and tier:
  - groups seen
  - cache hits
  - **coverage misses**, split by stored balances (F1) or none (walletHoldings.ts:291-296)
  - SOL checked and unchanged (walletHoldings.ts:328-335)
  - groups skipped for budget, and early-stopped (walletHoldings.ts:345-373)
  - wallets queued, split shared or contender
  - found / failed / deferred (walletHoldings.ts:425-462)
- Add a small LRU (address → last full read time and path) to count **full reads whose previous
  full read was under the TTL ago**, by cause (coverage miss, SOL moved, concurrent). This sizes
  F1-F3 and explains the 28%.
- Expose `takeWalletReadStats()` beside `takeHeliusStageCredits()` at scanJob.ts:1737. Return it
  with a since-boot accumulator, like `decisionHoldsSinceBoot` (scanJob.ts:1817).
- Same pattern as the existing `takeLinkedWalletStats` (linkedWallets.ts:84).

**I2. Linked split.** Two ways:

- (a) Meter sub-labels: `withApiFeature("topHolders")` around `readTopHolders` (scanJob.ts:1057),
  `withApiFeature("holderTransfers")` around `resolveHolderTransfers` (scanJob.ts:1080) and
  `withApiFeature("hotFunders")` around `getFunderActivityBatch` (linkedWallets.ts:303). Labels
  nest (apiUsage.ts:325-328) to `scan/linkedWallets/holderTransfers` and so on.
  - The governor keys on the first segment and on the exact `scan/walletBackfill`
    (heliusGovernor.ts:45-55), so tiers do not change.
  - Check any dashboard keyed on the exact `scan/linkedWallets`.
- (b) Cheaper: since-boot sums of the existing per-cycle `linkedWalletCalls` and
  `holderTransferCalls` (scanJob.ts:1717-1719). Add a `hotChecks` key apart from funder pages
  (linkedWallets.ts:212 vs 304), and count `knownOf` re-checks with `revived=false`.
  - These count calls asked, not billed (page reuse makes some free), so they are upper bounds.

**I3. getMultipleAccounts split in scan/wallets:** add a `decimals` CreditTally beside
`heliusStageCredits.balances` (heliusStageCredits.ts) around walletValuation.ts:317-332.

---

## 5. Tradeoffs

$ a month = credits a day × 0.000152.

| #   | Change                                                                                                                                                                                        |                                                             Credits a day |              $ a month | What it costs                                                                                                                                                                                                                                                                                                                                              | Recommendation                                                                                                                                                                                |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------: | ---------------------: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T1  | Shared balance budget WALLET_BALANCE_LOOKUPS_PER_CYCLE (env.ts:659), 20 → 15 / 10. Each slot = 2 calls × 1,440 = 2,880 a day.                                                                 |                                                           14,400 / 28,800 |            2.19 / 4.38 | Fewer non-contender coins get Empty each cycle: held alerts, near, recent, watched, rejectHeld, then the rest (scanJob.ts:2505-2514). Match rows already show Empty unknown on 24-30% (`outcome_wallet_coverage.py`); a cut deepens that and slows held filter alerts (FILTER_WALLET_MAX_WAIT). The owner set 20 on 11-21 ("Early stop, budget 40 to 20"). | **Not blind.** Ship I1 and F1-F3, measure the slots they free per cycle, then offer the owner a cut of exactly that many. Coverage stays about where it is; the saving is what F1-F3 measure. |
| T2  | Recent tier (6 h, 10-min eligibility; owner decision 10-27)                                                                                                                                   |                                                   0 while T1's lane binds |                      0 | Ranking only                                                                                                                                                                                                                                                                                                                                               | Keep. Measured: 61.9% [60.6-63.3] of decided coins are recent or called, so the flag ranks most of the band. Its credit effect appears only with T1.                                          |
| T3  | Quiet re-read 60 → 120 min (walletHoldings.ts:173), or a narrower called window (WIDE_MAP_ALERT_DAYS 3, linkedWallets.ts:954) for quietness                                                   |                                                    0 while the lane binds |                      0 | Older Empty on quiet coins; frees slots for others                                                                                                                                                                                                                                                                                                         | No change. Revisit only alongside T1.                                                                                                                                                         |
| T4  | F1 extended to rows whose balances were read within WALLET_HOLDINGS_FULL_READ_MINUTES (60, env.ts:751) behind the SOL check; and/or 60 → 120                                                  |      Unsized: 2,000 per 1,000 wallets a day converted, minus about 10 gMA | 0.30 per 1,000 wallets | Balances up to 1-2 h old when SOL moved < 0.01 SOL (env.ts:748). The same rule the owner chose on 10-27, applied to more rows. Misses token-for-token swaps and transfers in.                                                                                                                                                                              | Measure the SOL-unchanged rate with I1. If it is high, offer the 60-min extension (owner's rule) first.                                                                                       |
| T5  | Holder transfers (holderTransfers.ts:262-268; caps env.ts:407-408): read for **watched coins only**, or re-read called-but-unwatched coins every 30 min instead of 10 (holderTransfers.ts:60) | Unknown share of 45,737 sigs + part of 11,982 getTransaction; cap 129,600 |     1.52 per 10k a day | The bubble map's transfer links for called coins lag or are absent until opened. Recorded `transferredSupplyPct` on called coins' outcome rows goes null; learners do not read it (features.ts:1159-1165). Filters already lack it off called/watched coins. Owner decision 11-02 (cut C) set the current scope.                                           | Split it first (I2). If it is ≥15k a day, offer "watched only" as the cut with the least decision impact.                                                                                     |
| T6  | LINKED_HOLDER_READS_PER_CYCLE 5 → 3 (env.ts:400), which binds                                                                                                                                 |                                                    2,880 (1,440 per slot) |                   0.44 | Top-25 lists of non-contender band coins refresh slower, so new holders' funders appear later                                                                                                                                                                                                                                                              | No: small, and set by the owner on 11-21.                                                                                                                                                     |
| T7  | Hot-funder re-check 7 → 30 days (linkedWallets.ts:42)                                                                                                                                         |                                                   Unknown share of 45,737 |                      — | A funder's hot/not verdict up to 30 days old                                                                                                                                                                                                                                                                                                               | Size with I2(b) first. Likely small.                                                                                                                                                          |
| T8  | wallet-names batching: batchWaitMs 60 → 120 s and askNowAt 20 → 50 (walletIdentity.ts:124-125)                                                                                                |                            ≤2,650 (if batches double in size; _inferred_) |                  ≤0.40 | Names appear later in the UI                                                                                                                                                                                                                                                                                                                               | Low priority. Needs names per call, which the meter lacks.                                                                                                                                    |
| T9  | Sniper holdings band refresh 900 → 1,800 s (env.ts:728)                                                                                                                                       |                                                             Part of 5,287 |                  ≤0.80 | Older "snipers still holding" for non-contender band coins. Contenders stay at 60 s (owner decision).                                                                                                                                                                                                                                                      | Defer to the snipers topic.                                                                                                                                                                   |
| T10 | Contender lanes (balance 30, linked 30), the fast path, the Empty 10-min TTL                                                                                                                  |                                                                         — |                      — | Owner decisions on record (11-27, decision speed, Empty fresh within 10 min)                                                                                                                                                                                                                                                                               | Note only.                                                                                                                                                                                    |

---

## 6. Open questions and what would settle them

1. **Is `walletFiltersActive` true in production** (scanJob.ts:2619-2624)? That is, does at least
   one active user filter cap Fresh or Empty, so every group is waited on?
   - Inferred yes: the backfill is about 0 in most hours (`wallet_regime.py`).
   - Under "no", the backfill would carry most of the shared lane.
   - Settle: the admin filter list (count of active filters with
     `maxFreshTop10WalletPct`/`maxEmptyTop10WalletPct`).
2. **Shared-lane split by tier, and what the 28% repeats are made of.** Settle: I1.
3. **SOL change-check hit rate** (solChecked vs repriced). Settle without code: the
   "resolved wallet holdings" log lines (walletHoldings.ts:506-520) in Render logs. Or I1.
4. **Linked getSignaturesForAddress split** across funder pages, hot checks, transfers and
   dormant re-checks. Settle: I2.
5. **getMultipleAccounts split in scan/wallets** (SOL vs decimals). Settle: I3.
6. **`near` is not in `isQuietCoin`** (scanJob.ts:500-502).
   - A coin near a decision that is not a contender, alerted, recent, watched or called gets the
     60-min quiet TTL, although the early stop reads it whole (scanJob.ts:556-557).
   - Likely harmless, since it turns contender before a decision, but the comments at
     scanJob.ts:506-513 imply otherwise.
   - Not a saving.
7. **Stale comments** (CLAUDE.md asks that they stay accurate):
   - env.ts:383 puts the linked lookups plus holder reads at "~30k credits a day together"; the
     meter shows scan/linkedWallets at 74.7k.
   - env.ts:403-404 says transfers are "contenders only"; the code reads watched plus
     model-called coins (holderTransfers.ts:262-268, since 11-02).
8. **New Pairs** pays its own signature pages (own client, index.ts:1522-1527), at most 1,959 a
   day.
   - Sharing the scanner's client would break its own cap accounting.
   - Only worth doing if a shared page cache keyed per client is cheap.
