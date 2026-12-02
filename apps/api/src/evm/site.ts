import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { and, asc, eq } from "drizzle-orm";
import { getAddress, keccak256, toHex, type Abi, type Address, type Hex } from "viem";
import {
  ChainsParam, type Chain, type EvmChainContracts, type EvmChainFees, type EvmContract, type EvmContractsList, type EvmCreatorEarnings, type EvmQuoteAsset,
  type EvmQuoteAssetList, type QuoteLabel, type QuoteRef,
} from "@launchpad/contract";
import {
  burnDestinationAbi, checksum, distributorAbi, holdersDestinationAbi, liquidityDestinationAbi, NATIVE, quoteRegistryAbi, stokerCoinAbi, stokerCreatorLockAbi, stokerFactoryAbi, stokerHookAbi, stokerKeysAbi, taxVaultAbi,
  type EvmChainProfile,
} from "@launchpad/evm";
import { evmQuoteAssets, launches, launchMetadata, type Db } from "@launchpad/db";
import { evmChains, withoutRpcUrl, type EvmChainConfig } from "../chains/evm/config";
import { evmClient } from "../chains/evm/indexer";
import { evmQuoteRef } from "../chains/evm/quotes";
import { canonicalAddress } from "../chains/address";
import type { AppEnv } from "../env";
import { evmContext, reading, type EvmContext } from "./context";
import { chainOptions } from "./options";
import { blockTimeRead, readTogether, slot0Read, type Read } from "./tradeReads";
import { evmGraduationHold, viewCall } from "./coinReads";
import { evmOutsideTrading } from "./outside";

/**
 * What the site shows of an EVM chain beyond one coin (#256): the contracts and their ABIs (story 44), each chain's fee
 * figures read from its contracts for `/fees` (story 38), the Quote Assets with their Quote Risk Labels (story 41), and
 * what a Creator's coins have earned there (story 19). Every figure is read from the chain or from what its Indexer
 * wrote, never a constant.
 */
export const evmSiteRoutes = new Hono<AppEnv>();

/** The chain's explorer page of a contract, where its verified source is read. */
const sourceOf = (profile: EvmChainProfile, address: Address) => `${profile.explorer}/address/${address}?tab=contract`;

/** The EVM chains a request names (`?chains=`), or every EVM chain this deployment reads; a deployment that cannot be read reads none, never failing Solana's answer. */
function namedChains(c: Context<AppEnv>): EvmChainConfig[] {
  const named = ChainsParam.safeParse(c.req.query("chains"));
  if (!named.success) throw new HTTPException(400, { message: named.error.issues[0]?.message ?? "invalid chains" });
  let all: EvmChainConfig[];
  try {
    all = evmChains(c.env);
  } catch (e) {
    console.error(`EVM_DEPLOYMENTS cannot be read: ${(e as Error).message}`);
    return [];
  }
  return named.data ? all.filter((x) => named.data!.includes(x.chain as Chain)) : all;
}

// ---------------------------------------------------------------------------------------------------------- contracts

