# TokenSage's Helius spend (audit 2026-12-15)

TokenSage pinned at `9896e8a` (read only). TrenchScanner at `a712d25` (the working tree; for the files
cited here it is the same as the pinned `2297c14`). Data: TokenSage's own meter, `raw/ts_helius_20261215T172535Z.json`
(24 h to 12-15 17:25 UTC, the cycle and per-day totals), `raw/ts_upstreams_20261215T172535Z.json` (24 h errors
per method), `raw/worker_20261215T172535Z.json` (prefetch counters), and the outcomes export (decision rows,
aggregates only). TokenSage's admin API was not called.

Scripts (all under `/tmp/claude-0/s/807032852421/scratchpad/audit/scripts/tokensage/`):
`walk_model.py` (walk split, bounds and repeat model), `created_at_windows.py` (decision reads with no launch
time, by window), `lineage_unknown.py` (the same per day), `fee_kinds.py` (fee-destination mix),
`lineage_market.py` and `original_graduated.py` (copied-original curves). Anything not from a script, a saved
file or `file:line` is marked _inferred_.

## 0. Size and shape

|                                        |                      Credits |
| -------------------------------------- | ---------------------------: |
| Last 24 h (12-14 17:25 to 12-15 17:25) |                       11,683 |
| 12-14 (UTC day)                        |                       12,646 |
| Mean 12-08..12-14 excluding 12-12      |                       12,819 |
| Share of the ~765k a day bill          |                        ~1.6% |
| In dollars at $5/M overage             | ~$1.78 a month for all of it |

By method, 24 h (calls = credits; errors from `ts_upstreams`): getMultipleAccounts 7,131 (1 error);
getSignaturesForAddress 2,908 (1); getTransaction 1,605 (860 errors, all billed by TokenSage's meter as HTTP-200
JSON-RPC errors, `rpc.py:51`); getAccountInfo 41; getAsset 0 (23 calls, 230 credits in the cycle to date).

**Every saving in this file is worth at most about $0.70 a month.** TokenSage's spend matters for the model
inputs it feeds, not for the bill. The large item below (§2) is a model-input regression that also costs credits.

The per-day history (`daily` in the TokenSage meter) has the turning points:

| Days         |   Credits/day | Errors/day | What changed                                                                                                                               |
| ------------ | ------------: | ---------: | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 11-24..11-27 |       ~12,100 |   ~580-670 | pump.fun `coins-v2` gone since 11-16: creation time came from the chain walk for every hint-less coin                                      |
| 11-28..12-01 |   8,069-9,899 |       1-49 | `coins-v3` fix (TokenSage `40c32ed`, 11-28): the frontend API answers again; fewer walks                                                   |
| 12-02..12-05 |  7,295-10,675 |    338-389 | getTransaction errors begin: version 1 transactions on mainnet (no TokenSage resolver change since 11-28, `git log -- tokensage/resolve/`) |
| 12-06..12-14 | 10,410-13,336 |  886-1,486 | errors x3-4; TrenchScanner's Helius launch feed went live 12-05 (see §2.5)                                                                 |

## 1. Call-site inventory

Every Helius call goes through `SolanaRpc` (`tokensage/resolve/rpc.py`), built once per worker process
(`analyzer.py:220`; one `tokensage-analyzer` instance, 12 job slots, `render.yaml:73-93`). Nothing in the API
process, `now.py` or the maintenance jobs calls Helius (`grep` for `SolanaRpc` and the rpc methods).

Per-site credits: the meter is per method, not per site. Walk sites are exact (each method has one caller).
The getMultipleAccounts split is _inferred_: resolve is exactly 1 per analysis (A analyses a day); curves_now
adds c per analysis, fee recipients f, pair lookups ~0; `7,130 = A(1 + c + f)` with f ≈ 0.11-0.15 (GitHub or
charity recipients on 11.3% [10.5%, 12.3%] of decision reads, n=4,665, `fee_kinds.py`, plus social PDAs) and
c ≈ 0.3-0.7 (a copied original's curve reached 66.6% [65.3%, 68.0%] of decision reads, `lineage_market.py`;
fresh stored states skip the read). That gives **A ≈ 3,850-5,060 analyses a day, ~4,370 central**. The 12-14
and mean columns scale the 24 h method totals by the day totals (x1.082, x1.097).

