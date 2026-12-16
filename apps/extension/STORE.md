> **Upload only `npm run package` output** (README "Release to the Chrome Web Store"). Since 0.10.0
> there is one version (user ask 2026-12-08): the store package is the same extension as the
> unpacked build, rings, coin window and Trade Buddy included, without the dev key. The answers
> below describe it, and differ from 0.9.x's, which said it never runs on a website: re-enter the
> privacy answers and site access justification on the next upload.

# Chrome Web Store listing

What to paste into the developer dashboard for Trench Overlay. Keep it in step with what the
extension does. The privacy policy (`apps/web/public/extension-privacy.html`) says the same.
`src/store.test.ts` fails when the manifest asks for a permission this file or the policy doesn't
justify.

## Store listing

- **Name:** Trench Overlay
- **Summary** (the manifest description, 132 characters at most): Your TrenchScanner alerts in a
  side panel, ringed on Axiom, Terminal and GMGN, with a bubble map window on each coin's page.
- **Category:** Tools
- **Language:** English
- **Description** (plain text; the store shows it as written):

  ```
  Your TrenchScanner alerts, right beside the chart.

  Trench Overlay keeps a live feed of your TrenchScanner alerts in Chrome's side panel, so you never have to switch tabs while you trade on Axiom, Terminal or GMGN.

  WHAT YOU SEE
  • Every token your filters match and every call from the models you follow, within seconds
  • Token image and name, which model or filter flagged it, and when
  • Market cap at alert and now, green when it's up and red when it's down
  • The holder flags you care about (bundled supply, snipers, linked wallets, dev holdings and more), graded against your own limits
  • Click any alert for its latest bubble map: linked clusters, KOL bundled, same-minute, CEX-funded, dev-tied and transferred supply, snipers and fresh wallets, each with its share
  • TrenchScanner's safety screen on every alert, with why a coin fails, and an option to hide the ones that do
  • Your own colour for each model and filter you follow

  ON AXIOM, TERMINAL AND GMGN
  • Your alerts ringed right on the boards, with their model or filter, odds and flags in a pill and a tooltip
  • A coin window on every coin page: its live bubble map, its full TrenchScanner card (model odds, AI verdict, safety, creator, tagged top holders: clusters, Block 0 and Block 1 snipers, fresh wallets, CEX funding, dev ties) and, for Pro, a Trade button that opens TrenchScanner's trade window. Move it, resize it, minimize it to the corner
  • The same tags above each wallet the page names, in its holders and trades lists
  • Optional: on-page alert cards, the safety screen's verdict on every board coin, and your own limits to dim or hide coins

  TRADE BUDDY AND LOOK UP
  • The coins your linked wallets hold, with each one's card, bubble map and PnL
  • Any coin's card, bubble map and tagged holders, by its address

  NEVER MISS AN ALERT
  • Optional Chrome notifications for new alerts, even with the panel closed
  • An unread count on the toolbar icon

  ONE CLICK TO ACT
  • Open any token on Axiom, Terminal, GMGN or TrenchScanner
  • Copy the contract address
  • Updates every 5 seconds while the panel is open

  BUILT TO STAY OUT OF YOUR TRADING
  On Axiom, Terminal and GMGN it reads only the token and wallet addresses the page shows, never your logins, cookies or wallet. It can't trade or move funds. It only talks to TrenchScanner, using a key you can revoke anytime from Settings.

  GETTING STARTED
  Requires a paid TrenchScanner account. Install, open the panel, press Connect with TrenchScanner, and you're set. No keys to copy.
  ```

- **Icon:** `static/icons/icon-128.png`
- **Screenshots** (1280×800): `store/screenshot-1.png` (alerts), `store/screenshot-2.png` (settings).
  Add one of the coin window on a coin's page before the 0.10.0 upload.
- **Small promo tile** (440×280): `store/promo-small.png`
- **Marquee promo tile** (1400×560): `store/promo-marquee.png`
- The images show what a paid, non-admin account sees: the AI reviewer's verdicts are admin-only.
- **Official URL / homepage:** https://trenchscanner.app
- **Privacy policy:** https://trenchscanner.app/extension-privacy.html

## Privacy practices

- **Single purpose:** Shows TrenchScanner's reading of Solana tokens (the user's own alerts, holder
  stats, bubble maps and flags) where the user trades them: in Chrome's side panel, and on Axiom,
  Terminal and GMGN, whose boards and coin pages it marks. One version since 0.10.0 (user ask
  2026-12-08): Trade Buddy and Look up, held back from the store before, are in it.
- **Permission justifications:**
  - `storage`: keeps the user's TrenchScanner extension key, display settings and which alerts were
    already notified or read on this device.
  - `sidePanel`: the extension's only interface is a side panel.
  - `notifications`: tells the user of a new alert from their own filters and models, and, with
    Run alerts, when one of their alerts reaches 2x, 3x, 5x or 10x its alert's market cap; each only if
    they turn it on in Settings.
  - `alarms`: checks the user's alerts once a minute for those notifications (new alerts and run
    alerts) and the toolbar icon's unread count, only while one of them is on.
  - No host permissions: the extension calls only the TrenchScanner API, which allows it by CORS.
  - **Site access** (the content script's matches): `https://axiom.trade/*`, `https://*.axiom.trade/*`,
    `https://*.padre.gg/*` (Terminal), `https://gmgn.ai/*` and `https://*.gmgn.ai/*`. It reads the
    token addresses on their boards to ring the user's alerts, and on a coin's page the coin's
    address and the wallet addresses shown, to tag the top holders and open the coin window. It
    reads nothing else on those pages and runs on no other site.
- **Remote code:** No. All code ships in the package.
- **Data usage**, the boxes to tick (0.10.0, one version):
  - **Authentication information**: the extension key.
  - **Website content**: the token and wallet addresses read on Axiom, Terminal and GMGN. A coin
    page's address is sent to TrenchScanner for its map, card and holders; a board's addresses
    only while the safety screen or the pill on every coin is on. Second Chance (0.14.0) keeps
    the coin pages opened, with when, in the browser only, and sends their addresses for their
    market caps while it follows them. Nothing about the visit but the coin's address leaves.
  - **Financial and payment information**: Trade Buddy reads the trades of the wallets the user
    linked on TrenchScanner, to show their coins and PnL.
  - Not ticked: personally identifiable information, health, personal communications, location,
    web history, user activity.
    The privacy policy also names what is kept with the account (display choices, snoozed coins) and
    the bubble map's site reads made with the key. Certify all three: not sold to third parties; not used or transferred for purposes unrelated to
    the single purpose; not used for creditworthiness or lending.

## Distribution

- **Visibility:** Unlisted for the beta (user decision 2026-10-23), then Public.
- **Regions:** all.

## Account and release safety

- Use a dedicated Google account with a hardware security key as its only 2-step method, and add as
  few people as possible.
- After the first publish, opt in to **verified uploads** (Package tab) and keep the signing key
  offline. Then a stolen account alone can't ship an update.
- Upload only `npm run package` output from a commit on main. The version rule in README.md applies.
