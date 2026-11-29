import { Hono } from "hono";
import { and, asc, count, eq, gte, inArray, lt, lte, ne, sql } from "drizzle-orm";
import type { CreatorRecord, LaunchTrust, Sniper } from "@launchpad/contract";
import { graduations, launches, trades, type Db } from "@launchpad/db";
import { operationsKey, type AppEnv } from "../env";
import { evmBuyers } from "../chains/evm/config";
import { evmSnipeSeconds } from "../evm/coinReads";
import { canonicalAddress } from "../chains/address";

/**
 * A coin's trust figures (#41, ADR 0013): the Creator's record and First Buy, and Bundle Radar, the wallets that bought
 * in the Snipe Window (the launch's slot and `SNIPE_WINDOW_SLOTS` after it) and what they hold by their trades since.
 * Everything is computed from the indexed trades and launches on each request, nothing is stored, so what the page says
 * can be recomputed from the public API by anyone; a label informs and never stops a trade.
 */
export const trustRoutes = new Hono<AppEnv>();

/** Snipers listed per coin: a hot launch's first slots can hold hundreds of buys, and the page shows the largest. */
const SNIPERS_LISTED = 50;

const share = (amount: bigint, supply: bigint) => (supply === 0n ? 0 : Number((amount * 1_000_000_000n) / supply) / 1_000_000_000);

trustRoutes.get("/launches/:mint/trust", async (c) => {
  const db = c.get("db");
  const [launch] = await db
    .select({
      chain: launches.chain, mint: launches.mint, creator: launches.creator, supply: launches.supply, createdSlot: launches.createdSlot,
      createdSignature: launches.createdSignature, createdAt: launches.createdAt,
    })
    .from(launches)
    .where(eq(launches.mint, canonicalAddress(c.req.param("mint"))))
    .limit(1);
  if (!launch) return c.json({ error: "launch not found" }, 404);
  const supply = BigInt(launch.supply);
  // On an EVM chain (#256) the Snipe Window is the seconds the Opening Fee runs, and the platform's own buyer there is
  // the Tax Vault, whose buys are a Reward Burn's or Support Liquidity's and never a snipe.
  const evm = launch.chain !== "solana";
  const window: SnipeWindow = evm
    ? { kind: "seconds", seconds: await evmSnipeSeconds(c, launch.chain), from: launch.createdAt }
    : { kind: "slots", slots: c.get("cfg").snipeWindowSlots };
  const platform = evm ? evmBuyers(c.env) : [operationsKey(c.env).publicKey.toBase58()];
  const [snipers, creator] = await Promise.all([radar(db, launch, platform, supply, window), creatorRecord(db, launch, supply)]);
  const body: LaunchTrust = { chain: launch.chain as LaunchTrust["chain"], mint: launch.mint, supply: launch.supply, creator, snipers };
  return c.json(body);
});

/** The Snipe Window: slots after the launch's on Solana, the Opening Fee's seconds after the launch's on an EVM chain. */
export type SnipeWindow = { kind: "slots"; slots: number } | { kind: "seconds"; seconds: number; from: Date };

/**
 * The trades inside a coin's Snipe Window. On an EVM chain it ends where the hook's Opening Fee does, before the second
 * `launchedAt + duration` (the hook charges it while `block.timestamp < end`): a buy in that second paid none and is no
 * snipe (the review of PR #307).
 */
export const inSnipeWindow = (launch: { createdSlot: number }, window: SnipeWindow) =>
  window.kind === "slots"
    ? and(gte(trades.slot, launch.createdSlot), lte(trades.slot, launch.createdSlot + window.slots))
    : and(gte(trades.blockTime, window.from), lt(trades.blockTime, new Date(window.from.getTime() + window.seconds * 1000)));

type LaunchRow = { mint: string; creator: string; createdSlot: number; createdSignature: string; createdAt: Date };

/**
 * The buys inside the window by anyone but the Creator, grouped by wallet, and what those wallets hold by their trades.
 * The operations wallet's own buys are a Creator's buyback (ADR 0011), burned or locked in the transaction that made
 * them, and never a snipe.
 */
