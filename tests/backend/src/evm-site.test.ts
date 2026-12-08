// #256: what a coin's page, /creator, /fees, the contracts page and the Quote Assets read of an EVM chain, on the test
// stack's fork of Robinhood Chain. Every figure is compared with the chain itself (the hook's, the lock's and the
// factory's own views, a wallet's balance) or with what a wallet did there. The fork needs ROBINHOOD_RPC_URL; without
// it the stack has no EVM side and these tests are skipped by name.
//
// The Graduation Hold and the Creator Lock move the fork's clock forward (an hour, then a lock's weeks), so the tests of
// a coin's page run on a stack of their own; the contracts, the fees and the Quote Assets read the suite's.
import { afterAll, beforeAll, describe, expect, inject, test } from "vitest";
import { startStack } from "@launchpad/stack";
import { erc20Abi, parseAbi, parseEventLogs, zeroAddress, type Address, type Hex } from "viem";
import {
  EvmChainContracts, EvmContractsList, EvmCreatorEarnings, EvmCreatorLockStatus, EvmGraduationHold, EvmOutsideTrading, EvmQuoteAssetList, LaunchTrust, MarkList,
  PlatformInfo, PreparedEvmCreatorLockClaim,
} from "@launchpad/contract";
import { NATIVE, ROBINHOOD_CHAIN, stokerCreatorLockAbi, stokerFactoryAbi, stokerHookAbi } from "@launchpad/evm";
import { env, onStack } from "./client";
import { balanceOf, clients, evm, evmWallet, launchCoin, runIndexer, swapExactIn, SWAP_GAS, whyReverted, type EvmLaunch } from "./evm";
import { CRWD, listCrwd, send } from "./evm-launch-helpers";

const hasEvm = inject("harness").evm !== null;
const WEEK = 7 * 86_400;

