# Traps: the web app, Next.js and TradingView

Read before touching `apps/web`: a server or client component boundary, the header, a chart, a coin's links or the share images.
Moved out of `CLAUDE.md` on 2026-11-12 so it is read on demand; `CLAUDE.md` keeps the index.
The text is the original's, one sentence a line.

## Next.js and React

- `apps/web` never imports `@launchpad/chain`, the Raydium SDK or Anchor (GPL, ADR 0003); ESLint and a UI test enforce it.
- A server-rendered tree handed to a client component as a prop (the coin page's title row as `title={<div>...</div>}`) warns "Each child in a list should have a unique key prop ... It was passed a child from CoinPage" on some coins and not others (2026-10-31): a server component inside that tree (`PairLockup`) arrives as a lazy Flight chunk when the page's data takes long, and the reconciler then checks the static children array around it as if it were a list.
  The UI suite fails on the warning.
  Hand a client component data (`links`, `quoteAsset`) and let it draw the tree, as `CoinMarket` does; a single element in a prop (`notice`) is fine.
  To find such a thing, bisect against a kept stack: `startStack({ web: true })` from a throwaway `.mts` in `tests/ui` keeps a seeded stack up (the seed project run through a throwaway config with `LAUNCHPAD_STACK` from the stack's env), a Playwright script opens the page and prints the console in ten seconds, and `Runtime.consoleAPICalled` over a CDP session gives the owner stack (`<div> ... CoinPage`) that `page.on("console")` leaves out.
- A server component that imports a constant from a `"use client"` module gets a client reference, not the value: the root layout read `SCHEME_COOKIE` from `SchemeToggle.tsx` and `cookies().get(<reference>)` was always undefined, so the toggle never held across a load (2026-10-13).
  Shared constants live in `src/lib/*`.
- A sentence split into two JSX expressions is two text nodes, and the browser shapes each on its own: making the first half of the Rewards page's "Each wallet's share..." note conditional (`{weighed ? "..." : "..."}{" "}The curve's...`) moved about 100 pixels of that line in the four `rewards-empty.png` baselines, with every word unchanged (2026-11-12).
  When part of a sentence a baseline shows becomes conditional, keep each whole sentence one string, so it stays one text node.
- A client component drawn by a page under a dynamic segment (`assets/[mint]/page.tsx`) is mounted again on every navigation from one value of the segment to the next: its state is lost and the focus leaves a field it held (the asset picker's box after Enter, #325, caught by a flow's `toBeFocused`), and whatever the page read for it is read and sent again.
  Hold such a control in a layout over the segment (a route group's own, `assets/(asset)/layout.tsx`), which stays mounted, and let it read the segment from `useParams()`; what the layout reads is then read once a visit.
- Test `next dev` runs rewrite `apps/web/next-env.d.ts` to point at their throwaway build folder; the web `typecheck` runs `next typegen` first, so ignore that file.
- `next dev` names every file-based metadata image (`opengraph-image`) at `http://localhost:<port>` whatever the request's host or `metadataBase` (Next's development fallback; a production build resolves it against `metadataBase`), and a dynamic segment's image route carries a hash suffix (`/coin/<mint>/opengraph-image-1ta1z0`): a test fetches the path the page names on the stack's own address, never a URL it builds.
  Satori (`next/og`) lays text out only inside a box with a set width (a flex column that grows takes its content's width and the line runs off the card), and can't place a WebP picture, so a coin with one gets its monogram on the card.

## CSS

- A `container-type: inline-size` box has no width of its own: in a column flex with `align-items: flex-start` it collapses to 0 and anything sized in `cqi` vanishes.
  `PairMark` measures its glyphs to fit, because per-character estimates break on wide letters like W.
- A `backdrop-filter` on the site header makes it the containing block of anything `position: fixed` inside it: the old search palette's backdrop covered the header's band alone (found 2026-10-13); portal any menu or sheet that opens from the header or the tab bar (`BottomTabs` does).
  The header has had no search since 2026-10-31; the site's one search is the board's `searchbox` "Search coins".
- Under 768px everything fixed over the window's foot is one height, `--foot-h` in `globals.css` (#224): the tab bar, its safe-area inset, and a bar a page fixes on top of it, which says its own height in `--foot-bar-h` on the root (the coin page's Buy / Sell bar, `:root:has(.tradeBar)` in `CoinMarket.module.css`).
  The body keeps that much room under the footer and the page keeps that much `scroll-padding-bottom`, plus 16px, so a control the browser scrolls to by itself (a Tab press, a refused field) stops clear of the bars.
  A new bar fixed at the foot adds its height there, never as padding inside the page: the coin page once kept 120px inside its own column instead, which left the footer's last line under the Buy / Sell bar for good (found 2026-11-17).
  `tests/ui/src/phoneFocus.spec.ts` walks `/launch` and a coin's page by keyboard and fails on any control a bar covers.

- The cards of the board's grid share their rows (#221): each `li` of `CoinGrid` spans five rows of the grid as a subgrid and `BoardCard` lays its five parts on them, so a tag that takes two lines in one card lowers the same lines of the cards beside it.
  A sixth part in the card needs the span in `CoinGrid.module.css` raised with it, or the part lands in a row of the next cards.
  The grid's own gap is 16px and the card's is 12px: a subgrid may set its own `row-gap`, and the cards came out pixel for pixel as the flex column drew them.

## Amounts on a coin with a tax

- The Indexer's `baseAmount` is the curve's amount on a curve trade and the wallet's on a pool trade (`decode.ts` adds the pool's transfer fees in, LaunchLab's event leaves them out): on a Reward Launch or a Stoke Launch a curve buy delivers less than it, and a curve sell takes more.
  Anything that tells a holder what reached or left their wallet reads the transaction's own token balances (`walletCoins` in `TradePanel.tsx`) or takes the tax off (`afterCoinTax` in `src/lib/coinTax.ts`, Token-2022's rule: the rate rounded up to a whole unit, no cap on our coins), never `baseAmount` as it is (#221: the panel's result and the About's First Buy both named the curve's amount).
  The trades table and the trust figures' `firstBuy` go on carrying the curve's amounts.
- The launch summary writes a share of the supply cut to hundredths of a percent (`supplyShare`, 0.1675% is "0.16%"), where `formatShare` rounds and drops to one decimal above 1%.
  A figure that repeats what the summary promised uses `formatSupplyShare` (`src/lib/format.ts`), the summary's rule; if the summary's rounding ever changes, the two change together.
- A read at `confirmed` straight after a confirmation can be answered by a node that has not reached the trade's slot yet: on the rehearsal a sell preset pressed two seconds after a buy filled half of the old holding (#221).
  The answer's `context.slot` says where it was read: `refreshBalances` in `TradePanel.tsx` reads again until it is the confirmation's slot or later, and holds the balances (and the presets) unknown meanwhile.
  Anything else read right after a transaction needs the same check.

## TradingView

- TradingView's widget docs show their embed code only after a sign-up, and the module scripts (`widgets.tradingview-widget.com/w/en/tv-*.js`) answer 403 to curl: read a widget's attributes from the docs page's live preview in a browser (`customElements.get("tv-advanced-chart").observedAttributes`; its symbol search, `symbol-search.tradingview.com/symbol_search/v3/`, answers curl with a browser `Origin` and found every market in `markets.ts`).
  The UI suite serves that script empty (`thirdParty` in `tests/ui/src/fixtures.ts`), so `asset.png` shows the frame's loading line and a real look at the chart needs the dev site; an aborted request would log a failed load and trip the console guard.
  A `<script>` added in an effect must not keep its error handler in that mount's closure: React's development double-mount hands the script to a cleaned-up closure, and a blocked script left the frame on "loading" (2026-10-28); `MarketChart` keeps one module-level promise instead.
- TradingView's Advanced Charts (#126) draws in a same-origin iframe of its own, so nothing of the page reaches it: a UI test reads it through `frameLocator("[data-chart] iframe")`, a mask covers the whole plot (`[data-chart]`, a mask on the page cannot reach the frame's canvases), and a shot waits for `data-chart` to leave `loading`.
  Its `--tv-color-*` properties set by `setCSSCustomProperty` land on the frame's `body`, not its `html`.
  A path its typings list can still be unknown to its defaults: `scalesProperties.fontSize` and `paneProperties.legendProperties.showBackground` warn in the console from `overrides`, and `scalesProperties.showStudyLastValue` warns from the constructor or the widget's `applyOverrides` but is taken quietly by `activeChart().applyOverrides`.
  A copied `@font-face` keeps its stylesheet's relative `url()`, which the frame resolves against `/charting_library/`, so `shareFonts` makes it absolute.
  With no bars the library prints its own "No data here" over the plot, which is why the chart waits for a coin's first trade.
  Cloudflare's static assets redirect `/charting_library/sameorigin.html` to `/charting_library/sameorigin` (307) and the library loads through it (checked with `opennextjs-cloudflare build` and `wrangler dev`, 2026-11-06).
  TradingView's datafeed checker (`.agents/skills/charting-library-datafeed/scripts/check-datafeed.mjs` in the library's repository) runs on `datafeed.ts` through a throwaway module that exports `createDatafeed(...).datafeed`, with `NEXT_PUBLIC_API_URL` set to a stack's API and `npx tsx` from `apps/web`.