async function radar(db: Db, launch: LaunchRow, platform: string[], supply: bigint, window: SnipeWindow) {
  const inWindow = and(
    eq(trades.mint, launch.mint),
    eq(trades.side, "buy"),
    ne(trades.trader, launch.creator),
    ...platform.map((p) => ne(trades.trader, p)),
    inSnipeWindow(launch, window),
  );
  const buys = await db
    .select({ trader: trades.trader, slot: trades.slot, blockTime: trades.blockTime, baseAmount: trades.baseAmount, quoteAmount: trades.quoteAmount })
    .from(trades)
    .where(inWindow)
    .orderBy(asc(trades.slot), asc(trades.signature), asc(trades.eventIndex));

  // What one bundle's wallets have in common is the amount each paid, to the raw unit.
  const walletsByAmount = new Map<string, Set<string>>();
  for (const b of buys) walletsByAmount.set(b.quoteAmount, (walletsByAmount.get(b.quoteAmount) ?? new Set()).add(b.trader));

  const byWallet = new Map<string, { firstSlot: number; firstAt: Date; bought: bigint; sameAmountAs: number }>();
  for (const b of buys) {
    const w = byWallet.get(b.trader) ?? { firstSlot: b.slot, firstAt: b.blockTime, bought: 0n, sameAmountAs: 0 };
    w.bought += BigInt(b.baseAmount);
    w.sameAmountAs = Math.max(w.sameAmountAs, (walletsByAmount.get(b.quoteAmount)?.size ?? 1) - 1);
    byWallet.set(b.trader, w);
  }

  // Held by trades: every buy less every sell of each sniper since launch, on the curve and in the pool alike.
  const held = new Map<string, bigint>();
  if (byWallet.size > 0) {
    const sums = await db
      .select({ trader: trades.trader, side: trades.side, amount: sql<string>`sum(${trades.baseAmount})` })
      .from(trades)
      .where(and(eq(trades.mint, launch.mint), inArray(trades.trader, [...byWallet.keys()])))
      .groupBy(trades.trader, trades.side);
    for (const s of sums) held.set(s.trader, (held.get(s.trader) ?? 0n) + (s.side === "buy" ? 1n : -1n) * BigInt(s.amount));
  }

  const wallets: Sniper[] = [...byWallet]
    .map(([wallet, w]) => {
      const kept = held.get(wallet) ?? 0n;
      const holds = kept > 0n ? kept : 0n;
      return {
        wallet,
        slotsAfterLaunch: w.firstSlot - launch.createdSlot,
        secondsAfterLaunch: window.kind === "seconds" ? Math.max(0, Math.floor((w.firstAt.getTime() - launch.createdAt.getTime()) / 1000)) : null,
        bought: w.bought.toString(),
        boughtShare: share(w.bought, supply),
        held: holds.toString(),
        heldShare: share(holds, supply),
        sameAmountAs: w.sameAmountAs,
      };
    })
    .sort((a, b) => (a.bought === b.bought ? a.slotsAfterLaunch - b.slotsAfterLaunch : BigInt(a.bought) > BigInt(b.bought) ? -1 : 1));
  const bought = wallets.reduce((sum, w) => sum + BigInt(w.bought), 0n);
  const heldAll = wallets.reduce((sum, w) => sum + BigInt(w.held), 0n);
  return {
    windowSlots: window.kind === "slots" ? window.slots : 0,
    windowSeconds: window.kind === "seconds" ? window.seconds : null,
    wallets: wallets.slice(0, SNIPERS_LISTED),
    boughtShare: share(bought, supply),
    heldShare: share(heldAll, supply),
    inLaunchSlot: wallets.filter((w) => w.slotsAfterLaunch === 0).length,
    sameAmount: wallets.filter((w) => w.sameAmountAs > 0).length,
  };
}

/** How many coins the Creator has launched here and how many graduated, and their First Buy in this launch's own transaction. */
async function creatorRecord(db: Db, launch: LaunchRow, supply: bigint): Promise<CreatorRecord> {
  const [[record], [firstBuy]] = await Promise.all([
    db
      .select({ launches: count(launches.mint), graduated: count(graduations.mint) })
      .from(launches)
      .leftJoin(graduations, eq(graduations.mint, launches.mint))
      .where(eq(launches.creator, launch.creator)),
    db
      .select({ amount: sql<string>`sum(${trades.baseAmount})` })
      .from(trades)
      .where(and(eq(trades.signature, launch.createdSignature), eq(trades.trader, launch.creator), eq(trades.side, "buy"))),
  ]);
  const amount = firstBuy?.amount ? BigInt(firstBuy.amount) : 0n;
  return {
    address: launch.creator,
    launches: record?.launches ?? 1,
    graduated: record?.graduated ?? 0,
    firstBuy: amount > 0n ? { amount: amount.toString(), share: share(amount, supply) } : null,
  };
}
