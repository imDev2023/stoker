import { z } from "zod";
import { CreatorEarningsDestination } from "./launchModes";
import { QuoteLabel, QuoteRef } from "./quotes";
import { EvmAddress, EvmChain, EvmHash, EvmQuoteOption, EvmTransaction } from "./evm";

/**
 * The rest of the site for a coin on an EVM chain (#256, PRD #231): what a coin's page, `/creator`, `/fees`, the
 * contracts page and the Quote Assets read beyond launching and trading (#253). Each figure is read from the chain's
 * contracts or from what the chain's Indexer wrote, never a constant: the web stays a pure client (ADR 0003).
 *
 * Amounts are raw units as decimal strings; a Stock Token's are raw too, with its multiplier in force beside them on its
 * `QuoteRef` (ADR 0028, story 31).
 */

const raw = z.string().regex(/^\d{1,78}$/, "must be a raw integer amount");
const iso = z.iso.datetime();

// ------------------------------------------------------------------------------------------------ the Graduation Hold

/**
 * GET /v1/launches/:coin/graduation for a coin on an EVM chain (ADR 0024, story 52): its Graduation Target, the price
 * now, and how much of the Graduation Hold the price has kept, read from the hook at one block (`graduationNow`, which
 * judges the price standing now as the next swap would, and `graduationOf`, what has been recorded).
 */
export const EvmGraduationHold = z.object({
  chain: EvmChain,
  coin: EvmAddress,
  pool: EvmHash,
  /** The Graduation Target: whole Quote Asset units for one whole coin, and what the whole supply is worth there. */
  target: z.object({ price: z.number(), marketCap: z.number() }),
  /** The pool's price at `block`, in the same terms. */
  price: z.number(),
  /** Whether the price at `block` stands at or above the target. */
  atOrAbove: z.boolean(),
  /** The Graduation Hold's length, as the hook has it: one hour. */
  holdSeconds: z.number().int(),
  /** When the price the hold counts from was left; null while the price stands under the target. Kept once graduated. */
  holdSince: iso.nullable(),
  /** How much of the hold the price has kept by `asOf`: 0 with no hold, `holdSeconds` at most. */
  heldSeconds: z.number().int(),
  /** When the coin graduated, as the hook recorded it; null until a swap or a call records it. */
  graduatedAt: iso.nullable(),
  /**
   * When the running hold completes, or completed: the Graduation the next swap or call to `graduate` records, which a
   * Creator Lock's clock and the Active Days start from. Null with no hold running.
   */
  graduatesAt: iso.nullable(),
  /** The chain's time and block the figures were read at. */
  asOf: iso,
  block: z.number().int(),
});
export type EvmGraduationHold = z.infer<typeof EvmGraduationHold>;

// ------------------------------------------------------------------------------------------------ the Creator Lock

/**
 * GET /v1/launches/:coin/lock for a coin on an EVM chain (ADR 0024, story 20): the coin's Creator Lock contract and where
 * its schedule stands, read from that contract at one block. Nothing is released before Graduation; from Graduation the
 * cliff runs, then the rest is released evenly over the unlock time. Only the Creator's own address claims.
 */
export const EvmCreatorLockStatus = z.object({
  chain: EvmChain,
  coin: EvmAddress,
  /** The Creator, the only address that claims and where the coins go. */
  creator: EvmAddress,
  /** The lock's own contract, which holds the coins. */
  lock: EvmAddress,
  terms: z.object({
    /** The share of the supply locked, in basis points, and the coins, raw units. */
    bps: z.number().int(),
    amount: raw,
    cliffSeconds: z.number().int(),
    unlockSeconds: z.number().int(),
  }),
  /** When the coin graduated, which starts the clock; null until then. */
  graduatedAt: iso.nullable(),
  /** When the cliff ends and the release starts, and when the last coin is released; null before Graduation. */
  unlockStartsAt: iso.nullable(),
  unlockEndsAt: iso.nullable(),
  /** Released by the schedule at `asOf`, claimed or not; claimed so far; what a claim pays now. Raw units. */
  released: raw,
  claimed: raw,
  claimable: raw,
  /** Coins still in the lock: the amount less what has been claimed. */
  stillLocked: raw,
  asOf: iso,
  block: z.number().int(),
});
export type EvmCreatorLockStatus = z.infer<typeof EvmCreatorLockStatus>;

