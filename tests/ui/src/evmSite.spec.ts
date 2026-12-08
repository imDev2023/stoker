// The rest of the site for a coin on an EVM chain (#256), on the stack's fork of Robinhood Chain: the board filtered by
// chain, a coin's page with its Graduation Hold, its trust figures, its trading elsewhere, its contract card and its
// Quote Asset, the Creator's claim of a released Creator Lock, /creator across chains, /fees' section for the chain,
// the contracts page, a Stock Token's page, Switzerland in the disclaimer, and a row of the region gate hiding the
// chart's marks on a coin of either family. The site shows the chain only to a browser with the preview cookie.
//
// The flows that need a graduated coin move the fork's clock forward (an hour, then a Creator Lock's weeks), so they
// run last in this file, after every shot; `evmChain.spec.ts`, which reads a Launch's own seconds, runs before it, and
// no spec after it reads the fork. Every flow is skipped on a stack without a fork (no `ROBINHOOD_RPC_URL`).
import type { BrowserContext, Locator, Page } from "@playwright/test";
import { EvmContractsList, EvmOutsideTrading, EvmQuoteAsset, LaunchList, PlatformInfo } from "@launchpad/contract";
import { expect, expectHydrated, expectNoHorizontalOverflow, SCHEME_COOKIE, stackEnv, test } from "./fixtures";
import {
  afterOpeningFee, buyViaApi, CHAIN_NAME, clients, evmBalance, fundedEvmKey, hasEvm, installEvmWallet, launchEvmViaApi, listStock, runEvmIndexer, showPreviewChains, STOCK,
  UNAUDITED, warpFork, type EvmCoin, type EvmKey,
} from "./evm";
import { connectEvmTestWallet } from "./evmWallet";

test.skip(() => !hasEvm(), "the stack has no EVM fork: ROBINHOOD_RPC_URL is not set");

const WEEK = 7 * 86_400;

