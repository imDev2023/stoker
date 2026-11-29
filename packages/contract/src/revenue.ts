import { z } from "zod";
import { Chain, ChainAddress, PoolRef } from "./chains";
import { QuoteRef } from "./quotes";

/**
 * Platform revenue and the Ledger: what the Fee Collector has claimed into the operations wallet and swept out to the
 * treasury, each movement tied to its transaction. Amounts are raw units of the asset named next to them.
 */

const base58 = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/, "must be a base58 address");
/** An integer amount in raw units (no decimals applied), as a decimal string. */
const raw = z.string().regex(/^\d+$/, "must be a whole number of raw units");

/**
 * What a Ledger entry records.
 * - `platform_fee`: the Platform Fee claimed from LaunchLab's vault for one Quote Asset, paid by every curve trade.
 * - `pool_fee`: a graduated coin's CPMM pool creator fee, which the platform collects after Graduation (ADR 0009).
 * - `fee_key`: the LP fees of a graduated pool's locked liquidity, collected with its Fee Key, in both of the pool's tokens.
 * - `sweep`: revenue moved from the operations wallet to the treasury (ADR 0004).
 * - `creator_forward`: a Creator's share of that revenue, paid from the operations wallet to the Creator (ADR 0009).
 * - `burn`: SOL spent on the Platform Token and the Platform Token destroyed, two entries of one transaction.
 * - `flywheel`: the same for a top Launch the Flywheel rule picked.
 * - `arweave_top_up`: SOL sent from the operations wallet to ArDrive Turbo for upload credits (#44).
 * - `metadata_upload`: what one Launch's permanent metadata cost in those credits, in lamports at the SOL price Turbo
 *   quoted when it was uploaded; keyed by the launch transaction, one entry per item (image, metadata JSON) that was
 *   not free. No SOL moves: the credits bought by a top-up are spent.
 * - `reward_sale`: a Reward Sale (ADR 0006, #43): a Reward Launch's collected tax sold into its own market for its
 *   Quote Asset, two entries of one transaction: the coins sold out of the operations wallet, and the Quote Asset it
 *   received, which is the holders' pot, not revenue.
 * - `graduation_fee`: the Graduation Fee (ADR 0015), withheld from the Creator's share of what the platform collected on
 *   their coin, in the coin's Quote Asset, keyed by the graduation transaction; nothing moves, the platform keeps it. It
 *   is platform revenue that was already counted when it arrived as a `platform_fee` or `pool_fee`, so it is never
 *   added to a `total`.
 * - `holder_dividend`: a Creator's share paid to their coin's holders (ADR 0011): the Quote Asset one payout transaction
 *   of an earnings round sent, from the operations wallet to the holders of the coin it names.
 * - `creator_burn`: a Creator's share spent on a buyback that burns (ADR 0011), two entries of one transaction: the
 *   Quote Asset spent in the coin's own market, and the coins destroyed.
 * - `creator_liquidity`: a Creator's share spent on a buyback that adds locked liquidity (ADR 0011, #184), two entries
 *   of one transaction: the Quote Asset spent (the buy and the half paired with it), and the coins that went into the pool.
 * - `burn_liquidity`: the Burn's budget spent on protocol-owned liquidity instead of a burn (#184), two entries of one
 *   transaction: the SOL that went into the Platform Token's pool (the buy and the half paired with it), and the coins
 *   that went in with it, to the locked position whose Fee Key the operations wallet holds.
 * - `flywheel_liquidity`: the same for a top Launch the Flywheel rule picked.
 * - `rebate`: a trader's Volume Rebates paid in SOL (ADR 0021), from the operations wallet to the trader, one entry per
 *   wallet a payment transaction paid; the spending of the Budget Table's `rebates` row.
 * - `reward_burn`: a Reward Launch's Reward Burn (#183, ADR 0006): the coins of a harvested Reward Tax that were burned
 *   instead of paid out, keyed by the transaction that withdrew the tax and burned that share of it, from the operations
 *   wallet to the burn address. The holders' tax, never revenue and never a spending of the Budget Table.
 * - `reward_liquidity`: a Reward Launch's Reward Liquidity (#214, ADR 0006): the kept share of its harvested Reward Tax
 *   added to the coin's own pool as locked liquidity, three entries of one transaction: the coins sold into the pool for
 *   the Quote Asset half, then the coins and the Quote Asset that went into the pool, to the locked position whose Fee
 *   Key the operations wallet holds. The holders' tax, never revenue and never a spending of the Budget Table. A
 *   Liquidity Launch's additions (#215) are recorded the same way: its whole tax, which is the pool's and never revenue.
 */
