import type { Context } from "hono";
import { and, desc, eq, gt, sql } from "drizzle-orm";
import { decodeEventLog, getAddress, parseAbi, toEventSelector, zeroAddress, type Address, type Hex, type Log, type PublicClient } from "viem";
import type { EvmOutsideTrading, OutsideVenue } from "@launchpad/contract";
import { chainCursors, evmOutsideCursors, evmOutsidePools, evmOutsideTrades, launches, trades, type Db } from "@launchpad/db";
import { evmClient, isRangeRefused, isRateLimited } from "../chains/evm/indexer";
import type { EvmChainConfig } from "../chains/evm/config";
import type { AppEnv } from "../env";
import { evmCoinOf } from "./coinReads";

/**
 * Trading in our coins outside their Stoker pools on an EVM chain (#256, ADR 0025, story 28). A pool anyone opens with
 * one of our coins in it carries neither the Platform Fee nor the coin's tax, which is accepted and shown: a coin's page
 * says what share of its trading such pools carry.
 *
 * After each run of the chain's Indexer this looks at the same blocks, never past where the Indexer has read, so every
 * coin a pool could hold is already known: one `eth_getLogs` a range reads every pool created on the chain's Uniswap
 * venues (v4's `Initialize`, v3's `PoolCreated`, v2's `PairCreated`, which are rare), keeps those holding one of our
 * coins, and, once there are any, one or two more read their swaps. It has a cursor of its own per deployment.
 */

const venueAbi = parseAbi([
  "event Initialize(bytes32 indexed id, address indexed currency0, address indexed currency1, uint24 fee, int24 tickSpacing, address hooks, uint160 sqrtPriceX96, int24 tick)",
  "event PoolCreated(address indexed token0, address indexed token1, uint24 indexed fee, int24 tickSpacing, address pool)",
  "event PairCreated(address indexed token0, address indexed token1, address pair, uint256 index)",
]);
const v4SwapAbi = parseAbi(["event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)"]);
const v3SwapAbi = parseAbi(["event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)"]);
const v2SwapAbi = parseAbi(["event Swap(address indexed sender, uint256 amount0In, uint256 amount1In, uint256 amount0Out, uint256 amount1Out, address indexed to)"]);

const CREATED = [venueAbi[0], venueAbi[1], venueAbi[2]].map((e) => toEventSelector(e));
const V4_SWAP = toEventSelector(v4SwapAbi[0]);
const V3_SWAP = toEventSelector(v3SwapAbi[0]);
const V2_SWAP = toEventSelector(v2SwapAbi[0]);

/** A run's bounds: it reads at most this many ranges and seconds, after the Indexer's own run, and the next run goes on. */
const MAX_RANGES = 200;
const MAX_SECONDS = 10;
/** v4 swaps are asked for by pool id, a topic list, in pieces a provider takes. */
const IDS_PER_REQUEST = 100;

export type OutsideRun = { from: number; through: number; pools: number; trades: number; stopped: "budget" | "rate limit" | null };

type Known = { venue: OutsideVenue; coin: Address; coinIsCurrency0: boolean };

/** The venues a chain's profile names. */
export const venuesOf = (c: Pick<EvmChainConfig, "profile">): OutsideVenue[] =>
  [c.profile.uniswap.v2Factory ? ("v2" as const) : null, c.profile.uniswap.v3Factory ? ("v3" as const) : null, "v4" as const].filter((v): v is OutsideVenue => v !== null);

const abs = (n: bigint) => (n < 0n ? -n : n);

