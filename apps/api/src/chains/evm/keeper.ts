// The Keeper (ADR 0025, ADR 0030, #254): our server wallet on each EVM chain, with no power of its own, making on a
// schedule the calls anyone may make. It records the Graduation of each coin whose Graduation Hold has run its hour with
// no swap to record it (#313), applies each Destination's earnings, makes the Payout Calls that pay every
// Creator, referrer and the Admin their Credits, and makes the Tax Vault's calls that turn each coin's tax into Support
// Liquidity and its Reward Burn. It records nothing on the Ledger itself: the chain's Indexer reads its transactions'
// events as it reads anyone's. Every call is simulated first, and one the contract refuses is a reason in the summary.
// What it spends is bounded (the review of PR #293): nothing is sent while the chain's base fee is above the
// deployment's ceiling, nothing for less than the least worth, no Payout Call in an asset whose issuer has paused it,
// and an owner that refused its Credit rests from the Payout Calls for a wait that doubles with each refusal.
import { encodeFunctionData, parseAbi, type Address, type Hex, type PublicClient, type TransactionReceipt } from "viem";
import { and, asc, desc, eq, gt, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { burnDestinationAbi, distributorAbi, NATIVE, quoteRegistryAbi, stokerHookAbi, stokerKeysAbi, taxVaultAbi } from "@launchpad/evm";
import { evmPostedRoots, evmRoundClaims, evmRounds, graduations, launches, operatorAlerts, trades, type Db } from "@launchpad/db";
import type { Bindings, Config } from "../../env";
import { allPrices, worthOn, type QuotePrice } from "../../fees/value";
import { JobFailure } from "../../jobs";
import { evmChains, ourAddresses, withoutRpcUrl, type EvmChainConfig } from "./config";
import { unlessReverted } from "./indexer";
import { notePayout, resting } from "./refusals";
import { roundTree } from "./merkle";
import { noteClaims } from "./roots";
import { EvmSender, Refused, type Call } from "./sender";

/** Owners one Payout Call pays: each is a transfer, and a call stays far under a block's gas. */
const PAYOUT_BATCH = 50;
/** Holders' claims one Distributor call pays (#255), and the claims one run sends at most. */
const CLAIM_BATCH = 50;
const MAX_CLAIMS = 500;
/** The owners whose Credits one run reads, per asset: the Admin first, the rest in a new order every run. */
const MAX_OWNERS_READ = 400;
/** Coins whose Tax Vault books one run reads unless the deployment sets `maxVaultCoins`: those that traded, the latest to trade first. */
const MAX_VAULT_COINS = 200;
/**
 * Coins whose Graduation one run reads (#313): the deployment's coins that have traded and that the index holds no
 * Graduation for, the latest to trade first. A coin whose hold has run its hour with no swap to record it last traded
 * inside that hour, so a run that keeps its schedule finds it among the latest; the rest have stood under their target.
 */
const MAX_GRADUATION_COINS = 1_000;
/** Coins whose two Graduation reads one Multicall3 call carries. */
const GRADUATION_READ_BATCH = 100;
/** A coin's first day, in which its Opening Fees (ADR 0026) wait for the Tax Vault whatever its type. */
const OPENING_DAY_MS = 86_400_000;
/**
 * The gas one owner of a Payout Call may take at execution, over the call's estimate: the hook's `NATIVE_PAYOUT_GAS`
 * with its 64/63 and the call's overhead for the native asset, and an ERC-20's transfer through the PoolManager, so a
 * recipient that takes more at execution than at the estimate fails its own payment, never the batch's.
 */
const OWNER_GAS = { native: 50_000n * 64n / 63n + 40_000n, erc20: 120_000n };
/** The Keeper's least native balance unless the deployment sets one: 0.01 of the native asset. */
export const keeperMinBalanceOf = (c: EvmChainConfig) => c.keeperMinBalance ?? 10n ** BigInt(c.profile.native.decimals - 2);
/** ERC-8056's and every Stock Token's pause (ADR 0028): read where the asset has it, absent anywhere else. */
const pausableAbi = parseAbi(["function paused() view returns (bool)"]);

export type PoolKey = { currency0: Address; currency1: Address; fee: number; tickSpacing: number; hooks: Address };

export type KeeperRun = {
  chain: string;
  /** Why nothing was done on the chain, when nothing could be. */
  skipped: string | null;
  keeper: Address | null;
  balance: string | null;
  /** Transactions left by earlier runs, settled at the start of this one. */
  settled: { hash: Hex; purpose: string; status: string }[];
  /** Coins whose Graduation Hold had run its hour with no swap to record it, graduated by a call to `graduate` (#313). */
  graduated: { coin: string; hash: Hex }[];
  applied: { coin: string; hash: Hex }[];
  paid: { asset: string; owners: number; hash: Hex }[];
  support: { coin: string; hash: Hex }[];
  burned: { coin: string; hash: Hex }[];
  /** Calls the contracts refused when simulated, with the error each named: nothing was sent for them. */
  refused: { call: string; subject: string; reason: string }[];
  /** Calls not made because one before them has not settled yet. */
  waiting: { call: string; subject: string }[];
  /** What waits, and why: gas above the ceiling, an asset paused, calls worth less than the least. */
  waits: string[];
  /** Owners left out of this run's Payout Calls after refusing their Credit, until their wait is over. */
  resting: string[];
  /** Holders' parts handed from the Tax Vault to the Distributor, and coins bought for holders paid in the coin (#255). */
  holders: { coin: string; call: "passHoldersPart" | "buyForHolders"; hash: Hex }[];
  /** Holders' claims pushed after each round's Round Delay (#255, ADR 0029), a batch a transaction. */
  claimed: { round: number; holders: number; hash: Hex }[];
};

/** The pool key of one of our coins: its currencies in order, no LP fee, the registry's spacing and our hook (ADR 0025). */
export const poolKeyOf = (c: EvmChainConfig, l: { mint: string; quoteMint: string }, tickSpacing: number): PoolKey => {
  const quoteFirst = BigInt(l.quoteMint) < BigInt(l.mint);
  return {
    currency0: (quoteFirst ? l.quoteMint : l.mint) as Address, currency1: (quoteFirst ? l.mint : l.quoteMint) as Address, fee: 0, tickSpacing, hooks: c.hook,
  };
};

/** The EVM chains this API reads, or none and the reason, so one bad setting never stops Solana's jobs. */
export function readableChains(env: Bindings): { chains: EvmChainConfig[]; problem: string | null } {
  try {
    return { chains: evmChains(env), problem: null };
  } catch (e) {
    return { chains: [], problem: (e as Error).message };
  }
}

/**
 * Runs a job's work on every EVM chain, each even if another fails, and throws the failures together after with what
 * every chain did, as the Indexer's runs are made (`runIndexers`).
 */
export async function perChain<T>(env: Bindings, work: (c: EvmChainConfig) => Promise<T>): Promise<{ chains: T[] }> {
  const { chains, problem } = readableChains(env);
  const done: T[] = [];
  const failures: string[] = problem ? [problem] : [];
  for (const c of chains) {
    try {
      done.push(await work(c));
    } catch (e) {
      failures.push(`${c.chain}: ${withoutRpcUrl(e, c).message.split("\n")[0]}`);
    }
  }
  if (failures.length) throw new JobFailure(failures.join("; "), { chains: done });
  return { chains: done };
}

/** The least worth of one call's payment or spending on a chain, in lamports (#254). */
export const keeperLeastOf = (c: EvmChainConfig, cfg: Config) => c.keeperMinLamports ?? cfg.creatorForwardMinLamports;

/** One run of the Keeper on every EVM chain (job `keeper`). */
export const runKeeper = (env: Bindings, cfg: Config, db: Db) => perChain(env, (c) => keepChain(db, cfg, c));

async function keepChain(db: Db, cfg: Config, c: EvmChainConfig): Promise<KeeperRun> {
  const run: KeeperRun = {
    chain: c.chain, skipped: null, keeper: null, balance: null, settled: [], graduated: [], applied: [], paid: [], support: [], burned: [], refused: [], waiting: [], waits: [], resting: [],
    holders: [], claimed: [],
  };
  if (!c.keeperKey) return { ...run, skipped: `no Keeper key: the secret ${c.chain.toUpperCase()}_KEEPER_KEY is not set` };
  const sender = new EvmSender(db, c, c.keeperKey, "keeper");
  const client = sender.client;
  run.keeper = sender.address;
  const settled = await sender.settle();
  run.settled = settled.map((t) => ({ hash: t.hash, purpose: t.purpose, status: t.status }));
  for (const t of settled) if (t.purpose === "payout" && t.receipt) await notePayout(db, c, t.receipt);
  for (const t of settled) if (t.purpose === "claim" && t.receipt) await noteClaims(db, c, client, t.receipt);
  const balance = await client.getBalance({ address: sender.address });
  run.balance = balance.toString();
  await syncKeeperLow(db, c, sender.address, balance);
  const gas = await sender.gas();
  if (gas.above) {
    run.waits.push(`the base fee is ${gas.baseFee} wei, above the ceiling of ${gas.ceiling}: nothing is sent until it falls`);
    return run;
  }
  // Every call here pays out of our contracts, never out of a wallet of ours, and is simulated on the chain as it stands:
  // it reads the latest block, so a Destination's funding is spent in the same run. What the Keeper pays from its own
  // balance, the Volume Rebates, is settled at the chain's `safe` block (`rebates.ts`).
  const blockTag = "latest" as const;
  const tickSpacing = await client.readContract({ address: c.registry, abi: quoteRegistryAbi, functionName: "tickSpacing" });
  const prices = await allPrices(db);
  const least = keeperLeastOf(c, cfg);
  const below: string[] = [];
  /** Whether an amount of an asset is worth one call: at least the least, or of an asset with no price. */
  const worth = (asset: string, amount: bigint) => amount > 0n && (worthOrNull(c, asset, amount, prices) ?? least) >= least;

  /** Simulates and sends one call, recording what became of it. */
  const make = async (purpose: string, subject: string, call: Call, abi: Parameters<EvmSender["simulate"]>[1], done: (hash: Hex, receipt: TransactionReceipt) => unknown, extraGas = 0n) => {
    if (await sender.waiting(purpose, subject)) return void run.waiting.push({ call: purpose, subject });
    try {
      const estimate = await sender.simulate(call, abi);
      const receipt = await sender.send(purpose, subject, extraGas ? { ...call, gas: estimate + extraGas } : call, estimate);
      if (receipt && purpose === "payout") await notePayout(db, c, receipt);
      if (receipt && purpose === "claim") await noteClaims(db, c, client, receipt);
      if (receipt?.status === "success") await done(receipt.transactionHash, receipt);
      else if (receipt) run.refused.push({ call: purpose, subject, reason: `reverted on-chain in ${receipt.transactionHash}` });
      else run.waiting.push({ call: purpose, subject });
    } catch (e) {
      if (e instanceof Refused) return void run.refused.push({ call: purpose, subject, reason: e.reason });
      throw e;
    }
  };

  // 1. Graduation (ADR 0024, #313): a coin whose price has stood at or above its Graduation Target for the Graduation
  // Hold, and that no swap has come to since, is graduated by the call anyone may make, so what starts at Graduation (its
  // Creator Lock's clock, its Active Days, the site's Graduated) never waits on a trade. The hook's own views say which
  // coins: its record holds no Graduation, and the record judged now holds one. The date the hook records is the hold's
  // end, whoever records it and however late. The call moves no asset and pays nobody, so no issuer's pause can refuse it
  // and it has no worth to weigh against the least: each coin takes one in its life, and the gas ceiling above holds.
  for (const l of await graduationDue(client, c, await graduationCoins(db, c), blockTag)) {
    await make("graduate", l.mint, { to: c.hook, data: encodeFunctionData({ abi: stokerHookAbi, functionName: "graduate", args: [l.pool as Hex] }) }, stokerHookAbi, (hash) =>
      run.graduated.push({ coin: l.mint, hash }));
  }

  // 2. Each Destination's earnings, applied to its own coin (#248): this also pays the Destination its own Credits.
  const withRule = await db
    .select()
    .from(launches)
    .where(and(eq(launches.chain, c.chain), eq(launches.factory, c.factory), inArray(launches.earningsDestination, ["holders", "burn", "liquidity"])));
  for (const l of withRule) {
    const key = poolKeyOf(c, l, tickSpacing);
    const destination = l.creatorDestination as Address;
    const waiting = await client.readContract({ address: destination, abi: burnDestinationAbi, functionName: "waitingOf", args: [key], blockTag });
    if (waiting === 0n) continue;
    if (!worth(l.quoteMint, waiting)) {
      below.push(`apply ${l.mint}`);
      continue;
    }
    await make("apply", l.mint, { to: destination, data: encodeFunctionData({ abi: burnDestinationAbi, functionName: "applyEarnings", args: [key] }) }, burnDestinationAbi, (hash) =>
      run.applied.push({ coin: l.mint, hash }));
  }

  // 3. The Payout Calls (ADR 0025): every owner a trade has credited, per asset, the Admin among them.
  const admin = await client.readContract({ address: c.keys, abi: stokerKeysAbi, functionName: "admin", blockTag });
  const ours = new Set(ourAddresses(c));
  const assets = await db.selectDistinct({ quote: launches.quoteMint }).from(launches).where(and(eq(launches.chain, c.chain), eq(launches.factory, c.factory)));
  for (const { quote } of assets) {
    // ADR 0029: no payment in an asset its issuer has paused; every Credit in it would be refused.
    if (quote !== NATIVE && (await unlessReverted(client.readContract({ address: quote as Address, abi: pausableAbi, functionName: "paused" })))) {
      run.waits.push(`${quote} is paused by its issuer: its Payout Calls wait`);
      continue;
    }
    const rest = await resting(db, c, "payout", quote);
    const owners = (await creditedOwners(db, c, quote, admin, ours)).filter((o) => {
      if (!rest.has(o.toLowerCase())) return true;
      run.resting.push(o);
      return false;
    });
    const owed: Address[] = [];
    for (const owner of owners.slice(0, MAX_OWNERS_READ)) {
      const credit = await client.readContract({ address: c.hook, abi: stokerHookAbi, functionName: "creditOf", args: [owner, quote as Address], blockTag });
      if (credit === 0n) continue;
      if (worth(quote, credit)) owed.push(owner);
      else below.push(`payout ${owner}`);
    }
    for (let i = 0; i < owed.length; i += PAYOUT_BATCH) {
      const batch = owed.slice(i, i + PAYOUT_BATCH);
      const call = { to: c.hook, data: encodeFunctionData({ abi: stokerHookAbi, functionName: "payout", args: [quote as Address, batch] }) };
      const perOwner = quote === NATIVE ? OWNER_GAS.native : OWNER_GAS.erc20;
      await make("payout", `${quote}:${i / PAYOUT_BATCH}`, call, stokerHookAbi, (hash) => run.paid.push({ asset: quote, owners: batch.length, hash }), perOwner * BigInt(batch.length));
    }
  }

  // 4. The Tax Vault's calls (ADR 0025, #271): a piece of Support Liquidity and a piece of the burn per coin and run.
  for (const l of await vaultCoins(db, c)) {
    const key = poolKeyOf(c, l, tickSpacing);
    const [[burnPart, supportPart, holdersPart], [burnFunded, supportFunded]] = await Promise.all([
      client.readContract({ address: c.taxVault, abi: taxVaultAbi, functionName: "waiting", args: [key], blockTag }),
      client.readContract({ address: c.taxVault, abi: taxVaultAbi, functionName: "fundedWaiting", args: [key], blockTag }),
    ]);
    if (supportPart + supportFunded > 0n) {
      if (!worth(l.quoteMint, supportPart + supportFunded)) below.push(`support ${l.mint}`);
      else {
        await make("support", l.mint, { to: c.taxVault, data: encodeFunctionData({ abi: taxVaultAbi, functionName: "addSupport", args: [key] }) }, taxVaultAbi, (hash) =>
          run.support.push({ coin: l.mint, hash }));
      }
    }
    if (burnPart + burnFunded > 0n) {
      if (!worth(l.quoteMint, burnPart + burnFunded)) below.push(`burn ${l.mint}`);
      else {
        await make("burn", l.mint, { to: c.taxVault, data: encodeFunctionData({ abi: taxVaultAbi, functionName: "burn", args: [key] }) }, taxVaultAbi, (hash) =>
          run.burned.push({ coin: l.mint, hash }));
      }
    }
    // A Reward Launch's holders' part (ADR 0029, #255): handed to the Distributor as it is when the Payout Asset is the
    // Quote Asset; spent in capped buys of the coin when it is the coin, and the coins bought handed on.
    if (l.taxKind !== "reward") continue;
    const hand = { to: c.taxVault, data: encodeFunctionData({ abi: taxVaultAbi, functionName: "passHoldersPart", args: [key] }) };
    if (l.payout === "coin") {
      if (holdersPart > 0n) {
        if (!worth(l.quoteMint, holdersPart)) below.push(`holders' buy ${l.mint}`);
        else {
          await make("holders-buy", l.mint, { to: c.taxVault, data: encodeFunctionData({ abi: taxVaultAbi, functionName: "buyForHolders", args: [key] }) }, taxVaultAbi, (hash) =>
            run.holders.push({ coin: l.mint, call: "buyForHolders", hash }));
        }
      }
      const bought = (await client.readContract({ address: c.taxVault, abi: taxVaultAbi, functionName: "waiting", args: [key], blockTag }))[3];
      if (bought > 0n) await make("holders", l.mint, hand, taxVaultAbi, (hash) => run.holders.push({ coin: l.mint, call: "passHoldersPart", hash }));
    } else if (holdersPart > 0n) {
      if (!worth(l.quoteMint, holdersPart)) below.push(`holders ${l.mint}`);
      else await make("holders", l.mint, hand, taxVaultAbi, (hash) => run.holders.push({ coin: l.mint, call: "passHoldersPart", hash }));
    }
  }

  // 5. The holders' claims of every round past its Round Delay (ADR 0029, #255), each round's in batches: only a root
  // the index reproduced and nobody cancelled is paid, and each holder's payment in a batch is made on its own, so one
  // the asset refuses waits for its own retry and stops nobody. A holder may always claim for themselves.
  const chainNow = new Date(Number((await client.getBlock({ blockTag: "latest" })).timestamp) * 1000);
  const due = await db
    .select({ round: evmRounds })
    .from(evmRounds)
    .innerJoin(evmPostedRoots, and(eq(evmPostedRoots.chain, evmRounds.chain), eq(evmPostedRoots.distributor, evmRounds.distributor), eq(evmPostedRoots.round, evmRounds.round)))
    .where(and(
      eq(evmRounds.chain, c.chain), eq(evmRounds.distributor, c.distributor), inArray(evmRounds.status, ["delay", "paying"]), lte(evmRounds.payableAt, chainNow),
      eq(evmPostedRoots.verdict, "matches"), isNull(evmPostedRoots.cancelledAt), sql`lower(${evmPostedRoots.root}) = lower(${evmRounds.root})`,
    ))
    .orderBy(asc(evmRounds.payableAt));
  let budget = MAX_CLAIMS;
  for (const { round: r } of due) {
    if (r.status === "delay") await db.update(evmRounds).set({ status: "paying" }).where(and(eq(evmRounds.id, r.id), eq(evmRounds.status, "delay")));
    if (r.asset !== NATIVE && (await unlessReverted(client.readContract({ address: r.asset as Address, abi: pausableAbi, functionName: "paused" })))) {
      run.waits.push(`${r.asset} is paused by its issuer: round ${r.round}'s claims wait`);
      continue;
    }
    if (budget <= 0) break;
    const all = await db.select().from(evmRoundClaims).where(eq(evmRoundClaims.roundId, r.id));
    const owed = all
      .filter((x) => x.status === "owed" && (!x.retryAt || x.retryAt <= chainNow))
      .sort((x, y) => (x.wallet.toLowerCase() < y.wallet.toLowerCase() ? -1 : 1))
      .slice(0, budget);
    budget -= owed.length;
    const { proofOf } = roundTree(c.profile.chainId, c.distributor, r.round!, r.mint as Address, all.map((x) => ({ wallet: x.wallet, amount: BigInt(x.amount) })));
    const perClaim = r.asset === NATIVE ? OWNER_GAS.native : OWNER_GAS.erc20;
    for (let i = 0; i < owed.length; i += CLAIM_BATCH) {
      const batch = owed.slice(i, i + CLAIM_BATCH);
      const claims = batch.map((x) => ({ round: BigInt(r.round!), holder: x.wallet as Address, amount: BigInt(x.amount), proof: proofOf.get(x.wallet.toLowerCase())! }));
      const call = { to: c.distributor, data: encodeFunctionData({ abi: distributorAbi, functionName: "claim", args: [claims] }) };
      await make("claim", `${r.id}:${i / CLAIM_BATCH}`, call, distributorAbi, (hash) => run.claimed.push({ round: r.round!, holders: batch.length, hash }), perClaim * BigInt(batch.length));
    }
  }
  if (below.length) run.waits.push(`${below.length} call${below.length === 1 ? "" : "s"} worth less than the least of ${least} lamports wait: ${below.slice(0, 20).join(", ")}`);
  return run;
}

const worthOrNull = (c: EvmChainConfig, asset: string, amount: bigint, prices: Map<string, QuotePrice>) => worthOn(c.chain, asset, amount, prices);

/** The coins whose Graduation a run reads (#313): those of the deployment that have traded and that the index has not seen graduate. */
function graduationCoins(db: Db, c: EvmChainConfig) {
  const lastTrade = sql`(select max(${trades.slot}) from ${trades} where ${trades.mint} = ${launches.mint})`;
  return db
    .select({ mint: launches.mint, pool: launches.pool })
    .from(launches)
    .leftJoin(graduations, and(eq(graduations.chain, launches.chain), eq(graduations.mint, launches.mint)))
    .where(and(eq(launches.chain, c.chain), eq(launches.factory, c.factory), isNull(graduations.mint), sql`${lastTrade} is not null`))
    .orderBy(desc(lastTrade))
    .limit(MAX_GRADUATION_COINS);
}

/**
 * The coins among `coins` whose Graduation a call to `graduate` would record now (#313), by the hook's own views: no
 * Graduation recorded (`graduationOf`), and one recorded by the record judged against the price standing now
 * (`graduationNow`). A coin graduated on the chain that the index has not read yet is passed over, never refused.
 */
async function graduationDue(client: PublicClient, c: EvmChainConfig, coins: { mint: string; pool: string }[], blockTag: "latest") {
  const due: { mint: string; pool: string }[] = [];
  for (let i = 0; i < coins.length; i += GRADUATION_READ_BATCH) {
    const batch = coins.slice(i, i + GRADUATION_READ_BATCH);
    const reads = (await client.multicall({
      multicallAddress: c.profile.multicall3,
      allowFailure: false,
      blockTag,
      contracts: batch.flatMap((l) => (["graduationOf", "graduationNow"] as const).map((functionName) => ({ address: c.hook, abi: stokerHookAbi, functionName, args: [l.pool as Hex] }) as const)),
    })) as { graduatedAt: bigint }[];
    batch.forEach((l, j) => {
      if (reads[2 * j]!.graduatedAt === 0n && reads[2 * j + 1]!.graduatedAt !== 0n) due.push(l);
    });
  }
  return due;
}

/**
 * Everyone a trade in an asset may have credited (ADR 0025): the Admin, every coin's Creator Earnings Destination that
 * is a wallet (a Destination contract pulls its own when it applies its earnings), and every referrer a trade named.
 * Never one of our own contracts. The Admin comes first and the rest in a new order every run, so no owner is always
 * past the run's reading limit.
 */
async function creditedOwners(db: Db, c: EvmChainConfig, quote: string, admin: Address, ours: Set<string>): Promise<Address[]> {
  const [creators, referrers] = await Promise.all([
    db
      .selectDistinct({ owner: launches.creatorDestination })
      .from(launches)
      .where(and(eq(launches.chain, c.chain), eq(launches.factory, c.factory), eq(launches.quoteMint, quote), eq(launches.earningsDestination, "wallet"))),
    db
      .selectDistinct({ owner: trades.referrer })
      .from(trades)
      .innerJoin(launches, eq(launches.mint, trades.mint))
      .where(and(eq(trades.chain, c.chain), eq(launches.factory, c.factory), eq(launches.quoteMint, quote), sql`${trades.referrer} is not null`)),
  ]);
  const others = new Map<string, Address>();
  for (const r of [...creators, ...referrers]) if (r.owner && r.owner.toLowerCase() !== admin.toLowerCase()) others.set(r.owner.toLowerCase(), r.owner as Address);
  const shuffled = [...others].filter(([k]) => !ours.has(k)).map(([, a]) => a);
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = crypto.getRandomValues(new Uint32Array(1))[0]! % (i + 1);
    [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!];
  }
  return [admin, ...shuffled];
}