| #   | file:line                                                    | Method (credits)                                                               | Trigger                                                                                                                                                                                                               |                        24 h |  12-14 |                              Mean | What consumes it                                                                                                                                                                                                                                                                          | Cache / dedupe in front                                                                                                                                             |
| --- | ------------------------------------------------------------ | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------: | -----: | --------------------------------: | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `resolver.py:378-381`                                        | getMultipleAccounts (1) of mint, curve, Metaplex PDA, sharing config, SOL pool | every analyze job (`worker.py:413` -> `analyzer.py:1876`): TrenchScanner basic and full reads, partial re-reads, `retry_metadata` re-runs (`analyzer.py:2782,2786`), background pair-token reads (`analyzer.py:2587`) | ~4,370 (3,850-5,060) _inf._ | ~4,730 |                            ~4,800 | mint check (404/422), token program, name/symbol/uri, `market.complete`, `curve_progress`, `creator`, `is_mayhem`, `quote_mint`, `creator_fee` (-> nsFee*), `graduated_pool`; TrenchScanner's TokenSage view shows curveProgress and creatorFee (`apps/api/src/tokenSageView.ts:557-560`) | none: re-read on every analysis of the mint                                                                                                                         |
| 2   | `resolver.py:602` via `analyzer.py:2464-2471` (`curves_now`) | getMultipleAccounts (1) of up to 3 curves                                      | every analysis whose engine names recent copied coins or a lineage original, when any is stale                                                                                                                        | ~2,190 (1,520-2,700) _inf._ | ~2,370 |                            ~2,400 | `copy_of[].original_market` -> nsOriginalCurveProgress, nsOriginalGraduated (`tokensage.ts:1097-1135` picks the item matching `lineage.of_mint`)                                                                                                                                          | stored `token_market` state if updated < 300 s ago (`resolver.py:567-594`); 3 s timeout                                                                             |
| 3   | `fees.py:586-590`                                            | getMultipleAccounts (1), 256-byte slice (`fees.py:393`)                        | resolve of a fee-shared coin with recipients other than the admin                                                                                                                                                     |       ~570 (560-580) _inf._ |   ~615 |                              ~625 | `creator_fee.recipients[].kind/platform/user_id` (-> nsFeeToGithub, nsFeeToCharity, nsFeeRedirected) and `lifetime_received` (shown in TrenchScanner's view, `tokenSageView.ts:335,401`)                                                                                                  | wallets and programs cached 7 days in `fee_recipient` (`fees.py:566-580`, `config.py:173`); social and donation PDAs re-read every time on purpose (running totals) |
| 4   | `resolver.py:315`                                            | getSignaturesForAddress (1), 1,000 a page, <= 5 pages                          | creation-time walk: coin has no stored real `created_at`, no `created_at` hint, the pump.fun frontend did not answer, and is pump.fun (`resolver.py:484-502`)                                                         |                       2,907 |  3,147 |                             3,190 | `token.created_at` (§2.4)                                                                                                                                                                                                                                                                 | none for a miss: a failed or abandoned walk is redone on every later analysis                                                                                       |
| 5   | `resolver.py:326` -> `rpc.py:140-150`                        | getTransaction (1), `maxSupportedTransactionVersion: 0`                        | the walk's oldest signature                                                                                                                                                                                           |            1,605 (860 fail) |  1,737 |                             1,761 | CreateEvent timestamp and creator (`resolver.py:327-343`)                                                                                                                                                                                                                                 | as #4                                                                                                                                                               |
| 6   | `resolver.py:544`                                            | getAccountInfo (1)                                                             | resolve of a completed curve quoted in a non-SOL token                                                                                                                                                                |                         ~40 |    ~44 |                               ~45 | `market.graduated_pool`                                                                                                                                                                                                                                                                   | none                                                                                                                                                                |
| 7   | `resolver.py:103`                                            | getAccountInfo (1) of pump.fun Global                                          | first `_curve_state` per process                                                                                                                                                                                      |                          ~1 |     ~1 |                                ~1 | curve progress denominator                                                                                                                                                                                                                                                                | in-process for the process's life (`resolver.py:95-114`)                                                                                                            |
| 8   | `resolver.py:197` -> `rpc.py:118-130`                        | getAsset (DAS, 10)                                                             | on-chain metadata has no uri (not pump.fun's case)                                                                                                                                                                    |                           0 |      0 | ~16 (cycle: 230 credits / 14.7 d) | name/symbol/uri fallback                                                                                                                                                                                                                                                                  | none                                                                                                                                                                |
| 9   | `resolver.py:220` via `pair.py:68`                           | getMultipleAccounts (1)                                                        | pair token not stored, not analysed                                                                                                                                                                                   |                          ~0 |     ~0 |                                ~0 | `market.pair`                                                                                                                                                                                                                                                                             | `pair_token` 7 days, a miss 1 h (`pair.py:25-26`)                                                                                                                   |
| 10  | `resolver.py:186`                                            | getAccountInfo                                                                 | only when `metaplex_read` is False                                                                                                                                                                                    |                           0 |      0 |                                 0 |                                                                                                                                                                                                                                                                                           | dead in production: both callers pass `metaplex_read=True` (`resolver.py:237,444`)                                                                                  |

**What drives the analysis count.** TrenchScanner's prefetch is the only outside caller
(`apps/worker/src/tokensage/prefetch.ts`; `pumpRelay.ts` and `nowReads.ts` use other routes with no Helius
reads). A coin gets a basic read at its first watchlist scan (`scanJob.ts:4016-4023`) and on its first
screen pass (`scanJob.ts:4102`); a full read for a young coin with an X link in the same flush
(`scanJob.ts:4103`, ~670 a day: `earlyFullToday` 485 by 17:25, `worker_*.json`, _extrapolated_) and on a
decision row (`scanJob.ts:4204,4239`; ~1,100-1,200 full a day in all, `fullToday` 817 by 17:25). A
settled mint is not asked again (`prefetch.ts:240-250`) except a partial answer, re-asked after 90 s up to 3
times (`prefetch.ts:81-82`; TokenSage re-analyses a partial after 60 s, `service.py:29`). The basic X
retries (`prefetch.ts:133-134`) are answered from TokenSage's cache (`service.py:331-358`; max age 300 s or
3,600 s, `config.py:53-55`). TokenSage adds `retry_metadata` re-runs (schedule 30 s..1 h,
`metadata.py:43`). So **re-analyses are at least the ~1,100 full reads a day that follow a basic read**,
about a quarter of A (_inferred_); each repeats rows 1-3 (and 4-5 for a hint-less coin).

## 2. The creation-time walk and version 1 transactions

### 2.1 Verified chain

- `rpc.py:148` asks `maxSupportedTransactionVersion: 0`. A version 1 transaction answers -32015.
  TrenchScanner raised its own to 1 for this reason (`packages/core/src/subscription/solanaRpc.ts:17-24`,
  `helius.ts:418-419`).
- `_created_from_history` (`resolver.py:308-343`) pages the curve's signatures back (`HISTORY_MAX_PAGES = 5`,
  `resolver.py:52`; five full pages = "too much history", `resolver.py:322-323`, no getTransaction) and
  loads the oldest. The RpcError is caught at `resolver.py:497-502`: `created_at` stays null and nothing
  records the miss. `need_created` (`resolver.py:419`) is still true next time, so the frontend call and
  the walk run again on every later analysis of the coin.