/** One look after the Indexer's run: from the block after its own cursor to where the Indexer has read. */
export async function lookOutside(db: Db, c: EvmChainConfig): Promise<OutsideRun> {
  const started = Date.now();
  const client = evmClient(c);
  const [[indexer], [mine]] = await Promise.all([
    db.select().from(chainCursors).where(and(eq(chainCursors.chain, c.chain), eq(chainCursors.factory, c.factory))).limit(1),
    db.select().from(evmOutsideCursors).where(and(eq(evmOutsideCursors.chain, c.chain), eq(evmOutsideCursors.factory, c.factory))).limit(1),
  ]);
  const from = (mine?.indexedBlock ?? c.fromBlock - 1) + 1;
  const run: OutsideRun = { from, through: from - 1, pools: 0, trades: 0, stopped: null };
  if (!indexer || indexer.indexedBlock < from) return run;

  // Our coins and our own pools on the chain; the other pools found so far.
  const ours = await db.select({ coin: launches.mint, pool: launches.pool }).from(launches).where(eq(launches.chain, c.chain));
  const coins = new Set(ours.map((o) => o.coin.toLowerCase()));
  const ownPools = new Set(ours.map((o) => o.pool.toLowerCase()));
  const known = new Map<string, Known>();
  for (const p of await db.select().from(evmOutsidePools).where(eq(evmOutsidePools.chain, c.chain))) {
    known.set(p.pool.toLowerCase(), { venue: p.venue, coin: p.coin as Address, coinIsCurrency0: p.coinIsCurrency0 });
  }

  const { poolManager, v2Factory, v3Factory } = c.profile.uniswap;
  const factories = [poolManager, v3Factory, v2Factory].filter((a): a is Address => a !== null);
  let range = c.logBlockRange ?? c.profile.logBlockRange;
  let ranges = 0;
  const times = new Map<bigint, Date>();
  const timeOf = async (block: bigint) => {
    let t = times.get(block);
    if (!t) {
      t = new Date(Number((await client.getBlock({ blockNumber: block })).timestamp) * 1000);
      times.set(block, t);
    }
    return t;
  };

  for (let start = from; start <= indexer.indexedBlock; ) {
    if (ranges >= (c.maxRangesPerRun ?? MAX_RANGES) || Date.now() - started > MAX_SECONDS * 1000) {
      run.stopped = "budget";
      break;
    }
    const end = Math.min(indexer.indexedBlock, start + range - 1);
    let created: Log[];
    try {
      created = await client.getLogs({ address: factories, topics: [CREATED as Hex[]], fromBlock: BigInt(start), toBlock: BigInt(end) } as never);
    } catch (e) {
      if (isRateLimited(e)) {
        run.stopped = "rate limit";
        break;
      }
      if (range > 1 && isRangeRefused(e)) {
        range = Math.max(1, Math.floor(range / 2));
        continue;
      }
      throw e;
    }
    ranges++;
    // The range's swaps are asked for before anything of it is written, so a provider that throttles or refuses the
    // range here leaves it whole for the next ask, as the creations' ask does.
    const pending = new Map(known);
    const fresh: (typeof evmOutsidePools.$inferInsert)[] = [];
    for (const log of created) {
      const found = createdPool(log, coins, ownPools, c);
      if (!found || pending.has(found.pool.toLowerCase())) continue;
      pending.set(found.pool.toLowerCase(), { venue: found.venue, coin: found.coin, coinIsCurrency0: found.coinIsCurrency0 });
      fresh.push({ chain: c.chain, ...found, createdBlock: Number(log.blockNumber), createdTransaction: log.transactionHash! });
    }
    let swaps: Log[];
    try {
      swaps = await outsideSwaps(client, c, pending, start, end);
    } catch (e) {
      if (isRateLimited(e)) {
        run.stopped = "rate limit";
        break;
      }
      if (range > 1 && isRangeRefused(e)) {
        range = Math.max(1, Math.floor(range / 2));
        continue;
      }
      throw e;
    }
    const pools: (typeof evmOutsidePools.$inferInsert)[] = [];
    for (const p of fresh) {
      known.set(p.pool.toLowerCase(), pending.get(p.pool.toLowerCase())!);
      pools.push(p);
    }
    if (pools.length) await db.insert(evmOutsidePools).values(pools).onConflictDoNothing();
    run.pools += pools.length;

    const rows: (typeof evmOutsideTrades.$inferInsert)[] = [];
    for (const log of swaps) {
      const id = (log.address.toLowerCase() === poolManager.toLowerCase() ? log.topics[1]! : log.address).toLowerCase();
      const pool = known.get(id);
      if (!pool) continue;
      const amount = coinAmountOf(log, pool);
      if (amount === null || amount === 0n) continue;
      rows.push({
        chain: c.chain, pool: pool.venue === "v4" ? id : getAddress(id), coin: pool.coin, transaction: log.transactionHash!, logIndex: log.logIndex!,
        block: Number(log.blockNumber), blockTime: await timeOf(log.blockNumber!), coinAmount: amount.toString(),
      });
    }
    if (rows.length) await db.insert(evmOutsideTrades).values(rows).onConflictDoNothing();
    run.trades += rows.length;

    run.through = end;
    await db
      .insert(evmOutsideCursors)
      .values({ chain: c.chain, factory: c.factory, indexedBlock: end, indexedBlockTime: end === indexer.indexedBlock ? indexer.indexedBlockTime : null, checkedAt: new Date() })
      .onConflictDoUpdate({
        target: [evmOutsideCursors.chain, evmOutsideCursors.factory],
        set: { indexedBlock: end, indexedBlockTime: end === indexer.indexedBlock ? indexer.indexedBlockTime : null, checkedAt: new Date() },
      });
    start = end + 1;
  }
  return run;
}

