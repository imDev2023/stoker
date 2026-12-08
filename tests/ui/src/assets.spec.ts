// The assets section (ADR 0010, #325): Assets opens on one asset's page, chart first, with a picker to reach any other;
// each Quote Asset has a page of its own where what is known about it sits under "Further information" and a launch
// button opens the form on it; and the directory, every asset grouped by kind, is one step back at /assets/all.
import { PlatformInfo } from "@launchpad/contract";
import type { Locator, Page, Request } from "@playwright/test";
import { expect, expectHydrated, fundedKeypair, launchViaApi, QUOTES, sol, test } from "./fixtures";
import { expectChosen } from "./launchPage";

const SOL = QUOTES.SOL.toBase58();
const NVDAX = QUOTES.NVDAx.toBase58();
const USDC = QUOTES.USDC.toBase58();
const BULLWHALE = QUOTES.BULLWHALE.toBase58();

const picker = (page: Page) => page.getByRole("combobox", { name: "Find an asset" });
const options = (page: Page) => page.getByRole("listbox", { name: "Assets" }).getByRole("option");
/** The row the box names as the one Enter opens. */
const marked = (page: Page) => page.getByRole("listbox", { name: "Assets" }).getByRole("option", { selected: true });

/**
 * Every request for an asset's page from here on. The picker asks for the page the moment it opens one, so an empty
 * list after later steps have settled proves nothing was opened, where the page's address alone, read at once, would
 * still be the old one either way.
 */
function assetPagesAsked(page: Page) {
  const asked: string[] = [];
  page.on("request", (request: Request) => {
    if (/^\/assets\/[^/]+$/.test(new URL(request.url()).pathname)) asked.push(request.url());
  });
  return asked;
}

/** Where an element sits in the window, once it is there. */
async function boxOf(locator: Locator) {
  await expect(locator).toBeVisible();
  const box = await locator.boundingBox();
  if (!box) throw new Error("the element has no box");
  return box;
}

/** The page's order (#325): the picker is the first control of the page, then the title, then the chart's place, then the facts. */
async function expectChartFirst(page: Page, ticker: string, chart: Locator) {
  const main = page.getByRole("main");
  await expect(main.locator("input, button, a[href], select, textarea").first()).toHaveAttribute("aria-label", "Find an asset");
  const tops = [];
  for (const part of [picker(page), page.getByRole("heading", { level: 1, name: ticker, exact: true }), chart, page.getByLabel(`${ticker} facts`)]) tops.push((await boxOf(part)).y);
  expect(tops, "the picker, the title, the chart's place and the facts, in that order").toEqual([...tops].sort((a, b) => a - b));
}

