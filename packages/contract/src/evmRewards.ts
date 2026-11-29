// The Reward Engine on an EVM chain (#255, ADR 0029): each Reward Round's published figures, its Round Root and where it
// stands, and a holder's own claims with the proof that lets anyone submit them.
import { z } from "zod";
import { EvmAddress, EvmChain, EvmHash, EvmTransaction } from "./evm";

const raw = z.string().regex(/^\d+$/, "must be a whole number of raw units");

/**
 * Where a round stands: `computed` before its root is sent, `posting` while the round key's transaction settles,
 * `delay` inside its Round Delay, `paying` once the delay is over and some holder is still owed, `paid` when none is,
 * `cancelled` by the Guard, and `failed` for one the Distributor refused, computed again under the next number.
 */
export const EvmRoundStatus = z.enum(["computed", "posting", "delay", "paying", "paid", "cancelled", "failed"]);
export type EvmRoundStatus = z.infer<typeof EvmRoundStatus>;

/**
 * What the API made of a posted Round Root on recomputing it from its own index: `matches`, `mismatch` (the alarm is
 * raised, whoever posted it), or null before it is checked or for a round not posted yet.
 */
export const EvmRootVerdict = z.enum(["matches", "mismatch"]).nullable();

/** One holder's line of a round: what it held at the snapshot, its Weighted Holding (ADR 0022), its share and its proof. */
export const EvmRoundPayout = z.object({
  wallet: EvmAddress,
  holding: raw,
  weightedHolding: raw,
  amount: raw,
  /** The Merkle proof of the leaf `Distributor.leafOf(round, coin, wallet, amount)`. */
  proof: z.array(EvmHash),
  status: z.enum(["owed", "paid"]),
});

export const EvmRewardRoundSummary = z.object({
  chain: EvmChain,
  /** The Distributor's number for the round; null before it is posted. */
  round: z.number().int().positive().nullable(),
  coin: EvmAddress,
  source: z.enum(["tax", "earnings"]),
  status: EvmRoundStatus,
  verdict: EvmRootVerdict,
  /** Whether this API computed it; a root posted by anyone else is listed with its verdict alone. */
  ours: z.boolean(),
  root: EvmHash.nullable(),
  asset: z.object({ address: EvmAddress, decimals: z.number().int() }),
  /** What the Distributor held for the round when it was computed, and what the round owes in all (the root's total). */
  pot: raw,
  total: raw,
  paid: raw,
  holders: z.number().int(),
  rulesVersion: z.number().int().nullable(),
  /** The block the holders' balances were read at, the last the chain's Indexer had read, and its time. */
  snapshotBlock: z.number().int().nullable(),
  snapshotAt: z.string().nullable(),
  postedHash: EvmHash.nullable(),
  postedAt: z.string().nullable(),
  /** When it pays from: its posting plus the Distributor's Round Delay. */
  payableAt: z.string().nullable(),
  cancelledAt: z.string().nullable(),
});
export type EvmRewardRoundSummary = z.infer<typeof EvmRewardRoundSummary>;

export const EvmRewardRounds = z.object({ rounds: z.array(EvmRewardRoundSummary) });
export type EvmRewardRounds = z.infer<typeof EvmRewardRounds>;

/** A round's full figures: anyone can recompute every share and the root from them. */
export const EvmRewardRound = EvmRewardRoundSummary.extend({
  distributor: EvmAddress,
  /** Every holder's Weighted Holding added up: what each one's is a share of. */
  weightedTotal: raw,
  payouts: z.array(EvmRoundPayout),
});
export type EvmRewardRound = z.infer<typeof EvmRewardRound>;

/** One claim a wallet has on a posted round, and how to make it: `Distributor.claim([{ round, holder, amount, proof }])`. */
export const EvmRewardClaim = z.object({
  chain: EvmChain,
  distributor: EvmAddress,
  round: z.number().int().positive(),
  coin: EvmAddress,
  /** The coin's ticker, as its page names it. */
  symbol: z.string(),
  source: z.enum(["tax", "earnings"]),
  asset: z.object({ address: EvmAddress, decimals: z.number().int() }),
  amount: raw,
  proof: z.array(EvmHash),
  /** `owed` until a payment reaches the wallet (the Keeper's or its own claim); a round in its delay or paying. */
  status: z.enum(["owed", "paid"]),
  roundStatus: EvmRoundStatus,
  payableAt: z.string().nullable(),
  paidHash: EvmHash.nullable(),
  /**
   * The wallet's own claim as a transaction to send as it is: `Distributor.claim` with this one claim, paid to the
   * wallet whoever sends it. Its `gas` is a bound for one claim and its proof, not an estimate, since a claim inside its
   * Round Delay cannot be estimated; it succeeds from `payableAt`.
   */
  transaction: EvmTransaction,
});
export const EvmRewardClaims = z.object({ wallet: EvmAddress, claims: z.array(EvmRewardClaim) });
export type EvmRewardClaims = z.infer<typeof EvmRewardClaims>;
