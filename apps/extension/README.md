# Trench Overlay

A Chrome side panel of your TrenchScanner alerts, to keep open beside Axiom, Terminal or GMGN.
Each alerted token shows its model calls, filter matches, the AI's verdict and the stat flags you
pick, with links that open it on those sites. The design is in the project's plan
(notes/chrome-overlay-2026-10-23).

**Since 0.4.0 it runs on Axiom, Terminal and GMGN** to ring your alerts in their boards (Rings,
below; user decision 2026-10-25, reversing the 2026-10-23 one for the owner's own use). **Since
0.10.0 there is one version** (user ask 2026-12-08): the store package carries everything the
unpacked build does, where 0.7.3 to 0.9.12 left the in-page parts, Trade Buddy and Look up out of
it. Otherwise there is no host access beyond `api.trenchscanner.app`, and no `tabs`, `scripting`,
`cookies` or `webRequest`.

- `src/sw.ts` is the service worker: the only part that holds the key or talks to the network,
  and only to `api.trenchscanner.app/ext/v1`. It answers the extension's own pages, and
  TrenchScanner's site (`externally_connectable`) for the one-click key hand-over.
- `src/panel/` is the side panel: the alerts list (`card.ts`), Trade Buddy (`buddy.ts`) and the
  settings, which are saved to the account. The toolbar icon or Alt+Shift+T opens it.
- **Bubble maps** (0.6.0, user ask 2026-10-25): the site's own map, so it looks and acts the same
  (clusters, KOLs, transfers, CEX links, risky rings, wallet names, zoom, the Holders switch and
  its moments). The site's code is bundled in (`apps/web/src/components/TokenMapView.tsx` through
  `apps/web/src/embed/tokenMapEmbed.tsx`, with React; `src/map/siteMap.ts`), in a shadow root of
  its own in the panel. Every API call it makes goes to the worker, which sends it to
  `POST /ext/v1/site`: the API replays it as the key's owner only if it is one of the map's own
  reads for a coin (`apps/api/src/extensionSite.ts`), so the key reaches nothing else on the site.
  It follows the coin live as the token view does (the holder wait, the top 50, the live trades),
  and keeps the coin watched and scanned while open. A wallet it opens opens on TrenchScanner.
  `/ext/v1/bubble/:mint` (`apps/api/src/extensionBubble.ts`) still serves the tooltip's map lines.
- **Trade Buddy** (`buddy.ts`, 0.3.0): the coins the account's own wallet bought, from any venue,
  followed as the site's TRADES panel follows them (`/ext/v1/buddy`, `apps/api/src/extensionBuddy.ts`),
  each with its token card, bubble map (held coins open by default) and PnL. Pro Mode accounts get a
  trade box per coin, collapsed by default. It holds no wallet and sends nothing: each button opens
  `trenchscanner.app/?trade=<mint>&buy=<SOL>` (or `&sell=<percent>`), which opens the coin with its
  Trade panel filled in (`apps/web/src/tradeLink.ts`), and the wallet signs there.

- **HUD cards** (0.13.0, user pick 2026-12-16, "D" of four mockups, with the token's image and a
  mini bubble map): each alert is a card with the token's image as its portrait (captioned with the
  model or filter that alerted it), the move since the alert as a multiple with a bar to the 2x
  goal and the peak marked, and a mini bubble map (`miniMap.ts`) of the coin's top holders with its
  linked, bundled, top-10 and dev-tied shares. The mini maps come from `POST /ext/v1/minimaps`
  (`apps/api/src/extensionBubble.ts` miniBubbleMap): feed coins only, no wallets, and unlike
  `/bubble/:mint` it marks no map open and no coin viewed, so thumbnails start no scans. The
  worker keeps each a minute. A click on the card still opens the full map.

## Version rule

**Every change to `apps/extension` bumps its version** (user rule 2026-10-24): `version` in
`static/manifest.json` and in `package.json`, the same in both. CI fails a pull request that changes
the extension without a higher version (`scripts/check-extension-version.sh`), and the build fails
when the two differ. Patch for fixes, minor for features. The Chrome Web Store also refuses an upload
whose version isn't higher than the last.

## Try it

```sh
npm run build -w @trenchscanner/extension
```

Open `chrome://extensions`, turn on Developer mode, choose **Load unpacked** and pick
`apps/extension/dist`. The dev build carries `dev-key.pub`, so the unpacked extension's ID is always
`jhdfdijmhnomcdijohdfibelodhfiigl`. TrenchScanner's Settings knows that ID
(`apps/web/src/extensionBridge.ts`), so in the panel, **Connect with TrenchScanner** then
**Connect this browser** connects it in one click. The link carries the extension's own ID, so a
build whose ID isn't listed there (the store zip loaded unpacked) connects too. There is no key to paste.
Keys need paid access. AI verdicts appear for admin wallets only, as on the site.

## Release to the Chrome Web Store

```sh
npm run package -w @trenchscanner/extension   # release/trench-overlay-<version>.zip
```