- Measured: 860 of 1,605 getTransaction calls failed in 24 h, **53.6% [51.1%, 56.0%]**; the probe's 26 of 50
  Pump.fun transactions at version 1 is 52% [38.5%, 65.2%]. Getting-transaction errors were 1-49 a day on
  11-28..12-01 and began on 12-02 with no TokenSage change. getMultipleAccounts and signatures had 1 error each.
- The walk is all of rows 4-5: **4,513 credits in 24 h, 38.6% of TokenSage's Helius spend** (`walk_model.py`).

### 2.2 Credits on failing walks

Signature pages per walk that reaches getTransaction lie in [1, 1.81] (2,908 / 1,605); the rest would be
give-ups, between 0 and 261 a day (<= 1,303 credits). Failing walks cost **1,720-2,418 credits a day**
(860 getTransaction + 860 x 1-1.81 pages; 1,861-2,617 on the mean day scaled).

### 2.3 How much is repeat

A successful walk stores `created_at`, so it happens once per coin: S = 745 coins a day. If q is the share of
walk coins whose creation is version 1, failing coins are `F_c = 745 q / (1 - q)` and repeats `R = 860 - F_c`
(`walk_model.py`):

| q                         | Failing coins/day | Walks per failing coin | Repeat walks/day | Repeat credits/day |
| ------------------------- | ----------------: | ---------------------: | ---------------: | -----------------: |
| 0.385 (probe, Wilson low) |               467 |                   1.84 |              393 |          787-1,106 |
| 0.45                      |               610 |                   1.41 |              250 |            501-704 |
| 0.52 (probe)              |               807 |                   1.07 |               53 |            106-149 |
| 0.536 (cap: R >= 0)       |               860 |                   1.00 |                0 |                  0 |

