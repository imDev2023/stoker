// The owners a job's payment was refused for on an EVM chain (#254, the review of PR #293): left out of the Keeper's
// next runs for a wait that doubles with each refusal, so an address that refuses for good costs a transaction now and
// then, never one a run; a payment that reaches it clears the record.
import { parseEventLogs, type TransactionReceipt } from "viem";
import { and, eq, gt, inArray, sql } from "drizzle-orm";
import { stokerHookAbi } from "@launchpad/evm";
import { evmPaymentRefusals, type Db } from "@launchpad/db";
import type { EvmChainConfig } from "./config";

export type Purpose = "payout" | "rebate";

/** The owners resting from `purpose` in `asset` now, lower-cased. */
export async function resting(db: Db, c: EvmChainConfig, purpose: Purpose, asset: string) {
  const rows = await db
    .select({ owner: evmPaymentRefusals.owner })
    .from(evmPaymentRefusals)
    .where(and(eq(evmPaymentRefusals.chain, c.chain), eq(evmPaymentRefusals.purpose, purpose), eq(evmPaymentRefusals.asset, asset), gt(evmPaymentRefusals.nextAt, sql`now()`)));
  return new Set(rows.map((r) => r.owner.toLowerCase()));
}

/** A refusal: the owner rests an hour after its first, doubling each time, at most a week. */
export async function refused(db: Db, c: EvmChainConfig, purpose: Purpose, owner: string, asset: string) {
  await db
    .insert(evmPaymentRefusals)
    .values({ chain: c.chain, purpose, owner, asset, nextAt: sql`now() + interval '1 hour'` })
    .onConflictDoUpdate({
      target: [evmPaymentRefusals.chain, evmPaymentRefusals.purpose, evmPaymentRefusals.owner, evmPaymentRefusals.asset],
      set: {
        refusals: sql`${evmPaymentRefusals.refusals} + 1`, lastAt: sql`now()`,
        nextAt: sql`now() + least(interval '1 hour' * power(2, ${evmPaymentRefusals.refusals}), interval '7 days')`,
      },
    });
}

/** Payments that reached their owners: whatever they refused before is forgotten. */
export async function reached(db: Db, c: EvmChainConfig, purpose: Purpose, owners: string[], asset: string) {
  if (!owners.length) return;
  await db
    .delete(evmPaymentRefusals)
    .where(and(eq(evmPaymentRefusals.chain, c.chain), eq(evmPaymentRefusals.purpose, purpose), eq(evmPaymentRefusals.asset, asset), inArray(evmPaymentRefusals.owner, owners)));
}

/** What a Payout Call's receipt says each owner did with its Credit: `CreditRefused` rests it, `CreditPaid` clears it. */
export async function notePayout(db: Db, c: EvmChainConfig, receipt: TransactionReceipt) {
  const logs = parseEventLogs({ abi: stokerHookAbi, logs: receipt.logs.filter((l) => l.address.toLowerCase() === c.hook.toLowerCase()), eventName: ["CreditPaid", "CreditRefused"] });
  for (const l of logs) {
    if (l.eventName === "CreditRefused") await refused(db, c, "payout", l.args.owner, l.args.currency);
    else await reached(db, c, "payout", [l.args.owner], l.args.currency);
  }
}