- The library asks the datafeed for marks on its own schedule, and an answer can arrive after the visitor changed what the marks show: a read sent with the trades on, answered after "Trades" was switched off and the marks cleared, drew the trades' rings again and left `data-marks` at 4 where the posts alone are 1 (a UI run under load, `visual-phone-dark`, 2026-11-12).
  `getMarks` in `src/lib/datafeed.ts` answers such a read with nothing: it compares what the marks show and the wallet at the answer with what they were at the request.
  Anything else that answers the library later than it was asked needs the same check.

## Content

- A coin's links are the seven `LINK_KINDS` of the contract (Telegram, X, Website, then Discord, TikTok, Instagram and YouTube behind the form's "More links"; owner, 2026-11-02), each a column of `launch_metadata` (migration 0023), a key of the Arweave document's `extensions` and a chip with its mark (`LinkIcon`, `src/lib/links.ts`) on the coin page; a new kind is added there, never as a one-off field.
  Every kind but the website takes its own site's hosts alone (#223, `LINK_HOSTS` and `linkHostAllowed` in the contract: `t.me` and `telegram.me`, `x.com` and `twitter.com`, `discord.gg` and `discord.com`, `tiktok.com`, `instagram.com`, `youtube.com` and `youtu.be`, each also under `www.`, `m.` and `mobile.`), since a Telegram chip that led to another site is how a visitor gets sent to a page that asks for their wallet; the API, the form (`linkProblem`) and the API reference read that one list, so a host is added there and nowhere else, and a new kind needs its hosts or the contract does not compile.
  The host is the one a browser would open (`new URL(link).hostname`), never a search of the text: `t.me@example.com`, `example.com\@t.me` and `t.me.example.com` are all on example.com.
  The rule is checked when a launch is prepared and never when a coin is read, so a coin launched before it keeps the links it has.
  The review page "Stoker Launch Flow" is reshot with the throwaway scripts in `~/.claude/projects/-Volumes-Farhan-Work-Folder-Dev-AI-stoker/handoff/review-shots/` (its README has the command), never while a UI suite runs in the same worktree: a second `next dev` of one checkout fails on Turbopack's font cache and the stack never becomes ready.

