// The Round Roots a deployment's Distributor holds (#255, ADR 0029), as the chain's Indexer reads them, whoever posted
// them: each `RootPosted` is written down, recomputed from the API's own index (the indexed balances and Holding Checks
// at the round's own snapshot) and given a verdict, and a root the index does not reproduce raises the
// `round_root_mismatch` alarm, which names the root, the coin and the one action that stops it: the Guard's
// `cancelRoot`, from the Admin's hardware wallet, inside the Round Delay. Without it the Guard's day protects nothing.
// Once the delay is over by the chain's clock that call reverts (`DelayOver`), so the alarm then says the root can no
// longer be cancelled and what remains, and names no cancel (#312).
// Every `Claimed` is a payment to a holder, recorded on the Ledger with its chain and transaction, whoever sent it.
import { and, desc, eq, inArray, isNull, lte, notInArray, sql } from "drizzle-orm";
import { parseEventLogs, type Address, type Log, type PublicClient, type TransactionReceipt } from "viem";
import { distributorAbi, NATIVE } from "@launchpad/evm";
import { evmPostedRoots, evmQuoteAssets, evmRoundClaims, evmRounds, launches, ledgerEntries, operatorAlerts, rewardRules, type Db } from "@launchpad/db";
import type { EvmChainConfig } from "./config";
import { roundTree } from "./merkle";
import { roundFigures } from "./rounds";

/** Entries of one log share its index this many times over, as the rest of the EVM Ledger counts them (`books.ts`). */
const PER_LOG = 100;

const roundOf = (c: EvmChainConfig, round: number) => and(eq(evmRounds.chain, c.chain), eq(evmRounds.distributor, c.distributor), eq(evmRounds.round, round), notInArray(evmRounds.status, ["computed", "failed"]));

/** Writes what one receipt's Distributor events say: roots posted and cancelled, and claims paid. Answers the Ledger entries written. */
export async function writeDistributorEvents(db: Db, c: EvmChainConfig, receipt: { logs: Log[]; transactionHash: string; blockNumber: bigint }, blockTime: Date) {
  const logs = parseEventLogs({ abi: distributorAbi, logs: receipt.logs.filter((l) => l.address.toLowerCase() === c.distributor.toLowerCase()) });
  const earnings = new Set(logs.flatMap((l) => (l.eventName === "EarningsRootPosted" ? [Number(l.args.round)] : [])));
  let recorded = 0;
  for (const l of logs) {
    if (l.eventName === "RootPosted") {
      await db
        .insert(evmPostedRoots)
        .values({
          chain: c.chain, distributor: c.distributor, round: Number(l.args.round), coin: l.args.coin, source: earnings.has(Number(l.args.round)) ? "earnings" : "tax", asset: l.args.asset,
          root: l.args.root, total: l.args.total.toString(), transaction: receipt.transactionHash, block: Number(receipt.blockNumber), postedAt: blockTime,
          payableAt: new Date(Number(l.args.payableAt) * 1000),
        })
        .onConflictDoNothing();
    } else if (l.eventName === "RootCancelled") {
      const round = Number(l.args.round);
      await db.update(evmPostedRoots).set({ cancelledAt: blockTime }).where(and(eq(evmPostedRoots.chain, c.chain), eq(evmPostedRoots.distributor, c.distributor), eq(evmPostedRoots.round, round), isNull(evmPostedRoots.cancelledAt)));
      await db.update(evmRounds).set({ status: "cancelled", cancelledAt: blockTime }).where(and(roundOf(c, round), inArray(evmRounds.status, ["posting", "delay", "paying"])));
      await db.update(operatorAlerts).set({ resolvedAt: sql`now()` }).where(and(eq(operatorAlerts.kind, "round_root_mismatch"), eq(operatorAlerts.subject, `${c.chain}:${round}`), isNull(operatorAlerts.resolvedAt)));
    } else if (l.eventName === "Claimed") {
      recorded += await recordClaim(db, c, { round: Number(l.args.round), holder: l.args.holder, asset: l.args.asset, amount: l.args.amount }, { hash: receipt.transactionHash, logIndex: l.logIndex!, block: Number(receipt.blockNumber), time: blockTime });
    }
  }
  return recorded;
}

