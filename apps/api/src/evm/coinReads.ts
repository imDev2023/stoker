import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { and, eq } from "drizzle-orm";
import { decodeFunctionResult, encodeFunctionData, numberToHex, zeroAddress, type Abi, type Address, type Hex } from "viem";
import {
  EvmCreatorLockClaimRequest, type EvmCreatorLockStatus, type EvmGraduationHold, type PreparedEvmCreatorLockClaim,
} from "@launchpad/contract";
import { priceFromSqrtX96, stokerCreatorLockAbi, stokerFactoryAbi, stokerHookAbi } from "@launchpad/evm";
import { evmQuoteAssets, launches } from "@launchpad/db";
import { canonicalAddress } from "../chains/address";
import type { AppEnv } from "../env";
import { evmContext, reading, type EvmContext } from "./context";
import { blockTimeRead, readTogether, slot0Read, termsRead, type Answer, type Read } from "./tradeReads";
import { revertFrom } from "./tradeRefusals";
import { chainOptions } from "./options";

/**
 * What a coin's page reads of an EVM chain beyond its trades (#256): the Graduation Hold and the Creator Lock, each read
 * from our contracts at one block, so what the page says is what the chain says at that second. Every read here is one
 * `eth_call` through Multicall3 beside one `eth_blockNumber`.
 */

/** A coin on an EVM chain as the Indexer wrote it, with its chain's context. */
export type EvmCoin = {
  x: EvmContext;
  coin: Address;
  pool: Hex;
  creator: Address;
  decimals: number;
  supply: bigint;
  quoteDecimals: number;
  lockedAmount: bigint | null;
  lockCliffSeconds: number | null;
  lockUnlockSeconds: number | null;
};

export async function evmCoinOf(c: Context<AppEnv>, address: string): Promise<EvmCoin> {
  const [row] = await c
    .get("db")
    .select({
      chain: launches.chain, coin: launches.mint, pool: launches.pool, creator: launches.creator, decimals: launches.decimals, supply: launches.supply,
      quoteDecimals: evmQuoteAssets.decimals, lockedAmount: launches.lockedAmount, lockCliffSeconds: launches.lockCliffSeconds, lockUnlockSeconds: launches.lockUnlockSeconds,
    })
    .from(launches)
    .innerJoin(evmQuoteAssets, and(eq(evmQuoteAssets.chain, launches.chain), eq(evmQuoteAssets.address, launches.quoteMint)))
    .where(eq(launches.mint, canonicalAddress(address)))
    .limit(1);
  if (!row) throw new HTTPException(404, { message: "launch not found" });
  return {
    x: evmContext(c, row.chain), coin: row.coin as Address, pool: row.pool as Hex, creator: row.creator as Address, decimals: row.decimals, supply: BigInt(row.supply),
    quoteDecimals: row.quoteDecimals, lockedAmount: row.lockedAmount === null ? null : BigInt(row.lockedAmount), lockCliffSeconds: row.lockCliffSeconds,
    lockUnlockSeconds: row.lockUnlockSeconds,
  };
}

const call = <T>(target: Address, callData: Hex, decode: (data: Hex) => T): Read<T> => ({ target, callData, decode });

/** A read the batch needs to answer at all: its refusal is the chain's fault at this moment, never a figure. */
function value<T>(a: Answer<T> | null, what: string): T {
  if (!a?.ok) throw new Error(`${what} could not be read`);
  return a.value;
}

const iso = (seconds: bigint | number) => new Date(Number(seconds) * 1000).toISOString();

/** The block the batch is read at, beside it: the chain's head, which a Multicall3 `eth_call` at `latest` runs on too. */
async function atBlock<T>(x: EvmContext, work: () => Promise<T>): Promise<{ result: T; block: number }> {
  const [result, block] = await Promise.all([work(), x.client.getBlockNumber()]);
  return { result, block: Number(block) };
}

// -------------------------------------------------------------------------------------------------- the Graduation Hold

type Graduation = { holdSince: bigint; graduatedAt: bigint; lastSwapAt: bigint };

/** One view of a contract by name, read loosely typed: the batch's answers are named, and each one's shape is stated where it is used. */
export const viewCall = <T>(target: Address, abi: Abi, functionName: string, args: readonly unknown[] = []): Read<T> =>
  call(target, encodeFunctionData({ abi, functionName, args } as never), (data) => decodeFunctionResult({ abi, functionName, data } as never) as T);

