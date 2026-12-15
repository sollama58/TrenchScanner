# Screen rule value (Helius-backed rules)

Sources: `/stats/ops/screen?hours=6` read 2026-12-15 17:57 UTC (`raw/stats_ops_screen6h_20261215T175724Z.json`),
`/stats/ops/screen` (1 h) read 17:38 UTC; `scripts/screen_sole_reasons.py` (sole-reason counts use the
150 most recent rows the route returns).

6 h window: 23,788 discovered, 778 screened, 334 passing, 444 failing (44 failing after once passing).

| Rule                                       | Data source (Helius line)                                                    | Rejections, 6 h | Share of failing coins | Only this rule (150 recent, 6 h / 1 h) |
| ------------------------------------------ | ---------------------------------------------------------------------------- | --------------: | ---------------------: | -------------------------------------- |
| largest holder > 10%                       | holder stream + `scan/onChainHolders` (getTokenLargestAccounts, ~5.7k a day) |             225 |                    51% | 8 / 7                                  |
| top-10 hold >= 40%                         | same                                                                         |             196 |                    44% | 1 / 1                                  |
| >= 80% of top-10 empty                     | `scan/wallets` + fast path (~121k a day)                                     |             156 |                    35% | 19 / 20                                |
| block-zero snipers (+washed bundle) >= 10% | `scan/snipers` + fast path (~59k a day)                                      |              34 |                     8% | 1 / 2                                  |
| linked top holders >= 16-20                | `scan/linkedWallets` + fast path (~85k a day)                                |              27 |                     6% | 1 / 0                                  |
| fresh top-10 > 70% (two forms)             | wallets                                                                      |              32 |                     7% | 5 / 2                                  |
| exchange-funded top holders                | linked-wallet funding                                                        |               7 |                     2% | 2 / 1                                  |
| top holders not read (fails closed)        | holders                                                                      |              10 |                     2% | 1 / 3                                  |

Reading: Empty is the Helius-backed rule that does the most work alone (19-20 of ~85 failing coins in
the recent rows were caught by it alone). Linked and exchange-funded catch few coins alone (1-3 per
~85). The screen is the owner's safety line: cuts to these reads are tradeoffs, and the guardrail is
"no new rugs let through". The export holds only coins that passed, so a rejected coin's would-be
outcome cannot be measured here.