/** Our contracts that every deployment has, with their ABIs from the contracts' own build and what each does. */
const OURS: { name: string; address: (x: EvmChainConfig) => Address; abi: Abi; role: string }[] = [
  { name: "StokerFactory", address: (x) => x.factory, abi: stokerFactoryAbi as Abi, role: "Launches a coin: creates it, opens its pool and places the whole sold supply in it, locked." },
  { name: "StokerHook", address: (x) => x.hook, abi: stokerHookAbi as Abi, role: "Sits in every coin's pool: takes the fees and the tax in each trade, records each share as a Credit, and records Graduation." },
  { name: "QuoteRegistry", address: (x) => x.registry, abi: quoteRegistryAbi as Abi, role: "Lists the Quote Assets a coin can be paired with, each with its start price, Graduation multiple and Referrer Fee cap." },
  { name: "StokerKeys", address: (x) => x.keys, abi: stokerKeysAbi as Abi, role: "Names the Admin and the three server keys, each handed over in two steps." },
  { name: "TaxVault", address: (x) => x.taxVault, abi: taxVaultAbi as Abi, role: "Receives each coin's tax and Opening Fee and turns them into the Reward Burn, Support Liquidity and the holders' part." },
  { name: "Distributor", address: (x) => x.distributor, abi: distributorAbi as Abi, role: "Holds each coin's tax for its holders and pays each Reward Round, never more than that coin's own." },
  // The three Creator Earnings Destinations a launch may name (#248): every deployment has them, and the contracts
  // page listed none until the rehearsal (#257).
  { name: "HoldersDestination", address: (x) => x.destinations.holders, abi: holdersDestinationAbi as Abi, role: "Takes the Creator earnings of a coin that pays them to its holders, and hands them to the Distributor, which pays them in Reward Rounds." },
  { name: "BurnDestination", address: (x) => x.destinations.burn, abi: burnDestinationAbi as Abi, role: "Takes the Creator earnings of a coin that buys itself back, and hands them to the Tax Vault, which buys the coin and burns it." },
  { name: "LiquidityDestination", address: (x) => x.destinations.liquidity, abi: liquidityDestinationAbi as Abi, role: "Takes the Creator earnings of a coin that deepens its pool, and hands them to the Tax Vault as Support Liquidity, locked for good." },
];
/** The contracts every Launch gets one of its own: their ABIs, with no address of their own on the list. */
const PER_COIN: { name: string; abi: Abi }[] = [
  { name: "StokerCoin", abi: stokerCoinAbi as Abi },
  { name: "StokerCreatorLock", abi: stokerCreatorLockAbi as Abi },
];

function contractsOf(x: EvmChainConfig): EvmChainContracts {
  const p = x.profile;
  const abiPath = (name: string) => `/v1/chains/${x.chain}/contracts/${name}/abi`;
  const ours: EvmContract[] = OURS.map((o) => ({ name: o.name, role: o.role, address: o.address(x), source: sourceOf(p, o.address(x)), abi: abiPath(o.name) }));
  const u = p.uniswap;
  const uniswap: EvmContract[] = [
    { name: "PoolManager", role: "Uniswap v4's one contract that holds every pool, ours among them.", address: u.poolManager },
    { name: "StateView", role: "Uniswap's read of a pool's price and protocol fee.", address: u.stateView },
    { name: "V4Quoter", role: "Uniswap's quote of a swap, which the site's quotes run.", address: u.v4Quoter },
    { name: "UniversalRouter", role: "Uniswap's router a trade on the site is sent through.", address: u.universalRouter },
    { name: "Permit2", role: "Uniswap's approvals, which a trade paid in a token spends.", address: u.permit2 },
  ].map((e) => ({ ...e, source: sourceOf(p, e.address), abi: null }));
  return { chain: x.chain, name: p.name, chainId: p.chainId, explorer: p.explorer, source: sourceOf(p, x.factory), contracts: ours, uniswap };
}

/** GET /v1/contracts: every EVM chain's contracts with their verified source and ABIs (story 44). */
evmSiteRoutes.get("/contracts", (c) => {
  const body: EvmContractsList = { chains: namedChains(c).map(contractsOf) };
  return c.json(body);
});

/** GET /v1/chains/:chain/contracts/:name/abi: one of our contracts' ABI as JSON, from the contracts' own build. */
evmSiteRoutes.get("/chains/:chain/contracts/:name/abi", (c) => {
  evmContext(c, c.req.param("chain"));
  const name = c.req.param("name");
  const abi = [...OURS, ...PER_COIN].find((o) => o.name === name)?.abi;
  if (!abi) return c.json({ error: `no contract of ours is called ${name}` }, 404);
  c.header("cache-control", "public, max-age=300");
  return c.json(abi);
});

// ---------------------------------------------------------------------------------------------------------- a coin's page

const EVM_COIN = /^0x[0-9a-fA-F]{40}$/;