/**
 * One holder paid by a round, whoever claimed: on the Ledger (`reward_claim` for Holder Rewards, `dividend_claim` for
 * Holder Dividends), and, for a round of ours, the claim marked paid and the round closed once nobody is owed.
 * Idempotent: the entry is written once and the claim marked once.
 */
export async function recordClaim(db: Db, c: EvmChainConfig, p: { round: number; holder: Address; asset: Address; amount: bigint }, at: { hash: string; logIndex: number; block: number; time: Date }) {
  const [posted] = await db.select().from(evmPostedRoots).where(and(eq(evmPostedRoots.chain, c.chain), eq(evmPostedRoots.distributor, c.distributor), eq(evmPostedRoots.round, p.round))).limit(1);
  const [ours] = await db.select().from(evmRounds).where(roundOf(c, p.round)).orderBy(desc(evmRounds.createdAt)).limit(1);
  const coin = posted?.coin ?? ours?.mint ?? null;
  const source = posted?.source ?? ours?.source ?? "tax";
  const decimals = await decimalsOf(db, c, p.asset, coin);
  const written = await db
    .insert(ledgerEntries)
    .values({
      chain: c.chain, signature: at.hash, eventIndex: at.logIndex * PER_LOG, kind: source === "earnings" ? "dividend_claim" : "reward_claim", assetMint: p.asset, assetDecimals: decimals,
      amount: p.amount.toString(), source: c.distributor, destination: p.holder, launchMint: coin, slot: at.block, blockTime: at.time,
    })
    .onConflictDoNothing()
    .returning({ kind: ledgerEntries.kind });
  if (ours) {
    const paid = await db
      .update(evmRoundClaims)
      .set({ status: "paid", paidHash: at.hash, paidAt: at.time })
      .where(and(eq(evmRoundClaims.roundId, ours.id), sql`lower(${evmRoundClaims.wallet}) = ${p.holder.toLowerCase()}`, eq(evmRoundClaims.status, "owed")))
      .returning({ amount: evmRoundClaims.amount });
    if (paid.length) {
      const [{ left } = { left: 0 }] = await db.select({ left: sql<number>`count(*)::int` }).from(evmRoundClaims).where(and(eq(evmRoundClaims.roundId, ours.id), eq(evmRoundClaims.status, "owed")));
      await db
        .update(evmRounds)
        .set({ paid: sql`${evmRounds.paid} + ${paid[0]!.amount}::numeric`, ...(left === 0 ? { status: "paid" as const, finishedAt: at.time } : {}) })
        .where(eq(evmRounds.id, ours.id));
    }
  }
  return written.length;
}

async function decimalsOf(db: Db, c: EvmChainConfig, asset: string, coin: string | null) {
  if (asset === NATIVE) return c.profile.native.decimals;
  if (coin && asset.toLowerCase() === coin.toLowerCase()) {
    const [l] = await db.select({ decimals: launches.decimals }).from(launches).where(eq(launches.mint, coin)).limit(1);
    if (l) return l.decimals;
  }
  const [q] = await db.select({ decimals: evmQuoteAssets.decimals }).from(evmQuoteAssets).where(and(eq(evmQuoteAssets.chain, c.chain), eq(evmQuoteAssets.address, asset))).limit(1);
  return q?.decimals ?? 18;
}

/**
 * Recomputes every posted root not yet checked and gives it its verdict; a mismatch not cancelled raises the alarm.
 * A root matches only when it is a round this API computed, under the same number, coin, asset and total, and the index
 * at that round's snapshot gives the same root again. `chainNow` is the chain's clock (the head block's time), which
 * the Distributor's Round Delay is counted in: a fork's or a testnet's can stand apart from the wall's.
 *
 * An alarm raised inside a root's Round Delay that is still open once the delay is over says what remains instead of
 * a cancel that can no longer work. Its message changes in place and it is not sent again: the alert said when the root
 * would pay, and a second page at that moment could not change anything.
 */