The package is the same extension as `npm run build` (one version since 0.10.0, user ask
2026-12-08; the `__STORE__` build without the in-page parts is gone). It only leaves out
`dev-key.pub`, because the store assigns its own ID. After the first
upload, add that ID to `STORE_IDS` in `apps/web/src/extensionBridge.ts` (or `VITE_EXTENSION_IDS` on
the web service). Until then, store installs connect through the ID their link carries. The listing's text, permission
justifications and privacy answers are in `STORE.md`, and the privacy policy is
`https://trenchscanner.app/extension-privacy.html` (`apps/web/public/extension-privacy.html`).

Permissions are `storage`, `sidePanel`, `alarms` and `notifications`, plus the API host. Only
`notifications` shows an install warning ("Display notifications").

## Rings (0.4.0 and later, not in the store)

The in-page rings dropped on 2026-10-23 are back, for the owner's own browser (user asks
2026-10-24 and 2026-10-25): a content script (`src/content/`) on Axiom, Terminal and GMGN rings
the rows of tokens in the reader's alert feed, with the model or filter badge and a red dot past a
flag's limit. It holds no key and sends no address anywhere: the service worker answers from the
panel's own feed (`handleContent` in `sw.ts`), so tokens outside your alerts are never asked about.
Its trade-off is the one that dropped it: code running in those sites' pages. It reads each row's
address (Axiom's Pulse marks and Discover's pump.fun links, Terminal's Trenches marks and Trending
copy buttons, GMGN's token links; `src/content/adapters/sites.ts`) and nothing else.

The ring tooltip is the reader's to set (Settings → Ring tooltip, user ask 2026-10-25): each line
on or off and in any order, kept in this browser only (`src/shared/tooltip.ts`). The default is
the original tooltip plus KOL bundled %. Map lines (KOL bundled and the other bubble map totals)
are read on hover with the panel's `/bubble/:mint` call, and only for a coin already in the
reader's alerts, so this still sends no address the panel wouldn't.

The ring's pill is set the same way (Settings → Ring pill): which parts it shows and their order,
and the red dot. Settings → Second pill adds a dashed pill beside it with more of the coin's
numbers, off by default, placed in the next free patch of the row and left out when none fits.

## On-page tools (0.5.0, not in the store)

Colors are the reader's (Settings → Colours, user ask 2026-10-25): the ring, pill, risk, tooltip
and panel colors, each a plain `#rrggbb`, kept in this browser only and applied as CSS variables
in each shadow root. The second pill no longer flickers: where a pill was placed is kept apart
from what it says, so a redraw does not move it, and it stays put while it still fits.

Alert toasts (Settings → On-page alerts) put a small card on the page when a new alert lands in the
reader's feed. They are off by default. Everything about them is the reader's: which models and
filters, the lowest odds, AI buys only, the corner, how long a card stays (0 keeps it), how many
show at once, a chime, what a click does (open the coin on the site, on TrenchScanner, or
nothing), which sites show them, its look and what else the card says. Each look (Ticket, the
default, HUD, Pill and Banner) shows the coin's logo, ticker and name, the model or filter that
called it and the market cap at the alert; Classic is the old one-line card. They read the panel's own feed through
the worker (`{type: "alerts"}`), every 10s while the tab is visible, and the first read only marks
what is already there.

Bubble map tab (Settings → Bubble map tab, on by default; the coin window since 0.10.0): on a coin's own page (Axiom
`/meme/…`, Terminal `/trade/solana/…`, GMGN `/sol/token/…`) a "Bubble map" tab is added beside
the site's Top Traders tab and opens the site's map in a box on the page (`src/content/mapTab.ts`).
The map runs in a frame of the extension's own page (`map.html`, `src/map/page.ts`, a web
accessible resource with a per-session URL), so none of its code or reads runs in the site's page,
and the worker answers that frame's reads only while the tab is on. Unlike the rings, this sends
the viewed coin's address to TrenchScanner, alerted or not; turn it off to stop that.

0.5.2: links back to TrenchScanner open the coin's token view (`?token=<mint>`, read by the site's
`tradeLink.ts`) rather than TokenSage, and an on-page alert shows once per coin, whichever models
or filters call it later.

0.7.0 (user asks 2026-10-25):

