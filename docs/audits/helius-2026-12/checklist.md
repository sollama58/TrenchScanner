# Production checklist: Helius credit audit 2026-12-15

The owner chose to carry every decision as the code's default ("Flip all in code"): none of the settings
below is set on Render, so the defaults are what production runs once the PRs deploy. **Nothing needs to
be set.** Each is still a setting: to undo one, set the "before" value on the service and redeploy.

| Service | Setting                                         | Default now | Before |               Saves a day | Decision                                                   |
| ------- | ----------------------------------------------- | ----------- | ------ | ------------------------: | ---------------------------------------------------------- |
| worker  | `LIVE_TAPE_PAGES_PER_MINUTE` (was `_PER_CYCLE`) | 7           | 10     |      ~44k (with the next) | Live tape: 7 pages, logs off                               |
| worker  | `LIVE_TAPE_LOGS_MAX_COINS`                      | 0           | 10     |                   (above) | Live tape: 7 pages, logs off                               |
| worker  | `WORKER_MINT_SUPPLY_TTL_SECONDS`                | 900         | 60     |                    ~12.8k | Supply re-reads every 15 minutes                           |
| api     | `EXTENSION_MAP_LIVE_TRADES`                     | false       | true   |                      ~17k | Extension map without live trades                          |
| worker  | `HOLDER_TRANSFERS_FOR_CALLED`                   | false       | true   |           ~15k (estimate) | Transfers for opened maps only                             |
| worker  | `CURVE_TAPE_POOL_READ_SECONDS`                  | 10          | 0      |                     ~8.6k | Active pools every 10 s                                    |
| worker  | `CURVE_TAPE_IDLE_POOL_SECONDS`                  | 30          | 0      |       ~8k while >50 pools | Idle pools every 30 s                                      |
| worker  | `TRADE_TAPE_CLOSING_CREDITS_PER_RUN`            | 11          | 15     |                     ~5.8k | Closing 11 a run                                           |
| worker  | `CANDLE_CHAIN_FILL_CREDITS_PER_DAY`             | 0           | 5000   |                     ~5.3k | Chart chain fill off                                       |
| worker  | `TOKENSAGE_LAUNCH_FEED_HINT`                    | true        | false  | up to ~4.5k (TokenSage's) | Launch-time hint                                           |
| api     | `WALLET_NAMES_ASK_NOW_AT`                       | 100         | 20     |               up to ~2.6k | Wallet-name batching                                       |
| worker  | `TRADE_TAPE_SAMPLE_PROBE`                       | true        | false  |                     ~2.3k | Busy samples probe                                         |
| worker  | `SNIPER_HOLDING_REFRESH_SECONDS`                | 1740        | 900    |                     ~1.2k | Sniper holdings 900 -> 1,740 s                             |
| worker  | `HOLDER_TRANSFER_CONTENDER_READS_PER_HOUR`      | 800         | none   |    ~40k (of #1519's ~60k) | Cap #1519's contender reads at its estimate (12-18, #1548) |

## Still the owner's

- `SNIPER_LAUNCH_LOOKUPS_PER_CYCLE` 2 -> 1 (up to ~14.4k a day): chosen "measure first", then "label
  first, decide later" (12-18). The `<stage>/snipers/launch` and `.../contender` labels (#1550) size it at
  the 7-day check (12-23).
- `TRADE_TAPE_RETRY_GAVE_UP_WINDOW` is gone (#1549, 12-18 "let them lapse"): the newest-first Helius lane
  never reached the 299 coins of 12-12, and nothing was spent on them.
- `CURVE_STREAM_DATA_SLICE=true` (~3.2k a day): after a test on a non-production Helius key.
- Optional: `HELIUS_MONTHLY_CREDITS=10000000` and `HELIUS_CYCLE_START_DAY=<billing day>` on the worker turn
  on the plan alarms. The governor ceiling stays unset (owner decision).
- The Helius dashboard's usage by method for 12-08..12-14, to reconcile the meter with the bill.