const hookCall = (hook: Address, functionName: "graduationNow" | "graduationOf", pool: Hex) => viewCall<Graduation>(hook, stokerHookAbi as Abi, functionName, [pool]);

/** GET /v1/launches/:coin/graduation for an EVM coin: its Graduation Target, the price, and the hold the price has kept. */
export async function evmGraduationHold(c: Context<AppEnv>, address: string): Promise<EvmGraduationHold> {
  const k = await evmCoinOf(c, address);
  const { x } = k;
  const { result: r, block } = await reading(x, () =>
    atBlock(x, () =>
      readTogether(x, {
        terms: termsRead(x.config.hook, k.pool),
        slot0: slot0Read(x, k.pool),
        now: hookCall(x.config.hook, "graduationNow", k.pool),
        recorded: hookCall(x.config.hook, "graduationOf", k.pool),
        hold: viewCall<bigint>(x.config.hook, stokerHookAbi as Abi, "GRADUATION_HOLD"),
        time: blockTimeRead(x),
      }),
    ),
  );
  const terms = value(r.terms, "the Launch's terms");
  const { sqrtPriceX96 } = value(r.slot0, "the pool's price");
  const judged = value(r.now, "the Graduation Hold");
  const recorded = value(r.recorded, "the recorded Graduation");
  const hold = Number(value(r.hold, "the Graduation Hold's length"));
  const time = value(r.time, "the block's time");
  const price = (sqrt: bigint) => priceFromSqrtX96(sqrt, terms.quoteIsCurrency0, k.decimals, k.quoteDecimals);
  const whole = Number(k.supply) / 10 ** k.decimals;
  const targetPrice = price(terms.graduationSqrtPriceX96);
  const atOrAbove = terms.quoteIsCurrency0 ? sqrtPriceX96 <= terms.graduationSqrtPriceX96 : sqrtPriceX96 >= terms.graduationSqrtPriceX96;
  const graduated = recorded.graduatedAt !== 0n;
  const holdSince = judged.holdSince === 0n ? null : judged.holdSince;
  const heldSeconds = graduated || judged.graduatedAt !== 0n ? hold : holdSince === null ? 0 : Math.max(0, Math.min(hold, Number(time - holdSince)));
  return {
    chain: x.config.chain, coin: k.coin, pool: k.pool,
    target: { price: targetPrice, marketCap: targetPrice * whole },
    price: price(sqrtPriceX96),
    atOrAbove,
    holdSeconds: hold,
    holdSince: holdSince === null ? null : iso(holdSince),
    heldSeconds,
    graduatedAt: graduated ? iso(recorded.graduatedAt) : null,
    graduatesAt: graduated ? iso(recorded.graduatedAt) : holdSince === null ? null : iso(holdSince + BigInt(hold)),
    asOf: iso(time),
    block,
  };
}

// -------------------------------------------------------------------------------------------------- the Creator Lock

const lockCall = <T>(lock: Address, functionName: string) => viewCall<T>(lock, stokerCreatorLockAbi as Abi, functionName);

/** The coin's Creator Lock contract, from the factory that launched it; a coin with no lock is a 404 in words. */
async function lockOf(k: EvmCoin): Promise<Address> {
  if (k.lockedAmount === null) throw new HTTPException(404, { message: "this coin has no Creator Lock" });
  const lock = await reading(k.x, () =>
    k.x.client.readContract({ address: k.x.config.factory, abi: stokerFactoryAbi, functionName: "creatorLockOf", args: [k.pool] }));
  if (lock === zeroAddress) throw new HTTPException(404, { message: "this coin has no Creator Lock" });
  return lock;
}