/** GET /v1/launches/:coin/graduation: an EVM coin's Graduation Hold (ADR 0024); a Solana coin's progress is its curve, on the coin itself. */
evmSiteRoutes.get("/launches/:coin/graduation", async (c) => {
  if (!EVM_COIN.test(c.req.param("coin"))) return c.json({ error: "a Solana coin's Graduation is its curve's: read `curve` on the coin" }, 404);
  c.header("cache-control", "no-store");
  return c.json(await evmGraduationHold(c, c.req.param("coin")));
});

/** GET /v1/launches/:coin/outside: the share of an EVM coin's trading outside its Stoker pool (ADR 0025); a Solana coin has none to show. */
evmSiteRoutes.get("/launches/:coin/outside", async (c) => {
  if (!EVM_COIN.test(c.req.param("coin"))) return c.json({ error: "trading outside a coin's own pool is shown for coins on EVM chains" }, 404);
  return c.json(await evmOutsideTrading(c, c.req.param("coin")));
});

// ---------------------------------------------------------------------------------------------------------- fees

/** How long a chain's fee figures are kept in the Worker's memory: each answer is a few reads, and `/v1/platform` is asked by every page. */
const FEES_MS = 30_000;
const keptFees = new Map<string, { at: number; loading: Promise<EvmChainFees> }>();
/** Pools read per `eth_call` for the protocol fee. */
const POOLS_PER_CALL = 200;

async function readFees(db: Db, x: EvmContext): Promise<EvmChainFees> {
  const { config } = x;
  try {
    const options = await chainOptions(db, x);
    const caps = options.body.quotes.map((q) => q.listing.referrerFeeCapBps);
    const pools = (await db.select({ pool: launches.pool }).from(launches).where(eq(launches.chain, config.chain))).map((p) => p.pool as Hex);
    let withFee = 0;
    let maxPips = 0;
    for (let i = 0; i < pools.length; i += POOLS_PER_CALL) {
      const chunk = pools.slice(i, i + POOLS_PER_CALL);
      const answers = await readTogether(x, Object.fromEntries(chunk.map((p) => [p, slot0Read(x, p)])) as Record<string, Read<{ sqrtPriceX96: bigint; protocolFee: number }>>);
      for (const a of Object.values(answers)) {
        if (!a?.ok) throw new Error("a pool's protocol fee could not be read");
        // Twelve bits each way, in pips: the lower for a swap of currency0 for currency1, the upper the other way.
        const fee = Math.max(a.value.protocolFee & 0xfff, a.value.protocolFee >> 12);
        if (fee > 0) withFee++;
        maxPips = Math.max(maxPips, fee);
      }
    }
    return {
      chain: config.chain, name: config.profile.name, error: null,
      figures: {
        platformFeeBps: options.body.platformFeeBps,
        referrerFeeCapBps: caps.length ? { min: Math.min(...caps), max: Math.max(...caps) } : null,
        taxRatesBps: options.body.taxRatesBps,
        openingFee: options.body.openingFee,
        protocolFee: { pools: pools.length, withFee, maxPips },
        source: options.body.contracts.source,
        readAt: new Date().toISOString(),
      },
    };
  } catch (e) {
    console.error(`${config.chain}'s fee figures could not be read: ${withoutRpcUrl(e, config).message}`);
    return { chain: config.chain, name: config.profile.name, figures: null, error: `${config.profile.name} could not be read just now.` };
  }
}

/** Each named EVM chain's fee figures, for `GET /v1/platform`; a chain that cannot be read is listed with no figures. */
export async function evmPlatformFees(c: Context<AppEnv>): Promise<EvmChainFees[]> {
  const db = c.get("db");
  return Promise.all(
    namedChains(c).map((config) => {
      const key = `${config.chain}:${config.factory}`;
      const hit = keptFees.get(key);
      if (hit && Date.now() - hit.at < FEES_MS) return hit.loading;
      const loading = readFees(db, { config, client: evmClient(config) });
      keptFees.set(key, { at: Date.now(), loading });
      // A failed read is not kept: the next request tries the chain again.
      void loading.then((f) => (f.figures ? undefined : keptFees.delete(key)));
      return loading;
    }),
  );
}

