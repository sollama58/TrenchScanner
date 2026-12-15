# Helius audit 2026-12: baseline and the bill

Pinned: TrenchScanner `2297c14`, TokenSage `9896e8a`. Reads saved 2026-12-15 17:25 UTC
(`/stats/ops/api-usage/helius`, `/stats/ops/api-usage?window=7d`, `/stats/ops/api-usage/trade-tape`,
`/stats/ops/spend`, `/stats/ops/env`, `/stats/ops/worker`, `/health/worker?strict=1`, TokenSage
`/admin/v1/helius`). Tables come from `scripts/baseline_tables.py`, `scripts/normalized_baseline.py`
and `scripts/trade_tape_lanes.py` run on those reads, and from the `outcomes` and `alerts` exports
(since 2026-11-24, pulled 17:38 UTC). Aggregates only.

## 1. The meter, per UTC day

| Day                      | TrenchScanner meter |    api | worker-scanner |         TokenSage meter |
| ------------------------ | ------------------: | -----: | -------------: | ----------------------: |
| 12-08                    |             775,357 | 20,685 |        754,672 |                     n/a |
| 12-09                    |             803,519 | 52,787 |        750,732 |                     n/a |
| 12-10                    |             797,187 | 25,024 |        772,163 |                     n/a |
| 12-11                    |             764,855 | 32,675 |        732,180 |                     n/a |
| 12-12                    |             483,846 | 27,376 |        456,470 | credits out 04:30-15:19 |
| 12-13                    |             731,945 | 34,273 |        697,672 |                     n/a |
| 12-14                    |             753,506 | 45,682 |        707,824 |                     n/a |
| last 24 h at 17:25 12-15 |             749,742 |        |                |                  11,683 |

The trainer spends nothing: it has no `HELIUS_API_KEY` (`/stats/ops/env`). The prompt's daily
figures re-derive exactly from the day-grain meter.

**Normalized** (decided coins = distinct coins with an `event` outcome row that day; alerted coins =
distinct coins in the `alerts` export):

| Day                   |     Credits | Decided coins | Alerted coins | Credits / decided coin | Credits / alerted coin |
| --------------------- | ----------: | ------------: | ------------: | ---------------------: | ---------------------: |
| 12-08                 |     775,357 |           796 |           539 |                    974 |                  1,439 |
| 12-09                 |     803,519 |           745 |           401 |                  1,079 |                  2,004 |
| 12-10                 |     797,187 |           874 |           496 |                    912 |                  1,607 |
| 12-11                 |     764,855 |           795 |           451 |                    962 |                  1,696 |
| 12-13                 |     731,945 |           841 |           452 |                    870 |                  1,619 |
| 12-14                 |     753,506 |           741 |           492 |                  1,017 |                  1,532 |
| **mean, 6 full days** | **771,062** |       **799** |       **472** |                **965** |              **1,634** |

Spend barely moves with volume: the big lines are per-cycle budgets and per-called-coin reads.
A quiet day is not a saving; compare per-coin figures.

## 2. By feature (12-14, a full ordinary day; `tables_full_days.md` has every day)