const api = async (path: string, init?: RequestInit) => {
  const res = await fetch(`${stackEnv().apiUrl}${path}`, init);
  if (!res.ok) throw new Error(`${init?.method ?? "GET"} ${path}: ${res.status} ${await res.text()}`);
  return res.json() as Promise<unknown>;
};
const operator = (path: string, method: string, body?: unknown) =>
  api(path, { method, headers: { authorization: `Bearer ${stackEnv().operatorToken}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

const statement = (scope: Locator) => scope.locator("[data-unaudited]");
const LOOKS = [
  { name: "desktop-light", viewport: { width: 1440, height: 900 }, scheme: "light" },
  { name: "desktop-dark", viewport: { width: 1440, height: 900 }, scheme: "dark" },
  { name: "phone-light", viewport: { width: 390, height: 844 }, scheme: "light" },
  { name: "phone-dark", viewport: { width: 390, height: 844 }, scheme: "dark" },
] as const;

async function setLook(page: Page, context: BrowserContext, baseURL: string | undefined, look: (typeof LOOKS)[number]) {
  await context.addCookies([{ name: SCHEME_COOKIE, value: look.scheme, url: baseURL! }]);
  await page.setViewportSize(look.viewport);
}

/** A page settled for a shot, as `evmChain.spec.ts` settles one. */
async function settled(page: Page) {
  await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => undefined);
  await expect(page.locator('[data-chart="loading"]')).toHaveCount(0, { timeout: 60_000 });
  await page.evaluate(() => document.fonts.ready);
  await expectHydrated(page);
  await page.addStyleTag({ content: "body > header { position: static !important; } html { scroll-padding-top: 0 !important; }" });
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await page.mouse.move(0, 0);
  await expectNoHorizontalOverflow(page);
}

/** What differs between runs: times, addresses, amounts drawn from a fresh wallet, and the avatars. */
const moving = (page: Page) => [
  ...["time", ".mono:not(input)", "[data-avatar]", "[data-moving]", '[data-label="5m"]'].map((s) => page.locator(s).filter({ visible: true })),
  // The chart once it has a trade (its clock ticks every second), and the statement's link, an address: as evmChain.spec.ts masks them.
  page.locator('[data-chart]:not([data-chart="empty"])'),
  page.locator("[data-unaudited] a"),
  // The claim's amount grows every second of the chain's clock, and the button's width with its digits: its whole row.
  page.getByRole("region", { name: "Your Creator Lock" }).getByRole("button").locator("xpath=.."),
];

/** A whole-page shot at each look, the moving parts masked. */
async function shootAtEveryLook(page: Page, context: BrowserContext, baseURL: string | undefined, path: string, name: string, ready?: (page: Page) => Promise<void>) {
  for (const look of LOOKS) {
    await setLook(page, context, baseURL, look);
    await page.goto(path);
    await settled(page);
    if (ready) await ready(page);
    await expect(page).toHaveScreenshot(`evm-site-${name}-${look.name}.png`, { fullPage: true, mask: moving(page) });
  }
}

/** A random word of capitals, and a ticker of them: far apart from any other this suite launches, so never a near copy. */
const word = (n = 6) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => "ABCDEFGJKLMNPQSTUVWXYZ"[b % 22]).join("");
const ticker = () => word(5);

/**
 * A launch under fixed names, so every run's shots are the same; under names of its own when Copy Protection refuses
 * those, which happens only when a worker restarts after a failed flow and seeds a second time on the same stack.
 */
async function launchOnce(creator: EvmKey, fields: Parameters<typeof launchEvmViaApi>[1]) {
  try {
    return await launchEvmViaApi(creator, fields);
  } catch (e) {
    if (!/: 409 /.test(String(e))) throw e;
    return launchEvmViaApi(creator, { ...fields, name: `${fields.name} ${word()}`, symbol: ticker() });
  }
}

let seeded: { stock: EvmCoin; native: EvmCoin; creator: EvmKey } | null = null;
/** Two coins on the chain the shots and flows read: one paired with the Stock Token, one with the native asset, each traded once. */
async function seed() {
  if (seeded) return seeded;
  await listStock();
  const creator = await fundedEvmKey({ stock: 10n ** 17n });
  const stock = await launchOnce(creator, { name: "Juniper Stock", symbol: "JNPRS", quote: STOCK.address, firstBuy: 4n * 10n ** 16n });
  const native = await launchOnce(creator, { name: "Quarry Native", symbol: "QYNTV", firstBuy: 10n ** 15n });
  const trader = await fundedEvmKey({ eth: 10n });
  // After the Opening Fee, whose rate is the second a buy lands in: the coin's price is then the same on every run.
  await afterOpeningFee(native.launchedAt);
  await buyViaApi(trader, native.coin, 10n ** 16n);
  await runEvmIndexer();
  seeded = { stock, native, creator };
  return seeded;
}

test.describe("with the chain shown", () => {
  test.beforeEach(async ({ context, baseURL }) => showPreviewChains(context, baseURL));

  test("the board filtered to the chain shows only its coins, each naming its chain, and filtered to Solana only Solana's", async ({ page }) => {
    const { stock, native } = await seed();
    await page.goto("/coins");
    await expectHydrated(page);
    const filter = page.getByRole("group", { name: "Chain" });
    await filter.getByRole("button", { name: CHAIN_NAME, exact: true }).click();
    await expect(page).toHaveURL(/[?&]chain=robinhood/);
    const rows = page.getByRole("main").getByRole("link").filter({ has: page.locator("[data-chain]") });
    const listed = LaunchList.parse(await api("/v1/launches?chains=solana,robinhood&chain=robinhood&limit=60")).launches;
    await expect(rows).toHaveCount(listed.length);
    for (const row of await rows.all()) await expect(row.locator("[data-chain]")).toHaveText(CHAIN_NAME);
    for (const coin of [stock, native]) await expect(page.getByRole("main").getByText(coin.symbol, { exact: true }).first()).toBeVisible();

    await filter.getByRole("button", { name: "Solana", exact: true }).click();
    await expect(page).toHaveURL(/[?&]chain=solana/);
    await expect(page.getByRole("main").getByText(stock.symbol, { exact: true })).toHaveCount(0);
    for (const row of await rows.all()) await expect(row.locator("[data-chain]")).toHaveText("Solana");
  });

  test("a coin's page: the Graduation Target before the hold, the contract card with its statement and verified source, and trading elsewhere", async ({ page }) => {
    const { native } = await seed();
    await page.goto(`/coin/${native.coin}`);
    await expectHydrated(page);
    const graduation = page.getByRole("region", { name: "Graduation" });
    await expect(graduation).toContainText("Graduation Target");

    const contracts = page.getByRole("region", { name: "Contracts" });
    const list = EvmContractsList.parse(await api("/v1/contracts?chains=robinhood")).chains[0]!;
    await expect(statement(contracts)).toHaveText(new RegExp(`^${UNAUDITED.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    await expect(statement(contracts).getByRole("link")).toHaveAttribute("href", list.source);
    for (const name of ["StokerFactory", "StokerHook", "TaxVault"]) {
      const c = list.contracts.find((x) => x.name === name)!;
      await expect(contracts.locator(`a[href="${c.source}"]`).first()).toBeVisible();
    }

    const elsewhere = page.getByRole("region", { name: "Trading elsewhere" });
    await expect(elsewhere).toContainText("never taxed");
  });

  test("a coin with trades in a second pool shows the share traded outside its Stoker pool", async ({ page }) => {
    const { native, creator } = await seed();
    // Someone opens a Uniswap v2 pair of the coin against WETH and trades in it.
    const { pub, wallet } = clients();
    const router = "0x89e5DB8B5aA49aA85AC63f691524311AEB649eba" as const;
    const { parseAbi, erc20Abi } = await import("viem");
    const routerAbi = parseAbi([
      "function WETH() view returns (address)",
      "function addLiquidityETH(address token, uint256 amountTokenDesired, uint256 amountTokenMin, uint256 amountETHMin, address to, uint256 deadline) payable returns (uint256, uint256, uint256)",
      "function swapExactETHForTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline) payable returns (uint256[])",
    ]);
    const coins = await evmBalance(native.coin, creator.address);
    const deadline = (await pub.getBlock({ blockTag: "latest" })).timestamp + 3_600n;
    await pub.waitForTransactionReceipt({ hash: await wallet(creator.key).writeContract({ address: native.coin, abi: erc20Abi, functionName: "approve", args: [router, coins] }) });
    await pub.waitForTransactionReceipt({
      hash: await wallet(creator.key).writeContract({ address: router, abi: routerAbi, functionName: "addLiquidityETH", args: [native.coin, coins / 2n, 0n, 0n, creator.address, deadline], value: 10n ** 16n }),
    });
    const weth = await pub.readContract({ address: router, abi: routerAbi, functionName: "WETH" });
    const buyer = await fundedEvmKey();
    await pub.waitForTransactionReceipt({
      hash: await wallet(buyer.key).writeContract({ address: router, abi: routerAbi, functionName: "swapExactETHForTokens", args: [0n, [weth, native.coin], buyer.address, deadline], value: 10n ** 15n }),
    });
    // The Indexer's run, and the look after it, until the swap is read: a run asked for while the cron's holds the lease is skipped.
    let read = EvmOutsideTrading.parse(await api(`/v1/launches/${native.coin}/outside`));
    for (let i = 0; i < 10 && !(read.pools[0]?.trades === 1); i++) {
      await runEvmIndexer();
      read = EvmOutsideTrading.parse(await api(`/v1/launches/${native.coin}/outside`));
    }
    expect(read.pools).toHaveLength(1);
    expect(read.pools[0]!.trades).toBe(1);

    await page.goto(`/coin/${native.coin}`);
    await expectHydrated(page);
    const elsewhere = page.getByRole("region", { name: "Trading elsewhere" });
    // The share drawn is the API's, read from the indexed trades.
    await expect(elsewhere.locator("[data-outside-share]")).toHaveAttribute("data-outside-share", String(read.day.outsideShare));
    await expect(elsewhere).toContainText("Uniswap v2");
  });

  test("/fees has the chain's section with only the figures GET /v1/platform read from the chain, and its unaudited statement", async ({ page }) => {
    await seed();
    const info = PlatformInfo.parse(await api("/v1/platform?chains=solana,robinhood"));
    const fees = info.evm.find((f) => f.chain === "robinhood")!;
    expect(fees.figures).not.toBeNull();
    await page.goto("/fees");
    await expectHydrated(page);
    const section = page.getByRole("region", { name: `On ${CHAIN_NAME}` });
    // The site writes a rate as /fees does everywhere: "1%", "0.5%".
    const pct = (bps: number) => `${Number((bps / 100).toFixed(3))}%`;
    await expect(section).toContainText(`${pct(fees.figures!.platformFeeBps)} of every trade`);
    await expect(section).toContainText("No Graduation Fee");
    await expect(section).toContainText(`${fees.figures!.openingFee.seconds} seconds`);
    await expect(statement(section).getByRole("link")).toHaveAttribute("href", fees.figures!.source);
    // Every percentage in the section is one of the platform's figures for the chain.
    const allowed = new Set<string>([
      fees.figures!.platformFeeBps, fees.figures!.openingFee.startBps, ...fees.figures!.taxRatesBps,
      ...(fees.figures!.referrerFeeCapBps ? [fees.figures!.referrerFeeCapBps.min, fees.figures!.referrerFeeCapBps.max] : []),
    ].map(pct));
    allowed.add(pct(fees.figures!.protocolFee.maxPips / 100));
    for (const shown of (await section.innerText()).match(/\d+(\.\d+)?%/g) ?? []) expect(allowed, shown).toContain(shown);
  });

  test("no page but /fees shows a fee figure for the chain: the coin's page, the board, the contracts page and the asset's page", async ({ page }) => {
    const { native, stock } = await seed();
    const info = PlatformInfo.parse(await api("/v1/platform?chains=solana,robinhood"));
    const f = info.evm.find((x) => x.chain === "robinhood")!.figures!;
    const feeTexts = [f.platformFeeBps, f.openingFee.startBps].map((bps) => `${Number((bps / 100).toFixed(3))}%`);
    for (const path of [`/coin/${native.coin}`, `/coin/${stock.coin}`, "/coins?chain=robinhood", "/contracts", `/assets/${STOCK.address}`]) {
      await page.goto(path);
      await expectHydrated(page);
      // A share of trading is no fee: the trading-elsewhere sentence is read apart.
      const text = await page.getByRole("main").evaluate((main) => {
        const copy = main.cloneNode(true) as HTMLElement;
        // The controls aside too: the trade panel's slippage choices ("1%") are the trader's, never a fee.
        copy.querySelectorAll("[data-outside-share], button").forEach((e) => e.remove());
        return copy.innerText ?? copy.textContent ?? "";
      });
      // A whole figure, never part of a longer one ("1%" inside "0.1%" or "31%").
      for (const fee of feeTexts) expect(new RegExp(`(^|[^\\d.])${fee.replace(".", "\\.")}`).test(text), `${path} shows ${fee}`).toBe(false);
    }
  });

  test("the contracts page lists the chain's contracts, each with its verified source and ABI, and the unaudited statement", async ({ page }) => {
    const list = EvmContractsList.parse(await api("/v1/contracts?chains=robinhood")).chains[0]!;
    await page.goto("/contracts");
    await expectHydrated(page);
    const chain = page.getByRole("region", { name: CHAIN_NAME });
    await expect(statement(chain).getByRole("link")).toHaveAttribute("href", list.source);
    for (const c of list.contracts) {
      await expect(chain.getByText(c.name, { exact: true }).first()).toBeVisible();
      await expect(chain.locator(`a[href="${c.source}"]`).first()).toBeVisible();
      await expect(chain.locator(`a[href="${stackEnv().apiUrl}${c.abi}"]`)).toHaveCount(1);
    }
  });

  test("a Stock Token's page lists its issuer's powers as labels, and nothing on a Robinhood Chain asset says tokenized", async ({ page }) => {
    await seed();
    const asset = EvmQuoteAsset.parse(await api(`/v1/chains/robinhood/quotes/${STOCK.address}`));
    await page.goto(`/assets/${STOCK.address}`);
    await expectHydrated(page);
    const further = page.getByRole("region", { name: "Further information" });
    for (const label of asset.labels) await expect(further.getByText(label.title, { exact: true })).toBeVisible();
    expect(asset.labels.map((l) => l.kind)).toEqual(expect.arrayContaining(["blocklist", "pausable", "issuer_burn", "upgradeable"]));
    await expect(page.getByRole("main")).toContainText("Stock Token");
    expect(await page.getByRole("main").innerText()).not.toMatch(/tokeni[sz]ed/i);
    await page.goto("/assets/all");
    await expectHydrated(page);
    const section = page.getByRole("region", { name: CHAIN_NAME });
    await expect(section.getByText(STOCK.symbol, { exact: true }).first()).toBeVisible();
    expect(await section.innerText()).not.toMatch(/tokeni[sz]ed/i);
  });

  test("the asset picker lists the chain's assets under its own heading, and finds one by ticker or address from Solana's default page", async ({ page }) => {
    await seed();
    // Assets opens on SOL whichever chains the visitor is shown; the picker there offers the chain's assets too.
    await page.goto("/assets");
    await expectHydrated(page);
    await expect(page.getByRole("heading", { level: 1, name: "SOL", exact: true })).toBeVisible();
    const box = page.getByRole("combobox", { name: "Find an asset" });
    const list = page.getByRole("listbox", { name: "Assets" });
    await box.click();
    // The chain's assets sit under the directory's own heading for them, after Solana's groups, each with its kind.
    const chain = list.getByRole("group", { name: new RegExp(`^On ${CHAIN_NAME}`) });
    await expect(chain.getByRole("option").filter({ hasText: STOCK.symbol })).toContainText("Stock Token");
    await expect(chain.getByRole("option").first()).toContainText("Native asset");
    expect(await list.innerText()).not.toMatch(/tokeni[sz]ed/i);

    // By its ticker, from the keyboard: the Stock Token's page, with the same picker first and the chart's place under the title.
    await box.fill(STOCK.symbol.toLowerCase());
    await expect(list.getByRole("option", { selected: true })).toContainText(STOCK.symbol);
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`/assets/${STOCK.address}$`, "i"));
    await expect(page.getByRole("heading", { level: 1, name: STOCK.symbol, exact: true })).toBeVisible();
    await expect(page.getByRole("main").locator("input, button, a[href], select, textarea").first()).toHaveAttribute("aria-label", "Find an asset");
    const noMarket = page.getByRole("region", { name: `${STOCK.symbol} market` });
    await expect(noMarket).toContainText(`No market chart for ${STOCK.symbol}`);
    await expect(noMarket).toContainText(`No market is charted for assets on ${CHAIN_NAME} yet`);
    const order = [];
    for (const part of [box, page.getByRole("heading", { level: 1, name: STOCK.symbol, exact: true }), noMarket, page.getByLabel(`${STOCK.symbol} facts`)]) order.push((await part.boundingBox())!.y);
    expect(order, "the picker, the title, the chart's place and the facts, in that order").toEqual([...order].sort((a, b) => a - b));

    // And back to a Solana asset from there, then to the Stock Token again by its address, pasted in any case.
    await box.fill("sol");
    await expect(list.getByRole("option", { selected: true })).toContainText("SOL");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { level: 1, name: "SOL", exact: true })).toBeVisible();
    await box.fill(STOCK.address.toUpperCase().replace(/^0X/, "0x"));
    await expect(list.getByRole("option")).toHaveCount(1);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { level: 1, name: STOCK.symbol, exact: true })).toBeVisible();
    // The directory is one click back, with the chain's section in it.
    await page.getByRole("main").getByRole("link", { name: "Browse all assets", exact: true }).click();
    await expect(page).toHaveURL("/assets/all");
    await expect(page.getByRole("region", { name: CHAIN_NAME })).toBeVisible();
  });

  test("the disclaimer names Switzerland when the site shows an EVM chain", async ({ page }) => {
    await page.goto("/terms");
    await expectHydrated(page);
    await expect(page.getByRole("main")).toContainText("Canada, Switzerland or sanctioned countries");
    await expect(page.getByRole("contentinfo")).toContainText("Switzerland");
  });

  test("a row in the region gate hides the chart's marks on a coin of either family, and nowhere else", async ({ page }) => {
    const { native } = await seed();
    const solana = LaunchList.parse(await api("/v1/launches?chain=solana&limit=1")).launches[0];
    test.skip(!solana, "no Solana coin on the board yet");
    const marksAsked = (p: Page) => {
      const seen: string[] = [];
      p.on("request", (r) => {
        if (/\/v1\/launches\/[^/]+\/marks/.test(r.url())) seen.push(r.url());
      });
      return seen;
    };
    /** The visitor's country, as the test stack's header names it, on the browser's own request for the region. */
    const visitFrom = async (p: Page, country: string) =>
      p.route("**/v1/region", (route) => route.continue({ headers: { ...route.request().headers(), "x-test-country": country } }));
    try {
      await operator("/v1/operator/region-gates", "PUT", { gates: { "chart-marks": ["CH"] } });
      for (const coin of [native.coin, solana!.mint]) {
        const seen = marksAsked(page);
        await visitFrom(page, "CH");
        await page.goto(`/coin/${coin}`);
        await settled(page);
        await page.waitForTimeout(1_500);
        expect(seen, `marks asked on ${coin} from a country that withholds them`).toEqual([]);
        await page.unroute("**/v1/region");
        page.removeAllListeners("request");

        const elsewhere = marksAsked(page);
        await visitFrom(page, "DE");
        await page.goto(`/coin/${coin}`);
        await settled(page);
        await expect.poll(() => elsewhere.length, { timeout: 15_000 }).toBeGreaterThan(0);
        await page.unroute("**/v1/region");
        page.removeAllListeners("request");
      }
    } finally {
      await operator("/v1/operator/region-gates", "PUT", { gates: {} });
    }
  });

  test("the pages that show the chain at every look: the board filtered to it, a coin's page, /fees, the contracts page and a Stock Token's page", async ({ page, context, baseURL }) => {
    const { native } = await seed();
    await shootAtEveryLook(page, context, baseURL, "/coins?chain=robinhood", "board");
    await shootAtEveryLook(page, context, baseURL, `/coin/${native.coin}`, "coin");
    await shootAtEveryLook(page, context, baseURL, "/fees", "fees");
    await shootAtEveryLook(page, context, baseURL, "/contracts", "contracts");
    await shootAtEveryLook(page, context, baseURL, `/assets/${STOCK.address}`, "stock-token");
    // The chain's section of /assets alone: the Solana assets' counts are those of whichever Solana coins earlier specs launched.
    for (const look of LOOKS) {
      await setLook(page, context, baseURL, look);
      await page.goto("/assets/all");
      await settled(page);
      await expect(page.getByRole("region", { name: CHAIN_NAME })).toHaveScreenshot(`evm-site-assets-${look.name}.png`, { mask: moving(page) });
    }
  });

  // Last: the clock moves forward from here (an hour, then a lock's cliff and half its release).
  test.describe("a graduated coin's Creator", () => {
    test.describe.configure({ mode: "serial", timeout: 300_000 });

    test("claims a released Creator Lock from the coin's page with the EVM test wallet, and /creator lists the coin with what it earned", async ({ page, context, baseURL }) => {
      await seed();
      const creator = await fundedEvmKey({ eth: 10n });
      const coin = await launchOnce(creator, { name: "Larch Lock", symbol: "LRCHK", lock: { bps: 1_000, cliffSeconds: WEEK, unlockSeconds: WEEK } });
      // Past the Opening Fee, a buy over the Graduation Target, its hour held, and the next buy records Graduation.
      const whale = await fundedEvmKey({ eth: 200n });
      await warpFork(21);
      await buyViaApi(whale, coin.coin, 50n * 10n ** 18n);
      await runEvmIndexer();

      // The hold running: the coin's page says how much of the hour has been held.
      await warpFork(1_200);
      await page.goto(`/coin/${coin.coin}`);
      await expectHydrated(page);
      const hold = page.getByRole("region", { name: "Graduation" });
      await expect(page.locator('[data-graduation="holding"]')).toHaveCount(1);
      await expect(hold.getByRole("progressbar")).toHaveAttribute("aria-valuetext", /held$/);
      await shootAtEveryLook(page, context, baseURL, `/coin/${coin.coin}`, "coin-holding", async (p) => {
        await expect(p.locator('[data-graduation="holding"]')).toHaveCount(1);
      });

      await warpFork(2_401);
      await buyViaApi(whale, coin.coin, 10n ** 15n);
      await warpFork(WEEK + WEEK / 2);
      await runEvmIndexer();

      const wallet = await installEvmWallet(page, creator);
      await page.goto(`/coin/${coin.coin}`);
      await expectHydrated(page);
      await connectEvmTestWallet(page, page.getByRole("main").getByRole("button", { name: "Connect wallet" }).first());
      const card = page.getByRole("region", { name: "Your Creator Lock" });
      const button = card.getByRole("button", { name: /^Claim/ });
      await expect(button).toBeEnabled();
      await shootAtEveryLook(page, context, baseURL, `/coin/${coin.coin}`, "coin-claim", async (p) => {
        await expect(p.getByRole("region", { name: "Your Creator Lock" }).getByRole("button", { name: /^Claim/ })).toBeEnabled();
      });
      await page.setViewportSize(LOOKS[0].viewport);
      const before = await evmBalance(coin.coin, creator.address);
      await page.getByRole("region", { name: "Your Creator Lock" }).getByRole("button", { name: /^Claim/ }).click();
      await expect.poll(async () => (await evmBalance(coin.coin, creator.address)) > before, { timeout: 60_000 }).toBe(true);
      const sent = wallet.requests.flatMap((r) => (r.method === "eth_sendTransaction" ? [r.transaction] : []));
      expect(sent).toHaveLength(1);
      const lock = (await api(`/v1/launches/${coin.coin}/lock`)) as { lock: string; claimed: string };
      expect(sent[0]!.to!.toLowerCase()).toBe(lock.lock.toLowerCase());
      expect(await evmBalance(coin.coin, creator.address)).toBe(before + BigInt(lock.claimed));

      // /creator lists the wallet's coin on the chain.
      await page.goto("/creator");
      await expectHydrated(page);
      await expect(page.getByRole("main").getByText(coin.symbol, { exact: true }).first()).toBeVisible();
      await expect(page.getByRole("main")).toContainText(CHAIN_NAME);
      await shootAtEveryLook(page, context, baseURL, "/creator", "creator", async (p) => {
        await expect(p.getByRole("main").getByText(coin.symbol, { exact: true }).first()).toBeVisible();
      });
    });
  });
});

test("without the preview cookie the disclaimer does not name Switzerland, and there is no contracts page", async ({ page }) => {
  await page.goto("/terms");
  await expectHydrated(page);
  await expect(page.getByRole("main")).toContainText("the United States, the United Kingdom, Canada or sanctioned countries");
  await expect(page.getByRole("main")).not.toContainText("Switzerland");
  expect((await page.goto("/contracts"))?.status()).toBe(404);
});