/**
 * The coins whose Tax Vault books a run reads: every Reward Launch and Stoke Launch, every coin whose earnings fund its
 * burn or its Support Liquidity, and every coin in its first day, whose Opening Fees wait whatever its type; only those
 * that have traded, since a coin's tax and Opening Fees come from its trades alone, the latest to trade first, so a coin
 * that never traded never takes a busy one's place (the review of PR #293).
 */
function vaultCoins(db: Db, c: EvmChainConfig) {
  const lastTrade = sql`(select max(${trades.slot}) from ${trades} where ${trades.mint} = ${launches.mint})`;
  return db
    .select({ mint: launches.mint, quoteMint: launches.quoteMint, taxKind: launches.taxKind, payout: launches.rewardPayout })
    .from(launches)
    .where(and(
      eq(launches.chain, c.chain), eq(launches.factory, c.factory), sql`${lastTrade} is not null`,
      or(sql`${launches.taxKind} is not null`, inArray(launches.earningsDestination, ["burn", "liquidity"]), gt(launches.createdAt, new Date(Date.now() - OPENING_DAY_MS))),
    ))
    .orderBy(desc(lastTrade))
    .limit(c.maxVaultCoins ?? MAX_VAULT_COINS);
}

/**
 * The chain's one alert for a Keeper running low (#254): raised while its native balance is under the deployment's
 * least, which also stops the chain's Volume Rebates, and resolved once the owner has funded it again.
 */
async function syncKeeperLow(db: Db, c: EvmChainConfig, keeper: Address, balance: bigint) {
  const leastBalance = keeperMinBalanceOf(c);
  const alert = and(eq(operatorAlerts.kind, "keeper_low"), eq(operatorAlerts.subject, c.chain));
  if (balance >= leastBalance) return void (await db.update(operatorAlerts).set({ resolvedAt: sql`now()` }).where(and(alert, sql`${operatorAlerts.resolvedAt} is null`)));
  const message = `${c.profile.name}'s Keeper ${keeper} holds ${balance} raw units of ${c.profile.native.symbol}, under the ${leastBalance} it needs: it pays no Volume Rebate until it is funded, and its gas runs out after.`;
  await db
    .insert(operatorAlerts)
    .values({ kind: "keeper_low", subject: c.chain, message })
    .onConflictDoUpdate({
      target: [operatorAlerts.kind, operatorAlerts.subject],
      set: { message, raisedAt: sql`case when ${operatorAlerts.resolvedAt} is null then ${operatorAlerts.raisedAt} else now() end`, notifiedAt: sql`case when ${operatorAlerts.resolvedAt} is null then ${operatorAlerts.notifiedAt} else null end`, resolvedAt: null },
    });
}