The decision rows agree with a low repeat rate: a hint-less coin's later full read carries a launch time
(full reads with no launch time: 29 of 3,047 in 12-08..12-14 excl. 12-12, `created_at_windows.py`), so most
failing coins walk once, at their first basic read. Partial re-reads and `retry_metadata` re-runs, which
pass no hints (`analyzer.py:2782,2786`), are where repeats come from. **Central estimate ~150 repeat credits a
day, range 0-1,100**, plus give-up repeats (unknown, <= 1,300). §5 has the query that settles it.

### 2.4 What the failures cost the model

Token `created_at` feeds: the X link's `predates_token_by_s` (nsXPredatesTokenMin, `analyzer.py:236-259`),
X reuse rank and first launch (nsXReuseRank, `analyzer.py:269-301`), same-name rank and lineage
(nsLineage*, nsSiblings*, nsCopyRank*, nsOriginalAgeMin; `engine/lineage.py:201-203` returns `unknown` without it),
referent and category waves (nsWave*, `analyzer.py:2480-2526`), `token_read.launched_at` for other coins'
waves (`analyzer.py:1587`), the creator-count and top-volume context (`analyzer.py:362,443`), the caveat
"token creation time could not be determined" (`analyzer.py:1169-1170`), and TokenSage's cache max age
(`service.py:101-109`).

TrenchScanner maps lineage `unknown` to null (`narrativeFeatures.ts:1088-1131`), so decision rows whose read
had no launch time are countable (`created_at_windows.py`, event rows with a read):

| Window                        | Decision reads with no launch time | Among basic-depth reads          | Per day |
| ----------------------------- | ---------------------------------- | -------------------------------- | ------: |
| 11-28..12-01 (walk errors ~0) | 72/2,478 = 2.9% [2.3%, 3.6%]       | 72/609 = 11.8% [9.5%, 14.6%]     |      18 |
| 12-02..12-05                  | 137/2,139 = 6.4% [5.4%, 7.5%]      | 129/423 = 30.5% [26.3%, 35.0%]   |      34 |
| 12-08..12-14 excl. 12-12      | 719/4,665 = 15.4% [14.4%, 16.5%]   | 690/1,618 = 42.6% [40.3%, 45.1%] |     120 |
| 12-14                         | 106/716 = 14.8% [12.4%, 17.6%]     | 104/259 = 40.2% [34.4%, 46.2%]   |     106 |

About **100 decided coins a day** (120 against a pre-12-02 baseline of 18) now reach their decision with the
launch-time inputs null, almost all on basic reads.