// ---------------------------------------------------------------------------------------------------------- Quote Assets

/** ERC-1967's slots: an implementation (a plain or UUPS proxy) and a beacon. */
const IMPLEMENTATION_SLOT = toHex(BigInt(keccak256(toHex("eip1967.proxy.implementation"))) - 1n, { size: 32 });
const BEACON_SLOT = toHex(BigInt(keccak256(toHex("eip1967.proxy.beacon"))) - 1n, { size: 32 });

/**
 * The issuers' powers over assets the research read on the chain itself, each kept with where it was read; an asset
 * whose powers no one read gets the reads every asset gets and a label that says the rest is unread.
 *
 * Robinhood Chain's Stock Tokens are all beacon proxies of one beacon, so a Stock Token is known by that beacon in its
 * ERC-1967 slot (docs/evm/research/robinhood-chain.md, #232): the issuer can block any address from sending, receiving or
 * approving it, pause one or all of them, burn from any address and rewrite all 205 at once. USDG's powers are from
 * docs/evm/research/quote-assets-and-rehearsal.md (#249).
 */
const RESEARCH_232 = "the asset's contract on the chain (docs/evm/research/robinhood-chain.md)";
const RESEARCH_249 = "the asset's contract on the chain (docs/evm/research/quote-assets-and-rehearsal.md)";
const STOCK_TOKEN_BEACONS: Partial<Record<Chain, Address[]>> = { robinhood: ["0xe10B6f6B275De231345c20D14Ab812DB62151B00"] };
const KNOWN_POWERS: Partial<Record<Chain, Record<string, { labels: QuoteLabel[] }>>> = {
  robinhood: {
    "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168": {
      labels: [
        label("freeze", "Can freeze wallets", "Its issuer, Paxos, can freeze any address: a frozen address can neither send nor receive it, and a frozen router or pool manager stops every trade through it.", RESEARCH_249),
        label("issuer_burn", "Can burn a frozen wallet's balance", "Its issuer can burn the whole balance of an address it has frozen.", RESEARCH_249),
        label("pausable", "Can pause all transfers", "Its issuer can pause every transfer at once, which stops every trade of a coin paired with it.", RESEARCH_249),
        label("upgradeable", "Upgradeable by its issuer", "Its issuer can replace its code after a 24-hour timelock.", RESEARCH_249),
      ],
    },
  },
};

function label(kind: QuoteLabel["kind"], title: string, detail: string, source: string, severity: QuoteLabel["severity"] = "caution"): QuoteLabel {
  return { kind, severity, title, detail, source };
}

function stockTokenLabels(name: string): QuoteLabel[] {
  return [
    label("blocklist", "Can block wallets", `Its issuer can block any address from sending, receiving or approving it, and a ${name} on a blocked address cannot move.`, RESEARCH_232),
    label("pausable", "Can pause all transfers", `Its issuer can pause it, or every ${name} at once, which stops every trade of a coin paired with it.`, RESEARCH_232),
    label("issuer_burn", "Can burn from any wallet", "Its issuer can burn it from any address without the holder's consent, the pool manager's included.", RESEARCH_232),
    label("upgradeable", "Upgradeable by its issuer", `One beacon holds the code of every ${name}, and its issuer can rewrite all of them at once.`, RESEARCH_232),
  ];
}

const multiplierLabel = (multiplier: string) =>
  label("scaled_balance", "Shown through a multiplier", `Its amounts are shown as its raw units times its multiplier in force, ${Number(BigInt(multiplier) / 10n ** 12n) / 1e6} now, which a corporate action can change.`, "the asset's own uiMultiplier()", "info");

const keptLabels = new Map<string, { at: number; labels: QuoteLabel[] }>();
const LABELS_MS = 10 * 60_000;