async function get(path: string, base = env().apiUrl): Promise<{ status: number; body: unknown }> {
  const res = await fetch(`${base}${path}`);
  return { status: res.status, body: await res.json() };
}
async function ok(path: string): Promise<unknown> {
  const { status, body } = await get(path);
  if (status !== 200) throw new Error(`${path}: ${status} ${JSON.stringify(body)}`);
  return body;
}
const post = (path: string, body: unknown) => fetch(`${env().apiUrl}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

const graduation = async (coin: string) => EvmGraduationHold.parse(await ok(`/v1/launches/${coin}/graduation`));
const lockOf = async (coin: string) => EvmCreatorLockStatus.parse(await ok(`/v1/launches/${coin}/lock`));
const hookView = <T>(functionName: string, args: readonly unknown[]) =>
  clients().public.readContract({ address: evm()!.hook, abi: stokerHookAbi, functionName, args } as never) as Promise<T>;
const iso = (s: bigint) => new Date(Number(s) * 1000).toISOString();

/** Moves the fork's clock forward and mines a block there, as time passing on the chain would. */
async function wait(seconds: number) {
  await clients().test.increaseTime({ seconds });
  await clients().test.mine({ blocks: 1 });
}

/** Buys well past twenty times the start price (the whole supply opens worth about 1.7 ETH), so the price stands over the Graduation Target. */
const pastTarget = (trader: { key: Hex; address: Address }, l: EvmLaunch) => swapExactIn(trader, l, "buy", 50n * 10n ** 18n);

// These tests move the chain's clock forward, so they run on a stack of their own: on the suite's, a coin launched weeks
// ahead of every other file's would sort first on every board after them.
describe.skipIf(!hasEvm)("an EVM coin's page reads the chain (#256)", () => {
  let own: Awaited<ReturnType<typeof startStack>>;
  let trader: { key: Hex; address: Address };
  beforeAll(async () => {
    own = await startStack();
    await onStack(own.env, async () => {
      trader = await evmWallet(1_000n);
      await wait(21);
    });
  }, 600_000);
  afterAll(async () => {
    await own?.stop();
  });
  /** A test of this block, on its own stack. */
  const mine = (name: string, work: () => Promise<void>, timeout = 300_000) => test(name, () => onStack(own.env, work), timeout);

  mine("the Graduation Hold: the target, the hold the price has kept by the chain's clock, and the Graduation the hook records", async () => {
    const l = await launchCoin(await evmWallet());
    await runIndexer();
    const before = await graduation(l.coin);
    const terms = await hookView<{ graduationMultiple: number }>("termsOf", [l.poolId]);
    expect(before).toMatchObject({ chain: "robinhood", coin: l.coin, pool: l.poolId, atOrAbove: false, holdSince: null, heldSeconds: 0, graduatedAt: null, graduatesAt: null, holdSeconds: 3_600 });
    // The target is the start price times the Listing's multiple, as the factory fixed it at launch.
    expect(before.target.price / before.price).toBeCloseTo(terms.graduationMultiple, 6);
    expect(before.target.marketCap).toBeCloseTo(before.target.price * 1e12, -6);

    await wait(21);
    const { receipt } = await pastTarget(trader, l);
    const swapAt = (await clients().public.getBlock({ blockNumber: receipt.blockNumber })).timestamp;
    await wait(1_800);
    const half = await graduation(l.coin);
    const judged = await hookView<{ holdSince: bigint; graduatedAt: bigint }>("graduationNow", [l.poolId]);
    expect(half.atOrAbove).toBe(true);
    // The hold counts from the second the buy left the price over the target, and has run as long as the chain's clock says.
    expect(half.holdSince).toBe(iso(swapAt));
    expect(half.holdSince).toBe(iso(judged.holdSince));
    expect(half.heldSeconds).toBe(Math.min(3_600, Math.floor((Date.parse(half.asOf) - Date.parse(half.holdSince!)) / 1000)));
    expect(half.heldSeconds).toBeGreaterThanOrEqual(1_800);
    expect(half.heldSeconds).toBeLessThan(3_600);
    expect(half.graduatesAt).toBe(iso(swapAt + 3_600n));
    expect(half.graduatedAt).toBeNull();

    // Past the hour, the hold is complete but not recorded until a swap or a call records it; the next swap does.
    await wait(1_801);
    const full = await graduation(l.coin);
    expect(full).toMatchObject({ heldSeconds: 3_600, graduatedAt: null, graduatesAt: iso(swapAt + 3_600n) });
    await swapExactIn(trader, l, "buy", 10n ** 15n);
    const done = await graduation(l.coin);
    const recorded = await hookView<{ graduatedAt: bigint }>("graduationOf", [l.poolId]);
    expect(done.graduatedAt).toBe(iso(recorded.graduatedAt));
    expect(done.graduatedAt).toBe(iso(swapAt + 3_600n));
    expect(done.heldSeconds).toBe(3_600);
  });

  mine("the Creator claims a released Creator Lock through the API, and no one else can; nothing is claimable before Graduation", async () => {
    const creator = await evmWallet();
    const l = await launchCoin(creator, { lock: { bps: 1_000, cliff: WEEK, unlock: WEEK } });
    await runIndexer();
    const lockAddress = await clients().public.readContract({ address: evm()!.factory, abi: stokerFactoryAbi, functionName: "creatorLockOf", args: [l.poolId] });
    const locked = await lockOf(l.coin);
    expect(locked).toMatchObject({
      chain: "robinhood", coin: l.coin, creator: creator.address, lock: lockAddress, graduatedAt: null, unlockStartsAt: null, unlockEndsAt: null,
      released: "0", claimed: "0", claimable: "0", terms: { bps: 1_000, amount: (10n ** 29n).toString(), cliffSeconds: WEEK, unlockSeconds: WEEK },
    });
    expect(locked.stillLocked).toBe(locked.terms.amount);

    const refused = async (wallet: Address, status: number, message: RegExp) => {
      const res = await post(`/v1/launches/${l.coin}/lock/claim`, { wallet });
      expect(res.status).toBe(status);
      expect(((await res.json()) as { error: string }).error).toMatch(message);
    };
    await refused(creator.address, 409, /^Nothing is released before the coin graduates\.$/);
    await refused(trader.address, 403, /^Only the coin's Creator can claim its Creator Lock\.$/);

    // Graduated by the hold, then the cliff: still nothing until it ends.
    await wait(21);
    await pastTarget(trader, l);
    await wait(3_601);
    await swapExactIn(trader, l, "buy", 10n ** 15n);
    const graduated = await lockOf(l.coin);
    expect(graduated.graduatedAt).not.toBeNull();
    expect(graduated.unlockStartsAt).toBe(new Date(Date.parse(graduated.graduatedAt!) + WEEK * 1000).toISOString());
    expect(graduated.unlockEndsAt).toBe(new Date(Date.parse(graduated.graduatedAt!) + 2 * WEEK * 1000).toISOString());
    await refused(creator.address, 409, /^Nothing is released until /);

    // Half way through the release: the Creator's claim pays what the lock says, to the Creator's wallet.
    await wait(WEEK + WEEK / 2);
    const half = await lockOf(l.coin);
    const onChain = await clients().public.readContract({ address: lockAddress, abi: stokerCreatorLockAbi, functionName: "claimable" });
    expect(BigInt(half.claimable)).toBe(onChain);
    expect(BigInt(half.claimable)).toBeGreaterThanOrEqual(BigInt(half.terms.amount) / 2n);
    await refused(trader.address, 403, /^Only the coin's Creator/);
    const res = await post(`/v1/launches/${l.coin}/lock/claim`, { wallet: creator.address.toLowerCase() });
    expect(res.status).toBe(200);
    const claim = PreparedEvmCreatorLockClaim.parse(await res.json());
    expect(claim.transaction).toMatchObject({ chainId: ROBINHOOD_CHAIN.chainId, to: lockAddress, value: "0" });
    const before = await balanceOf(l.coin, creator.address);
    const receipt = await send(creator, claim.transaction);
    const [claimed] = parseEventLogs({ abi: stokerCreatorLockAbi, logs: receipt.logs, eventName: "Claimed" });
    expect(claimed!.args.amount).toBeGreaterThanOrEqual(BigInt(claim.amount));
    expect((await balanceOf(l.coin, creator.address)) - before).toBe(claimed!.args.amount);
    const after = await lockOf(l.coin);
    expect(after.claimed).toBe(claimed!.args.amount.toString());
    expect(BigInt(after.stillLocked)).toBe(BigInt(after.terms.amount) - claimed!.args.amount);

    // A coin with no lock has none to read.
    const plain = await launchCoin(await evmWallet());
    await runIndexer();
    expect((await get(`/v1/launches/${plain.coin}/lock`)).status).toBe(404);
  });

  mine("the share of a coin's trading outside its Stoker pool, from a Uniswap v2 pair someone opened with it", async () => {
    const opener = await evmWallet(100n);
    const l = await launchCoin(await evmWallet());
    await wait(21);
    await swapExactIn(opener, l, "buy", 10n ** 18n);
    const coins = await balanceOf(l.coin, opener.address);

    // Anyone may open a pool of the coin elsewhere: a v2 pair against WETH, then a trade in it.
    const router = "0x89e5DB8B5aA49aA85AC63f691524311AEB649eba" as Address;
    const routerAbi = parseAbi([
      "function WETH() view returns (address)",
      "function addLiquidityETH(address token, uint256 amountTokenDesired, uint256 amountTokenMin, uint256 amountETHMin, address to, uint256 deadline) payable returns (uint256, uint256, uint256)",
      "function swapExactETHForTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline) payable returns (uint256[])",
    ]);
    const pub = clients().public;
    const wallet = clients().wallet(opener.key);
    const weth = await pub.readContract({ address: router, abi: routerAbi, functionName: "WETH" });
    const deadline = BigInt(Math.floor(Date.now() / 1000)) + 10n ** 9n;
    // Each step's receipt is checked, so a revert names the step it came from and why.
    const landed = async (step: string, hash: Hex) => {
      const receipt = await pub.waitForTransactionReceipt({ hash });
      expect(receipt.status, receipt.status === "success" ? "" : `${step}: ${await whyReverted(hash)}`).toBe("success");
      return receipt;
    };
    await landed("approve", await wallet.writeContract({ address: l.coin, abi: erc20Abi, functionName: "approve", args: [router, coins] }));
    await landed("addLiquidityETH", await wallet.writeContract({ address: router, abi: routerAbi, functionName: "addLiquidityETH", args: [l.coin, coins / 2n, 0n, 0n, opener.address, deadline], value: 10n ** 17n }));
    const buyer = await evmWallet();
    const before = await balanceOf(l.coin, buyer.address);
    // The swap takes a limit of its own, as every swap of the suite does, never viem's bare estimate (#327). A v2 pair
    // writes its two price accumulators on its first change in a second later than its last, both from zero the first
    // time: 45,324 gas that an estimate made in the second the pair was opened leaves out. On that estimate the swap
    // ran out of gas inside the pair whenever a second began between the estimate and its block (CI on PR #318 and on
    // `main`, one local run in three on 2026-11-29). Half as much again, a wallet's margin, covers it.
    const swap = await landed("swapExactETHForTokens", await clients().wallet(buyer.key).writeContract({
      address: router, abi: routerAbi, functionName: "swapExactETHForTokens", args: [0n, [weth, l.coin], buyer.address, deadline], value: 10n ** 16n, gas: SWAP_GAS,
    }));
    const outside = (await balanceOf(l.coin, buyer.address)) - before;
    await runIndexer();

    const read = EvmOutsideTrading.parse(await ok(`/v1/launches/${l.coin}/outside`));
    const trades = (await ok(`/v1/launches/${l.coin}/trades?limit=100`)) as { trades: { baseAmount: string }[] };
    const own = trades.trades.reduce((sum, t) => sum + BigInt(t.baseAmount), 0n);
    expect(read).toMatchObject({ chain: "robinhood", coin: l.coin, venues: ["v2", "v3", "v4"] });
    expect(read.pools).toEqual([{ venue: "v2", pool: expect.stringMatching(/^0x[0-9a-fA-F]{40}$/), pairedWith: weth, coinsTraded: outside.toString(), trades: 1 }]);
    expect(read.life).toEqual({ own: own.toString(), outside: outside.toString(), outsideShare: Number((outside * 1_000_000n) / (outside + own)) / 1_000_000 });
    expect(read.day).toEqual(read.life);
    expect(read.indexedThrough!.block).toBeGreaterThanOrEqual(Number(swap.blockNumber));

    // A coin nobody traded elsewhere shows none, and a run read again writes nothing twice.
    await runIndexer();
    expect(EvmOutsideTrading.parse(await ok(`/v1/launches/${l.coin}/outside`)).life).toEqual(read.life);
    const quiet = await launchCoin(await evmWallet());
    await runIndexer();
    expect(EvmOutsideTrading.parse(await ok(`/v1/launches/${quiet.coin}/outside`))).toMatchObject({ pools: [], life: { outside: "0" } });
  });

  mine("trust figures and the chart's marks: the Snipe Window is the Opening Fee's seconds", async () => {
    const creator = await evmWallet();
    const sniper = await evmWallet(100n);
    const l = await launchCoin(creator, { firstBuy: 10n ** 16n });
    const { receipt } = await swapExactIn(sniper, l, "buy", 10n ** 16n);
    const [launchBlock, buyBlock] = await Promise.all([clients().public.getBlock({ blockNumber: l.receipt.blockNumber }), clients().public.getBlock({ blockNumber: receipt.blockNumber })]);
    // The buy in the very second the Opening Fee ends pays none (the hook charges it while `block.timestamp < launchedAt
    // + duration`), so it is no snipe: the review of PR #307 found it counted. Its block is set to that second, as the
    // test's `wait` moved the fork's clock past the window before.
    const late = await evmWallet();
    const end = launchBlock.timestamp + 20n;
    expect((await clients().public.getBlock({ blockTag: "latest" })).timestamp).toBeLessThan(end);
    await clients().test.setNextBlockTimestamp({ timestamp: end });
    const { receipt: lateReceipt } = await swapExactIn(late, l, "buy", 10n ** 16n);
    expect((await clients().public.getBlock({ blockNumber: lateReceipt.blockNumber })).timestamp).toBe(end);
    await runIndexer();

    const trust = LaunchTrust.parse(await ok(`/v1/launches/${l.coin}/trust`));
    expect(trust).toMatchObject({ chain: "robinhood", mint: l.coin, creator: { address: creator.address, launches: 1, graduated: 0 } });
    expect(trust.creator.firstBuy).not.toBeNull();
    expect(trust.snipers.windowSeconds).toBe(20);
    expect(trust.snipers.windowSlots).toBe(0);
    // The sniper inside the window, never the Creator nor the buyer after it.
    expect(trust.snipers.wallets.map((w) => w.wallet)).toEqual([sniper.address]);
    expect(trust.snipers.wallets[0]).toMatchObject({
      slotsAfterLaunch: Number(receipt.blockNumber - l.receipt.blockNumber), secondsAfterLaunch: Number(buyBlock.timestamp - launchBlock.timestamp), sameAmountAs: 0,
    });

    const from = Number(launchBlock.timestamp) - 3_600;
    const to = Number(launchBlock.timestamp) + 3_600;
    const marks = MarkList.parse(await ok(`/v1/launches/${l.coin}/marks?interval=1m&from=${from}&to=${to}&trades=key&wallet=${late.address.toLowerCase()}`));
    const roles = new Map(marks.trades.map((m) => [m.wallet, m.roles]));
    expect(roles.get(creator.address)).toContain("creator");
    expect(roles.get(sniper.address)).toContain("sniper");
    expect(roles.get(late.address)).toContain("you");
  });

  mine("a Creator's coins on the chain with what each has earned, from the hook's own book", async () => {
    const creator = await evmWallet();
    const trader = await evmWallet(100n);
    const a = await launchCoin(creator);
    const b = await launchCoin(creator);
    await clients().test.increaseTime({ seconds: 21 });
    await clients().test.mine({ blocks: 1 });
    await swapExactIn(trader, a, "buy", 10n ** 17n);
    await swapExactIn(trader, b, "buy", 2n * 10n ** 17n);
    await runIndexer();

    const read = EvmCreatorEarnings.parse(await ok(`/v1/chains/robinhood/creators/${creator.address.toLowerCase()}/earnings`));
    expect(read.wallet).toBe(creator.address);
    expect(read.coins.map((x) => x.coin)).toEqual([a.coin, b.coin]);
    for (const [l, x] of [[a, read.coins[0]!], [b, read.coins[1]!]] as const) {
      expect(x.earned).toBe((await hookView<bigint>("creatorCreditedOf", [l.poolId])).toString());
      expect(BigInt(x.earned)).toBeGreaterThan(0n);
      expect(x).toMatchObject({ pool: l.poolId, destination: "wallet", tier: 1, quote: { chain: "robinhood", mint: NATIVE } });
      expect(x.shareBps).toBe(await hookView<number>("creatorShareOf", [l.poolId]));
    }
    // What the wallet is owed now is the hook's Credit to it, the sum of both coins' while no Payout Call has run.
    const credit = await hookView<bigint>("creditOf", [creator.address, NATIVE]);
    expect(read.owed).toEqual(credit === 0n ? [] : [{ quote: expect.objectContaining({ mint: NATIVE }), amount: credit.toString() }]);

    const nobody = EvmCreatorEarnings.parse(await ok(`/v1/chains/robinhood/creators/${(await evmWallet()).address}/earnings`));
    expect(nobody).toMatchObject({ coins: [], owed: [] });
    expect((await get("/v1/chains/robinhood/creators/not-an-address/earnings")).status).toBe(400);
  });
});