/** Body of POST /v1/launches/:coin/lock/claim for a coin on an EVM chain: the wallet claiming, which must be the Creator's. */
export const EvmCreatorLockClaimRequest = z.object({ wallet: EvmAddress });
export type EvmCreatorLockClaimRequest = z.infer<typeof EvmCreatorLockClaimRequest>;

/** The claim, ready for the Creator's wallet to send as it is. */
export const PreparedEvmCreatorLockClaim = z.object({
  chain: EvmChain,
  transaction: EvmTransaction,
  /** What a claim would pay at the block the transaction was tried at: it pays at least this, since more may be released before it lands. */
  amount: raw,
});
export type PreparedEvmCreatorLockClaim = z.infer<typeof PreparedEvmCreatorLockClaim>;

// ------------------------------------------------------------------------------------------------ trading elsewhere

/** A Uniswap venue a coin can trade in besides its Stoker pool. */
export const OutsideVenue = z.enum(["v2", "v3", "v4"]);
export type OutsideVenue = z.infer<typeof OutsideVenue>;

/** Coins traded in the coin's own Stoker pool and in every other pool the Indexer found, over one span. */
const OutsideSpan = z.object({
  /** Coins traded in the coin's Stoker pool, raw units, both sides counted. */
  own: raw,
  /** Coins traded in its other pools, raw units, both sides counted. */
  outside: raw,
  /** `outside` over both together; null when nothing traded. */
  outsideShare: z.number().nullable(),
});

/**
 * GET /v1/launches/:coin/outside for a coin on an EVM chain (ADR 0025, story 28): what share of the coin's trading happens
 * outside its Stoker pool, where neither the Platform Fee nor the coin's tax is taken, from the trades the chain's
 * Indexer wrote: its own pool's, and those of every Uniswap v2, v3 and v4 pool anyone opened with the coin in it on a
 * chain whose profile names those venues. Measured in coins traded, since another pool may be paired with anything.
 */
export const EvmOutsideTrading = z.object({
  chain: EvmChain,
  coin: EvmAddress,
  /** The venues looked in on this chain. */
  venues: z.array(OutsideVenue),
  /** The last 24 hours, and the coin's whole life. */
  day: OutsideSpan,
  life: OutsideSpan,
  /** Each other pool found, the most traded first. */
  pools: z.array(
    z.object({
      venue: OutsideVenue,
      /** A v2 or v3 pool's address, or a v4 pool's id. */
      pool: z.string(),
      /** The other asset in the pool; the zero address for the chain's native asset. */
      pairedWith: EvmAddress,
      /** Coins traded in it over the coin's life, raw units, and how many trades. */
      coinsTraded: raw,
      trades: z.number().int(),
    }),
  ),
  /** How far the Indexer has looked for other pools' trades; null before its first look. */
  indexedThrough: z.object({ block: z.number().int(), time: iso.nullable() }).nullable(),
});
export type EvmOutsideTrading = z.infer<typeof EvmOutsideTrading>;

// ------------------------------------------------------------------------------------------------ the contracts

/** One contract of ours, or one of Uniswap's that ours stand on, on an EVM chain. */
export const EvmContract = z.object({
  /** Its name in the source, `StokerFactory`, `PoolManager`. */
  name: z.string(),
  /** What it does, in a sentence. */
  role: z.string(),
  address: EvmAddress,
  /** Where its verified source is read: the address's contract page on the chain's explorer. */
  source: z.string(),
  /** Where its ABI is served as JSON, a path on this API; null for Uniswap's, whose ABIs are Uniswap's to publish. */
  abi: z.string().nullable(),
});
export type EvmContract = z.infer<typeof EvmContract>;

/** One EVM chain's contracts (story 44): ours, and Uniswap's that ours use, each with its verified source. */
export const EvmChainContracts = z.object({
  chain: EvmChain,
  /** The chain's name in plain text, in full. */
  name: z.string(),
  chainId: z.number().int(),
  explorer: z.string(),
  /** The unaudited statement's link (ADR 0030): where the contracts' verified source is read. */
  source: z.string(),
  contracts: z.array(EvmContract),
  uniswap: z.array(EvmContract),
});
export type EvmChainContracts = z.infer<typeof EvmChainContracts>;

/** GET /v1/contracts: every EVM chain this API reads, or those `?chains=` names. */
export const EvmContractsList = z.object({ chains: z.array(EvmChainContracts) });
export type EvmContractsList = z.infer<typeof EvmContractsList>;