| Feature                     | Credits | Share | Main method(s)                                                                                    |
| --------------------------- | ------: | ----: | ------------------------------------------------------------------------------------------------- |
| trade-tape                  | 157,609 | 20.9% | gTFA 135,690 (13,569 pages); getSignaturesForAddress 13,193 + getTransaction 7,937 (closing lane) |
| scan/wallets                | 102,933 | 13.7% | getTokenAccountsByOwnerV2 90,312 (2 per wallet); getSignaturesForAddress 6,747; gMA 4,804         |
| scan/liveTape               |  89,340 | 11.9% | gTFA 8,934 pages                                                                                  |
| scan/linkedWallets          |  74,695 |  9.9% | getSignaturesForAddress 45,737; getTransaction 11,982; gPA V2 8,859; gTFA 4,770; gMA 3,347        |
| worker-scanner (unlabelled) |  53,768 |  7.1% | gMA 52,638: the curve tape's 5 s round (labelled by PR #1498)                                     |
| stream/.../tape-logs        |  47,654 |  6.3% | websocket                                                                                         |
| scan/snipers                |  45,347 |  6.0% | gTFA 4,006 pages; gMA 5,287                                                                       |
| entry-fast-path/*           |  51,000 |  6.8% | wallets 18,241; snipers 13,779; linked 10,236; liveTape 7,410                                     |
| stream/live-trades (api)    |  27,058 |  3.6% | websocket                                                                                         |
| stream/.../curves           |  15,213 |  2.0% | websocket                                                                                         |
| stream/.../holders          |  10,651 |  1.4% | websocket                                                                                         |
| stream/.../launches         |   8,923 |  1.2% | websocket                                                                                         |
| newpairs-holders            |   9,124 |  1.2% | gTFA, sigs, gMA (10k cap)                                                                         |
| scan/marketRefresh          |   9,070 |  1.2% | gMA                                                                                               |
| rest (40 features)          | ~41,000 |  5.4% |                                                                                                   |

By method (12-14): gTFA 302,970 (40.2%); getMultipleAccounts 108,401; websocket 112,593;
getTokenAccountsByOwnerV2 105,934; getSignaturesForAddress 75,667; getTransaction 23,319;
getProgramAccountsV2 11,071; getTokenLargestAccounts 4,814; Wallet API 5,300; rest ~3,500.

## 3. Prices: the meter against Helius's published list (re-read 2026-12-15)

Sources: helius.dev/pricing, /docs/billing/credits, /docs/billing/plans, /docs/billing/autoscaling,
/docs/rpc/gettransactionsforaddress (read 12-15). The pricing page's front matter is dated
2025-01-20; the billing docs carry no date.

| Method                                                                            | Helius today                                                                                      | TrenchScanner `HELIUS_CREDITS`                                     | TokenSage `HELIUS_CREDITS` | Verdict                                                                                                                          |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Standard RPC (gMA, sigs, getTransaction, getAccountInfo, getTokenLargestAccounts) | 1                                                                                                 | 1 (default)                                                        | 1 (default)                | agree                                                                                                                            |
| getTransactionsForAddress                                                         | 10 per 100 full transactions returned (10 minimum); 10 flat for signatures; failed responses free | 10 a call                                                          | n/a                        | agree **as called**: full pages ask `limit: 100` (`helius.ts:411`), signature pages 1,000 (`helius.ts:413`), so every call is 10 |
| getProgramAccounts                                                                | 10                                                                                                | 10                                                                 | 10                         | agree                                                                                                                            |
| getProgramAccountsV2                                                              | 1                                                                                                 | 1                                                                  | n/a                        | agree                                                                                                                            |
| getTokenAccountsByOwnerV2                                                         | **not listed**                                                                                    | 1 (default)                                                        | n/a                        | **unverified**: 106k a day. The Helius dashboard by method settles it                                                            |
| DAS (getAsset, getAssetBatch, ...)                                                | 10                                                                                                | 10                                                                 | 10                         | agree                                                                                                                            |
| Wallet API (identity, batch identity)                                             | 100                                                                                               | 100                                                                | n/a                        | agree                                                                                                                            |
| Websockets (standard and enhanced)                                                | 2 per 0.1 MB uncompressed                                                                         | 2 per 0.1 MB **+ 1 per connection** (`heliusAccountStream.ts:307`) | n/a                        | close: Helius lists no per-connection fee, so we over-count by the reconnects (tens a day)                                       |
| Sender                                                                            | 0                                                                                                 | 0                                                                  | n/a                        | agree                                                                                                                            |

**Failed calls.** Helius states only that failed getTransactionsForAddress responses are free.
TrenchScanner bills every 2xx answer (a JSON-RPC error inside a 200 included) and our own timeouts,
and not HTTP errors or 429s (`apiUsage.ts:449-453`). TokenSage bills 200s and JSON-RPC errors, not
429s, HTTP errors, timeouts or cancellations (`rpc.py:51`). Helius errors on the TrenchScanner meter
were 253 calls and 236 429s in 7 days: negligible either way.

## 4. What the meter cannot see

- **TokenSage spends on the same Helius account.** Its `SOLANA_RPC_URL` is TrenchScanner's paid key
  (`tokensage/render.yaml:98`), metered only on TokenSage's own panel: 11,683 credits in the last
  24 h, 84,592 in 7 days. The bill is the sum: **about 765k a day**.
- Anything else on the key (a script, another app) shows only on Helius's dashboard.
- **Asked of the owner once:** the dashboard's usage by method for the last full week, the plan, and
  the autoscaling settings. Until they arrive, meter-vs-bill is unreconciled; if they differ by more
  than 5%, finding the gap comes first.

## 5. Plan economics

| Plan                          | $/month | Credits included | Extra credits                                     | This deployment's month at ~765k/day (23.3M) |
| ----------------------------- | ------: | ---------------: | ------------------------------------------------- | -------------------------------------------: |
| Developer (current) + overage |      49 |              10M | $5 per M (autoscaling, opt-in, Developer cap 50M) |                   49 + 13.3M x $5 = **$115** |
| Business                      |     499 |             100M | $5 per M                                          |                                         $499 |
| Professional                  |     999 |             200M | $5 per M                                          |                                         $999 |

- Developer plus overage is the cheapest plan at any volume below about 100M a month.
- A credit saved is worth **$5 per million while the month runs past 10M**, and nothing below
  it. 10k credits a day is about **$1.52 a month**.
- The whole overage at today's rate is about **$66 a month**. Getting under the plan line (about
  330k a day for both meters together, -57%) saves at most that.
- Autoscaling on Developer stops at 50M a month (Helius's cap). At about 2.3x today's rate the
  scanner would stand down again, so the governor's ceiling must sit below the autoscaling cap the
  owner set.

## 6. Things the baseline turned up

- **Trade tape: busy coins are most of it.**
  - In the tape's own lane counts (`tables_trade_tape.md`), a busy called coin costs ~42 pages: ~12
    from the launch before the hand-off, then 30 newest-first.
  - About 230 a day: ~9,700 pages, ~97k credits, 72% of the tape's gTFA.
  - The ~200 coins taped whole take ~2,700 pages.
- **Busy samples are read and thrown away.** ~25-35 uncalled samples a day are handed off as busy
  after ~10 pages and never finished (`sample / helius:busy / failed`): ~3k credits a day for no
  tape.
- **TokenSage's getTransaction failures** are JSON-RPC errors in HTTP 200 replies (credits equal
  calls, 902 of 902, 476 errors, no 429s). TokenSage asks `maxSupportedTransactionVersion: 0`;
  TrenchScanner moved to 1 because v1 transactions exist on mainnet and a v0 client gets -32015
  (`solanaRpc.ts:19`).
- **The governor is inert.** `HELIUS_MONTHLY_CREDITS` and `HELIUS_CYCLE_CEILING_CREDITS` are
  unset on all three services (`/stats/ops/env`); `/health/worker` shows `heliusPlan: null`. The
  plan-free burn alarm works (`heliusBurn.ratio 1.0`).