/** An asset's Quote Risk Labels: what is known of its issuer's powers, else what its contract shows, and its multiplier. */
async function labelsOf(x: EvmContext, row: typeof evmQuoteAssets.$inferSelect, stockName: string | null): Promise<QuoteLabel[]> {
  if (row.address === NATIVE) return [];
  const key = `${x.config.chain}:${row.address}`;
  const hit = keptLabels.get(key);
  if (hit && Date.now() - hit.at < LABELS_MS) return hit.labels;
  const address = row.address as Address;
  const [beacon, implementation, paused] = await Promise.all([
    x.client.getStorageAt({ address, slot: BEACON_SLOT }),
    x.client.getStorageAt({ address, slot: IMPLEMENTATION_SLOT }),
    x.client.readContract({ address, abi: [{ type: "function", name: "paused", stateMutability: "view", inputs: [], outputs: [{ type: "bool" }] }], functionName: "paused" }).then(() => true, () => false),
  ]);
  const slotAddress = (word: Hex | undefined) => (word && BigInt(word) !== 0n ? getAddress(`0x${word.slice(-40)}`) : null);
  const beaconAddress = slotAddress(beacon);
  const known = KNOWN_POWERS[x.config.chain as Chain]?.[checksum(row.address)];
  let labels: QuoteLabel[];
  if (beaconAddress && STOCK_TOKEN_BEACONS[x.config.chain as Chain]?.some((b) => b.toLowerCase() === beaconAddress.toLowerCase())) labels = stockTokenLabels(stockName ?? "token");
  else if (known) labels = known.labels;
  else {
    labels = [];
    if (paused) labels.push(label("pausable", "Can pause transfers", "Its contract can be paused, which stops every trade of a coin paired with it.", "the asset's own paused()"));
    if (beaconAddress || slotAddress(implementation)) labels.push(label("upgradeable", "Upgradeable", "Its contract is a proxy whose code can be replaced by whoever controls it.", "the asset's ERC-1967 slots"));
    labels.push(label("unchecked", "Issuer's powers not checked", "Nobody has read who can block, pause, burn or rewrite this asset, so any of those powers may exist.", "Stoker's own records"));
  }
  if (row.multiplier) labels.push(multiplierLabel(row.multiplier));
  keptLabels.set(key, { at: Date.now(), labels });
  return labels;
}

async function quoteAssetsOf(c: Context<AppEnv>, x: EvmContext): Promise<EvmQuoteAssetList> {
  const db = c.get("db");
  const options = await chainOptions(db, x);
  const rows = new Map(
    (await db.select().from(evmQuoteAssets).where(eq(evmQuoteAssets.chain, x.config.chain))).map((r) => [checksum(r.address), r] as const),
  );
  const quotes: EvmQuoteAsset[] = await reading(x, () =>
    Promise.all(
      options.body.quotes.map(async (q) => {
        const row = rows.get(checksum(q.mint)) ?? null;
        const stock = q.category === "tokenized_stock" ? options.body.stockName : null;
        return {
          ...q,
          stockName: stock,
          explorer: q.native ? null : `${x.config.profile.explorer}/address/${q.mint}`,
          labels: row ? await labelsOf(x, row, options.body.stockName) : [],
        };
      }),
    ),
  );
  return { chain: x.config.chain, name: x.config.profile.name, quotes };
}

/** GET /v1/chains/:chain/quotes: the chain's listed Quote Assets with their labels, the native asset first. */
evmSiteRoutes.get("/chains/:chain/quotes", async (c) => {
  const x = evmContext(c, c.req.param("chain"));
  return c.json(await quoteAssetsOf(c, x));
});

/** GET /v1/chains/:chain/quotes/:address: one listed Quote Asset; 404 for one the registry does not list. */
evmSiteRoutes.get("/chains/:chain/quotes/:address", async (c) => {
  const x = evmContext(c, c.req.param("chain"));
  const address = c.req.param("address");
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return c.json({ error: "not an address" }, 400);
  const list = await quoteAssetsOf(c, x);
  const quote = list.quotes.find((q) => q.mint.toLowerCase() === address.toLowerCase());
  if (!quote) return c.json({ error: "quote asset not found" }, 404);
  return c.json(quote);
});