test("Assets in the header opens SOL's page: the chart without scrolling at 1440, the title, the price and the picker at 390", async ({ page }) => {
  await page.goto("/coins");
  await expectHydrated(page);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Assets" }).click();
  // One click, and the address is the asset's own: `/assets` is the way in, never a second address for the same page.
  await expect(page).toHaveURL(`/assets/${SOL}`);
  await expect(page.getByRole("heading", { level: 1, name: "SOL", exact: true })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Assets" })).toHaveAttribute("aria-current", "page");
  const market = page.getByRole("region", { name: "SOLUSD across exchanges" });
  await expect(market.locator("tv-advanced-chart")).toHaveAttribute("symbol", "CRYPTO:SOLUSD");
  await expectChartFirst(page, "SOL", market);
  // The whole chart is in the window as the page opens, with nothing scrolled.
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  const frame = await boxOf(market.locator("tv-advanced-chart"));
  expect(frame.y + frame.height, "the chart's foot at 1440 by 900").toBeLessThanOrEqual(900);
  // The price is beside the title, the figure a visitor came for.
  const headline = page.locator("[data-headline-price]");
  await expect(headline).toHaveText("Price $150.00");

  // On a phone the title, the price and the picker are in the window, clear of the tab bar.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/assets");
  await expect(page).toHaveURL(`/assets/${SOL}`);
  const foot = (await boxOf(page.getByRole("navigation", { name: "Sections" }))).y;
  for (const part of [picker(page), page.getByRole("heading", { level: 1, name: "SOL", exact: true }), headline]) {
    const box = await boxOf(part);
    expect(box.y, "under the header").toBeGreaterThan(0);
    expect(box.y + box.height, "above the tab bar").toBeLessThanOrEqual(foot);
  }
  await expectChartFirst(page, "SOL", market);
});

test("the picker finds an asset by its ticker, its name or its address and Enter opens its page, chart first", async ({ page }) => {
  await page.goto("/assets");
  await expect(page).toHaveURL(`/assets/${SOL}`);
  await expectHydrated(page);

  // A stock, by its ticker: typing opens the list on the closest match, under its group's heading, and Enter opens it.
  await picker(page).click();
  await picker(page).fill("nvda");
  await expect(picker(page)).toHaveAttribute("aria-expanded", "true");
  await expect(marked(page)).toContainText("NVDAx");
  await expect(marked(page)).toContainText("xStocks");
  await expect(page.getByRole("listbox", { name: "Assets" }).getByRole("group", { name: /^Stocks/ })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(`/assets/${NVDAX}`);
  await expect(page.getByRole("heading", { level: 1, name: "NVDAx" })).toBeVisible();
  await expectChartFirst(page, "NVDAx", page.getByRole("region", { name: "NVDA on NASDAQ" }));
  // The box is clear and still holds the focus, so the next asset is typed straight away.
  await expect(picker(page)).toHaveValue("");
  await expect(picker(page)).toBeFocused();
  await expect(picker(page)).toHaveAttribute("aria-expanded", "false");

  // A stablecoin, by its name.
  await page.keyboard.type("usd coin");
  await expect(marked(page)).toContainText("USDC");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(`/assets/${USDC}`);
  await expect(page.getByRole("heading", { level: 1, name: "USDC" })).toBeVisible();
  await expectChartFirst(page, "USDC", page.getByRole("region", { name: "USDCUSD across exchanges" }));

  // An asset with no market, by its whole address, pasted: the chart's place says so, in the page's order.
  await picker(page).fill(BULLWHALE);
  await expect(options(page)).toHaveCount(1);
  await expect(marked(page)).toContainText("BULLWHALE");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(`/assets/${BULLWHALE}`);
  await expect(page.getByRole("heading", { level: 1, name: "BULLWHALE" })).toBeVisible();
  const noMarket = page.getByRole("region", { name: "BULLWHALE market" });
  await expect(noMarket).toContainText("No market chart for BULLWHALE");
  await expectChartFirst(page, "BULLWHALE", noMarket);

  // Nothing matches: the list says so and still offers the directory, and Enter opens nothing. A second search typed
  // after it finds its match with the list still open on this page, and no asset's page was asked for meanwhile.
  await picker(page).fill("zzz");
  await expect(options(page)).toHaveCount(0);
  await expect(page.getByText("No asset matches \u201czzz\u201d.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Browse all 6 assets" })).toBeVisible();
  const asked = assetPagesAsked(page);
  await page.keyboard.press("Enter");
  await picker(page).fill("jt");
  await expect(marked(page)).toContainText("JTO");
  await expect(page.getByRole("heading", { level: 1, name: "BULLWHALE" })).toBeVisible();
  await expect(page).toHaveURL(`/assets/${BULLWHALE}`);
  expect(asked, "asset pages asked for after Enter on no match").toEqual([]);
});

test("the picker works from the keyboard: the arrows move through every asset under the directory's headings, Escape closes it", async ({ page }) => {
  await page.goto(`/assets/${NVDAX}`);
  await expectHydrated(page);
  // Reached by the Tab key it stays closed, so a visitor passing through the page is not met by a list.
  for (let i = 0; i < 20 && !(await picker(page).evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press("Tab");
  await expect(picker(page)).toBeFocused();
  await expect(picker(page)).toHaveAttribute("aria-expanded", "false");
  // Closed, the box names no list, since none is in the document; open, it names the one that is.
  await expect(picker(page)).not.toHaveAttribute("aria-controls");
  // The focus shows: the site's ring around the box, once its short transition has begun.
  await expect.poll(() => picker(page).evaluate((el) => getComputedStyle(el.closest("label")!).boxShadow)).not.toBe("none");

  // An arrow opens the list: every group of the directory in its order, each with its count, and the first row marked.
  await page.keyboard.press("ArrowDown");
  const list = page.getByRole("listbox", { name: "Assets" });
  await expect(list.getByRole("group")).toHaveCount(6);
  await expect(picker(page)).toHaveAttribute("aria-controls", (await list.getAttribute("id"))!);
  for (const [i, heading] of ["Solana 1", "Currencies 1", "Stocks 1", "DeFi 1", "Memes 1", "Community 1"].entries()) await expect(list.getByRole("group").nth(i)).toContainText(heading);
  await expect(options(page)).toHaveCount(6);
  await expect(marked(page)).toContainText("SOL");
  await expect(picker(page)).toHaveAttribute("aria-activedescendant", (await marked(page).getAttribute("id"))!);
  // The asset whose page this is says so in its row.
  await expect(options(page).filter({ hasText: "NVDAx" })).toHaveAttribute("aria-current", "page");
  await expect(options(page).filter({ hasText: "NVDAx" })).toContainText("On this page");
  // The marked row is drawn apart from the others, by more than its colour: a line around it.
  expect(await marked(page).evaluate((el) => getComputedStyle(el).boxShadow)).not.toBe("none");
  expect(await options(page).nth(1).evaluate((el) => getComputedStyle(el).boxShadow)).toBe("none");

  // Down the list and round its end; up from the first row is the last.
  await page.keyboard.press("ArrowDown");
  await expect(marked(page)).toContainText("USDC");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await expect(marked(page)).toContainText("TAXQ");
  await page.keyboard.press("ArrowDown");
  await expect(marked(page)).toContainText("SOL");
  await expect(picker(page)).toBeFocused();

  // Escape closes the list and keeps the focus; a second Escape clears what was typed.
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox", { name: "Assets" })).toHaveCount(0);
  await expect(picker(page)).toBeFocused();
  await page.keyboard.type("jt");
  await expect(marked(page)).toContainText("JTO");
  await page.keyboard.press("Escape");
  await expect(picker(page)).toHaveValue("jt");
  // Enter on a closed list opens nothing: an arrow after it opens the list on its match, still on this page, and no
  // asset's page was asked for meanwhile.
  const asked = assetPagesAsked(page);
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowDown");
  await expect(marked(page)).toContainText("JTO");
  await expect(page.getByRole("heading", { level: 1, name: "NVDAx" })).toBeVisible();
  await expect(page).toHaveURL(`/assets/${NVDAX}`);
  expect(asked, "asset pages asked for after Enter on a closed list").toEqual([]);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox", { name: "Assets" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(picker(page)).toHaveValue("");

  // Three keys from the box to another asset's page: the arrows to its row, Enter to open it.
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(marked(page)).toContainText("USDC");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(`/assets/${USDC}`);
  await expect(page.getByRole("heading", { level: 1, name: "USDC" })).toBeVisible();
});

test("the picker opens under the pointer too, and the directory is one click from an asset's page", async ({ page }) => {
  await page.goto(`/assets/${USDC}`);
  await expectHydrated(page);
  // A click in the box opens the list; a click on a row opens that asset's page.
  await picker(page).click();
  await options(page).filter({ hasText: "JTO" }).click();
  await expect(page).toHaveURL(`/assets/${QUOTES.JTO.toBase58()}`);
  await expect(page.getByRole("heading", { level: 1, name: "JTO" })).toBeVisible();
  // A click anywhere else closes it. The list hangs over the title, so the click lands on the facts under it.
  await picker(page).click();
  await expect(page.getByRole("listbox", { name: "Assets" })).toBeVisible();
  await page.getByLabel("JTO facts").getByText("Token program").click();
  await expect(page.getByRole("listbox", { name: "Assets" })).toHaveCount(0);

  // The directory: beside the box, at the list's foot with how many assets there are, and at the page's foot.
  const main = page.getByRole("main");
  await expect(main.getByRole("link", { name: "Browse all assets", exact: true })).toHaveAttribute("href", "/assets/all");
  await expect(main.getByRole("link", { name: "All assets", exact: true })).toHaveAttribute("href", "/assets/all");
  await picker(page).click();
  await page.getByRole("link", { name: "Browse all 6 assets" }).click();
  await expect(page).toHaveURL("/assets/all");
  await expect(page.getByRole("heading", { level: 1, name: "All assets" })).toBeVisible();
});

test("a link to /assets that carried one of the directory's queries still lands on the directory, with the query", async ({ page }) => {
  await page.goto("/assets?category=meme");
  await expect(page).toHaveURL("/assets/all?category=meme");
  const assets = page.getByRole("region", { name: "All assets" });
  await expect(assets.getByRole("group", { name: "Kind" }).getByRole("button", { name: /^Memes/ })).toHaveAttribute("aria-pressed", "true");
  await expect(assets.getByRole("list", { name: "Assets" }).getByRole("listitem")).toHaveCount(1);
  await page.goto("/assets?q=nvidia");
  await expect(page).toHaveURL("/assets/all?q=nvidia");
  await expect(assets.getByRole("searchbox", { name: "Search assets" })).toHaveValue("nvidia");
  await expect(assets.getByRole("list", { name: "Assets" }).getByRole("listitem")).toContainText("NVDAx");
  // Anything else in the query rides along to the asset's page.
  await page.goto("/assets?theme=cobalt");
  await expect(page).toHaveURL(`/assets/${SOL}?theme=cobalt`);
});

test("the directory groups every Quote Asset by kind, and a chip or a search narrows it", async ({ page }) => {
  await page.goto("/assets/all");
  const assets = page.getByRole("region", { name: "All assets" });
  await expect(page.getByRole("heading", { level: 1, name: "All assets" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Assets" })).toHaveAttribute("aria-current", "page");
  // The six local assets; BULLWHALE has no price, so it can't be launched against.
  await expect(assets.getByText("6 assets, 5 launchable")).toBeVisible();
  // Grouped in the site's order, each group with its count; a kind nothing is quoted in has no group.
  await expect(assets.getByRole("heading", { level: 2 })).toHaveText(["Solana 1", "Currencies 1", "Stocks 1", "DeFi 1", "Memes 1", "Community 1"]);
  const stock = assets.getByRole("list", { name: "Stocks assets" }).getByRole("listitem");
  await expect(stock).toHaveCount(1);
  await expect(stock).toContainText("NVDAx");
  await expect(stock).toContainText("Stocks · xStocks");
  await expect(stock).toContainText("$180.00");
  // The Graduation Target in the stock, at 150 USD a SOL and 180 USD a share.
  await expect(stock).toContainText(/[\d.,]+ NVDAx/);
  // The rule ("5 launchable") is in the count line; only the exception is tagged (#135).
  await expect(stock.getByText("Not launchable")).toHaveCount(0);
  // Six assets fit one page of fifty, so there is no pager; the rule for getting listed closes the page.
  await expect(page.getByRole("navigation", { name: "Pages of assets" })).toHaveCount(0);
  await expect(assets.getByText("Not quoted yet?")).toBeVisible();
  // Nothing on the page warns: an issuer's powers are on the asset's own page.
  await expect(assets.getByText("Can freeze wallets")).toHaveCount(0);
  await expect(assets.getByText("Not on the verified list")).toHaveCount(0);

  // A chip narrows the page to one kind and goes into the URL, so a kind can be linked to.
  await assets.getByRole("group", { name: "Kind" }).getByRole("button", { name: /^Memes/ }).click();
  await expect(page).toHaveURL(/\/assets\/all\?category=meme$/);
  await expect(assets.getByRole("heading", { level: 2 })).toHaveCount(0);
  const flat = assets.getByRole("list", { name: "Assets" }).getByRole("listitem");
  await expect(flat).toHaveCount(1);
  await expect(flat).toContainText("BULLWHALE");
  await expect(flat).toContainText("Not launchable");

  // A search finds an asset by name, ticker or mint across every kind, and an empty result offers the way back.
  await assets.getByRole("group", { name: "Kind" }).getByRole("button", { name: /^All/ }).click();
  await expect(page).toHaveURL(/\/assets\/all$/);
  const search = assets.getByRole("searchbox", { name: "Search assets" });
  await search.fill("nvidia");
  await expect(flat).toHaveCount(1);
  await expect(flat).toContainText("NVDAx");
  await search.fill(NVDAX.slice(0, 6));
  await expect(flat).toContainText("NVDAx");
  await search.fill("zzz");
  await expect(assets.getByText('No asset matches "zzz".')).toBeVisible();
  await assets.getByRole("button", { name: "Show every asset" }).click();
  await expect(assets.getByRole("heading", { level: 2 })).toHaveCount(6);
});

test("an asset's page has its chart, its facts, the coins priced in it, further information, and a launch button that opens the form on it", async ({ page, stack }) => {
  const creator = await fundedKeypair();
  await launchViaApi(creator, { name: "Chip Pair", symbol: "CHIPX", quote: "NVDAx" });
  const platform = PlatformInfo.parse(await (await fetch(`${stack.apiUrl}/v1/platform`)).json());

  await page.goto(`/assets/${NVDAX}`);
  await expect(page.getByRole("heading", { level: 1, name: "NVDAx" })).toBeVisible();
  await expect(page.getByText("NVIDIA xStock · Stocks · xStocks")).toBeVisible();
  // The price beside the title, in dollars, and again with the facts, where its age is.
  await expect(page.locator("[data-headline-price]")).toHaveText("Price $180.00");
  const facts = page.getByLabel("NVDAx facts");
  await expect(facts).toContainText("$180.00");
  // The Graduation Target in the stock, and the SOL it was set from: the platform's target, whatever the stack sets it to.
  await expect(facts).toContainText(/A coin graduates at[\d.,]+ NVDAx/);
  await expect(facts).toContainText(`worth ${sol(BigInt(platform.graduationTargetLamports))} SOL when set`);
  await expect(facts).toContainText("Token-2022");
  // The addresses are facts of the same list (#135: one definition list), linked to the explorer.
  await expect(facts.getByRole("link", { name: /^Xsc9/ })).toHaveAttribute("href", /explorer\.solana\.com\/address\/Xsc9/);
  await expect(facts.getByRole("link", { name: "See them on the board" })).toHaveAttribute("href", `/coins?quote=${NVDAX}`);

  // The coins already priced in it, largest market cap first, as the board's own rows: each a link to its page with the board's figures.
  const coins = page.getByRole("list", { name: "Coins paired with NVDAx" });
  const chip = coins.getByRole("listitem").filter({ hasText: "CHIPX" });
  await expect(chip.getByRole("link", { name: /^CHIPX paired with/ })).toHaveAttribute("href", /^\/coin\//);
  await expect(chip).toContainText("Chip Pair");
  await expect(chip.locator("[data-label='Holders']")).toHaveText("0");

  // The market behind it (#124), first under the title (#325): TradingView's chart of the stock NVDAx tracks, its web component given the stock's symbol.
  // The suite serves TradingView's script empty, so the frame stays on its loading line (the widget draws its own attribution).
  const market = page.getByRole("region", { name: "NVDA on NASDAQ" });
  await expect(market.getByText("What NVDAx tracks, as TradingView charts it.", { exact: false })).toBeVisible();
  await expect(market.locator("tv-advanced-chart")).toHaveAttribute("symbol", "NASDAQ:NVDA");
  await expect(market.getByRole("status")).toHaveText("Loading TradingView's chart of NVDA");
  await expectChartFirst(page, "NVDAx", market);

  // What its issuer can do and what the token list says, in full and in one place.
  const further = page.getByRole("region", { name: "Further information" });
  const labels = further.getByRole("list", { name: "NVDAx risk labels" }).getByRole("listitem");
  await expect(labels).toHaveCount(6);
  await expect(labels.first()).toContainText("Can freeze wallets");
  await expect(labels.first()).toContainText("Read from the mint on-chain");

  // The launch button opens the form on this asset.
  await page.getByRole("link", { name: "Stoke a coin paired with NVDAx" }).click();
  await expect(page).toHaveURL(`/launch?quote=${NVDAX}`);
  await expectChosen(page, "NVDAx");
});

test("an asset that can't be launched against says why in place of the launch button, and an unknown mint is a 404", async ({ page }) => {
  await page.goto(`/assets/${BULLWHALE}`);
  await expect(page.getByRole("heading", { level: 1, name: "BULLWHALE" })).toBeVisible();
  // The header and footer keep their plain "Stoke a coin" links; the page's own, which names the asset, is not offered.
  await expect(page.getByRole("link", { name: /^Stoke a coin paired with/ })).toHaveCount(0);
  await expect(page.getByText("No reliable price for BULLWHALE yet, so its Graduation Target can't be set.")).toBeVisible();
  await expect(page.getByLabel("BULLWHALE facts")).toContainText("No reliable price");
  // A pump.fun coin has no market TradingView charts: no chart and no blank frame, and the chart's place says so (#325).
  await expect(page.locator("tv-advanced-chart")).toHaveCount(0);
  await expect(page.getByText("as TradingView charts it", { exact: false })).toHaveCount(0);
  const noMarket = page.getByRole("region", { name: "BULLWHALE market" });
  await expect(noMarket).toContainText("No market chart for BULLWHALE");
  await expect(noMarket).toContainText("TradingView charts no market known to stand behind BULLWHALE, so there is no chart to draw.");
  // No price, so none beside the title either.
  await expect(page.locator("[data-headline-price]")).toHaveCount(0);

  const res = await page.goto("/assets/11111111111111111111111111111111");
  expect(res?.status()).toBe(404);
});