- **Safety screen on the boards** (Settings → Safety screen on the boards, off by default): a coin
  whose newest TrenchScanner scan fails the safety screen is hidden, or marked with an X and the
  screen's reasons on hover, and shows again once a scan passes it. The reader picks the columns it
  applies to: New, About to graduate, Graduated, and Trending and other lists
  (`src/content/columns.ts`: Terminal's row marks, else the column headings). Coins TrenchScanner
  never scanned stay as they are. Unlike the rings, this sends the board's addresses to
  TrenchScanner (`POST /ext/v1/safety`, database only, the verdict the same for every reader), and
  only while it is on. It is not used on a coin's own page.
- **Holder markers** (Settings → On a coin's page, on by default): on a coin's page, each wallet the
  page names that is among the coin's top holders on the bubble map gets a chip (its cluster,
  same-minute funding, sniper, fresh, block zero or empty wallet, CEX funding, dev ties); a chip
  opens the Bubble map tab (`src/content/holderMarks.ts`). Wallets are found by links naming them in
  full or by text that is the address or a short form only one holder fits, so it marks them in the
  holders list and anywhere else on the page. It reads the viewed coin's map, as the tab does.
- **Each model and filter** (Settings → Each model and filter): its own ring colour and an extra
  effect (pulse, strong glow, shimmer, sparkle, flash), for the models and filters in the feed.
- The map's time: one "Updated …" stamp, in the holders bar, counting the live trades that move the
  shares, and "Now" reads "Latest".

0.7.1: the display choices (Settings' tooltip, pills, colours, on-page alerts, safety screen,
coin-page tools, each model's and filter's ring) are kept with the account too (`PUT
/ext/v1/look`, read back in `/me`), so a reinstall or another browser gets them back once it
connects (user ask 2026-10-25). The newer save wins, this browser's or the account's
(`syncLook` in `sw.ts`); the account's settings (rings, flags, sites, style) already were.

0.7.2 (user ask 2026-10-25):

- The failing-safety mark is minimal: a thin red edge and a small "✕ Unsafe" tag in the row's
  corner, with no dimming. Hovering the tag shows why it fails, and the ring's tooltip has a
  "Safety screen" line (on by default) saying Passed or Failed and why.
- A hidden coin leaves no gap: on virtual-scrolling lists (rows placed by `top` or `translateY`)
  its slot is made invisible and the rows below it move up by its height (`closeGaps` in
  `engine.ts`); elsewhere the row is taken out with `display: none`.

0.7.3: `npm run package` makes the store build with nothing on the sites' pages and none of their
settings (Release to the Chrome Web Store, above; user ask 2026-10-25).

0.8.0: the panel makes up for what the store build leaves out (user asks 2026-10-25), in both builds:

- **Safety on each card:** the safety screen's verdict on the coin's newest scan, Passed or Failed
  and why. Settings → Feed and notifications can hide the failing ones (off by default); they come back once a
  scan passes them.
- **Look up:** a tab that takes any coin's address, or a link with one, and shows its card, the
  site's bubble map and its top 20 holders tagged as the holder markers tag them
  (`src/panel/coin.ts`, `src/shared/holders.ts`). The card comes from the new `GET
/ext/v1/token/:mint` (database only, as the feed answers its tokens).
- **Notifications and the icon's count** (Settings → Feed and notifications): a Chrome notification for each new
  alert (off by default; a click opens the coin on TrenchScanner), and the count of alerts the
  panel hasn't shown on the toolbar icon (on by default). The worker reads the feed once a minute
  for them, only while one is on (`noteAlerts` in `sw.ts`); the first read only marks what is there.
- **Each model's and filter's colour** on its cards in the panel too; the store build's Settings
  keeps that section, without the ring effects.

0.8.1 (user asks 2026-10-26):

- **Empty wallets in top 10** is a flag (off by default, limit 3), so the pill, the tooltip and the
  panel can show it: how many of the top 10 holders hold nothing else worth $25. The scan
  re-measures it each cycle against the current top 10; the API answers the newest reading, or the
  last known one (`Token.lastEmptyTop10WalletPct`) when the newest scan's lookups didn't all land.
- The unsafe mark tints the failing coin's row red, and its "✕ Unsafe" tag is a size larger.

0.8.2 (user ask 2026-10-26): rings and safety marks follow a scroll. A lookup goes out within
30 ms of rows changing and every 120 ms while they keep changing, where it waited for the page to
settle for 300 ms before (so a long scroll got nothing until it stopped). It asks about every row
the page has rendered, those on screen first, so a virtual list's rows past the edge are answered
before they scroll in; the worker answers from its last feed read (up to two minutes old) at once
while a fresh read runs behind it. The safety screen's asks, which reach TrenchScanner, go out at
most every 600 ms and never twice for a coin already being asked about.

0.8.3 (user ask 2026-10-26): **Pill on every coin** (Settings → Pill on every coin, off by
default). Coins that aren't the reader's alerts get the ring pill's parts too, as a grey pill with
no ring and the same tooltip, wherever TrenchScanner has numbers no older than the reader's limit
(30 minutes by default, 1 to 1440). Their numbers come from `POST /ext/v1/stats` (the lookup's
shared half: no one's calls, matches or AI review), asked only while the option is on and at most
every 600 ms, so like the safety screen it sends the board's addresses to TrenchScanner.

0.8.4: a board pill no longer shows as a bare dot. The pill's default parts (model or filter
name, odds) and the change and age parts only exist for an alert, so a board coin came out empty
and drew the dot alone. A board coin's pill now holds whatever numbers the reader's two pills
have, in one pill, or market cap and holders when none of them does; with nothing to say, or no
room for its label, it gets no pill.

0.8.5 (user ask 2026-10-26): a pill no longer shrinks to its dot. Where the whole label fits in
no free space on the card, it drops parts from the end until it does (the first ones, the model's
name and odds by default, are kept); where even the first part fits nowhere, it goes in the card's
visible top-right corner over the content. A card wider than the column showing it no longer has
its pill placed in the part the column cuts off, which left only the dot in view.

0.9.0 (user ask 2026-10-27):

- **Trend arrows.** A flag's number in the tooltip and pill carries ↑ or ↓ when it moved since the
  coin's scan five minutes before (2 points for a share, 1 for a count), from the lookup's new
  `stats.earlier`.
- **Run alerts** (Settings → Run alerts, off by default). A Chrome notification when one of the
  reader's alerts reaches 2x, 5x or 10x (3x optional) its alert's market cap, peaks between reads
  included, each level once per coin; and, when set, once when it falls a share below it. What an
  alert already did when the option is turned on is only marked. Worded as a peak ("peaked 2x
  after its alert"), and one more than 15 minutes after the alert says it isn't a leaderboard win
  (audit EX-8): the leaderboard counts 2x within 15 minutes, before a -50% stop.
- **Tooltip actions** (a tooltip line, on by default): Copy CA, open on the other sites, Look up
  (the side panel opens on the coin), Snooze 1h.
- **Your limits on the boards** (Ring display → Your limits on the boards, off by default). A coin
  past any limit the reader fills in (bundled, linked, empty top 10 and the others) is dimmed or
  hidden on the boards, alerts included; never on a coin's own page. Like the board pills it reads
  the board's numbers from `POST /ext/v1/stats`.
- **Scorecard** above the alerts: how many in the last 6 hours, how many reached 2x at their peak,
  the best and the median peak.
- **Snooze**: a coin's ring, pill, panel card, toast and notifications sit out for an hour (from
  the tooltip or its card); Settings → Panel wakes them all. A snoozed coin's alert doesn't
  arrive as new when it wakes.
- **Live board pills.** The worker announces the snapshots it writes (`trenchscanner_snapshots`,
  batched every 2 s), and the extension holds one `POST /ext/v1/stats/wait` for the coins its
  boards showed lately; a coin's new numbers reach its tab within seconds instead of on the
  board's next 30-second ask, which stays as the fallback.
- **Dev history.** The tooltip, panel cards and (optionally) the pill show the creator's launches
  in 14 days, wins and stop-outs, coloured by its dev launch score, and its funder's family.
- **Trade Buddy.** It lists every coin still held (up to 40) and those sold out in the last day,
  where it showed the newest ten trades' coins before, so a coin held from before ten newer trades
  dropped off. A 24-hour summary sits on top (result, sold, still held, win rate, best trade). And
  Settings → Trade Buddy wallets follows up to three more wallets of the reader's, for trades made
  from Axiom's, Terminal's or a bot's wallet, which the account's wallet alone never saw.

0.9.1 (full audit 2026-10-27, lane 12):

- **Run alerts are worded as peaks** (EX-8, user decision 2026-10-27): "peaked 2x after its alert",
  and one more than 15 minutes after the alert adds that it isn't a leaderboard win.
- **The site's map cancels its held reads** (EX-10): a read the map gives up (a coin flipped past,
  the map closing) is cancelled in the service worker (`siteCancel`), so its `POST /ext/v1/site`
  request closes instead of waiting out the API's 30-second hold.