export async function verifyRoots(db: Db, c: EvmChainConfig, chainNow: Date) {
  const ours = and(eq(evmPostedRoots.chain, c.chain), eq(evmPostedRoots.distributor, c.distributor));
  const unchecked = await db.select().from(evmPostedRoots).where(and(ours, isNull(evmPostedRoots.verdict)));
  for (const p of unchecked) {
    const reason = await recompute(db, c, p);
    await db
      .update(evmPostedRoots)
      .set({ verdict: reason ? "mismatch" : "matches", reason, checkedAt: sql`now()` })
      .where(and(ours, eq(evmPostedRoots.round, p.round)));
    if (reason && !p.cancelledAt) await raiseAlarm(db, c, { ...p, reason }, chainNow);
  }
  const lapsed = await db
    .select({ posted: evmPostedRoots, message: operatorAlerts.message })
    .from(evmPostedRoots)
    .innerJoin(operatorAlerts, and(eq(operatorAlerts.kind, "round_root_mismatch"), eq(operatorAlerts.subject, sql`${c.chain} || ':' || ${evmPostedRoots.round}::text`), isNull(operatorAlerts.resolvedAt)))
    .where(and(ours, eq(evmPostedRoots.verdict, "mismatch"), isNull(evmPostedRoots.cancelledAt), lte(evmPostedRoots.payableAt, chainNow)));
  for (const { posted, message } of lapsed) {
    const now = alarmMessage(c, posted, chainNow);
    if (now === message) continue;
    await db
      .update(operatorAlerts)
      .set({ message: now })
      .where(and(eq(operatorAlerts.kind, "round_root_mismatch"), eq(operatorAlerts.subject, `${c.chain}:${posted.round}`), isNull(operatorAlerts.resolvedAt)));
  }
}

/** Why the index does not reproduce a posted root, or null when it does. */
async function recompute(db: Db, c: EvmChainConfig, p: PostedRoot): Promise<string | null> {
  const [ours] = await db.select().from(evmRounds).where(roundOf(c, p.round)).orderBy(desc(evmRounds.createdAt)).limit(1);
  if (!ours) return "the Reward Engine never computed a round under this number";
  const differs = [
    ours.mint.toLowerCase() !== p.coin.toLowerCase() && `the coin (ours is ${ours.mint})`,
    ours.asset.toLowerCase() !== p.asset.toLowerCase() && `the asset (ours is ${ours.asset})`,
    ours.source !== p.source && `the source (ours is ${ours.source})`,
    BigInt(ours.total) !== BigInt(p.total) && `the total (ours is ${ours.total})`,
    ours.root?.toLowerCase() !== p.root.toLowerCase() && `the root (ours is ${ours.root})`,
  ].filter(Boolean);
  if (differs.length) return `it differs from the round this API computed in ${differs.join(", ")}`;
  const [rule] = await db.select().from(rewardRules).where(eq(rewardRules.version, ours.rulesVersion)).limit(1);
  const [coin] = await db.select({ decimals: launches.decimals }).from(launches).where(eq(launches.mint, ours.mint)).limit(1);
  if (!rule || !coin) return "its rules version or its coin is missing from the index";
  if (!c.platform) throw new Error(`${c.chain}'s Indexer was started without the platform's settings, so a Round Root cannot be recomputed`);
  const figures = await roundFigures(db, c, c.platform.holdingDaySeconds, {
    mint: ours.mint, decimals: coin.decimals, block: ours.snapshotBlock, at: ours.snapshotAt, steps: rule.holdingWeights, minHolding: rule.minHolding, pot: BigInt(ours.pot),
  });
  if (figures.payouts.length === 0) return `the index at block ${ours.snapshotBlock} has no holder for it`;
  const total = figures.payouts.reduce((s, x) => s + BigInt(x.amount), 0n);
  const { root } = roundTree(c.profile.chainId, c.distributor, p.round, ours.mint as Address, figures.payouts.map((x) => ({ wallet: x.wallet, amount: BigInt(x.amount) })));
  if (root.toLowerCase() !== p.root.toLowerCase() || total !== BigInt(p.total)) return `the index at block ${ours.snapshotBlock} gives the root ${root} and the total ${total}`;
  return null;
}

type PostedRoot = typeof evmPostedRoots.$inferSelect;

/**
 * The `round_root_mismatch` alarm's one wording, for the alert webhook and the operator view alike. Inside the Round
 * Delay it names the Guard's cancel; once the delay is over by the chain's clock (`chainNow`) the Distributor refuses
 * that cancel with `DelayOver`, so it says the root can no longer be cancelled and what remains: the round key revoked
 * if it is stolen, and what the root took out of the coin's pot, which nothing on the chain gives back.
 */