## The launch page against a real cluster (#222, 2026-11-17)

- The API reads a reported transaction from its own node, and on devnet that node was seconds behind the one the browser had confirmed on: `POST /v1/transactions/:signature` answered 404 "transaction not found or not confirmed yet", the form ignored it, and the coin's page opened on "No coin at this address" for a coin that existed.
  A local stack never shows this, since the browser and the API share one node; `reportLaunch` asks again until the API has taken the transaction, and a flow stands in for the lag with `page.route`.
  `apiFetch` returns the response whatever its status, so a caller that never looks at `ok` has not checked anything; `reportTransaction` (the trade panel's) still does not.
- A cluster's node words a failure its own way: a fee payer that has never held SOL is `AccountNotFound` on the local chain and `InvalidAccountForFee` on devnet (4.5).
  When the form's words for a failed simulation or send are changed, read the real answer on devnet (`simulateTransaction`'s `err`), not the local chain's alone.
- The file dialog's `accept` filter can be lifted and never applies to a dropped file, and a file's type is only its name's claim: the form checks the type when a file is picked and takes a file back out when its preview fails to load.
- A `<dialog>`'s backdrop is the dialog itself: a click outside the box arrives with the dialog as its target, as a click on the dialog's own padding does, so a close on an outside click compares the pointer with the dialog's box (`QuotePicker`).
- A fixture option that is an array (`expectedHttpErrors`) cannot be set through `test.use({ ... })` with more than one entry, since Playwright reads an array as a value with its options: push to the fixture inside the test instead.