- **The rings' answer map is pruned** (EX-9, CE-6): past 5,000 coins, answers older than 150 s
  for coins no longer on a row go, as the board pills' and safety screen's caches do.
- **The store listing checks itself** (EX-2): `npm run package` refuses a manifest permission that
  `STORE.md` or the privacy policy doesn't justify (`storePolicy.mjs`, `store.test.mjs`), and the
  policy and data form now describe 0.9.x.
- **Service worker tests** (EX-11, `src/sw.test.ts`): the sender gates (another extension, a ring
  page, the store build, the map frame, the site's origin), `connect`, and the alert and run
  notifications.

0.9.2 (full audit 2026-10-27, with the API's #1130):

- **Trade Buddy follows linked wallets only** (Card 11, AP-1 = EX-1). The API follows the wallets
  linked on TrenchScanner's Settings → Trade Buddy wallets, each by signing with it, and the panel
  now asks for no list, so every linked wallet is followed. Settings → Trade Buddy wallets lists the
  linked ones and links to the site to add more; wallets added in the panel before 0.9.2 show as
  "Not linked" (with the API's `notLinked`), and Trade Buddy says so above its coins.
- **Look up** says when a coin has no card because it opens only with a lookup on the site (EX-5),
  and the board pill on every coin is worded for feed coins, which are all `/stats` answers now.
- **Key refused** names the 7-day life of an admin's key (AP-6).
- **The store build has no Trade Buddy and no Look up** (user ask 2026-10-28). Its panel shows
  Alerts and Settings only, Settings has no Trade Buddy wallets section, and the service worker
  answers `buddy`, `coin` and `pendingCoin` with nothing, so no wallet's trades are read and no
  typed address is sent. The dev build keeps both. The privacy policy and `STORE.md` describe the
  store build (data form: authentication information only).

0.9.3 (user ask 2026-10-28):

- **Rings and pills only on the boards' columns, the Trending lists and full search menus.** A coin
  row in a quick search dropdown, a tooltip, a hover card, a menu or any other popover is left bare
  (`src/content/scope.ts`): rows inside a floating layer (a tooltip, menu, listbox or dialog by role
  or by its UI library's wrapper, or a fixed or portalled box smaller than half the screen) are
  skipped, unless the layer holds its own search box and is panel-sized, as a full search menu is.
  On a coin's own page only board column rows (Axiom's Pulse, Terminal's Trenches marks) and a
  search menu's rows are ringed, not its trade lists or its dev's other coins.
- `STORE.md`'s `notifications` and `alarms` justifications name run alerts.

0.9.4 (user ask 2026-10-28: the extension was heavy on busy boards):

- **The board is scanned when rows change, not when numbers tick.** The content script's watcher
  ignores text-only changes (prices, ages, counts), and scans when an element comes or goes or an
  address-bearing attribute changes (`watchedAttributes`: links, pictures, the sites' address
  marks). A scan draws only new or recycled rows, or rows whose ring the site's renderer took away;
  answers arriving still redraw the rows they concern. A row's layer (`scope.ts`) is kept 5 s.
- **The halo's sweep runs on the compositor**: a rotating square under the ring's mask, where
  animating the gradient's angle restyled every ring on every frame.
- **Pills are placed together, once per frame**: every ring due reads its row, then all write,
  then all measure, instead of a layout per ring. A shared `ResizeObserver` re-places a pill when
  its row changes size, and pills on screen are re-checked every 2 s.
- **No message per scan**: the tab sent the service worker a `health` message on every scan, which
  nothing read and which kept the worker awake. It is gone.
- **Hidden tabs ask nothing**: no lookups, safety or board-stats asks, or holder map reads while
  the tab is in the background; it asks at once when shown again.
- **Coin-page tools watch coin pages only**: the bubble map tab and the holder markers stop
  watching the page off a coin's page, the tab looks the page over at most every 600 ms, and the
  holder markers no longer compare every text node against every marked link.

Measured on a synthetic busy Pulse board (90 rows, 40 price ticks every 50 ms, a new coin every
700 ms) in headless Chromium: see the PR for the numbers.

0.9.5 (2026-10-28):

- **The ring effects run on the compositor.** Pulse, shimmer and flash animated a box shadow, a
  background position and a background colour, which repainted every ring every frame, even on a
  still page (31 rings: pulse about 23% of a core, shimmer 48%, flash 11%). Each now animates the
  opacity or transform of a layer drawn once, and looks the same; all of them, and the plain halo,
  cost about 0.3% on a still page. They still loop; reduced motion
  still stops them, and calm motion still stops the halo's sweep.

0.9.6 (2026-10-29, chart audit):

- **Bubble map fixes**: a map read that answers after the page moved to another coin no longer
  delays the new coin's read; the panel's views stop reading maps they no longer draw; the map tab
  keeps the last coin while the site redraws; only the latest panel poll schedules the next.

0.9.7 (2026-11-21):

- **The pill stays off card data**: it tries tighter margins, a smaller type, then a picture or
  icon, and is left out rather than covering text or a button.
- **Terminal's search**: each result is its own row; the whole menu was one row and was tagged
  unsafe.

0.9.8 (2026-11-25):

- **Each Terminal card is ringed once**, where 0.9.7 ringed it twice.
- A content script cut off by an update or reload takes down what it drew.

0.9.9 (audit 2026-11-28, EX-21):

- **The quoted 2x rate says what it is**: "Gems · 20% recent 2x" and "20% of its recent alerts
  2x'd", the site's words, where the badge, tag and notification printed a bare "Gems 20%".

0.9.10 (audit 2026-11-28, EX-22 to EX-25):

- **Disconnecting removes everything the account left in Chrome**: the settings, display choices,
  snoozed coins and run marks too, as the privacy page says. They used to stay, and the next
  account to connect inherited them. The account's own copy comes back when it connects again.
- **Every API call has a 15 s deadline**: a feed read that never answered held every later one.
- **The once-a-minute alarm exists only while notifications, the icon's count or run alerts are
  on.**
- **At most ten page scans a second** on a board that never stops changing (dev build).
- This file has an entry for every version from here on: `scripts/check-extension-version.sh`
  fails a change whose version has none.

0.9.11 (washed bundles, 2026-12-06):

- **A "WASH" tag on a holder that bought back a washed bundle**: a bundle sold in the launch's
  first ~5 seconds and bought back in the same block by other wallets, so the launch looked clean.

0.9.12 (Block 0/1, 2026-12-08):

- **The "B0" tag is now "B0/1"**: a holder that bought in the launch's own block or the next one,
  likely bundled. Snipers that land one block after the create used to carry no tag.

None of 0.9.6 to 0.9.12 adds a permission, a host or a stored item.

0.10.0 (user ask 2026-12-08, the extension overhaul):

- **One version.** `npm run package` zips the same extension as `npm run build`, rings, coin
  window, Trade Buddy and Look up included, without the dev key; `__STORE__` is gone. `STORE.md` and
  the privacy policy describe it, and `storePolicy.mjs` also checks that every site the content
  script runs on is listed in `STORE.md` and named in the policy. The store's privacy answers and
  site access justification need re-entering on the next upload.
- **The coin window** (Settings → On a coin's page; `src/content/mapTab.ts`, `src/map/page.ts`):
  the bubble map tab's box is now a window that opens by itself on each coin's page on Axiom,
  Terminal and GMGN (Settings → Open it on every coin, on by default). It moves by its title bar,
  resizes from any edge or corner, folds to its title bar (– or a double-click), and keeps its
  place, size and fold per site in this browser (`coinWindow`, removed on disconnect). Closing it
  keeps it closed for that coin; the Bubble map tab or a holder marker opens it again. It has three
  views: the site's live bubble map, the coin's card (the panel's Look up card: calls, AI verdict,
  market cap since the alert, safety screen, dev history, flags) and its tagged top holders with
  the launch blocks' totals. The frame may ask the worker for the coin's card (`coin`) and the
  display choices (`windowSetup`) besides the map's reads, only while the window is on.
- **Block 0 and Block 1 snipers tagged apart**: "B0" for a holder that bought in the launch's own
  block, "B1" for the next block, where the API says which (`OverlayBubbleHolder.block`, from the
  scan's new `blockOne` holder mark); "B0/1" otherwise.
- **One holder tag per wallet per row** (user report 2026-12-08): a row naming its wallet twice
  (an explorer or avatar link before the address, and the address) got tags on both sides of the
  address. The tag now goes right of the shown address only (`oneChipPerSpot` in
  `holderMarks.ts`).

0.11.0 (user ask 2026-12-08):

- **Pro trade window.** For a Pro Mode account the coin window's title bar has a ⚡ Trade button.
  It pops up TrenchScanner's own trade window for the coin (`?tradeWindow=<mint>`, the site's
  `TradeWindow.tsx`) in a small window beside the browser's, or points the one already open at the
  coin. It has the Quick Trade panel's view (price, market, position and PnL, buy, sell and
  slippage), and the wallet signs there, as for every Pro trade: only the wallet signed in to
  TrenchScanner can sign (its account and the swap's payer are checked), and the window warns when
  the extension is connected to another account. The extension holds no wallet and signs
  nothing; trading in the trading site's own page would hand the trade to its scripts. No new
  permission: `windows.create` and `tabs.update` on its own pop-up need none.

0.12.0 (user asks 2026-12-08):

- **The ⚡ Trade button sits in the coin window's view bar**, beside Bubble map and Coin, for a
  Pro account, and opens the trade window on the coin, where the TrenchScanner wallet signs as
  before. A Trade view inside the window was tried and dropped the same day (user ask 2026-12-08):
  no wallet injects into an extension page and the site can't be framed, so it could only set a
  trade up. The trade window still takes an amount filled in (`&buy=<sol>` or `&sell=<pct>`).
- **The coin window follows the page's coin** (user report 2026-12-08: it sometimes showed another
  coin than the Terminal page). Axiom's and Terminal's coin pages are named by the coin's pool, so
  the coin the page names whose Pump.fun curve or PumpSwap pool that is wins (`coinPools.ts`,
  derived from the mint as core's `venueAccounts.ts` does); otherwise the address the page's links
  name most, leaving out links inside other coins' links and rows. The holder tags use the same.
- **The Coin tab is the coin's full card** (`src/map/coinCard.ts`): the coin with its market cap
  and move since the first alert, safety, each model's call with its odds and peak, filter
  matches, the AI verdict and its reasons, holder health against the reader's thresholds, the
  bubble map's totals with Block 0 and Block 1, the creator's history and the top 25 tagged
  holders (the old Holders view).
- **Resizing reads plainly**: each edge and corner of the window lights up under the pointer, and
  the window glows while it is moved or resized.
- **Minimized, the window is a softly pulsing square in the bottom-right corner** (– or a
  double-click on the title bar); a click on it, or on the Bubble map tab, opens it where it was.
  Whether it is minimized is kept with its place and size (`coinWindow`), and the site's other
  open tabs follow a change live (`storage.onChanged`).
- **Holder tags sit above the name**, inside the row, so they no longer push the name aside
  (`holderMarks.ts`).

0.12.1 (audit 2026-12-08):

- **A minimized coin window stops reading.** Its frame is emptied, as a closed window's is, and
  loads the coin afresh when opened again; before, every tab's minimized square kept the map and
  the coin card polling the API.
- **The Coin view refreshes every 30 seconds as meant**, not every 60: a read is stamped when it
  is asked, so the next tick no longer finds it too fresh and skips.

0.31.0 (user ask 2026-12-18):

- **Alert toasts come in four new looks.** Ticket (the default), HUD, Pill and Banner each show the
  coin's logo, ticker and name, the model or filter that called it and the market cap at the
  alert; Classic keeps the old card (Settings → On-page alerts → Look). The extra parts line is
  off by default now and each part can still be turned on under "Also show".

0.30.0 (user report 2026-12-17):

- **An alert toasts once, in one tab.** Every open Axiom, Terminal or GMGN tab read the feed on its
  own, so each one showing toasted the same alert, and a background tab toasted it when next
  opened. A tab now claims a coin's toast from the worker first and only the first claim shows,
  and an alert over 3 minutes old no longer toasts.
- **Second Chance tells a move to one tab, and not at all while you watch the coin.** Its toast
  goes to the showing tab in the focused window only, and a coin whose page is in front of you
  gets no toast and no notification.

0.29.0 (user report 2026-12-17):

- **Second Chance's "viewed at" cap is the price when the coin was opened.** A coin with no base
  yet has its price looked up as it is added (`/stats`' `fresh` coins, on the API's shared live
  price budget), and the API no longer hands out a live price older than the coin's last
  snapshot, which had left some bases far off.

0.28.0 (user ask 2026-12-17):

- **Second Chance lists only coins TrenchScanner tracks.** A coin it doesn't track is no longer
  shown with a blank card; it is kept and read again with the rest, and shows from the read that
  first finds it tracked, measured from that market cap.

0.27.0 (user ask 2026-12-17):

- **Trade Buddy opens on its coins.** The six tiles of the last day's result, sold, held, win rate,
  best trade and volume above them are gone.

0.26.1 (extension audit 2026-12-17):

- **A read that went out for the last account is dropped when it lands after a new key is handed
  over or the extension is disconnected.** Its alerts, Trade Buddy answer or settings used to be
  written in over the new account's, and its 401 marked the new key refused, which stopped the
  board pills and the safety screen until a feed read came back fine.
- **Only the coin window's frame may open the trade window or ask about Pro Mode.** The ring pages
  have no Trade button and now can't ask for either.
- **Card pictures no longer blink on every poll.** The panel redraws its cards every 5 seconds, and
  each picture stayed hidden until its load event; one that loaded before now shows at once.
- **The holder markers no longer wake on every price tick.** They watched text changes that their
  own filter then ignored.

0.26.0 (user ask 2026-12-17):

- **Second Chance keeps its order when a coin is opened again.** A coin goes to the top of the list
  when first opened, and opening it again moves it back to the top only 30 minutes after it last
  went there. Every look still keeps it followed for the window, measured from its first look.

0.25.0 (user ask 2026-12-17):

- **Every card's move bar starts in the middle**, as Second Chance's does: Alerts from the alert,
  Trade Buddy from the entry, Look up from the alert. A fall runs left in red in proportion to the
  loss, a rise runs right in green on a log scale to 10x, with 2x and the peak marked. It replaces
  the bar that filled toward the 2x goal.

0.24.0 (user ask 2026-12-17):

- **Second Chance's top movers.** A small header lists the five followed coins that moved most over
  the last 5, 10, 30 minutes or hour (10 minutes unless chosen; the choice stays in this browser),
  each a jump to its card. The worker keeps about a mark a minute of each coin's market cap for the
  last hour to measure them, in the list it already keeps.
- **Second Chance's move bar starts in the middle**: a fall runs left in red in proportion to the
  loss (-100% at the end), a rise runs right in green on a log scale to 10x, with 2x marked.
- **Condensed Second Chance cards**: a smaller portrait and numbers, no goal legend, tighter
  links, and the condensed bubble map at the top of each.

0.23.0 (user ask 2026-12-17, design "C · Ring"):

- **A condensed bubble map on every tab, by default.** Alerts, Second Chance, Trade Buddy, Look up
  and the coin window show each coin's map as a ring of its top holders' supply by mark round the
  largest holders, with each mark's share two to a line beside it: dev, linked, bundled, KOL
  bundles, launch blocks 0 and 1, washed, snipers, empty and fresh wallets, and exchange-funded.
  "Expand full bubble map" (or a click on the card) opens the site's full live map in its place.
  The coin window opens on it, with the full map one view over.

0.22.0 (bug scan 2026-12-16, user pick 2026-12-17):

- **The on-page alerts forget what left the feed.** Each tab's toasts kept every call, match and
  coin they had seen for the life of the tab. Each entry now carries when the feed last listed it,
  and ones unlisted for 7 hours (the feed reaches back 6) are dropped every 10 minutes, so a coin
  still listed is never toasted twice (`content/toasts.ts`).

0.21.0 (bug scan 2026-12-16, user pick 2026-12-17):

- **A key turned away reads as refused everywhere.** The API answers 403 when an account's access
  lapsed or an admin key passed its 7 days. The feed marked that refused, but Look up's card, the
  board pills, the safety screen, the mini maps and Second Chance marked only 401, so a lapsed
  account read as offline there. They all use `isRefusal` in `sw.ts` now, and Look up says to
  connect again.

0.20.0 (bug scan 2026-12-16, user pick 2026-12-17):

- **Look up reads a pool link as a pool.** Axiom's /meme/ and Terminal's /trade/solana/ links name
  the coin's Pump.fun curve or PumpSwap pool, not the coin, and Look up took that address for the
  coin and answered "not tracked". It now matches the pool against the coins the panel knows (the
  feed, Second Chance, Trade Buddy) by their pools (`content/coinPools.ts`), and otherwise says
  it's a pool link and asks for the contract address (`coinFrom` in `panel/coin.ts`).

0.19.0 (bug scan 2026-12-16, user pick 2026-12-17):

- **The scorecard counts wins as the project does**: 2x within 15 minutes of the alert, before a
  -50% stop, from each alert's graded verdict (the API's new `win` on model calls and filter
  matches, `CuratedAlert.hit2xIn1h` and `Match.hit2xIn1h`). It counted any peak at 2x at any time,
  so slow runs and runs after a stop-out read as wins. Alerts aren't graded until their 30-minute
  window closes; those show as "grading". The median and best stay peaks, and say so.

0.18.0 (user ask 2026-12-17):

- **Each tab in a window of its own.** The ↗ button at the end of the tab bar opens the tab showing
  (Alerts, Second Chance, Trade Buddy, Look up or Settings) alone in a popup window: no tab bar, a
  pixel banner with the tab's name in its own colour (orange, gold, green, teal, grey), a glow of
  that colour behind the page, and the tab's name as the window's title. One window per tab, brought
  forward when already open, beside the whole panel's (`openPopout(tab)` in `sw.ts`). A tab's window
  keeps to its tab: a page's Look up goes to the panel or Look up's own window.

0.17.0 (user decision 2026-12-16):

- **Admins link Trade Buddy wallets by pasting.** Settings → Trade Buddy wallets shows an admin a
  box for a wallet address (or an explorer link to one) and an Unlink beside each linked wallet,
  through the API's admin-only `POST` and `DELETE /ext/v1/buddy/wallets`. A paste is cleaned first
  (`shared/walletPaste.ts`): spaces, line breaks and invisible characters are dropped, the one
  address is taken out of a link, and a paste with two addresses, or anything like a private key
  (an 87- or 88-character run, or the CLI's byte array), is refused before anything is sent.
  Everyone else still links on TrenchScanner's Settings by signing with each wallet (Card 11), and
  the same cap of linked wallets holds.

0.16.0 (user ask 2026-12-16):

- **Sidebar or its own window.** The button beside the account in the panel's header pops the panel
  out into a window of its own, or docks it back beside the page, and Settings → Account → Open
  the panel picks which the toolbar icon (and Alt+Shift+T, and a page's Look up) opens. Kept in
  this browser (`openAs` in storage); one window at a time, brought forward when already open
  (`openPopout` in `sw.ts`). No new permission.

0.15.0 (user ask 2026-12-16):

- **Settings, condensed.** The seventeen sections sit in four groups (Alerts, Pages, Rings,
  Account) behind a switch at the top, each folded to one line with a chip saying what it is set
  to ("3 of 4 on", "1 h", "Off"), lit while it is doing something. A search box finds a setting in
  any group. Which group and folds are open is kept while the panel is open. The longest hints are
  shorter, and Settings → Alerts is now Settings → Feed and notifications. Nothing a setting does
  changed (`foldSettings` in `panel/panel.ts`).

0.14.0 (user ask 2026-12-16):

- **Second Chance**, a new tab. Each coin page you open on Axiom, Terminal or GMGN is followed for
  the window you pick (30 minutes to 6 hours after you last had it open, an hour by default), its
  move measured from its market cap at your first look. When it reaches a multiple you ticked
  (2x, 4x and 10x by default; 3x and 5x too, and a drop if you want one) you get its own gold toast
  on the open page and a Chrome notification that opens the coin where you viewed it, each level
  once. The list stays in this browser (`chance` in storage, cleared on disconnect); the coins'
  addresses go to TrenchScanner's `/stats` for their market caps while followed, at most every 15
  seconds, so only coins TrenchScanner tracks can be followed (`shared/chance.ts`,
  `content/viewing.ts`, `sw.ts`). On by default; Settings → Second Chance turns it off.

0.13.0 (redesign and bug scan, user ask 2026-12-16):

- **HUD cards** (above): the token's image, the move as a multiple with its bar to the 2x goal,
  and a mini bubble map on each alert card; the scorecard as a ring of the alerts that reached 2x.
- **A failed Trade Buddy or map read no longer silences the rings and on-page alerts.** The worker
  kept one "problem" for every read, so a failure anywhere told the ring pages the feed was
  offline until the next feed read. The feed keeps its own now.
- **Connecting a new key clears the old account's run marks**, and connecting or disconnecting
  clears the worker's caches (map totals, board stats, safety verdicts, mini maps).
- **Dollar amounts round into the next unit**: $999,960 reads $1.0M, not $1000.0K.
- **Settings' "Open tokens on" is "Sites"**, and says that a site turned off also loses its rings,
  pills and alerts, which it always did.

0.12.3 (security audit 2026-12-16):

- **A secret key shown on a page can no longer be read as a coin address.** An address is now
  read only as a whole base58 run of 32 to 44 characters, never as a piece of a longer one. Before,
  a wallet's exported secret key (87 or 88 characters) sitting in a link or a scanned attribute was
  cut into 44-character pieces, and a piece that decoded to 32 bytes passed for a mint, so half the
  key could go to the API as a coin to look up (`mintsIn` in `shared/mint.ts`, the site token links
  in `adapters/sites.ts` and the page paths in `tokenPage.ts`).

0.12.2 (user report 2026-12-13):

- **Hidden coins no longer leave blank rows.** With the safety screen or the limits on "hide", the
  rows below a hidden coin move up into its place on boards whose virtual list places each slot
  by a stylesheet position and a `translate3d` (Pulse), not only by inline `position: absolute`
  with `top` or `translateY`. The rows close up by the list's own step between slots, spacing
  included (`slotOf`, `closeGaps` in `engine.ts`).