function alarmMessage(c: EvmChainConfig, p: PostedRoot, chainNow: Date) {
  const what =
    `A Round Root on ${c.profile.name} does not match the API's index: round ${p.round} of coin ${p.coin}, root ${p.root}, paying ${p.total} raw units of ${p.asset} ` +
    `(posted in ${p.transaction}; ${p.reason}).`;
  if (p.payableAt.getTime() > chainNow.getTime()) {
    return (
      `${what} It pays from ${p.payableAt.toISOString()}. To stop it, the Guard calls cancelRoot(${p.round}) on the Distributor ${c.distributor} ` +
      `from the Admin's hardware wallet before then; if the round key is stolen, revoke it in StokerKeys and cancel every false root with cancelRoots.`
    );
  }
  return (
    `${what} Its Round Delay ended at ${p.payableAt.toISOString()}, so it can no longer be cancelled: anyone holding its proofs can claim from it on the Distributor ${c.distributor}, ` +
    `though the Keeper pushes none of its claims. What remains: if the round key is stolen, revoke it in StokerKeys from the Admin's hardware wallet now, and answer the alarm ` +
    `of every other false root while it is still inside its Round Delay; and the ${p.total} raw units of ${p.asset} it reserved are out of the coin's pot for good, so the ` +
    `coin's holders are owed whatever its tree does not pay them, which nothing on the chain gives back.`
  );
}

async function raiseAlarm(db: Db, c: EvmChainConfig, p: PostedRoot, chainNow: Date) {
  const message = alarmMessage(c, p, chainNow);
  await db
    .insert(operatorAlerts)
    .values({ kind: "round_root_mismatch", subject: `${c.chain}:${p.round}`, message })
    .onConflictDoUpdate({
      target: [operatorAlerts.kind, operatorAlerts.subject],
      set: { message, raisedAt: sql`case when ${operatorAlerts.resolvedAt} is null then ${operatorAlerts.raisedAt} else now() end`, notifiedAt: sql`case when ${operatorAlerts.resolvedAt} is null then ${operatorAlerts.notifiedAt} else null end`, resolvedAt: null },
    });
}

/** The longest a claim the asset refused waits before the Keeper tries it again: a week of the chain's time. */
const MAX_RETRY_MS = 7 * 86_400_000;

/**
 * What a claim transaction of the Keeper's did (#255): each `Claimed` recorded as the Indexer records it, and each
 * holder the asset refused (`ClaimRefused`) left owed and tried again after an hour of the chain's time, doubling with
 * each refusal up to a week, so a holder refused for good costs a payment now and then, never one a run.
 */
export async function noteClaims(db: Db, c: EvmChainConfig, client: PublicClient, receipt: TransactionReceipt) {
  if (receipt.status !== "success") return;
  const time = new Date(Number((await client.getBlock({ blockNumber: receipt.blockNumber })).timestamp) * 1000);
  await writeDistributorEvents(db, c, receipt, time);
  const refusals = parseEventLogs({ abi: distributorAbi, logs: receipt.logs.filter((l) => l.address.toLowerCase() === c.distributor.toLowerCase()), eventName: "ClaimRefused" });
  for (const l of refusals) {
    const [ours] = await db.select({ id: evmRounds.id }).from(evmRounds).where(roundOf(c, Number(l.args.round))).orderBy(desc(evmRounds.createdAt)).limit(1);
    if (!ours) continue;
    const mine = and(eq(evmRoundClaims.roundId, ours.id), sql`lower(${evmRoundClaims.wallet}) = ${l.args.holder.toLowerCase()}`, eq(evmRoundClaims.status, "owed"));
    const [claim] = await db.select({ refusals: evmRoundClaims.refusals }).from(evmRoundClaims).where(mine).limit(1);
    if (!claim) continue;
    const wait = Math.min(3_600_000 * 2 ** claim.refusals, MAX_RETRY_MS);
    await db.update(evmRoundClaims).set({ refusals: claim.refusals + 1, retryAt: new Date(time.getTime() + wait) }).where(mine);
  }
}