// ------------------------------------------------------------------------------------------------ fees per chain

/**
 * One EVM chain's fee figures as `GET /v1/platform` answers them (story 38, ADR 0027), each read from that chain's
 * contracts at `readAt`: the factory's Platform Fee and Opening Fee, the Quote Registry's Referrer Fee caps, the taxes a
 * Launch may take, and Uniswap's protocol fee on every Stoker pool from `StateView.getSlot0`. `figures` is null, with
 * `error` saying why, when the chain could not be read: the site then shows no figure for it.
 */
export const EvmChainFees = z.object({
  chain: EvmChain,
  name: z.string(),
  figures: z
    .object({
      platformFeeBps: z.number().int(),
      /** The lowest and the highest Referrer Fee cap among the chain's Listings, in basis points; null with no Listing. */
      referrerFeeCapBps: z.object({ min: z.number().int(), max: z.number().int() }).nullable(),
      /** The Reward Tax's and the Stoke Tax's rates a Launch may take. */
      taxRatesBps: z.array(z.number().int()),
      /** Every buy's fees together at a Launch's own second, and the seconds the Opening Fee takes to fall to nothing. */
      openingFee: z.object({ startBps: z.number().int(), seconds: z.number().int() }),
      /**
       * Uniswap's protocol fee on the chain's Stoker pools now, the highest of either direction, in pips (millionths of
       * an amount), and how many pools were read and how many carry one.
       */
      protocolFee: z.object({ pools: z.number().int(), withFee: z.number().int(), maxPips: z.number().int() }),
      /** The unaudited statement's link: where the contracts' verified source is read. */
      source: z.string(),
      readAt: iso,
    })
    .nullable(),
  error: z.string().nullable(),
});
export type EvmChainFees = z.infer<typeof EvmChainFees>;

// ------------------------------------------------------------------------------------------------ Quote Assets

/**
 * A listed Quote Asset on an EVM chain (ADR 0028, story 41) with its Quote Risk Labels: the issuer's powers over it
 * (blocklist, pause, burn, upgrade) among them, each a label and never a bar.
 */
export const EvmQuoteAsset = EvmQuoteOption.extend({
  /** What the chain calls it when it is one of its tokenized stocks ("Stock Token"); null otherwise. */
  stockName: z.string().nullable(),
  /** Its contract's page on the chain's explorer; null for the native asset, which has none. */
  explorer: z.string().nullable(),
  labels: z.array(QuoteLabel),
});
export type EvmQuoteAsset = z.infer<typeof EvmQuoteAsset>;

/** GET /v1/chains/:chain/quotes: the Quote Assets the chain's Quote Registry lists now, the native asset first. */
export const EvmQuoteAssetList = z.object({ chain: EvmChain, name: z.string(), quotes: z.array(EvmQuoteAsset) });
export type EvmQuoteAssetList = z.infer<typeof EvmQuoteAssetList>;

// ------------------------------------------------------------------------------------------------ Creator Earnings

/**
 * GET /v1/chains/:chain/creators/:wallet/earnings (story 19): what each coin the wallet launched on the chain has earned
 * its Creator Earnings Destination, from the hook's own book (`creatorCreditedOf`, every Credit its swaps recorded,
 * paid or not), and the Credits still owed to the wallet itself, which the next Payout Call pays.
 */
export const EvmCreatorEarnings = z.object({
  chain: EvmChain,
  wallet: EvmAddress,
  coins: z.array(
    z.object({
      coin: EvmAddress,
      name: z.string(),
      symbol: z.string(),
      image: z.string().nullable(),
      pool: EvmHash,
      quote: QuoteRef,
      destination: CreatorEarningsDestination,
      /** Every Credit the coin's trades recorded to its Destination since launch, raw units of its Quote Asset. */
      earned: raw,
      /** Its Creator Tier now, and the Creator's share of each Platform Fee at that tier, in basis points. */
      tier: z.number().int(),
      shareBps: z.number().int(),
    }),
  ),
  /** Credits owed to the wallet now, per Quote Asset, which no Payout Call has paid yet. */
  owed: z.array(z.object({ quote: QuoteRef, amount: raw })),
  asOf: iso,
  block: z.number().int(),
});
export type EvmCreatorEarnings = z.infer<typeof EvmCreatorEarnings>;