### 2.5 How many coins would gain a `created_at`, and why so many walk

- With version 1, every failing walk succeeds: **~470-860 coins a day gain a `created_at` (central ~800)**,
  ~100 of them decided coins (§2.4).
- Why ~1,600+ walks a day at all: a walk needs no TrenchScanner hint. TrenchScanner sends `created_at` only
  from `Token.launchedAt` (`tokensage.ts:799-801`), and launches from the streams are stored without one:
  `scanJob.ts:1585-1592` maps each streamed create to a candidate with no `createdAt`. Yet the Helius launch
  feed (live since 12-05) decodes the CreateEvent's own timestamp (`pumpCreateEvents.ts:107-123`, `atMs`)
  and drops it: `heliusLaunchFeed.ts:95-104` keeps only the receipt time, and `atMs` is read nowhere in
  `apps/`. That is the same field TokenSage's walk decodes (`resolver.py:341`). _Inferred:_ most walks are
  launch-feed coins at their first basic read (the 12-06 jump in walk errors and in no-launch-time reads
  follows the feed's start; the gaps are almost all basic reads).

## 3. Free savings (same data, freshness, inputs and /v1 output), ranked by credits

### F1. Do not re-read a copied original whose stored curve is complete — ~190-350 credits a day _inferred_

- **Change:** in `curves_now` (`resolver.py:588-594`), treat a `token_market` row with `complete = true` as
  fresh whatever its age, and return it stamped `as_of = now`, exactly as a read would. If every stale mint
  of the batch is complete, no call is made.
- **Why identical:** `complete` is terminal on pump.fun (the curve migrates and never trades again), and
  `_curve_state` then returns `(True, 1.0)` (`resolver.py:551-560`). A fresh read would return the same
  `complete`, `curve_progress` and `as_of = now` (`resolver.py:645-647`); `graduated_pool` is null in this
  path either way (`analyzer.py:2477-2479`). Stamping `as_of = now` keeps TrenchScanner's 10-minute age
  check (`tokensage.ts:212-238`) passing as it does today, so nsOriginalCurveProgress/nsOriginalGraduated
  are unchanged. Stored rows come only from decoded curves (`resolver.py:607-610`, `persist`), never from
  failed reads.
- **Credits:** the copied original was already graduated on 12.9% [11.8%, 14.1%] of decision reads that
  carried its curve (401/3,108, `original_graduated.py`) x curves_now ~1,500-2,700 a day = ~190-350. An upper
  estimate: other stale live mints in the same batch still force the call.
- **Risk:** `as_of` then means "state as of", not "read at", for completed curves; say so in the schema
  description (`schemas.py:336-338`). A wrongly stored `complete = true` would stick (none possible from
  the decoder today).
- **Test:** `curves_now` with a stale row `complete = true` and a fake RPC that fails on any call returns
  `(True, 1.0, now)`; with one stale live row and one stale complete row it makes one call for the live
  mint only; the golden `/v1` snapshot of a read copying a graduated coin is unchanged.

### F2. Remember walks that cannot succeed — central ~150 a day, range 0-1,100, plus give-up repeats (<= 1,300)

- **Change:** in `_created_from_history`/`resolve` (`resolver.py:308-343, 497-502`), record the mint in a
  bounded in-process map (one analyzer process, `render.yaml:79`) or a small table when the walk fails
  deterministically: getTransaction error code -32015 (`RpcError.code`), or five full pages
  (`resolver.py:322-323`, needs a distinct return). Skip the walk for a recorded mint. Key the entry on the
  `maxSupportedTransactionVersion` in use, so raising it (T1) invalidates it. Do not record transport errors,
  429s, 5xx or other JSON-RPC codes.
- **Why identical:** for the same request a version 1 transaction answers -32015 every time, and a curve with
  over 5,000 signatures never has fewer; the later walk would return `(None, None, None)` again. The frontend
  and the hint are still tried first (`resolver.py:484-496`), so a coin that later gets a real source gets it
  exactly as today.
- **Credits:** repeat walks x (1 + 1-1.81 pages), §2.3; give-up repeats on top.
- **Risk:** a code path that maps a transient error to -32015 (none in `rpc.py`).
- **Test:** fake RPC answering -32015: the second `resolve` of the mint makes zero getSignaturesForAddress
  and getTransaction calls and returns an identical `Resolved`; a -32004 or a 429 is retried next time.

Checked and not worth a change: getAsset has no miss cache but ran 0 times in 24 h (~16 credits a day over the
cycle); the Global account is cached per process; the Metaplex PDA `getAccountInfo` is dead code; trimming
accounts from a getMultipleAccounts saves no credits (1 per call).

## 4. Tradeoffs

$ a month = credits a day x 30.4 x $5/M. All are owner decisions per TokenSage's `CLAUDE.md` (what is fed to
TrenchScanner's models).

### T1. Ask version 1 in `get_transaction` (`rpc.py:148`, `0` -> `1`) — saves ~150 a day (0-1,100), ~$0.02 a month

- **Costs/changes:** ~470-860 coins a day gain a `created_at` (`rpc_history`), ~100 decided coins a day get
  their launch-time inputs back (§2.4). Other coins' X reuse rank, same-name rank, lineage, siblings and
  waves change wherever these coins are their neighbours. Those coins' cache max age drops from 3,600 s to 300 s
  while under an hour old (`service.py:101-109`); TrenchScanner rarely re-asks a settled mint.
- **Why it is mostly a restoration:** the no-launch-time share of decision reads was 2.9% before 12-02 and is
  15.4% now; the inputs were present when the model's training rows began (outcomes since 11-24).
- **Recommend:** yes, as a restoration. The walk reads only `meta.logMessages` and `blockTime`; the probe
  loaded the failing transactions at version 1, and TrenchScanner already reads version 1 answers
  (`solanaRpc.ts:17-24`). Pair with F2 for the give-ups.

### T2. TrenchScanner sends the launch feed's CreateEvent timestamp as the `created_at` hint — saves up to ~4,500 a day, ~$0.69 a month

- **Change (TrenchScanner):** carry `launch.atMs` in the launch feed's event (`heliusLaunchFeed.ts:95-104`,
  `StreamEvent` in `pumpPortalStream.ts:32-48`) and keep it per mint like the Mayhem flags; where the hints
  are built (`scanJob.ts:4016-4021, 4089-4091`, `index.ts:212`), use it when `Token.launchedAt` is null.
  Hint-only on purpose: writing it to `Token.launchedAt` at `scanJob.ts:1585-1592` would also set `firstSeenAt`
  (`scanWatchlist.ts:592-593`) and change TrenchScanner's own age inputs.