describe.skipIf(!hasEvm)("the contracts, the fees and the Quote Assets of an EVM chain (#256)", () => {
  test("the contracts page's list: every contract of ours with its verified source and its ABI, and Uniswap's beside them", async () => {
    const e = evm()!;
    const list = EvmContractsList.parse(await ok("/v1/contracts"));
    expect(list.chains.map((c) => c.chain)).toEqual(["robinhood"]);
    const chain: EvmChainContracts = list.chains[0]!;
    expect(chain).toMatchObject({ name: "Robinhood Chain", chainId: 4663, explorer: ROBINHOOD_CHAIN.explorer, source: `${ROBINHOOD_CHAIN.explorer}/address/${e.factory}?tab=contract` });
    const byName = new Map(chain.contracts.map((c) => [c.name, c]));
    // The three Creator Earnings Destinations a launch may name are ours too (#257).
    for (const [name, address] of [
      ["StokerFactory", e.factory], ["StokerHook", e.hook], ["QuoteRegistry", e.registry], ["TaxVault", e.taxVault],
      ["HoldersDestination", e.destinations.holders], ["BurnDestination", e.destinations.burn], ["LiquidityDestination", e.destinations.liquidity],
    ] as const) {
      expect(byName.get(name)).toMatchObject({ address, source: `${ROBINHOOD_CHAIN.explorer}/address/${address}?tab=contract`, abi: `/v1/chains/robinhood/contracts/${name}/abi` });
    }
    expect(chain.uniswap.find((u) => u.name === "PoolManager")).toMatchObject({ address: ROBINHOOD_CHAIN.uniswap.poolManager, abi: null });

    // The ABI served is the build's: the factory's has the launch, and the per-coin lock's has the claim.
    const factoryAbi = (await ok("/v1/chains/robinhood/contracts/StokerFactory/abi")) as { type: string; name?: string }[];
    expect(factoryAbi).toEqual(JSON.parse(JSON.stringify(stokerFactoryAbi)));
    const lockAbi = (await ok("/v1/chains/robinhood/contracts/StokerCreatorLock/abi")) as { name?: string }[];
    expect(lockAbi.some((f) => f.name === "claim")).toBe(true);
    expect((await get("/v1/chains/robinhood/contracts/Nothing/abi")).status).toBe(404);
    expect((await get("/v1/chains/solana/contracts/StokerFactory/abi")).status).toBe(404);

    // A list asked for Solana alone names no EVM chain, as a site that shows none asks it.
    expect(EvmContractsList.parse(await ok("/v1/contracts?chains=solana")).chains).toEqual([]);
  });

  test("/v1/platform carries each EVM chain's fees as its contracts have them, and none for a site that names no EVM chain", async () => {
    const e = evm()!;
    // One coin on the chain at least, whose pool's protocol fee is read.
    await launchCoin(await evmWallet());
    await runIndexer();
    const info = PlatformInfo.parse(await ok("/v1/platform"));
    expect(info.evm).toHaveLength(1);
    const fees = info.evm[0]!;
    expect(fees).toMatchObject({ chain: "robinhood", name: "Robinhood Chain", error: null });
    const options = (await ok("/v1/chains/robinhood/launch-options")) as { platformFeeBps: number; openingFee: unknown; taxRatesBps: number[]; quotes: { listing: { referrerFeeCapBps: number } }[] };
    expect(fees.figures).toMatchObject({ platformFeeBps: options.platformFeeBps, openingFee: options.openingFee, taxRatesBps: options.taxRatesBps });
    // The factory's own figures, read from it here.
    const factory = (functionName: string) => clients().public.readContract({ address: e.factory, abi: stokerFactoryAbi, functionName } as never) as Promise<number | bigint>;
    expect(fees.figures!.platformFeeBps).toBe(Number(await factory("platformFeeBps")));
    expect(fees.figures!.openingFee).toEqual({ startBps: Number(await factory("openingFeeStartBps")), seconds: Number(await factory("openingFeeDuration")) });
    const caps = options.quotes.map((q) => q.listing.referrerFeeCapBps);
    expect(fees.figures!.referrerFeeCapBps).toEqual({ min: Math.min(...caps), max: Math.max(...caps) });
    // Uniswap's protocol fee, read on every Stoker pool of the chain.
    expect(fees.figures!.protocolFee.pools).toBeGreaterThan(0);
    expect(fees.figures!.protocolFee.maxPips).toBeGreaterThanOrEqual(0);
    expect(fees.figures!.source).toBe(`${ROBINHOOD_CHAIN.explorer}/address/${e.factory}?tab=contract`);

    expect(PlatformInfo.parse(await ok("/v1/platform?chains=solana")).evm).toEqual([]);
    // Everything Solana's figures were, they still are.
    const solana = PlatformInfo.parse(await ok("/v1/platform?chains=solana"));
    expect({ ...info, evm: [] }).toEqual(solana);
  });

  test("the chain's Quote Assets carry their Quote Risk Labels: a Stock Token's issuer powers, and nothing for the native asset", async () => {
    await listCrwd();
    // The API keeps the chain's Listings a few seconds, so a Listing just written shows within them.
    let list = EvmQuoteAssetList.parse(await ok("/v1/chains/robinhood/quotes"));
    for (let i = 0; i < 20 && !list.quotes.some((q) => q.mint === CRWD); i++) {
      await new Promise((r) => setTimeout(r, 500));
      list = EvmQuoteAssetList.parse(await ok("/v1/chains/robinhood/quotes"));
    }
    expect(list.name).toBe("Robinhood Chain");
    expect(list.quotes[0]).toMatchObject({ mint: NATIVE, native: true, labels: [], explorer: null, stockName: null });
    const crwd = list.quotes.find((q) => q.mint === CRWD)!;
    expect(crwd).toMatchObject({ category: "tokenized_stock", stockName: "Stock Token", explorer: `${ROBINHOOD_CHAIN.explorer}/address/${CRWD}` });
    expect(crwd.multiplier).toMatch(/^\d+$/);
    expect(crwd.labels.map((label) => label.kind)).toEqual(["blocklist", "pausable", "issuer_burn", "upgradeable", "scaled_balance"]);
    // "Stock Token" is the chain's only name for them: nothing a Robinhood Chain asset says calls it tokenized.
    // The words, that is: the category's value `tokenized_stock` is the API's enum, shared with Solana, and never shown.
    const words = list.quotes.flatMap((q) => [q.name, q.stockName, ...q.labels.flatMap((l) => [l.title, l.detail, l.source])]).join(" ");
    expect(words).not.toMatch(/tokeni[sz]ed/i);

    const one = await ok(`/v1/chains/robinhood/quotes/${CRWD.toLowerCase()}`);
    expect(one).toEqual(crwd);
    expect((await get(`/v1/chains/robinhood/quotes/${zeroAddress.replace(/0$/, "1")}`)).status).toBe(404);
  });

});

