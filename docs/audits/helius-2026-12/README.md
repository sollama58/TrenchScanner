# Helius credit audit, December 2026

Every Helius credit TrenchScanner and TokenSage spend, evaluated call site by call site, with the
cuts the owner chose on 2026-12-15. Pinned at TrenchScanner `2297c14` (code read at `1156b00`) and
TokenSage `9896e8a`.

## Where things stand

- **Bill:** ~766k credits a day before the audit (TrenchScanner 753.5k + TokenSage 12.6k on 12-14) on the
  Developer plan (10M a month) with autoscaling: ~23.3M a month, ~$115, of which ~$66 is overage.
- **Decided:** about 175k credits a day (about -23%, about $27 a month) once every chosen setting is on; about
  190k (about -25%) with the two free curve-tape fixes still queued. Line by line in `plan.md` section 6.
- **Model value:** no single Helius input family shows a measurable lift in a walk-forward replica of
  production's training (12-06..12-15, 6,922 decision rows); every cut chosen was measured within noise
  (`findings/model_value.md` and the studies). The reads also gate decisions, feed the safety screen and
  grade labels, which is why most of them stay.

## Files

| File                                                                   | What it holds                                                                                                                                                  |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `baseline.md`                                                          | The meter by day, feature and method; prices; plan economics; what the meter cannot see                                                                        |
| `inventory.md`                                                         | Every meter line (97, summing to the daily total) with its call site                                                                                           |
| `plan.md`                                                              | Free savings, the full frontier with running totals and markers, reopened decisions, the governor, second-source checks, and the owner's decisions (section 6) |
| `checklist.md`                                                         | The production settings that carry out the decisions: service, variable, value, saving, undo                                                                   |
| `findings/gtfa.md`, `wallets.md`, `streams_polling.md`, `tokensage.md` | Call-site audits by topic                                                                                                                                      |
| `findings/model_value.md`, `screen.md`                                 | What each Helius input family and screen rule is worth                                                                                                         |
| `findings/study_*.md`                                                  | The deeper-cut studies: live tape, trade tape, holder-side reads, display and misc                                                                             |
| `scripts/`                                                             | The scripts behind every number (aggregates only)                                                                                                              |
| `report-2026-12-16.md`                                                 | Hand-off report: every change, its setting and saving, and the 16-hour reading (credits, freshness, models, alerts, screen)                                    |
| `checkin-2026-12-18.md`                                                | 48-hour check: credits by feature, guardrails, the #1519 rise, the RugCheck holder-count gap, and the 12-18 decisions (#1548, #1549, #1550)                    |
| `result.md`                                                            | 7-day result: credits a day and a month, by feature, every guardrail before / 48 h / 7 days, settings in production, the owner's open choices                  |
| `result.md`                                                            | To come: the 48-hour and 7-day readings after the last cut                                                                                                     |

## PRs from this audit

TrenchScanner #1498 (curve tape labels), #1499 (TokenSage launch-time hint), #1500 (meter labels),
#1501 (trade tape newest lane 20/4), #1502 (pool accounts ride along), #1503 (idle pools), #1504
(wallet-name batching), then the busy-samples probe, closing one-account fix, supply TTL, extension map
live trades, transfer scope, pool read cadence and the 12-12 give-up re-read. TokenSage #117 (version-1
transactions).

## Running the scripts

They read saved production API responses and exports from the auditor's scratch directory (the paths are
in each script); none of that data is in this repository. Re-pull the same endpoints
(`/stats/ops/api-usage/helius`, `/stats/ops/api-usage/trade-tape`, the `outcomes` and `alerts` exports) to
rerun them. Python scripts run with `python3 -I`; the model replica needs `lightgbm` and `numpy`.
