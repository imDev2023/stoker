// Who holds a coin on an EVM chain, from the index (#255): every `Transfer` of a coin that can have a Reward Round is
// written by the chain's Indexer (`evm_transfers`), so a wallet's balance at a block the Indexer has read through is
// what came in less what went out up to it, never a read of the chain's state. The Holding Check (ADR 0022) brings the
// coin's Holding Lots in step with those balances once a Holding Day, as Solana's does with its accounts, and the lots
// at any moment can be had again by replaying the checks against the same index: that is how a round's snapshot weighs
// its holders, and how every posted Round Root is recomputed whenever it is checked.
import { and, asc, eq, isNull, lt, lte, or, sql } from "drizzle-orm";
import { holdingChecks, launches, type Db } from "@launchpad/db";
import { holdingDay, writeLotChanges } from "../../rewards/checks";
import { reconcileLots, type Lot } from "../../rewards/weights";
import { ourAddresses, type EvmChainConfig } from "./config";

/** Coins checked per run, as on Solana. */
const CHECKS_PER_RUN = 25;
/** The addresses that hold a coin without being a holder: nobody, the burn address, the PoolManager, our contracts. */
const NOT_HOLDERS = ["0x0000000000000000000000000000000000000000", "0x000000000000000000000000000000000000dead"];

export const notHolders = (c: EvmChainConfig) => new Set([...NOT_HOLDERS, c.profile.uniswap.poolManager.toLowerCase(), ...ourAddresses(c)]);

/** What each wallet held of `coin` at `block`, from the indexed transfers: holders only, anything above nothing. */
export async function balancesAt(db: Db, c: EvmChainConfig, coin: string, block: number): Promise<Map<string, bigint>> {
  const rows = await db.execute<{ wallet: string; amount: string }>(sql`
    select wallet, sum(delta)::text as amount from (
      select "to" as wallet, amount as delta from evm_transfers where chain = ${c.chain} and coin = ${coin} and block <= ${block}
      union all
      select "from" as wallet, -amount as delta from evm_transfers where chain = ${c.chain} and coin = ${coin} and block <= ${block}
    ) moves group by wallet having sum(delta) > 0`);
  const skip = notHolders(c);
  const out = new Map<string, bigint>();
  for (const r of rows) if (!skip.has(r.wallet.toLowerCase())) out.set(r.wallet, BigInt(r.amount));
  return out;
}

/** The coins of a deployment that can have a Reward Round: every Reward Launch, and every coin whose earnings go to its holders. */
export const roundCoins = (db: Db, c: EvmChainConfig) =>
  db
    .select({ mint: launches.mint, symbol: launches.symbol, decimals: launches.decimals, quoteMint: launches.quoteMint, taxKind: launches.taxKind, payout: launches.rewardPayout, earnings: launches.earningsDestination })
    .from(launches)
    .where(and(eq(launches.chain, c.chain), eq(launches.factory, c.factory), or(eq(launches.taxKind, "reward"), eq(launches.earningsDestination, "holders"))))
    .orderBy(asc(launches.createdSlot));

/**
 * The Holding Checks due on the chain (ADR 0022): each coin that can have a round and has no check in the Holding Day of
 * `at` is checked at `block`, the last the chain's Indexer has read through, with `at` that block's time, unless `waits`
 * holds it back. The check row and its lots are written in one transaction, so a day is checked once or not at all.
 */
export async function runEvmHoldingChecks(db: Db, c: EvmChainConfig, daySeconds: number, block: number, at: Date, waits: (mint: string) => boolean = () => false) {
  const day = holdingDay(at, daySeconds);
  const latest = db.select({ mint: holdingChecks.mint, day: sql<number>`max(${holdingChecks.day})`.as("latest_day") }).from(holdingChecks).groupBy(holdingChecks.mint).as("latest");
  const due = await db
    .select({ mint: launches.mint })
    .from(launches)
    .leftJoin(latest, eq(latest.mint, launches.mint))
    .where(and(eq(launches.chain, c.chain), eq(launches.factory, c.factory), or(eq(launches.taxKind, "reward"), eq(launches.earningsDestination, "holders")), or(isNull(latest.day), lt(latest.day, day))))
    .orderBy(sql`${latest.day} asc nulls first`, asc(launches.createdSlot))
    .limit(CHECKS_PER_RUN);
  const checked: { coin: string; wallets: number; opened: number; reduced: number; removed: number }[] = [];
  for (const { mint } of due) {
    // A coin the index may be missing a transfer of at `block` is checked once it is written (`rounds.ts`).
    if (waits(mint)) continue;
    const balances = await balancesAt(db, c, mint, block);
    const done = await db.transaction(async (tx) => {
      const [row] = await tx.insert(holdingChecks).values({ chain: c.chain, mint, day, slot: block, checkedAt: at, wallets: balances.size }).onConflictDoNothing().returning({ day: holdingChecks.day });
      if (!row) return null;
      const lots = await lotsAt(tx as unknown as Db, c, mint, at, { before: day });
      return writeLotChanges(tx, mint, reconcileLots(lots, balances), at, c.chain);
    });
    if (done) checked.push({ coin: mint, wallets: balances.size, opened: done.opened.length, reduced: done.reduced.length, removed: done.removed.length });
  }
  return checked;
}

/**
 * A coin's Holding Lots as they stood at `at`, had again from the index: its Holding Checks up to then replayed in order,
 * each against the balances at its own block, as the check itself wrote them. `before` leaves out the check of that
 * Holding Day and later ones.
 */
export async function lotsAt(db: Db, c: EvmChainConfig, mint: string, at: Date, opts: { before?: number } = {}): Promise<Map<string, Lot[]>> {
  const checks = await db
    .select({ day: holdingChecks.day, block: holdingChecks.slot, at: holdingChecks.checkedAt })
    .from(holdingChecks)
    .where(and(eq(holdingChecks.chain, c.chain), eq(holdingChecks.mint, mint), lte(holdingChecks.checkedAt, at), opts.before !== undefined ? lt(holdingChecks.day, opts.before) : undefined))
    .orderBy(asc(holdingChecks.day));
  const lots = new Map<string, Lot[]>();
  for (const check of checks) {
    const { opened, reduced, removed } = reconcileLots(lots, await balancesAt(db, c, mint, check.block));
    for (const r of reduced) for (const l of lots.get(r.wallet) ?? []) if (l.since.getTime() === r.since.getTime()) l.amount = r.amount;
    for (const r of removed) lots.set(r.wallet, (lots.get(r.wallet) ?? []).filter((l) => l.since.getTime() !== r.since.getTime()));
    for (const o of opened) lots.set(o.wallet, [...(lots.get(o.wallet) ?? []), { since: check.at, amount: o.amount }]);
  }
  for (const [w, own] of lots) if (own.length === 0) lots.delete(w);
  return lots;
}