describe.skipIf(!hasEvm)("an EVM coin's market in SOL and USD (#257)", () => {
  test("once the chain's native asset is priced, a coin paired with it has its market cap and volume in SOL and USD, on the board and its page", async () => {
    const quotes = await fetch(`${env().apiUrl}/v1/operator/jobs/evm-quotes`, { method: "POST", headers: { authorization: `Bearer ${env().operatorToken}` } });
    expect(quotes.status).toBe(200);
    const priceSol = Number(((await quotes.json()) as { summary: { chains: { priced: { asset: string; priceSol: string }[] }[] } }).summary.chains[0]!.priced.find((p) => p.asset === NATIVE)!.priceSol);
    expect(priceSol).toBeGreaterThan(0);
    const l = await launchCoin(await evmWallet());
    await swapExactIn(await evmWallet(), l, "buy", 10n ** 16n);
    await runIndexer();
    const page = (await ok(`/v1/launches/${l.coin}`)) as { market: { marketCap: { quote: number; sol: number | null; usd: number | null }; volume24h: { quote: number; sol: number | null; usd: number | null } } };
    const { marketCap, volume24h } = page.market;
    expect(marketCap.sol).toBeCloseTo(marketCap.quote * priceSol, 9);
    expect(volume24h.sol).toBeCloseTo(volume24h.quote * priceSol, 9);
    expect(marketCap.usd).not.toBeNull();
    expect(marketCap.usd! / marketCap.sol!).toBeGreaterThan(0);
    const board = (await ok(`/v1/launches?chains=robinhood&limit=100`)) as { launches: { mint: string; market: { marketCap: { sol: number | null } } }[] };
    expect(board.launches.find((x) => x.mint === l.coin)!.market.marketCap.sol).toBeCloseTo(marketCap.sol!, 9);
  });
});

describe("a Solana coin answers as before (#256)", () => {
  test("the EVM reads of a coin's page are refused by name for a Solana coin", async () => {
    const list = (await ok("/v1/launches?chain=solana&limit=1")) as { launches: { mint: string }[] };
    const mint = list.launches[0]?.mint ?? "So11111111111111111111111111111111111111112";
    for (const part of ["graduation", "outside"]) expect((await get(`/v1/launches/${mint}/${part}`)).status).toBe(404);
    expect((await get("/v1/chains/solana/quotes")).status).toBe(404);
    expect((await get("/v1/chains/solana/creators/x/earnings")).status).toBe(404);
  });
});