/** A pool creation that holds one of our coins and is not one of our own pools; null for any other. */
function createdPool(log: Log, coins: Set<string>, ownPools: Set<string>, c: EvmChainConfig) {
  let e;
  try {
    e = decodeEventLog({ abi: venueAbi, data: log.data, topics: log.topics as [Hex, ...Hex[]] });
  } catch {
    return null;
  }
  const venue: OutsideVenue | null =
    e.eventName === "Initialize" && log.address.toLowerCase() === c.profile.uniswap.poolManager.toLowerCase() ? "v4"
      : e.eventName === "PoolCreated" && log.address.toLowerCase() === c.profile.uniswap.v3Factory?.toLowerCase() ? "v3"
        : e.eventName === "PairCreated" && log.address.toLowerCase() === c.profile.uniswap.v2Factory?.toLowerCase() ? "v2"
          : null;
  if (!venue) return null;
  const [a, b] = e.eventName === "Initialize" ? [e.args.currency0, e.args.currency1] : [e.args.token0, e.args.token1];
  const zeroIsCoin = coins.has(a.toLowerCase());
  if (!zeroIsCoin && !coins.has(b.toLowerCase())) return null;
  const pool = e.eventName === "Initialize" ? e.args.id : e.eventName === "PoolCreated" ? e.args.pool : e.args.pair;
  if (ownPools.has(pool.toLowerCase())) return null;
  return {
    pool: venue === "v4" ? pool.toLowerCase() : getAddress(pool), venue, coin: getAddress(zeroIsCoin ? a : b), pairedWith: getAddress(zeroIsCoin ? b : a),
    coinIsCurrency0: zeroIsCoin,
  };
}

/** The swaps of every other pool known, in the range: v4's by pool id from the PoolManager, v2's and v3's by pool address. */
async function outsideSwaps(client: PublicClient, c: EvmChainConfig, known: Map<string, Known>, start: number, end: number): Promise<Log[]> {
  const ids = [...known].filter(([, p]) => p.venue === "v4").map(([id]) => id as Hex);
  const addresses = [...known].filter(([, p]) => p.venue !== "v4").map(([a]) => getAddress(a));
  const asks: Promise<Log[]>[] = [];
  for (let i = 0; i < ids.length; i += IDS_PER_REQUEST) {
    asks.push(client.getLogs({ address: c.profile.uniswap.poolManager, topics: [V4_SWAP, ids.slice(i, i + IDS_PER_REQUEST)], fromBlock: BigInt(start), toBlock: BigInt(end) } as never));
  }
  if (addresses.length) asks.push(client.getLogs({ address: addresses, topics: [[V2_SWAP, V3_SWAP]], fromBlock: BigInt(start), toBlock: BigInt(end) } as never));
  return (await Promise.all(asks)).flat();
}