async function readLock(k: EvmCoin, lock: Address): Promise<EvmCreatorLockStatus> {
  const { x } = k;
  const { result: r, block } = await reading(x, () =>
    atBlock(x, () =>
      readTogether(x, {
        creator: lockCall<Address>(lock, "creator"), amount: lockCall<bigint>(lock, "amount"), cliff: lockCall<bigint>(lock, "cliff"), unlock: lockCall<bigint>(lock, "unlock"),
        claimed: lockCall<bigint>(lock, "claimed"), released: lockCall<bigint>(lock, "released"), claimable: lockCall<bigint>(lock, "claimable"),
        graduatedAt: lockCall<bigint>(lock, "graduatedAt"),
        time: blockTimeRead(x),
      }),
    ),
  );
  const amount = value(r.amount, "the lock's amount");
  const cliff = value(r.cliff, "the lock's cliff");
  const unlock = value(r.unlock, "the lock's unlock time");
  const claimed = value(r.claimed, "what the Creator has claimed");
  const graduatedAt = value(r.graduatedAt, "the coin's Graduation");
  return {
    chain: x.config.chain,
    coin: k.coin,
    creator: value(r.creator, "the lock's Creator"),
    lock,
    terms: { bps: Number((amount * 10_000n) / k.supply), amount: amount.toString(), cliffSeconds: Number(cliff), unlockSeconds: Number(unlock) },
    graduatedAt: graduatedAt === 0n ? null : iso(graduatedAt),
    unlockStartsAt: graduatedAt === 0n ? null : iso(graduatedAt + cliff),
    unlockEndsAt: graduatedAt === 0n ? null : iso(graduatedAt + cliff + unlock),
    released: value(r.released, "what the lock has released").toString(),
    claimed: claimed.toString(),
    claimable: value(r.claimable, "what a claim pays").toString(),
    stillLocked: (amount - claimed).toString(),
    asOf: iso(value(r.time, "the block's time")),
    block,
  };
}

/** GET /v1/launches/:coin/lock for an EVM coin. */
export async function evmCreatorLock(c: Context<AppEnv>, address: string): Promise<EvmCreatorLockStatus> {
  const k = await evmCoinOf(c, address);
  return readLock(k, await lockOf(k));
}

const day = (s: string | null) => (s === null ? "" : new Date(s).toUTCString().replace(/ GMT$/, " UTC"));

/**
 * POST /v1/launches/:coin/lock/claim for an EVM coin: the lock's `claim()`, sent by the Creator's own wallet, with a gas
 * limit from an estimate of that very call. Refused in words when the wallet is not the Creator's or nothing can be
 * claimed yet, so a wallet is never asked to sign a transaction the lock would revert.
 */
export async function prepareEvmLockClaim(c: Context<AppEnv>, address: string): Promise<PreparedEvmCreatorLockClaim> {
  const body = EvmCreatorLockClaimRequest.safeParse(await c.req.json().catch(() => null));
  if (!body.success) throw new HTTPException(400, { message: "name the claiming wallet's address (`wallet`)" });
  const k = await evmCoinOf(c, address);
  const lock = await lockOf(k);
  const status = await readLock(k, lock);
  const wallet = canonicalAddress(body.data.wallet) as Address;
  if (wallet !== status.creator) throw new HTTPException(403, { message: "Only the coin's Creator can claim its Creator Lock." });
  if (BigInt(status.claimable) === 0n) {
    const message = status.graduatedAt === null
      ? "Nothing is released before the coin graduates."
      : Date.parse(status.asOf) < Date.parse(status.unlockStartsAt!)
        ? `Nothing is released until ${day(status.unlockStartsAt)}.`
        : BigInt(status.claimed) >= BigInt(status.terms.amount)
          ? "Every locked coin has been claimed."
          : "Everything released so far has been claimed. More is released every second until the schedule ends.";
    throw new HTTPException(409, { message });
  }
  const data = encodeFunctionData({ abi: stokerCreatorLockAbi, functionName: "claim" });
  const { x } = k;
  const estimate = await reading(x, async () => {
    try {
      return BigInt(await x.client.request({ method: "eth_estimateGas", params: [{ from: wallet, to: lock, data, value: numberToHex(0n) }] }));
    } catch (e) {
      if (!revertFrom(e).reverted) throw e;
      throw new HTTPException(409, { message: "The lock refuses this claim just now. Read its status again." });
    }
  });
  // The lock's claim is a plain transfer and a write or two; half again and a little covers a release that grew between the estimate and the block.
  return {
    chain: x.config.chain,
    transaction: { chainId: x.config.profile.chainId, to: lock, data, value: "0", gas: ((estimate * 3n) / 2n + 20_000n).toString() },
    amount: status.claimable,
  };
}

// -------------------------------------------------------------------------------------------------- the Snipe Window

/**
 * The Snipe Window on an EVM chain (#256, CONTEXT.md): the seconds a Launch's Opening Fee runs, the factory's own
 * setting, which every Launch on it takes (`openingFeeDuration`, an immutable of its deployment).
 */
export async function evmSnipeSeconds(c: Context<AppEnv>, chain: string): Promise<number> {
  const x = evmContext(c, chain);
  return (await chainOptions(c.get("db"), x)).settings.openingFee.seconds;
}