- **Saves:** TokenSage walks only when there is no hint (`resolver.py:493-497`), so every walk of a coin
  with a feed timestamp goes: up to the walk's 4,513 a day (38.6% of TokenSage's spend); the share of walks
  that are feed coins is _inferred_ high (§2.5), not measured.
- **Costs/changes:** the same input restoration as T1 for those coins, with the same value (the walk decodes
  the same CreateEvent field) but source `hints` instead of `rpc_history` (visible in the evidence text,
  `analyzer.py:1180-1181`); a `hints` source keeps `need_created` true, so the pump.fun frontend is asked on
  later analyses (pump.fun calls, not Helius). TrenchScanner's own inputs unchanged in the hint-only form.
- **Recommend:** yes, after T1 (T1 covers coins without a feed timestamp: PumpPortal-only launches, launches
  before a restart).

### T3. Drop getTransaction; take the creation time from the signature page's `blockTime` — saves ~1,600-1,750 a day, ~$0.25 a month

- **Costs:** the CreateEvent's creator is lost; it is the launch wallet for holder-rewards coins
  (`resolver.py:466-468`, 45.6% of decided coins) when the frontend did not answer, which feeds `creator_count`
  (`analyzer.py:428-432`). Also changes created_at as T1 does.
- **Recommend:** no; T1 plus T2 restore more for less risk.