/** The coins one swap moved through the pool, both sides of a v2 swap counted once each way. */
function coinAmountOf(log: Log, pool: Known): bigint | null {
  try {
    const topics = log.topics as [Hex, ...Hex[]];
    if (pool.venue === "v4") {
      const e = decodeEventLog({ abi: v4SwapAbi, data: log.data, topics });
      return abs(pool.coinIsCurrency0 ? e.args.amount0 : e.args.amount1);
    }
    if (log.topics[0] === V3_SWAP) {
      const e = decodeEventLog({ abi: v3SwapAbi, data: log.data, topics });
      return abs(pool.coinIsCurrency0 ? e.args.amount0 : e.args.amount1);
    }
    const e = decodeEventLog({ abi: v2SwapAbi, data: log.data, topics });
    return pool.coinIsCurrency0 ? e.args.amount0In + e.args.amount0Out : e.args.amount1In + e.args.amount1Out;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------------------------------------------- the read side

const share = (outside: bigint, own: bigint) => (outside + own === 0n ? null : Number((outside * 1_000_000n) / (outside + own)) / 1_000_000);

/** GET /v1/launches/:coin/outside for an EVM coin: coins traded in its Stoker pool and in every other pool found, over a day and its life. */
export async function evmOutsideTrading(c: Context<AppEnv>, address: string): Promise<EvmOutsideTrading> {
  const k = await evmCoinOf(c, address);
  const db = c.get("db");
  const chain = k.x.config.chain;
  const dayAgo = new Date(Date.now() - 86_400_000);
  const sum = (column: typeof trades.baseAmount | typeof evmOutsideTrades.coinAmount) => sql<string | null>`sum(${column})::text`;
  const [[ownLife], [ownDay], [outLife], [outDay], perPool, [cursor]] = await Promise.all([
    db.select({ coins: sum(trades.baseAmount) }).from(trades).where(and(eq(trades.chain, chain), eq(trades.mint, k.coin))),
    db.select({ coins: sum(trades.baseAmount) }).from(trades).where(and(eq(trades.chain, chain), eq(trades.mint, k.coin), gt(trades.blockTime, dayAgo))),
    db.select({ coins: sum(evmOutsideTrades.coinAmount) }).from(evmOutsideTrades).where(and(eq(evmOutsideTrades.chain, chain), eq(evmOutsideTrades.coin, k.coin))),
    db.select({ coins: sum(evmOutsideTrades.coinAmount) }).from(evmOutsideTrades)
      .where(and(eq(evmOutsideTrades.chain, chain), eq(evmOutsideTrades.coin, k.coin), gt(evmOutsideTrades.blockTime, dayAgo))),
    db
      .select({ pool: evmOutsidePools.pool, venue: evmOutsidePools.venue, pairedWith: evmOutsidePools.pairedWith, coins: sum(evmOutsideTrades.coinAmount), trades: sql<number>`count(${evmOutsideTrades.logIndex})::int` })
      .from(evmOutsidePools)
      .leftJoin(evmOutsideTrades, and(eq(evmOutsideTrades.chain, evmOutsidePools.chain), eq(evmOutsideTrades.pool, evmOutsidePools.pool)))
      .where(and(eq(evmOutsidePools.chain, chain), eq(evmOutsidePools.coin, k.coin)))
      .groupBy(evmOutsidePools.pool, evmOutsidePools.venue, evmOutsidePools.pairedWith)
      .orderBy(desc(sql`coalesce(sum(${evmOutsideTrades.coinAmount}), 0)`)),
    db.select().from(evmOutsideCursors).where(and(eq(evmOutsideCursors.chain, chain), eq(evmOutsideCursors.factory, k.x.config.factory))).limit(1),
  ]);
  const n = (v: { coins: string | null } | undefined) => BigInt(v?.coins ?? "0");
  const span = (own: bigint, outside: bigint) => ({ own: own.toString(), outside: outside.toString(), outsideShare: share(outside, own) });
  return {
    chain,
    coin: k.coin,
    venues: venuesOf(k.x.config),
    day: span(n(ownDay), n(outDay)),
    life: span(n(ownLife), n(outLife)),
    pools: perPool.map((p) => ({ venue: p.venue, pool: p.pool, pairedWith: p.pairedWith === zeroAddress ? zeroAddress : getAddress(p.pairedWith), coinsTraded: p.coins ?? "0", trades: p.trades })),
    indexedThrough: cursor ? { block: cursor.indexedBlock, time: cursor.indexedBlockTime?.toISOString() ?? null } : null,
  };
}