/*
 * On an EVM chain (#254) every entry comes from our contracts' own events, read by the chain's Indexer, with the
 * chain's transaction hash in place of a signature and its block number in place of a slot:
 * - `platform_fee`: the platform's Credits paid to the Admin by a Payout Call (ADR 0025, ADR 0030), in the Quote Asset;
 *   already net of the Creators' share, which is credited apart, and counted as revenue like Solana's.
 * - `creator_credit`: a Creator's Credits paid to the coin's Creator Earnings Destination (the Creator's wallet or one
 *   of the three Destination contracts) by a Payout Call; one entry per coin the payment covered.
 * - `referrer_fee`: a referrer's Credits paid to it by a Payout Call (ADR 0027); never revenue.
 * - `support_liquidity`: a coin's own tax and Opening Fees added to its pool by the Tax Vault as Support Liquidity
 *   (ADR 0025): a Reward Launch's Reward Liquidity share, a Stoke Launch's whole tax, every coin's Opening Fee.
 * - `reward_burn` (on an EVM chain): the coins the Tax Vault bought with a Reward Launch's Reward Burn share and burned.
 * - `earnings_applied`: a coin's Creator earnings a Destination handed on (#248): to the Tax Vault for a burn or for
 *   Support Liquidity, to the Distributor for the holders.
 * - `burn_funded` and `support_funded`: Quote Asset someone other than our Destinations gave a coin's burn or Support
 *   Liquidity in the Tax Vault.
 * - `funded_burn`: the coins the Tax Vault bought with what was funded for a coin's burn and burned.
 * - `funded_liquidity`: what was funded for a coin's Support Liquidity, added to its pool.
 * - `rebate` (on an EVM chain): a trader's Volume Rebates paid in the chain's native asset by the Keeper.
 * - `burn_carry`: the Burn's budget of an EVM chain carried to Solana by the owner by hand (ADR 0030): an entry on the
 *   EVM chain for what left the Admin's address, and one on Solana for what reached the operations wallet.
 * - `reward_claim` and `dividend_claim` (on an EVM chain, #255): a holder paid by the Distributor, whoever sent the claim,
 *   from a Reward Round of the coin's Reward Tax or of its Creator's earnings (Holder Dividends).
 */
export const LedgerKind = z.enum([
  "platform_fee", "pool_fee", "fee_key", "sweep", "creator_forward", "burn", "flywheel", "arweave_top_up", "metadata_upload", "reward_sale", "graduation_fee",
  "holder_dividend", "creator_burn", "creator_liquidity", "rebate", "reward_burn",
  "burn_liquidity", "flywheel_liquidity", "reward_liquidity",
  "creator_credit", "referrer_fee", "support_liquidity", "earnings_applied", "burn_funded", "support_funded", "funded_burn", "funded_liquidity", "burn_carry",
  "reward_claim", "dividend_claim",
]);
export type LedgerKind = z.infer<typeof LedgerKind>;

/**
 * An asset revenue arrives in: a Quote Asset, or a graduated coin (a Fee Key pays out both of its pool's tokens).
 * Coins carry their image as `logo`. Quote Asset categories don't apply to coins, so there is none.
 */
export const RevenueAsset = QuoteRef.omit({ category: true, issuer: true, chain: true, multiplier: true });
export type RevenueAsset = z.infer<typeof RevenueAsset>;

export const LedgerEntry = z.object({
  /** The chain the payment was made on (#252). */
  chain: Chain,
  signature: z.string(),
  /** Position among the entries of the same transaction. */
  index: z.number().int(),
  kind: LedgerKind,
  asset: RevenueAsset,
  amount: raw,
  /**
   * Where it came from: a Platform Fee vault, a CPMM pool, or the operations wallet for a sweep; on an EVM chain (#254)
   * our hook, the Tax Vault, a Destination or the Keeper.
   */
  source: ChainAddress,
  /** Where it went: the operations wallet, the treasury for a sweep, or the Creator for a Creator Forward. A Graduation Fee names the Creator as its source and the operations wallet as its destination, though nothing moves. On an EVM chain the owner a Credit was paid to, the coin's pool for Support Liquidity, or the Tax Vault or the Distributor for a Destination's work. */
  destination: ChainAddress.or(PoolRef),
  /** The graduated coin whose pool paid it, or whose Graduation Fee it is; null for the Platform Fee (one vault collects every Launch's) and sweeps. */
  launch: z.object({ mint: ChainAddress, symbol: z.string(), name: z.string() }).nullable(),
  slot: z.number().int(),
  time: z.iso.datetime(),
});
export type LedgerEntry = z.infer<typeof LedgerEntry>;

/**
 * Newest first: by slot, then by the order the platform recorded the entries within a slot (two transactions of one
 * job can land in one slot, and a Graduation Fee is written in the slot of the collection it follows), then by
 * transaction and index. `next` is the opaque cursor for the page after this one (pass it as `before`); null on the last page.
 */