### T4. Reuse a resolve made seconds ago for the same mint (single-flight, <= 60 s) — ~750 a day _inferred_, ~$0.11 a month

- Early full reads are sent in the same flush as the basic read (`scanJob.ts:4102-4103`), ~670 pairs a day,
  each resolving twice within seconds (row 1, plus row 3 at f, and the walk for a hint-less coin).
- **Costs:** the second document's `market` block (curve progress, complete, creator_fee) is up to 60 s
  older; TrenchScanner shows curveProgress and creatorFee in its view and builds nsFee* from creator_fee
  (a fee config rarely changes within a minute).
- **Recommend:** not for the money; only if the analyzer's slots are short.

### T5. Longer resolve memo (e.g. 10 min) — up to ~1,100-1,500 a day _inferred_, ~$0.20 a month

- Covers decision-time full reads and partial re-reads. **Costs:** the same fields up to 10 minutes stale in
  /v1 and in TrenchScanner's view. **Recommend:** no.

### T6. Stop reading the lineage original's curve when it is not a recent copied coin — <= ~200 a day, ~$0.03 a month

- `analyzer.py:2465-2466` appends the original to the batch, but only `copy_of` items with `recent` true carry
  `original_market` (`analyzer.py:1268`), and TrenchScanner uses only the item matching `lineage.of_mint`
  (`tokensage.ts:1097-1105`). Lineage original named but no curve reached the model: 4.1% [3.6%, 4.7%] of
  decision reads (192/4,665; an upper bound: it also counts stale or failed reads). It costs a credit only
  when it is the batch's only stale mint.
- **Cost:** this read's /v1 output is unchanged, but the `token_market` write it does (`resolver.py:620-644`)
  is what another coin's read within 5 minutes would reuse; that read would then fetch the curve itself.
  Not strictly free, hence here. **Recommend:** fine to ship with the owner's nod; trivial.

### T7. Cache social and donation PDA reads (e.g. 10 min) — ~130-200 a day _inferred_, ~$0.03 a month

- The kinds are static; only `lifetime_received` moves (`fees.py:567-580`). Saves the re-reads inside the
  TTL (re-analyses x ~570 fee reads). **Cost:** "donated so far" in TrenchScanner's view
  (`tokenSageView.ts:401`) and /v1 up to the TTL stale; nsFee* unchanged. **Recommend:** no.

## 5. Open questions and what settles them

1. **Analyses a day, re-analyses per coin, repeat walks and give-ups** (A, r, G above). Settled by read-only
   queries on TokenSage's database, owner's go-ahead needed:
   `select kind, requested_by, count(*), count(distinct mint) from job where created_at > now() - interval '1 day' group by 1, 2;`
   and, for coins analysed in that day,
   `select t.created_at_source, count(*) from token t where t.mint in (select mint from job where kind in ('analyze','retry_metadata') and created_at > now() - interval '1 day') group by 1;`
   plus the count of `resolve.history_failed` log lines per mint (TokenSage's logs).
2. **Does Helius bill a JSON-RPC error answer (-32015)?** TokenSage's meter assumes yes (`rpc.py:37-59`);
   Helius documents only that failed getTransactionsForAddress answers are free. The dashboard's per-method
   view settles it; if unbilled, the 860 failing getTransaction credits a day are not real.
3. **Is the launch feed the source of the walk coins?** TrenchScanner: the share of TokenSage requests whose
   hints had no `created_at`, by `Token.discoverySource`; TokenSage: query 1's `created_at_source` split.
4. TokenSage's panel projects 3.54% of a 10M cycle (`ts_helius_*.json` `plan`, `credits`), but the key is
   shared with TrenchScanner (~765k a day together, ~230% of the plan): the panel's plan math is misleading,
   not a credit issue.
5. Outside this topic, for whoever owns them: TrenchScanner still asks version 0 at
   `packages/core/src/trading/rpc.ts:592` and in the `heliusAccountStream.ts:775` subscription.