// ---------------------------------------------------------------------------------------------------------- Creator Earnings

const hookRead = (hook: Address, functionName: "creatorCreditedOf" | "creatorTierOf" | "creatorShareOf", pool: Hex) => viewCall<bigint | number>(hook, stokerHookAbi as Abi, functionName, [pool]);
const creditRead = (hook: Address, owner: Address, asset: Address) => viewCall<bigint>(hook, stokerHookAbi as Abi, "creditOf", [owner, asset]);

/** GET /v1/chains/:chain/creators/:wallet/earnings: the wallet's coins on the chain with what each has earned, from the hook's own book. */
evmSiteRoutes.get("/chains/:chain/creators/:wallet/earnings", async (c) => {
  const x = evmContext(c, c.req.param("chain"));
  const raw = c.req.param("wallet");
  if (!/^0x[0-9a-fA-F]{40}$/.test(raw)) return c.json({ error: "not an EVM address" }, 400);
  const wallet = canonicalAddress(raw) as Address;
  const db = c.get("db");
  const coins = await db
    .select({ launch: launches, quote: evmQuoteAssets, metadata: launchMetadata.id })
    .from(launches)
    .innerJoin(evmQuoteAssets, and(eq(evmQuoteAssets.chain, launches.chain), eq(evmQuoteAssets.address, launches.quoteMint)))
    .leftJoin(launchMetadata, eq(launchMetadata.id, launches.mint))
    .where(and(eq(launches.chain, x.config.chain), eq(launches.creator, wallet)))
    .orderBy(asc(launches.createdAt));
  const assets = [...new Map(coins.map((r) => [r.quote.address, r.quote])).values()];
  const reads: Record<string, Read<unknown>> = { time: blockTimeRead(x) };
  for (const { launch } of coins) {
    const pool = launch.pool as Hex;
    reads[`earned:${pool}`] = hookRead(x.config.hook, "creatorCreditedOf", pool);
    reads[`tier:${pool}`] = hookRead(x.config.hook, "creatorTierOf", pool);
    reads[`share:${pool}`] = hookRead(x.config.hook, "creatorShareOf", pool);
  }
  for (const a of assets) reads[`owed:${a.address}`] = creditRead(x.config.hook, wallet, a.address as Address);
  const [answers, block] = await reading(x, () => Promise.all([readTogether(x, reads), x.client.getBlockNumber()]));
  const got = <T>(name: string): T => {
    const a = answers[name] as { ok: boolean; value?: T } | null;
    if (!a?.ok) throw new HTTPException(503, { message: `${x.config.profile.name} could not be read just now. Try again.` });
    return a.value as T;
  };
  const ref = (q: typeof evmQuoteAssets.$inferSelect): QuoteRef => evmQuoteRef(q);
  const body: EvmCreatorEarnings = {
    chain: x.config.chain,
    wallet,
    coins: coins.map(({ launch, quote, metadata }) => ({
      coin: launch.mint, name: launch.name, symbol: launch.symbol, image: metadata ? `${c.get("cfg").publicApiUrl}/metadata/${launch.mint}/image` : null, pool: launch.pool, quote: ref(quote), destination: launch.earningsDestination,
      earned: got<bigint>(`earned:${launch.pool}`).toString(), tier: Number(got<number>(`tier:${launch.pool}`)), shareBps: Number(got<number>(`share:${launch.pool}`)),
    })),
    owed: assets.map((a) => ({ quote: ref(a), amount: got<bigint>(`owed:${a.address}`).toString() })).filter((o) => o.amount !== "0"),
    asOf: new Date(Number(got<bigint>("time")) * 1000).toISOString(),
    block: Number(block),
  };
  return c.json(body);
});