export const LedgerPage = z.object({ entries: z.array(LedgerEntry), next: z.string().nullable() });
export type LedgerPage = z.infer<typeof LedgerPage>;

export const LedgerQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  /** A `next` cursor from a previous page: the slot, the moment the Ledger recorded the entry, the signature and the position. */
  before: z.string().regex(/^\d+\.\d+\.([1-9A-HJ-NP-Za-km-z]{64,88}|0x[0-9a-fA-F]{64})\.\d+$/, "must be a cursor from a previous page").optional(),
  kind: LedgerKind.optional(),
  /** Only the entries of this chain (#252). */
  chain: Chain.optional(),
});
export type LedgerQuery = z.infer<typeof LedgerQuery>;

/** Revenue collected in one asset, by stream. */
export const RevenueStreams = z.object({
  platformFee: raw,
  poolFee: raw,
  feeKey: raw,
  /** All three streams together. */
  total: raw,
});
export type RevenueStreams = z.infer<typeof RevenueStreams>;

export const RevenueTotal = RevenueStreams.extend({
  /** The chain the asset was collected on (#254): an asset's totals are per chain. */
  chain: Chain,
  asset: RevenueAsset,
  /** Moved on to the treasury so far. */
  swept: raw,
  /**
   * What has left for Creators so far, out of their share of what was collected: forwarded to their wallets (ADR 0009),
   * or, where a coin's earnings go to a rule, paid to its holders or spent on its buybacks (ADR 0011).
   */
  creatorForwarded: raw,
  /** Collected for Creators and not forwarded yet: still in the operations wallet, and not the platform's. */
  creatorPending: raw,
  /** Graduation Fees withheld from the Creators' share so far (ADR 0015): part of `total` that stays the platform's. */
  graduationFee: raw,
});
export type RevenueTotal = z.infer<typeof RevenueTotal>;

export const RevenueDay = z.object({
  /** A UTC calendar day, YYYY-MM-DD. */
  day: z.iso.date(),
  /** What each asset collected that day; assets with nothing that day are left out. */
  assets: z.array(RevenueStreams.extend({ chain: Chain, asset: RevenueAsset })),
});
export type RevenueDay = z.infer<typeof RevenueDay>;

export const Revenue = z.object({
  /** The hot wallet every collection pays into (ADR 0004). */
  operationsWallet: base58,
  /** Where sweeps go; null until one is configured. */
  treasury: base58.nullable(),
  /** The operations wallet's SOL is swept once it holds more than this, in lamports... */
  sweepThresholdLamports: raw,
  /** ...down to this, which stays behind for network fees. */
  sweepFloatLamports: raw,
  /** All-time totals per asset, SOL first, then by ticker. */
  totals: z.array(RevenueTotal),
  /** Daily totals for the latest 90 days with revenue, newest first. */
  days: z.array(RevenueDay),
  /**
   * The Platform Net (ADR 0019) per chain and together (#254): what each chain collected less its Creators' share,
   * valued in SOL at the Quote Registry's latest prices, in lamports. An asset without a price counts for nothing.
   */
  platformNet: z.object({ lamports: raw, chains: z.array(z.object({ chain: Chain, lamports: raw })) }),
});
export type Revenue = z.infer<typeof Revenue>;

// ---------------------------------------------------------------------------------------------------------------------
// Operator: scheduled job runs.

export const JobName = z.enum([
  "quote-registry", "graduation-watch", "fee-collector", "creator-forward", "reward-tax-lock", "reward-rounds", "burn", "metadata-upload", "mentions", "rebates", "indexer",
  // The EVM chains' jobs (#254), each run for every chain `EVM_DEPLOYMENTS` names, after Solana's.
  "keeper", "evm-ladder", "evm-rebates", "evm-quotes",
  // The Reward Engine on each EVM chain (#255, ADR 0029): the Holding Checks, and each round's Round Root posted by the round key.
  "evm-rewards",
]);
export type JobName = z.infer<typeof JobName>;

export const JobRun = z.object({
  id: z.string(),
  job: JobName,
  /** `skipped` when another run of the same job held its lease. */
  status: z.enum(["running", "succeeded", "failed", "skipped"]),
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
  /** What the run did, in the job's own terms. */
  summary: z.unknown().nullable(),
  error: z.string().nullable(),
});
export type JobRun = z.infer<typeof JobRun>;

/** A transaction a job signed that has not landed, failed or expired yet. */
export const PendingJobTransaction = z.object({
  signature: z.string(),
  job: z.string(),
  purpose: z.string(),
  subject: z.string(),
  createdAt: z.iso.datetime(),
});
export type PendingJobTransaction = z.infer<typeof PendingJobTransaction>;

/** Newest first. */
export const JobRunList = z.object({ runs: z.array(JobRun), pending: z.array(PendingJobTransaction) });
export type JobRunList = z.infer<typeof JobRunList>;
