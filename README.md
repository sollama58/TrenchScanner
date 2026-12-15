<div align="center">

<img src="docs/images/art/banner.svg" alt="TrenchScanner: bots that read the trenches" width="100%" />

**Bots that read the trenches.** Twelve styles of machine-learning model watch every new Solana
memecoin, knock out the rugs, and alert on the few worth a look, graded live against a hard
target: **2x within 15 minutes, before a 50% stop.**

[![CI](https://github.com/sollama58/TrenchScanner/actions/workflows/ci.yml/badge.svg)](https://github.com/sollama58/TrenchScanner/actions/workflows/ci.yml)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)
![Solana](https://img.shields.io/badge/Solana-mainnet-9945FF?logo=solana&logoColor=white)
![Node](https://img.shields.io/badge/Node-22-339933?logo=nodedotjs&logoColor=white)
![Postgres](https://img.shields.io/badge/PostgreSQL-18-4169E1?logo=postgresql&logoColor=white)
![Claude](https://img.shields.io/badge/AI%20judge-Claude-D97757?logo=anthropic&logoColor=white)
![CoinGecko](https://img.shields.io/badge/Data-CoinGecko%20API-8DC63F?logo=coingecko&logoColor=white)

[**Live app**](https://trenchscanner.app) · [**Overhang (hackathon page)**](https://trenchscanner.app/#hackathon) · [How it works](#how-it-works) · [Run it locally](#local-development) · [Deploy](#deploying-to-render)

<img src="docs/images/home.jpg" alt="TrenchScanner home page: the best alert today and the twelve model styles" width="900" />

</div>

---

## Why it exists

Hundreds of memecoins launch on Pump.fun every hour and almost all of them go nowhere. Traders
either drown in the firehose or chase what already ran. TrenchScanner watches **every** launch,
throws out the ones that are rigged, scores the rest with a roster of models that each read the
chart, the holders and the story differently, and only speaks up when a model's out-of-sample
record says it should. Every call is graded afterwards, in public, against the same rule the
models are trained on, so the hit rates you see are earned rather than claimed.

> Research, not financial advice. Memecoins can go to zero in minutes. TrenchScanner never holds
> a user's keys and never trades for them.

<p align="center"><img src="docs/images/art/pipeline.svg" alt="Every coin in, a few alerts out: discovery, rug screen, 41 models, AI judge, alert" width="100%" /></p>

## Highlights

|                                                                                                        |                                                                                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| <img src="docs/images/art/bots/net.svg" width="32" align="center" alt="" /> **Sees every launch**      | Pump.fun's new mints, PumpPortal's live launch and graduation stream, DexScreener profiles and boosts, and revivals of old coins that start moving again, re-checked every minute.                                                                    |
| <img src="docs/images/art/bots/filter.svg" width="32" align="center" alt="" /> **Hard rug screen**     | Twelve non-optional checks before anyone sees a coin: live mint or freeze authority, unlocked LP, Mayhem Mode, hostile Token-2022 extensions, bundled or sniped launches, fresh or linked funding rings, concentrated supply.                         |
| <img src="docs/images/art/bots/crowd.svg" width="32" align="center" alt="" /> **A roster of models**   | 41 models in 12 styles (Wide Net, Sharpshooter, Pattern Finder, Crowd Vote, Team Pick and more): logistic, gradient-boosted trees, random forests and learned blends, retrained continuously and promoted only when they win a walk-forward backtest. |
| <img src="docs/images/art/bots/rules.svg" width="32" align="center" alt="" /> **Claude as the judge**  | Every curated alert can get a buy / no-buy second opinion from Claude, briefed with the 20 most similar graded past alerts. Its playbook of lessons evolves daily and is replayed against history before it is allowed to change.                     |
| <img src="docs/images/art/bots/pattern.svg" width="32" align="center" alt="" /> **Graded in the open** | Each call records its peak, its 2x/4x outcome and a realistic fill-price verdict. The Models tab, the Lighthouse and `GET /stats/hit-rates` all report the same graded record.                                                                        |
| <img src="docs/images/art/bots/hunter.svg" width="32" align="center" alt="" /> **Overhang**            | Built for the Long Tail hackathon on CoinGecko's API: how much unsold profit a coin's largest wallets are sitting on, against the liquidity that would have to pay for it. [Read more below](#overhang-the-hackathon-feature).                        |
| <img src="docs/images/art/bots/rocket.svg" width="32" align="center" alt="" /> **Alerts everywhere**   | Live dashboard with Server-Sent Events, Telegram, signed webhooks, a Chrome side panel, and an MCP server so subscribers' own AI agents can read the feed.                                                                                            |

## Meet the models

Every model is a pixel bot on the site, drawn in its own colour and carrying its style's gear.
They compete on one scoreboard: a model's calls are graded live, the best take seats on the
default team, and users can build their own team from any of them.

<p align="center"><img src="docs/images/art/roster.svg" alt="The twelve model styles: Wide Net, Sharpshooter, Big Game, Moonshot, Pattern Finder, Crowd Vote, Team Pick, Rug Filter, Checklist, Hype Reader, Number Cruncher, Safe Play" width="100%" /></p>

<sub>The README's art is drawn by <a href="scripts/readme-art/build.ts"><code>scripts/readme-art/build.ts</code></a> from the app's own sprites (<code>apps/web/src/components/botSprites.ts</code>), so the bots here are the bots in the app.</sub>

## A look inside

<table>
  <tr>
    <td width="50%"><img src="docs/images/live-feed.jpg" alt="Live feed of alerts with market caps, holder stats and model calls" /><br /><sub><b>Live feed.</b> Each card shows the models that called it, the alert, current and peak market cap, and the holder checks it passed.</sub></td>
    <td width="50%"><img src="docs/images/models.jpg" alt="Models tab with the default team and top picks" /><br /><sub><b>Models.</b> Pick a team from 41 models; every one is ranked on its own graded 2x rate, catches and profit.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/images/lighthouse.jpg" alt="Market Lighthouse showing market weather and hit rates" /><br /><sub><b>Lighthouse.</b> Market weather: how screened coins are doing right now, the share turned away as rugs, the best hour of the day.</sub></td>
    <td width="50%"><img src="docs/images/how-it-works.jpg" alt="The in-app explainer of the twelve safety checks" /><br /><sub><b>Rug screen.</b> The in-app guide to the twelve checks every coin passes before a model or a user sees it.</sub></td>
  </tr>
</table>

## Overhang: the hackathon feature

<img src="docs/images/overhang.jpg" alt="The Overhang page: paste a token address, see its overhang and how calls did by overhang band" width="900" />

**[trenchscanner.app/#hackathon](https://trenchscanner.app/#hackathon)** is open to everyone, no
wallet needed.

A holder list tells you _who_ holds a coin. It doesn't tell you _what they paid_, and so who is
sitting on a profit they can take out of the next buyer. **Overhang** adds up the unsold profit
across a coin's largest wallets and sets it against the liquidity that would have to pay for it.
A coin at 3x has three dollars waiting to leave for every dollar there to take them.

- **Read any coin.** Paste a Solana mint and get its overhang now, with the 30 wallets behind it,
  largest unsold profit first, KOLs named from our roster.
- **Does it matter?** The scanner records the overhang of every coin its models call, at the
  moment of the call, then grades the call. The page bands those readings (light, moderate,
  heavy, extreme) with each band's 2x rate, so the feature is tested against real outcomes.
- **Built on CoinGecko's API**: the on-chain top holders (with average buy price and realized
  profit) and top traders endpoints for Solana, cached two minutes per coin and rate-limited per
  caller. The maths is pure and tolerant of missing fields
  ([`packages/core/src/wallets/overhang.ts`](packages/core/src/wallets/overhang.ts)); the routes
  are [`apps/api/src/routes/overhang.ts`](apps/api/src/routes/overhang.ts), the recorder is the
  worker's `overhangJob`, and the page is
  [`apps/web/src/tabs/HackathonTab.tsx`](apps/web/src/tabs/HackathonTab.tsx).

## Architecture

```mermaid
flowchart LR
  subgraph Sources
    PF[Pump.fun + PumpPortal<br/>launches, graduations]
    DS[DexScreener<br/>prices, profiles]
    RC[RugCheck + Helius<br/>holders, funding]
    CG[CoinGecko API<br/>pools, top holders]
    TS[TokenSage<br/>narrative, X, trend heat]
  end

  subgraph Render
    W[trenchscanner-worker<br/>scan loop every minute<br/>rug screen, scoring, alerts]
    T[trenchscanner-trainer<br/>model training, AI judge,<br/>playbook evolution, sweeps]
    DB[(PostgreSQL)]
    A[trenchscanner-api<br/>Fastify, SIWS auth,<br/>SSE, MCP, webhooks]
  end

  C[Claude<br/>AI reviewer]
  U1[Dashboard<br/>trenchscanner.app]
  U2[Chrome side panel]
  U3[Telegram, webhooks,<br/>MCP agents]

  PF & DS & RC & CG & TS --> W
  W <--> DB
  T <--> DB
  T <--> C
  W <--> C
  DB <--> A
  A --> U1 & U2 & U3
```

The worker and trainer are one build (`WORKER_ROLE=trainer` splits the heavy learning off the
alert path). The API never calls an upstream per request except a tightly throttled price
refresh, and the worker pushes new matches to the API through Postgres `NOTIFY`, so there is no
broker to run.

### Tech stack

- **TypeScript everywhere**, npm workspaces, strict lint (no floating promises), Vitest against a
  real Postgres in CI.
- **API**: Fastify 5, Prisma, Sign-In With Solana (wallet-standard `signIn`, domain-bound).
- **Worker**: the scan loop, rug screen, a from-scratch ML stack (logistic regression,
  gradient-boosted trees, random forests, blends, calibration, walk-forward backtests) and the
  Claude reviewer through the Anthropic SDK and Message Batches API.
- **Web**: React 19 and Vite; the extension is a Manifest V3 Chrome side panel.
- **Infra**: Render (one `render.yaml` blueprint), PostgreSQL 18, nightly database dumps to Cloudflare R2.
- **TokenSage** ([repo](https://github.com/sollama58/tokensage)), a Python sister service, reads
  each coin's name, narrative, X account and referents and feeds them to the models.

### Repository layout

| Path                               | What lives there                                                                                                             |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| [`packages/core`](packages/core)   | Shared library: Prisma schema and migrations, config schema, rug screen, scoring, curation and models, data sources, trading |
| [`apps/api`](apps/api)             | The Fastify API (`trenchscanner-api`)                                                                                        |
| [`apps/worker`](apps/worker)       | The scanner and trainer; every job is in `src/jobs/`                                                                         |
| [`apps/web`](apps/web)             | The dashboard, the Asyl site and the TokenSage pages                                                                         |
| [`apps/extension`](apps/extension) | Trench Overlay, the Chrome side panel ([its README](apps/extension/README.md))                                               |
| [`scripts`](scripts)               | CI checks, database backup and restore, migration tooling                                                                    |
| [`render.yaml`](render.yaml)       | Every Render service, cron and the database                                                                                  |

### Quick start

```bash
npm ci
cp .env.example .env            # set DATABASE_URL and JWT_SECRET (openssl rand -hex 32)
npm run prisma:deploy
npm run build -w @trenchscanner/core
npm run dev:api                 # http://localhost:4000
npm run dev:worker              # scans live Pump.fun / DexScreener / RugCheck, read-only
npm run dev:web                 # the dashboard
```

The full setup, the checks CI runs and deployment are below under
[Local development](#local-development) and [Deploying to Render](#deploying-to-render).
[`CLAUDE.md`](CLAUDE.md) is the contributor guide; [`PLANNING.md`](PLANNING.md) is the original
2026-08 plan, kept as history.

### Contents of the reference below

- [How it works](#how-it-works) · [Curated Alerts and the AI reviewer](#curated-alerts-and-the-ai-reviewer) · [Hit-rate report](#hit-rate-report) · [Partner access and webhooks](#partner-access-and-alert-webhooks) · [MCP server](#mcp-server-for-trading-agents) · [Telegram](#telegram-alerts) · [Lighthouse](#market-lighthouse-and-its-history)
- [Trading bot (admin preview)](#trading-bot-admin-only-preview) · [Admin panel](#admin-panel) · [Backups and restore](#backups-and-restore)
- [Local development](#local-development) · [Deploying to Render](#deploying-to-render) · [Subscription](#trenches-subscription-burn-gate) · [Known limitations](#known-limitations-v1) · [License](#license)

---

## How it works

- **Discovery**: the worker maintains a persistent watchlist of every mint Pump.fun shows it, re-checking each one's live market cap via DexScreener every cycle - this is what catches a token as it climbs from launch into the target band, not just a point-in-time snapshot. Sources: Pump.fun's newest mints, PumpPortal's live launch/graduation stream, DexScreener's profile and boost feeds, and Pump.fun's recently-traded list and king of the hill. The last two (and graduations) revive mints of any age that start moving again.
- **Rug screen**: a hard, non-optional gate (mint/freeze authority, LP lock status, Pump.fun Mayhem Mode, a Token-2022 extension that lets the issuer take or freeze holders' coins (permanent delegate, transfer hook, pause, non-transferable), a bonding curve bought out within 5s of launch, a top 10 over 70% fresh wallets, 80%+ empty wallets or 80%+ launch snipers, a top 10 owning 40%+ of supply, a single holder owning over 10%, 20+ of the top 25 holders (pools aside) linked by a shared funder or funding minute, and 17+ of the top 20 funded from an exchange) that a token must pass before it's ever shown to anyone - the signals where "unverifiable or bad" has one universally-correct answer regardless of risk tolerance. Mayhem Mode tokens are excluded outright in both bonding-curve and graduated state: Pump.fun's own AI agents mint an extra 1B supply and trade it for the token's first 24h, so the volume, buy pressure and holder growth this app scores on are manufactured rather than organic. Holder concentration, dev wallet %, RugCheck's own risk score, and its named risk flags (e.g. a creator's history of rugging) are opt-in filter criteria instead, since different users legitimately want different thresholds there.
- **Cadence**: the scan cycle runs **every minute**, so a token that qualifies is alerted within about a minute of doing so. A full cycle takes ~1-3.5s; what actually set this interval was RugCheck, the one upstream called once per in-band candidate per cycle. `RugCheckCache` (a short TTL, since holder distribution and risk scores genuinely move) decouples the two: measured against live data, a cold cycle fetched 57 profiles and the next cycle fetched 0. Holder growth is measured over a fixed 30-minute wall-clock window rather than "since the last scan", so the cadence can change without silently redefining what every user's `minHolderGrowthPct` threshold is asking for.
- **Scoring**: a 0–100 composite (momentum, holder health, age, narrative) used to rank what passes.
- **Matching**: each user's active filter is checked against every scored token, and matches land on the dashboard. A user can save up to 10 filters and switch between them, but only one is active at a time (`POST /filters/:id/activate`).
- **Freshness**: a card shows three market caps on three different cadences - **"Alerted at"** is frozen at match time and never moves; **"Now"** refreshes about every minute for tokens someone currently has open (a market-data-only job, see `apps/worker/src/jobs/livePriceJob.ts`) and otherwise on the ~1-minute scan cycle; **"All-Time High"** updates once a day. The API resolves which reading is actually freshest and returns it as `currentMarketCapUsd`/`currentMarketCapAt`, so clients don't reimplement that comparison. Opening a page (including paging _back_ to one visited earlier) also asks for that page's tokens to be refreshed straight away rather than waiting out the next tick - see `apps/api/src/liveRefresh.ts`. That's the only outbound call the API ever makes, and it's triple-throttled: skipped for anything already current, de-duplicated across concurrent requests, and rate-limited per _attempt_ rather than per success, so a token DexScreener has no data for isn't retried on every poll. Upstream cost therefore stays bounded by how many distinct tokens are being viewed, not by how many people are viewing them.
- **Outcome tracking**: every scan cycle records the highest market cap each match's token has reached _since the alert_ (`Match.peakMcapUsd`/`peakReturnPct`), mined from the snapshot and live-ping history already sitting in Postgres - no extra API call (`apps/worker/src/jobs/matchPeaks.ts`). The cadence is the whole point: a token that runs 6x and retraces inside one afternoon is invisible to anything that samples the price once a day, and those are exactly the runs worth recording. A nightly job (`outcomeTrackingJob.ts`) covers the long tail - a token that has dropped out of the band stops being snapshotted, so only an explicit price fetch will notice if it later runs. Any match whose recorded peak is +100% or better becomes eligible for the **Leaderboard**, which is ranked on that stored figure, one entry per token, so a token a dozen overlapping filters all matched gets one row rather than a dozen.
- **Push**: `GET /matches/stream` is a Server-Sent Events endpoint that fires the instant a match is created for the signed-in user, so an alert doesn't wait out the client's poll. The worker announces it with a Postgres `NOTIFY` and the API holds a dedicated `LISTEN` connection - no broker, no extra service, since both processes are already connected to the database (`apps/api/src/matchStream.ts`). Each event carries only `{ matchId }`; the client refetches to render it, which keeps one definition of the match payload rather than a second one that could drift. **Clients must keep a slow fallback poll**: `NOTIFY` is not durable, so a client disconnected at the moment of publication misses that event, and some proxies break long-lived responses outright. A missed nudge should cost seconds, never an alert. `GET /health/stream` reports whether this instance's `LISTEN` connection is up and how many clients it's serving - a dead one is otherwise completely silent.
- **Auth**: Sign-In With Solana via the Wallet Standard's `signIn` feature (Phantom, Solflare, and every other current wallet support it) - the wallet itself checks the signed message's `domain` field against the page's real origin before signing, so a phishing site cannot get a valid session no matter what it shows the user. Falls back to plain `signMessage` (not domain-bound) only for wallets that don't implement `signIn`. See `apps/api/src/auth/siws.ts`.

## Curated Alerts and the AI reviewer

The Curated tab is one global feed of high-conviction alerts (first planned in `PLANNING.md` section 7b). An alert **wins** when the price doubles within 15 minutes of the alert without first dropping 50%; the **goal** is a 4x within 30 minutes. Winners stay watched for 24h to record how far they ran (the run peak). The trained curator only takes over from the hand-tuned gate when it beats it on hit rate in a walk-forward backtest, and its cutoff is set so its out-of-sample alerts hit `CURATED_TARGET_WIN_RATE_PCT` (75%) at 2x and `CURATED_TARGET_GOAL_RATE_PCT` (50%) at 4x. If no cutoff gets there, it sends nothing. The cutoff is found as a rank ("the top r of decision moments") and translated to the shipped model's own probability scale, and the backtest grades both curators at these hit-rate cutoffs rather than at the pace. The hand-tuned gate is held to the same bar while it is live: each training run also calibrates a rank-score cutoff from the heuristic's own out-of-sample record, and the heuristic sends nothing when no cutoff qualifies (`CURATED_HEURISTIC_PRECISION_GATE=false` turns this off). Alerts are not paced by default: each model sends every alert that clears its cutoff, once per token per `CURATED_ALERT_COOLDOWN_HOURS` (24). Setting `CURATED_TARGET_PER_HOUR` above 0 turns on a per-model ceiling; an alert that loses its slot in a busy minute then keeps re-contending for `CURATED_CONTENDER_RETRY_MINUTES` (15).

Every alert the governor selects can also get a pass/reject second opinion from Claude (`apps/worker/src/ai/reviewer.ts`). Set `ANTHROPIC_API_KEY` on the worker, then set Admin › AI reviewer to **Test, admins only** (shadow, verdicts shown to admins only) or **Live** to turn it on; the switch starts **Off**, and Off makes no Claude calls whatever the key and mode say. Each brief includes the 20 most similar graded past alerts and how they turned out, so the reviewer judges against real outcomes. `AI_REVIEW_MODE=shadow` (the default) records each verdict in `AiReview` without changing what is sent, so the reviewer builds a graded record first; `gate` sends only the alerts it passes (failing open if the API is down), but only once it has earned it, and until then gate runs as shadow; `off` never calls it. Earning it means one of two things (`apps/worker/src/jobs/curatedAlerts.ts`, the `gating` line): a learned blend (below) that beat the model alone out of sample, or `aiGateQualified` (`apps/worker/src/ai/reviewer.ts`): under the playbook it runs with now, at least `AI_REVIEW_MIN_GRADED_BUYS` (50) graded buy calls, one per token, whose 2x rate beats the pool it reviewed with a 95% lower bound above 0 (the "lift with intervals" decision of 2026-10-14). It is not gated on reaching the 75%/50% targets.

The reviewer keeps improving through a versioned **playbook** of lessons appended to its fixed instructions (`apps/worker/src/ai/playbook.ts`). Every `AI_PLAYBOOK_EVOLUTION_HOURS` (24) Claude reviews the reviewer's graded alerts (numbers and outcomes only, never launcher text) into two candidate playbooks; each is replayed against the active one on the last `AI_REPLAY_HOLDOUT_DAYS` of graded alerts through the Message Batches API, briefed as the live reviewer would have been at the time, and a candidate takes over only when it beats the incumbent by `AI_PLAYBOOK_MIN_GAIN` points. A fresh install first gets a baseline replay to learn from. Every review stores its brief and playbook. Once `AI_BLEND_MIN_ROWS` reviews are graded, a learned blend of the reviewer's odds and the default model's own (`curation/aiBlend.ts`) is fitted every training cycle; when it beats the model alone out of sample, gate mode holds back alerts it scores below its cutoff instead of using the bare reject verdict. Separately, Claude reads each in-band mint's name and description once (`apps/worker/src/ai/textScorer.ts`, capped at `AI_TEXT_MAX_PER_HOUR`) and the scores become model features, so the curators learn how much the text is worth.

### Hit-rate report

**Two win rules are stored on every call, and one switch chooses which the pages report.** The rule above (2x on the alert price within 15 minutes, before a 50% fall) is what the models learn and what seats and leaderboard scores are graded on; it never changes with the switch. Beside it every call carries the fill target (`packages/core/src/curation/fillTarget.ts`, owner decision 2026-11-28): 2x on the price a buyer could really have got (the first price at or after the alert, plus 1%; 16 seconds after it until 2026-12-09), within 30 minutes of the alert, before a 30% fall from that price, with the trade's return after costs. `WIN_TARGET_RULE` (`classic`, the default, or `fill30`; set it the same on the API, the scanner and the trainer) chooses which verdict the feed, the stats reports, card rates, filter records, Telegram boards and the site's wording show (`curation/winTarget.ts`, `GET /config/win-target`). A call with no fill verdict keeps its classic one. Leaderboard scores, market weather and the Lighthouse's stored history stay on the classic rule under either setting, with the reported record shown beside them.

`GET /stats/hit-rates` reports how production alerts actually graded under the rules above (2x within 15 minutes / 4x within 30 minutes of the alert, from the alert price, 50% stop): curated alerts and shadow alerts by curator, curator confidence bands, the AI reviewer's pass/reject record and probability calibration, user-filter matches, and the base rate of every sampled moment. Each group shows alerts, graded, wins, rates and a verdict against the targets (withheld below 30 graded alerts; the reviewer's passes need `AI_REVIEW_MIN_GRADED_BUYS`).

It is for scripts and cloud sessions that can reach the API but not the database, so it is guarded by a bearer token rather than a session. Set `STATS_API_TOKEN` on the API service to a random string of at least 32 characters (`openssl rand -hex 32`); without one the route answers 404. Query with `days` (default 30, max 180) or an explicit `since`/`until` (ISO dates):

```sh
curl -H "Authorization: Bearer $STATS_API_TOKEN" "$TRENCHSCANNER_API_URL/stats/hit-rates?days=7"
```

The same token reads the dashboard Admin tab's operational reports under `/stats/ops` (`GET /stats/ops/` lists them): the worker's jobs with their full errors, the AI reviewer, FDSA's desk, positions and reviews, the models, outside API usage, which env vars each service has set, the safety screen, TokenSage, plus `/stats/ops/errors` (every recorded failure in a window), `/stats/ops/side-wallets` and `/stats/ops/side-wallets/:kol` (the Side Wallet Checker's lists, a KOL's co-buyers below the list cutoffs, its labels and removals) and `/stats/ops/trainer` (recent model fits and queued requests; `metrics=false` leaves out each fit's evalMetrics). It is read-only by construction: only GET reads on its allowlist are served, the admin writes those plugins also register answer 404, reads carrying users' wallets are left out, and every answer is scrubbed of credentials (`apps/api/src/routes/statsOps.ts`).

### Partner access and alert webhooks

`STATS_API_TOKEN` is the operator's token: it reads everything above, `/stats/ops` included, and is never handed to anyone outside. An outside user gets a **partner token** instead: an entry in `STATS_PARTNER_TOKENS` on the API service, `name:token` pairs separated by commas or new lines (`openssl rand -hex 32` for each token; at least 32 characters, never the operator's). Removing an entry revokes it and pauses that partner's webhook at the API's next start. A partner token reads only (`apps/api/src/routes/statsAccess.ts`):

- `GET /stats/hit-rates`: the rules, targets, the models' graded calls, confidence bands and winner runs. Other users' filters, the AI reviewer's setup, shadow emissions and banking samples are left out.
- `GET /stats/models`: the champion, the default models, the ranking and the lift curve.
- `GET /stats/candles/<mint>?tf=1m&limit=1500&before=<ms>`: the chart's bars (`{t,o,h,l,c,vol}`, USD price on today's supply) and the paging cursor `next`. These are the minute closes to replay exits on: the `paths` export's ticks are scan snapshots, irregular and thinned by retention.
- `GET /stats/export?dataset=alerts|paths`: the calls and their snapshot price paths (a partner's `paths` holds only rows a call was made on, not the banked training sample). Not the other datasets (outcomes carries every model input, the training data), and never the last free export slot.
- `/stats/webhook`: its own alert webhook (below).

Everything else answers a partner 404 (`/stats/ops` 401). Calls are rate-limited per address, as for the operator.

**Webhooks.** A partner sets its webhook with its own token: `PUT /stats/webhook` with `{"url": "https://...", "models": [...], "enabled": true}` (`models` empty or absent: the default feed's models, the top models). The first PUT answers `201` with the signing `secret`, shown once (`POST /stats/webhook/rotate-secret` makes a new one). `GET /stats/webhook` shows the settings, `GET /stats/webhook/deliveries` the last sends, `POST /stats/webhook/test` queues a `ping`, `DELETE /stats/webhook` drops it. The URL must be https on port 443 to a public address; it is checked when saved and again at each send, with the connection pinned to the address checked, and redirects are not followed.

The scanner worker's `webhook-dispatch` job (`packages/core/src/webhooks/dispatch.ts`, every `WEBHOOK_DISPATCH_INTERVAL_SECONDS` and on every new alert) POSTs each call as JSON `{"id", "event": "alert.created", "sentAt", "data": {alertId, createdAt, model, modelName, confidence, tier, calibratedPct, reasons, narrativeVerdict, anchorPriceUsd, anchorMcapUsd, token: {mint, symbol, name, imageUrl}}}` (`calibratedPct` is the rate the card quotes, the same figure the API and Telegram send under that name), with `X-TrenchScanner-Event`, `X-TrenchScanner-Delivery` (the `id`; one per call, so a receiver can drop a repeat) and `X-TrenchScanner-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`. A receiver recomputes the HMAC over the raw body and refuses a `t` more than 300 seconds old. Anything but a 2xx is retried after 10 s, 30 s, 1, 2 and 5 minutes (six attempts, the last under nine minutes after the first); an alert older than fifteen minutes is marked failed rather than sent late. A `410`, or 50 failed attempts in a row, pauses the webhook until the partner PUTs it back on. Token names, symbols and images are the launcher's text: treat them as untrusted.

### MCP server for trading agents

Subscribers can feed the alerts and coin data into their own AI trading agents through an MCP server at `POST /mcp` on the API (owner decisions 2026-12-09, "Agentic Trading over MCP": read-only, included in the subscription, poll and push; we never hold keys or trade). The credential is the user's own API key from Settings (`tsma_`, the same key the Model Alert websocket `/v1/model-alerts` takes), sent as `Authorization: Bearer`. Access follows the subscription as the websocket's does: admin, whitelist or a live paid subscription, checked on every request.

```sh
claude mcp add --transport http trenchscanner https://<api host>/mcp --header "Authorization: Bearer tsma_..."
```

Apps that sign users in themselves (claude.ai and ChatGPT custom connectors, Cursor and other MCP clients) connect with OAuth instead of a pasted key (owner decision 2026-12-09, "OAuth from the start"; `apps/api/src/routes/oauth.ts`). Add `https://<api host>/mcp` as a custom connector: the 401 points the app at `/.well-known/oauth-protected-resource/mcp`, the API is its own authorization server (`/.well-known/oauth-authorization-server`), and the app sends the user to the dashboard's `#connect` page to sign in with their wallet and Allow or Deny it.

- **Clients**: public clients only, identified by a Client ID Metadata Document URL (preferred, fetched with the webhook SSRF guard and cached a day) or registered at `/oauth/register` (RFC 7591). Redirects must be https, http on loopback, or an app scheme.
- **Tokens**: PKCE S256 required, one scope (`mcp:read`), tokens bound to the `/mcp` resource (RFC 8707), `iss` on the redirect (RFC 9207). Access tokens (`tsat_`) last an hour; refresh tokens (`tsrt_`) last 30 days and rotate on every use. A code or refresh token used twice withdraws the whole connection. Only hashes are stored (`OAuthToken`). Paid access is checked at consent, at every refresh and on every MCP call.
- **Connected apps** in Settings lists each connection with Disconnect, which withdraws its tokens at once; `/oauth/revoke` does the same for the app.

- **Transport** (`apps/api/src/mcp/protocol.ts`): Streamable HTTP, stateless, JSON answers only. It speaks the 2026-07-28 revision (per-request `_meta`, `server/discover`, header checks) and the 2025-03-26 to 2025-11-25 revisions (an `initialize` handshake without a session id). GET and DELETE answer 405.
- **Tools** (`apps/api/src/mcp/server.ts`, `data.ts`): `get_new_alerts` (the poll, with a cursor), `get_alert` (one call and its outcome), `get_token`, `get_token_narrative`, `get_price_history`, `search_tokens`, `get_track_record`, `list_models`, `get_market_conditions`. Resources: `trenchscanner://rules`, `trenchscanner://alerts/latest`, `trenchscanner://token/{mint}`. Four prompts.
- **What it shows** is what an alert card and the token view show a subscriber (owner decision 2026-12-09): no AI judge verdict, no model inputs, no Narrative seat rationale, no holder or trade wallet lists, no other user's filters. Launcher-written text is marked untrusted. Only coins the scanner tracks (or the caller traded) can be read; paid Utilities lookups stay in the dashboard.
- **Limits**: 60 tool calls a minute per key (`MCP_CALLS_PER_MINUTE`, `apps/api/src/routes/mcp.ts`). Reads come from Postgres and the shared report caches, never a per-request upstream call.
- **Push**: the Model Alert websocket, or a subscriber's own webhook (Settings > Webhook, `/settings/webhook`, `apps/api/src/routes/userWebhook.ts`): a `PartnerWebhook` row with `userId` set, sent by the same dispatcher with the same signing, retries and pauses as a partner's. One per user, paid access to make or turn on, and the dispatcher checks it again before queuing, pausing a lapsed one (`no_access`).
- **Agent Kit** (`#agentkit`, linked from Settings > Connected apps; `apps/web/src/agentKit.ts`): setup steps for Claude, ChatGPT, Claude Code, Cursor and users' own code, project instructions to paste into the agent, and prompts. Its test checks every tool and prompt it names exists on the server and that no credential is in the text.
- **Downloads** (`apps/web/public/agent-kit`, linked from the Agent Kit): a Claude skill (`SKILL.md`, and `trenchscanner-trader.zip` for claude.ai's upload) and `webhook-bridge.mjs`, a dependency-free receiver that checks signatures, drops replays and forwards alerts to the user's own model. After editing `SKILL.md`, rebuild the zip (stored, so the test can find the file's bytes in it): `cd apps/web/public/agent-kit && python3 -c "import zipfile; i=zipfile.ZipInfo('trenchscanner-trader/SKILL.md',(2026,12,9,0,0,0)); i.external_attr=0o644<<16; z=zipfile.ZipFile('trenchscanner-trader.zip','w'); z.writestr(i,open('SKILL.md','rb').read()); z.close()"`.
- The entry timer and exit model are not exposed until they leave shadow.

### Telegram alerts

Every alert in a user's Live Feed (their active filter's matches and the alerts from the models in their feed) can also arrive as a Telegram message, in a private chat with the bot or in a group. Linking starts on the **Filters tab → Telegram alerts** card: the dashboard mints a one-time code (ten minutes, hashed in `TelegramLinkCode`, never stored raw) inside a `t.me/<bot>?start=<code>` link; the bot redeems it the moment it lands in a chat and binds that chat (`TelegramChat`) to the account. In a group only a Telegram admin of that group can do so, and a chat belongs to one account at a time. Each linked chat can be paused, limited to matches or model alerts, tested, or unlinked, and can switch off parts of the card (picture, stats, conviction, reasons, filter, mint, links) from the Filters tab or with `/show` and `/hide` in the chat (group admins only, in a group); `/status` and `/stop` work in the chat too.

The API serves the bot's webhook (`POST /telegram/webhook`, guarded by a secret derived from the token) and the account routes; the scanner worker's `telegram-dispatch` job reads each chat's new alerts from a per-chat cursor every `TELEGRAM_DISPATCH_INTERVAL_SECONDS` (10), gates them on access (no real-time alerts for guests or lapsed subscriptions), folds a token's matches and model alerts into one message (the token's logo fetched and uploaded as the photo, an IPFS one through Pump.fun's Pinata resizer, DexScreener's for a token with none on file, the text as its caption, plain text when there is no logo or Telegram refuses it), sends a digest ranked strongest-first when more than four land at once, and paces sends inside Telegram's per-chat and global limits. Nothing is replayed from before the link, and alerts older than fifteen minutes are dropped rather than sent late.

To turn it on: create a bot with [@BotFather](https://t.me/BotFather) and set `TELEGRAM_BOT_TOKEN` on both `trenchscanner-api` and `trenchscanner-worker` (plus `ADMIN_WALLET_ADDRESSES` on the worker, so admin wallets count as having access). `TELEGRAM_WEBHOOK_URL` (the api's public `/telegram/webhook`) and `TELEGRAM_DASHBOARD_URL` ship in `render.yaml`. Empty, the feature is inert: the card says the bot isn't set up, the webhook answers 404 and the job sends nothing.

### Market Lighthouse and its history

The Live tab's **Lighthouse** button shows how every token that passed the pre-checks did (2x/4x/10x hit rates and the average return under the exit plan) and what TokenSage sees across new coins, over the last day or week. The **Lighthouse tab** keeps that history for good: the trainer worker's hourly `lighthouse-rollup` job sums the same figures into `LighthouseHour` (one row an hour) and `LighthouseDayLabel` (one row per narrative, flag, referent kind and so on per day), which the nightly cleanup never touches, so trends can be read over weeks and months after the rows they were summed from (CandidateOutcome, TokenNarrative) are swept. The first run backfills from the oldest rows still present; every run re-sums the trailing three days so late grades land. `GET /curated/lighthouse/history` and `GET /guest/lighthouse/history` (`days` 7/30/90/365/0, `bucket` hour/day/week, `dimension` for the breakdown) serve the sums per bucket; the tab computes every rate, lets a reader compose charts from any metrics or breakdowns, remembers the layout in the browser, and exports the window as CSV. Aggregates only, so guests read the same answer.

## Trading bot (admin-only preview)

**Admin → Trading bot**, shown only to wallets in `ADMIN_WALLET_ADDRESSES`, runs a Solana trading
bot from a wallet the server holds for you (`packages/core/src/trading`). It buys the signals you
pick - the matches of any of your filters (a filter produces matches while it is your active one)
and the alerts of any model, optionally only high-conviction ones, and optionally **only those the
AI judge passes** (`requireAiBuy`, with an optional floor on its 2x estimate; a fresh signal
waits for its review, and one never reviewed is skipped; a real-money bot counts only gate-mode
verdicts). That filter starts off for a new bot until the judge has `AI_REVIEW_MIN_GRADED_BUYS`
graded buys, and on after - and sells each position on an exit
plan: by default the same plan the Lighthouse and Models tab simulate (`EXIT_PLAN`: 35% at 2x, 30% at
4x, 25% at 10x, whatever is still held on a trailing exit 40% off its high from the first sale, out
at 3 hours; -50% stop before the first sale;
closed at 30 minutes if it never sold), or your own ladder, stop, trail tiers and hold times.

- **Custody.** Each wallet's key is sealed with AES-256-GCM under its own data key, and the data
  key is stored only wrapped by **AWS KMS** (envelope encryption, bound to the user and the
  wallet's address with a KMS encryption context). The database alone cannot spend anything; the
  key never reaches the browser and is never logged.
- **Access.** You reach the wallet by signing in with your own wallet (SIWS). Withdrawals go **only
  to that sign-in wallet**: the address is sealed into the wallet's KMS encryption context when it
  is created, and the trader sends only there - changing it in the database makes the wallet fail
  to open, so even someone who can write the database (but not use KMS) can't redirect a
  withdrawal, and a stolen session can only send your funds back to you. A withdrawal while
  positions are open leaves the bot's reserve behind, so they can still be sold.
- **What gets signed.** The bot signs transactions Jupiter (or PumpPortal) builds, so each one
  passes a guard first (`trading/txGuard.ts`), **before** it is signed: every top-level
  instruction must be one a swap needs (lookup tables resolved; no account reassignment, durable
  nonces, token transfers, approvals, authority changes or closes to anyone but the wallet), and a
  simulation watching the wallet and **every** token account it owns must show nothing changing
  but the trade itself - other positions untouched, at least the quoted minimum received, no more
  SOL spent than the trade allows.
- **Limits.** Every bot setting is the admin's to set (buy size, open positions, 24h spend,
  slippage, exit slippage, tries per entry, priority fee, Jito tip, reserve, exit plan); there are
  no caps by default. The optional `TRADING_MAX_BUY_SOL`, `_DAILY_SPEND_SOL`, `_SLIPPAGE_BPS` and
  `_PRIORITY_FEE_SOL` add server ceilings no bot can pass, the bound on what a stolen admin session
  could do. Creating the wallet and changing the bot refuse paired-phone sessions. A followed filter edited after the bot's
  settings were saved is paused until they are saved again, so editing a filter can't silently
  change what the bot buys.
- **Split permissions.** The api creates wallets and needs only `kms:GenerateDataKey`; the
  dedicated **`trenchscanner-trader`** worker (`WORKER_ROLE=trader`, its own Render service) signs
  trades and withdrawals and is the only service holding `kms:Decrypt`. The internet-facing api
  and the scanner can never open a wallet - a withdrawal is a request the trader carries out.
- **Execution.** The trader's `trading-bot` job runs every `TRADING_BOT_INTERVAL_SECONDS`
  (5): it settles earlier swaps from the chain, walks open positions through their exit plan, and
  buys new signals within the bot's guards (max open positions, 24h spend, a SOL reserve, maximum
  signal age, one entry per token ever, and any `TRADING_MAX_*` ceiling set).
  Swaps are routed by Jupiter, with **PumpPortal as the fallback** for Pump.fun tokens Jupiter
  can't route (a mint seconds old, or one migrating to PumpSwap). Each transaction is recorded by
  its signature (and signed bytes) before it is sent and **rebroadcast** until it lands or its
  blockhash is safely expired; a buy written off is checked against the wallet's real balance
  first and recovered if its tokens arrived anyway. Positions only advance on a confirmed fill
  read back from the chain, and holdings after a sale are re-read from the chain. An exit that
  keeps failing backs off (5s, 15s, 45s, ... up to 10 minutes) and, once it plainly can't be sold,
  is marked **stuck** (retried slowly, no longer holding an open slot). Emptied token accounts are
  closed afterwards to recover their rent.
- **Retries and fees.** Swap priority fees are **dynamic**: Jupiter's estimate from recent fees
  ("veryHigh") under the bot's `maxPriorityFeeSol` (and `TRADING_MAX_PRIORITY_FEE_SOL`, if set).
  With a **Jito tip** (`jitoTipSol`, 0.0001 SOL by default) Jupiter builds the swap with the tip
  instead, and it is sent to Jito's block engine alone (`TRADING_JITO_URL`), out of reach of
  sandwich bots; the RPCs take it only if Jito doesn't. A retry raises the tip the same way.
- **Redundancy.** `TRADING_BACKUP_RPC_URL` (another provider) answers reads the first RPC
  doesn't, and every non-Jito transaction is sent to both. Prices Jupiter's Price API lacks, or all
  of them while it is down, come from DexScreener's deepest Solana pair with at least $1,000 of
  liquidity, so a stop-loss still fires through a Jupiter outage.
  A transaction is never replaced while it can still land; once one has expired unlanded, the next
  try is built from a fresh quote at **double the fee that one paid** (at least 0.0001 SOL, never
  over the cap). Entries are retried - a send that expired, a buy that failed on chain, a build
  that hit an outage - up to `maxEntryTries` (4) while the signal is within its age limit plus 2 minutes,
  never at a price more than the slippage past the first try's quote, and never once the wallet
  shows the token (an earlier try landed after all). Sales retry until they go through, protective
  exits with 5 more points of slippage per on-chain failure. Jupiter outages, RPC hiccups, rate
  limits and missing prices retry within seconds without counting as failures. Withdrawals and
  rent closes pay a priority fee too (recent fees, with a floor; a withdrawal that expires unlanded
  is resent up to twice, each time at double the price). `npm run trading:preflight` checks the
  raised-fee build and the priced transfer against mainnet. One pass runs at a time across processes (an advisory
  lock, plus per-row claims). Pausing the bot stops new buys; exits keep running. **Sell all and
  pause** is the panic button.

### Setting it up

1. AWS → KMS → **Create key**: symmetric, encrypt and decrypt. Note its ARN.
2. AWS → IAM → create two users with access keys:
   - `trenchscanner-api`: `{"Effect":"Allow","Action":"kms:GenerateDataKey","Resource":"<key ARN>"}`
   - `trenchscanner-trader`: `{"Effect":"Allow","Action":"kms:Decrypt","Resource":"<key ARN>"}`
3. In `render.yaml`, uncomment the `trenchscanner-trader` service (it ships commented out while the
   bot is off, so no paid worker exists for it). On Render, sync the Blueprint, then set
   `TRADING_KMS_KEY_ID` (the ARN), `TRADING_KMS_REGION`, and each service's own
   `TRADING_AWS_ACCESS_KEY_ID` / `TRADING_AWS_SECRET_ACCESS_KEY` on `trenchscanner-api` and
   `trenchscanner-trader`. The trader also needs `HELIUS_API_KEY` (or a paid `SOLANA_RPC_URL`),
   `ADMIN_WALLET_ADDRESSES` and, recommended, its own `TRADING_JUPITER_API_KEY`. Then set
   `TRADING_BOT_ENABLED=true` on both.
4. Until then **Admin → Trading bot** is read-only: it says the bot is off, which of these
   settings are still missing, the limits and defaults it would run under, and what each model's
   alerts would have done lately (the share that doubled, with and without the AI gate). Once it
   is on, open **Admin → Trading bot**, create the wallet, send it a little SOL, pick sources, save, **Start**.

### Before real funds (launch checklist)

1. Run the preflight on the trader (Render → `trenchscanner-trader` → Shell):
   `npm run trading:preflight -w @trenchscanner/worker`. It builds real Jupiter swaps for a funded
   probe wallet and runs them through the production guard against mainnet, and checks the RPC,
   the Price API, KMS (it test-opens a custodial wallet) and the server wallet key - read-only,
   nothing signed. Every check must pass; run it again after any change.
2. Give the trader its own `TRADING_JUPITER_API_KEY` (never shared with the scan) and a paid RPC
   (`HELIUS_API_KEY`).
3. Start small: `buySol` ≤ 0.05, `maxOpenPositions` ≤ 3, and fund each wallet with about a day's
   spend cap plus the reserve - keep the rest at the withdrawal address. Watch the first fills,
   exits and rent reclaims on Solscan, and `/health/worker`'s `trading-bot` row.
4. Keep the Render team small: the trader's environment can spend the server wallet and open
   every custodial wallet.

What the bot refuses to do, whatever its settings: sign a transaction the guard hasn't checked;
buy a token with a live mint or freeze authority or a Token-2022 extension beyond metadata
(permanent delegate, transfer hook, transfer fee, pausable, ...); send more than 0.05 SOL to
anyone but itself in one trade (beyond its Jito tip); sign a Jupiter route allowing more slippage
than the swap asked for, or taking a platform fee; let a sale cost the wallet SOL beyond fees;
exceed a `TRADING_MAX_*` ceiling where one is set. The PumpPortal fallback
is off by default (`TRADING_PUMPPORTAL_FALLBACK`): Jupiter routes Pump.fun tokens itself, and
PumpPortal's proxy program is not on the guard's allowlist.

### Server wallet

Besides each admin's own wallet, there can be one **server wallet** whose private key you supply:
a wallet you already have (or a fresh one made for it), traded by its own bot that every admin
controls from **Admin → Trading bot → Server wallet** - the same settings, exit plan, positions, sell buttons
and guard as the per-user bots.

| Variable                            | Where                           | What                                                                                   |
| ----------------------------------- | ------------------------------- | -------------------------------------------------------------------------------------- |
| `TRADING_SERVER_WALLET_SECRET_KEY`  | `trenchscanner-trader` **only** | The private key: base58 as Phantom/Solflare export it, or a `solana-keygen` JSON array |
| `TRADING_SERVER_WALLET_ADDRESS`     | api + trader                    | Its public address. The trader refuses a key that doesn't match it                     |
| `TRADING_SERVER_WALLET_WITHDRAW_TO` | api + trader                    | The only address withdrawals go to. Empty turns withdrawals off                        |

The key never reaches the api, the database or the browser: the api shows the wallet from its
public address and records requests, and the trader signs. Withdrawals go only to the configured
address, so neither a stolen admin session nor a database write can send funds anywhere else.

Unlike the per-user wallets (sealed under KMS), this key sits in Render's environment in plain
form: anyone who can read the trader's environment variables - every member of the Render team
with access to the service - can take the funds. Use a wallet made for this, fund it with what
the bot should trade, and keep the rest elsewhere.

For local development, `TRADING_KEY_PROVIDER=local` with `TRADING_LOCAL_MASTER_KEY`
(`openssl rand -hex 32`) replaces KMS; it is refused when `NODE_ENV=production`.

### Loss limit and Telegram alerts

Both the bot and each paper strategy have a daily loss limit (`dailyLossLimitSol`, 0 = off). When the positions closed in the last 24 hours, counted from the last start, have lost that much SOL between them (fees included), the bot pauses itself, or the strategy stops itself. It records the reason, and its open positions keep their exit plans. Starting it again starts the count again. With `notifyTelegram` on (the default), each buy, sale and automatic pause goes to the owner's private Telegram chats, never a linked group; the server bot's go to every admin's. This needs `TELEGRAM_BOT_TOKEN` on the process that trades: the scanner for paper trading, and the trader for the bot.

### Paper trading

Admin -> Trading bot -> Paper trading runs the bot's settings on simulated SOL, and it works while the real bot is off. A strategy reads the same live signals the bot would: its filters' matches and its models' alerts, through the AI gate. It applies the same limits (fresh signals only, one entry per token, open positions, 24h spend, reserve) and refuses the same risky mints. It fills each entry and sale at a live Jupiter quote, less its fill penalty (1% by default), charges the network fee plus the Jito tip, and sells on its exit plan. Nothing holds a key or sends a transaction. The `paper-trading` job runs every 10 seconds on the scanner (`packages/core/src/trading/paper.ts`). Each admin keeps up to 10 strategies and runs up to 3 at once. Each strategy shows its equity, result, win rate, the share of entries that reached 2x, its trades, and the signals it passed on and why.

## Admin Panel

A wallet listed in `ADMIN_WALLET_ADDRESSES` (comma-separated base58 addresses; empty by default) sees an extra **Admin** tab in the dashboard, backed by `GET`/`POST /admin/*` on the API (every route 403s anyone else - see `apps/api/src/routes/admin.ts`). Admin status is config, not a DB column, so promoting/demoting an admin is a one-line env change rather than a manual DB write. It covers:

- **Overview** - user/filter/token/match counts at a glance.
- **Monitoring** - every worker job's heartbeat (scan/live-price/cleanup/outcome-tracking), not just the single-job dot in the navbar's `HealthBadge`.
- **Live Feed** - every tracked token's latest snapshot, unfiltered: upstream of both the rug screen and per-user filter matching, so a token that failed the rug screen (with its reasons) or never matched anyone's filter is visible here even though it never produces a `Match` row anywhere else in the product.
- **Users** - wallet, join date, filter/match counts.
- **Config** - the non-secret half of the shared env schema (mcap band, scan cadence, RugCheck cache TTL, holder-growth window, retention windows, `PUBLIC_APP_DOMAIN`, ...), so you can see what's actually running without opening the Render dashboard. `apps/api/src/routes/admin.config.test.ts` asserts the endpoint still returns every one of them and no secret - the tab fails silently otherwise, by simply rendering one fewer row.

## Backups and restore

Render backs every paid database up continuously, with point-in-time recovery of the last 3 days (Hobby workspace) or 7 (Pro), and on-demand exports kept 7 days: the database → **Recovery** page. That covers losing the whole database and a deletion noticed within the window. The project keeps three copies of its own on top (database audit 2026-10-16):

- **Nightly full dumps** - the whole database, every night at 02:30 UTC, to the Cloudflare R2 bucket (below). This is the copy that survives losing the database, its backups, or the Render account.

- **Model backups** - the running curator models, weekly, in `ModelBackup`; the Admin tab's Backups panel lists, downloads, imports and restores them.
- **Table backups** - the tables nothing can rebuild (users, filters, Telegram chats, subscriptions, whitelist, burn events and the burn-credit ledger, trading wallets/bots/positions/orders/withdrawals, curator lanes, the curated record), weekly, in `DataBackup` (`DATA_BACKUP_KEEP` kept, 8), each a few MB gzipped. Both are copied to the `MODEL_BACKUP_S3_*` bucket when it is set on the trainer, which is the copy that survives losing the database; without it they live in the same Postgres. `GET /admin/table-backups` lists them and `GET /admin/table-backups/:id/download` serves the file.

**Restore** a table backup when rows are gone and point-in-time recovery no longer reaches back far enough. It is additive: rows whose key already exists are left as they are, a row whose parent is gone for good (a curated alert of a token since swept) is skipped and counted, and the whole run lands in one transaction. Take a Render export first, download the file, then from a checkout with `DATABASE_URL` pointing at the database:

```
npm run backup:restore-tables -w @trenchscanner/worker -- trenchscanner-tables-<stamp>.json.gz --tables UserFilter,CuratedAlert --dry-run
npm run backup:restore-tables -w @trenchscanner/worker -- trenchscanner-tables-<stamp>.json.gz --tables UserFilter,CuratedAlert
```

`--tables` is required (run without it to see the table names; `--tables all` restores every one). Name only the tables that were actually lost: additive means every row deleted since the backup comes back, including deletions that were decisions, such as a revoked subscription, a removed whitelist entry or an account deleted for good, and a restored `User` row's old sessions work again. The dry run runs the restore and rolls it back, so its counts are what would come back, and both runs warn when `User`, `Whitelist`, `Subscription` or `LinkedDevice` rows come back. The real run prints, per table, what it put back, what was already there and what it skipped.

Backup files hold every user's wallet, Telegram chat ids and the trading wallets' KMS-sealed keys: treat a downloaded file as sensitive and delete it after use. A backup restores into the schema it was taken from or a later one whose new columns are nullable or defaulted.

### Nightly full dumps (Cloudflare R2)

The `trenchscanner-db-backup` cron (render.yaml, `scripts/db-backup`) runs `pg_dump` of the whole database at 02:30 UTC, and whenever an admin presses **Dump now**, and streams it, compressed, to `<bucket>/trenchscanner/db-dumps/trenchscanner-<UTC stamp>.dump`. The dump's sha256 is taken from the bytes on their way up; the dump is then read back from the bucket and checked against it, and only then is its `.sha256` written beside it. A dump with no `.sha256` is incomplete and is never listed, restored or kept. The newest `DB_DUMP_KEEP` (14) are kept. Each run writes the `db-dump` row of `SystemHeartbeat`, so a failed or missed night reaches the admins' Telegram through pipeline-watch like any trainer job, and `/health/worker` shows it. The dump only reads: one connection and one snapshot for the minutes it takes.

The cron starts every 10 minutes; `backup.sh` ends at once unless tonight's dump (the first start at or after 02:30 UTC with no dump attempted since) or a requested one is due. A request is a `JobRunRequest` row for the job `db-dump`, left by **Dump now** in Admin → Backups or by the db-dump row of Admin → Worker's "Run now". From the cron's Shell, `DB_DUMP_NOW=1 /app/backup.sh` takes one regardless.

**Downloading one (Admin → Backups → Full database backups).** The panel lists every complete dump with its size. **Download** asks your wallet to sign, then the API answers with a link to the bucket that works for 15 minutes, so the file (several GB) goes from R2 straight to your disk without passing through the API. A small `trenchscanner-<stamp>.sha256` file is saved with it; keep the two side by side, and `restore.sh` checks the dump against it before restoring. The download is recorded in the admin action log. The panel needs the `DB_DUMP_S3_*` keys on `trenchscanner-api` (setup step 7 below).

**Setting it up (once):**

Two buckets and two tokens, so a leaked trainer key can neither delete nor replace the nightly dumps (security audit 2026-10-16):

1. Cloudflare dashboard → **R2** → **Create bucket** twice (any location, public access off): `trenchscanner-backups` for the model and table backups, and `trenchscanner-db-dumps` for the nightly dumps.
2. R2 → **Manage API tokens** → **Create API token** twice, each _Object Read & Write_ and limited to ONE bucket: one for `trenchscanner-backups`, one for `trenchscanner-db-dumps`. Keep each Access Key ID and Secret Access Key (shown once) and the S3 endpoint `https://<account id>.r2.cloudflarestorage.com`.
3. On Render, set `MODEL_BACKUP_S3_ENDPOINT`, `MODEL_BACKUP_S3_BUCKET`, `MODEL_BACKUP_S3_ACCESS_KEY_ID` and `MODEL_BACKUP_S3_SECRET_ACCESS_KEY` on `trenchscanner-trainer` with the backups bucket and its token, and on `trenchscanner-db-backup` with the dumps bucket and its token. Until they are set the cron logs "no bucket configured" and exits cleanly.
4. `trenchscanner-db-dumps` → **Settings** → **Bucket lock rules** → add a rule for prefix `trenchscanner/db-dumps/`, retention **14 days** (matching `DB_DUMP_KEEP`). Nothing can delete a dump inside that window, the cron's own pruning included: it leaves a locked dump for a later night.
5. Object lifecycle rules (bucket → **Settings** → **Object lifecycle rules**), so deleted accounts don't live on off-site: on `trenchscanner-backups`, delete objects under `trenchscanner/table-backups/` after **90 days**; on `trenchscanner-db-dumps`, delete objects under `trenchscanner/db-dumps-pre-restore/` after **30 days**.
6. Admin → Backups → **Dump now**, then read the next `trenchscanner-db-backup` run's log (within 10 minutes): it ends with `done: ... kept, ... pruned`. (A **Trigger Run** on Render takes no dump unless one is due.)
7. For Admin's dump list and downloads: R2 → **Manage API tokens** → **Create API token**, _Object Read only_, limited to `trenchscanner-db-dumps`. On `trenchscanner-api` set `DB_DUMP_S3_ENDPOINT`, `DB_DUMP_S3_BUCKET` (`trenchscanner-db-dumps`), `DB_DUMP_S3_ACCESS_KEY_ID` and `DB_DUMP_S3_SECRET_ACCESS_KEY` from it. Never give the API the cron's read-and-write token: a read-only one can't delete or replace a dump even if the API leaks it.

**Restoring.** `restore.sh` lives in the same image. Open `trenchscanner-db-backup` on Render → **Shell** (a fresh instance with this image and the service's settings, including the live `DATABASE_URL`), or run the image anywhere with Docker and the same variables. Every command reads the bucket; only `restore` writes, and only to the database given by `--target`.

```
/app/restore.sh list                    # complete dumps, newest last
/app/restore.sh verify latest           # sha256 and contents check, writes nothing
/app/restore.sh download latest /tmp/x.dump
/app/restore.sh restore latest --target "<database URL>"
```

The safe way to restore is into a **new, empty database**: create one on Render (same plan and Postgres version), restore into its external URL, check it, then point `DATABASE_URL` on the api, worker, trainer and this cron at it. Nothing live changes until that switch. `--table NAME` (repeatable) restores only some tables into an empty database, for inspecting or copying rows back by hand.

At today's size a restore goes to a new database: `--replace` needs about twice the database plus 2 GB of free disk, and it stopped fitting the 30 GB disk once the database passed about 13.6 GB (it was 15.9 GB on 2026-10-27, so `--replace` refuses; the 40 GB disk since 2026-11-02 fits it only under about 19 GB). Give the new database at least 20 GB of disk. A restore has been proven locally (full audit 2026-10-27, DB-7: 741 MB in 28 s on Postgres 18) but never timed on Render; on Render it streams from R2 through one transaction, _estimated_ at 30-90 minutes for 16 GB.

When a new database is not an option and the disk has the room, `--replace` rebuilds a database that holds data. It refuses while other sessions are connected (suspend the api, worker and trainer first), refuses when the disk could not hold the old and new data together (`--disk-gb`, default 30), asks you to type the database's name when the target is the live one (`--confirm <name>` to pass it non-interactively), and first dumps the database as it stands to `db-dumps-pre-restore/` so the restore itself can be undone with that dump. The whole restore, the drop of the old schema included, is one transaction committed only once the dump has been read to its end: a failure at any point leaves the target exactly as it was. After a replace, resume the services. If the dump predates the code's latest migration (restore.sh prints the restored one), redeploy the api first: its pre-deploy step applies the missing migrations.

**Restoring a downloaded file.** A dump downloaded from Admin restores the same way, with `--from-file`, and needs no bucket keys. It must run with Postgres 18 tools, so use the backup image (any machine with Docker, from a checkout):

```
docker build -t trenchscanner-db-tools scripts/db-backup
cd ~/Downloads   # the folder holding trenchscanner-<stamp>.dump and its .sha256
docker run --rm -it -v "$PWD:/work" -w /work trenchscanner-db-tools \
  /app/restore.sh verify-file trenchscanner-<stamp>.dump
docker run --rm -it -v "$PWD:/work" -w /work trenchscanner-db-tools \
  /app/restore.sh restore --from-file trenchscanner-<stamp>.dump --target "<new database's external URL>"
```

The file is checked against the `.sha256` beside it (or `--sha256 <hex>`, shown in Admin after the download) before anything is written; without either it refuses unless `--unverified`. Everything else is the same as a bucket restore: one transaction, everyone signed out, `--table` for single tables into an empty database, and `--replace` for a database that holds data. With no bucket keys, `--replace` writes its undo copy to a local file (`--safety-file`, default `./pre-restore-<database>-<stamp>.dump`, with its `.sha256`), restorable the same way. You can also upload the file to the Render Shell of `trenchscanner-db-backup` and run `/app/restore.sh` there.

A restore drill is worth doing now and then: create a scratch Render Postgres (same plan and Postgres version, at least 20 GB), `restore latest --target "<its external URL>"` from the cron's Shell, note the time it prints ("restored in ...s") and compare a few row counts (`Token`, `CuratedAlert`, `User`) with the live database, then delete the scratch database. That proves the dumps restore and gives the real restore time, which nothing else measures.

## Local development

**Prerequisites:** Node.js 22+, a local Postgres instance (CI and production run PostgreSQL 18).

```bash
npm install
cp .env.example .env        # then fill in DATABASE_URL / JWT_SECRET (openssl rand -hex 32)
npm run prisma:migrate       # applies the schema to your local Postgres
npm run build -w @trenchscanner/core

npm run dev:api               # http://localhost:4000
npm run dev:worker             # runs the scan loop against live Pump.fun/DexScreener/RugCheck
```

The dashboard lives in `apps/web` (React + Vite, deployed as the `trenchscanner-web` static site): a **Live** tab with the curated alerts and your filter's catches, a **Model & AI** tab showing how the curator and the AI reviewer score against the 2x/4x targets, and a **Filters** tab. Run it with `npm run dev:web` (it talks to `VITE_API_URL`, default `http://localhost:4000`). The CultScreener/HolDEX site's `/trenches/` tab ([repo](https://github.com/sollama58/CultScreener)) is a second client of the same API. `CORS_ORIGINS` and `PUBLIC_APP_DOMAIN` here must list whatever host:port each dashboard serves on (`localhost:5173` by default).

Both apps read from the **single root `.env`** - there's deliberately no per-package `.env` file (see the comment in `apps/*/src/bootstrap-env.ts` for why: Prisma auto-loads a `.env` colocated with `schema.prisma`, and that can silently shadow an app's real config if more than one `.env` exists in the tree).

The worker runs against the real, live Pump.fun/DexScreener/RugCheck APIs even in local dev - there's no sandbox/mock mode. It's safe to run: everything it does is read-only against those APIs (writes only go to your own Postgres).

### Useful scripts

| Command                   | What it does                                                                             |
| ------------------------- | ---------------------------------------------------------------------------------------- |
| `npm run build`           | Builds every workspace                                                                   |
| `npm test`                | Runs every workspace's vitest suite (`-w <workspace>` for one)                           |
| `npm run typecheck`       | Typechecks every workspace                                                               |
| `npm run prisma:generate` | Regenerates the Prisma client after a schema change                                      |
| `npm run prisma:migrate`  | Creates + applies a new migration (interactive, local dev)                               |
| `npm run prisma:deploy`   | Applies pending migrations non-interactively, with retries (Render's `preDeployCommand`) |

## Deploying to Render

This repo includes a [Render Blueprint](https://render.com/docs/blueprint-spec) (`render.yaml`) that provisions everything in one shot: the API, the scanner worker, the trainer worker (the same build with `WORKER_ROLE=trainer`, which runs model training, the AI judge's learning loop and the nightly sweeps off the alert path), the nightly `trenchscanner-db-backup` cron, the `trenchscanner-web` dashboard and the `trenchscanner-asyl` site (both static, built from `apps/web`), and a managed Postgres. The CultScreener/HolDEX `/trenches/` tab is a second client of the same API, not the dashboard.

1. Push this repo to your own GitHub (or connect this one) and go to the Render dashboard → **New** → **Blueprint**, and select the repo.
2. Render reads `render.yaml` and shows you the services and the database it's about to create. Deploy.
3. Once the first deploy finishes, set the secrets that can't be auto-generated (Render will prompt for these since they're marked `sync: false` in the blueprint):
   - **`HELIUS_API_KEY`** on both `trenchscanner-api` and `trenchscanner-worker` - get one free at [dev.helius.xyz](https://dev.helius.xyz).
4. `CORS_ORIGINS` and `PUBLIC_APP_DOMAIN` (on the API) list every host a dashboard is served from: this repo's `apps/web` on `trenchscanner.app` (apex and www) and its old `trenchscanner-web.onrender.com` host. The [CultScreener/HolDEX](https://github.com/sollama58/CultScreener) site on `holdex.live` only links here since 2026-10-06 and is no longer listed. `render.yaml` has the exact values. If a dashboard's domain ever changes, update both to match - `PUBLIC_APP_DOMAIN` especially, since a mismatch there breaks sign-in entirely (wallets refuse to sign a message claiming a domain that doesn't match the page they're actually on).

### Custom domain and the session cookie

Sign-in stores an `httpOnly` session cookie. The API decides its `SameSite` per request, by
comparing the host it was reached on against `PUBLIC_APP_DOMAIN`:

| API reached on                   | vs `PUBLIC_APP_DOMAIN` | Cookie                  |
| -------------------------------- | ---------------------- | ----------------------- |
| `trenchscanner-api.onrender.com` | cross-site             | `SameSite=None; Secure` |
| `api.trenchscanner.app`          | same-site              | `SameSite=Lax; Secure`  |
| `localhost:4000` (dev)           | same-site              | `SameSite=Lax`          |

`SameSite=None` is a **third-party cookie**, which Safari, Brave and Edge's tracking prevention
block, so on `onrender.com` the dashboard falls back to a bearer token (`apps/web/src/session.ts`).
A page served from `trenchscanner.app` calls `https://api.trenchscanner.app` instead of
`VITE_API_URL` (`SAME_SITE_APIS` in `apps/web/src/api.ts`), so there the cookie is first-party.
Setup, all on Render and at the DNS provider:

1. Render → `trenchscanner-web` → **Settings → Custom Domains → Add** `trenchscanner.app` (Render
   adds `www` too).
2. Render → `trenchscanner-api` → **Settings → Custom Domains → Add** `api.trenchscanner.app`.
3. At the DNS provider, add the records Render shows for each, and wait for the certificates.
4. Set `CORS_ORIGINS` and `PUBLIC_APP_DOMAIN` on `trenchscanner-api` to the values in `render.yaml`.

The old onrender.com hosts keep working throughout.

Database migrations run automatically before every api, worker and trainer deploy via `preDeployCommand` - no manual step needed after the first setup. `npm run prisma:deploy` (`scripts/migrate-deploy.sh`) waits out a run another service already started and retries a migration that hit its `lock_timeout`. A new migration that locks a large table (Token, TokenSnapshot, Match, CandidateOutcome, CuratedAlert, User, ...) with an ALTER TABLE, a plain CREATE or DROP INDEX, an UPDATE backfill or a foreign key into it starts with `SET LOCAL lock_timeout = '5s';` so it gives up rather than stall the live services behind a long read; CI checks this (`scripts/check-migration-locks.sh`), and that no two migrations share a timestamp (`scripts/check-migration-timestamps.sh`).

### When the database disk is nearly full

pipeline-watch tells the admins' private Telegram chats, and fails `GET /health/worker?strict=1`, once the database passes `DB_DISK_ALERT_MB` (37 GB by default, for the 40 GB disk; keep it about 3 GB under the Postgres disk the Render dashboard shows, and raise both together). A full disk stops every write at once - scans, alerts, outcomes, the burn-credit and trading ledgers - and leaves no room to reclaim space in place, so act while the warning is new:

1. Raise the Postgres disk on Render (the database → Settings). This is the fix; the rest buys time. A database that outgrows its disk is not slowed but suspended: Render stops it until you click **Resume Database** and add storage, and while it is down the warning above, `GET /health/worker?strict=1` and the admin banner are all dark with it. Point an outside monitor at `GET /health?db=1` (one `SELECT 1`; 503 when the database does not answer) and leave Render's own health check on the plain `/health`.
2. Space that comes back at once: `TRUNCATE "WalletHoldingsCache", "WalletActivityCache", "RugCheckCache", "MayhemModeCache";` (about 350 MB on 2026-10-16). They cache upstream reads the scanner refills as it goes, at the cost of the Helius and RugCheck calls to do so.
3. Lower `SNAPSHOT_RETENTION_DAYS` on the trainer and let the 04:00 cleanup run: it is batched and resumable, and `GET /health/worker` shows what each stage deleted and how long it took.
4. Only once there is free space again, rebuild the bloated indexes with `REINDEX INDEX CONCURRENTLY` as `scripts/reindex-bloat.sql` describes. Never `VACUUM FULL` on a nearly full disk: it needs free space equal to the table it rewrites. The one table worth a `VACUUM FULL` once the disk is comfortable is `TokenNarrative` (`scripts/vacuum-full-narrative.sql`: pre-checks, what it locks, and when to run it).

### Cost

The 2026-08 plan's ~$21–31/mo is long gone. As `render.yaml` stands, the api, scanner and trainer each run on `standard`, the backup cron on `starter`, and Postgres on `basic-4gb` with a 40 GB disk; the two static sites are free. The full audit of 2026-10-27 put the whole monthly bill, TokenSage and the data providers included, at roughly $570-870: Render services ~110, databases ~95, build minutes ~55-80, Helius ~230-500, CoinGecko ~35, Anthropic 0 while the AI judge is off (up to ~450 at its $15/day cap). Background workers require a paid Render plan - there's no free tier for them.

## Trenches subscription (burn gate)

Access to the dashboard is paid for by burning **100,000 $ASDFASDFA**
(`9zB5wRarXMj86MymwLumSKA1Dx35zPqqKfcZtK1Spump`, 6 decimals) for 30 days. Burning a multiple buys
the multiple, up to 12 months. Renewing early stacks onto the remaining time rather than replacing
it.

Three independent paths grant access, so no single failure can take a paying user's month away:

1. **The claim endpoint** (`POST /subscription/claim`) - the fast path, used by the dashboard
   immediately after a burn.
2. **The reconciler** (`burn-scan`, every `BURN_SCAN_INTERVAL_MINUTES`) - walks the mint's burns
   on-chain and credits any it finds that nobody claimed. This is what makes the guarantee hold
   when the browser never reports back: a closed tab, a flat battery, or someone who burned from a
   wallet UI and has not opened the dashboard at all. A burn from a wallet with no account yet is
   held and settled the moment that wallet first signs in.
3. **A manual admin grant**, for anything the first two cannot reach.

Crediting is idempotent - the burn's transaction signature is unique in the ledger - so all three
can run at once, and any of them can be retried, without granting the same burn twice.

### Burn Credits (the Utilities tab)

The Utilities tab's lookups (any coin by contract address, any wallet) are paid per use with
**Burn Credits**, earned by burning $ASDFASDFA: 100 per credit, and 1 credit per lookup, all three
editable in Admin > Burn Credits. Like every other tab, Utilities needs a subscription; credits
pay for each lookup on top of it.

A credits burn carries an SPL Memo, `trenchscanner:burn-credits`, in the same transaction. That
memo is what keeps the two kinds of burn apart on-chain: a burn with it buys credits and never
subscription time, a burn without it buys months and never credits. Credits are read back from the
chain (the burned account's owner, the amount burned), never taken from the client, and land in an
append-only ledger (`BurnCreditEntry`) whose unique burn signature credits each burn once, through
`POST /utilities/claim` or the same burn reconciler. A lookup takes its credit only after it
succeeds, and re-opening it within an hour is free. A wallet lookup opens the wallet modal, and
its credit is taken once the wallet's profile loads. The Utilities tab redeems up to 100 credits per
burn.

### Choosing an RPC (`SOLANA_RPC_URL`)

Leave it empty to use Helius: with `SOLANA_RPC_URL` unset (or set to one of the public endpoints
below), the burn reconciler and claim endpoint read the chain through the Helius RPC built from
`HELIUS_API_KEY`. Set it only to point at a different paid RPC. Without a Helius key the default
is the public mainnet RPC, and measured against the real endpoints:

| Endpoint                                | Batching          | Pagination                        | Rate limit                          |
| --------------------------------------- | ----------------- | --------------------------------- | ----------------------------------- |
| `api.mainnet-beta.solana.com` (default) | yes               | yes                               | 429s within seconds of a cold start |
| `solana-rpc.publicnode.com`             | **no** (HTTP 400) | **caps at ~86, ignores `before`** | generous                            |

The client copes with both - it falls back to unbatched fetching when a batch is refused, and it
never advances its cursor over a transaction it failed to read, so nothing is silently skipped -
but a throttled reconciler is a paying user waiting for access. Each burn-scan run on
`/health/worker` shows the endpoint's host (`rpcProvider`), its calls per method (`rpcCalls`),
which on Helius is what the pass cost in credits, and the last error the RPC returned (`rpcError`).

### Admin

The Subscriptions tab shows active subscribers, the full burn ledger, burns from wallets that have
never signed in, the whitelist (free access, with an optional expiry), and manual grant/revoke.
Revoking deletes the subscription but never edits the burn ledger: that is the record of what
happened, and tidying it would be falsifying it.

## Known limitations (v1)

- **Pump.fun's API is unofficial** (no public contract) - used only for discovery, wrapped so a failure there just means fewer new tokens found this cycle, never a crash.
- **The rug screen is a screen, not a guarantee.** The mandatory part catches unrenounced authorities and unlocked LP; holder concentration, dev wallet %, RugCheck's risk score, and a creator's rugging history are opt-in filters a user has to consciously turn on. Nothing here is a substitute for your own judgment.
- **Social signal comes only from TokenSage** (the sister service that reads each coin's narrative, X account and referents; `packages/core/src/datasources/tokensage.ts`). Its reads feed the models as inputs; there is no mention-volume or follower-growth feed beyond it.
- **`@solana/wallet-adapter-react`'s own dependency tree** carries some deep transitive vulnerabilities (mostly React Native/Metro mobile-bundler tooling that never executes in a browser). Not fixable without abandoning the standard wallet adapter library.

## License

Source-available under MIT with the Commons Clause and a paid-product condition: you may use, study and modify the code, but you may not sell it, or build it into any paid product or service, without our express written permission. See [LICENSE](LICENSE).
