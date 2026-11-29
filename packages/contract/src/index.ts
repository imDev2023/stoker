import { z } from "zod";
import { LaunchMarket } from "./board";
import { PublishedBudgetTable } from "./budget";
import { PublishedCreatorLadder } from "./ladder";
import { Chain, ChainAddress, PoolRef } from "./chains";
import { EvmAddress, EvmChain, EvmHash, EvmSignature } from "./evm";
import { GraduationTarget, QuoteRef } from "./quotes";
import { CurveProgress, Graduation, SolRouteSource } from "./trades";
import { EvmChainFees } from "./evmSite";
import { CreatorEarningsDestination, CreatorLockTerms, LaunchModeFields, LaunchModesSummary, LiquidityTax, RewardTax } from "./launchModes";

/** The public API contract, shared by the API (which validates with it) and every client, including our web app. */

export * from "./quotes";
export * from "./trades";
export * from "./creatorEarnings";
export * from "./board";
export * from "./launchModes";
export * from "./revenue";
export * from "./rewards";
export * from "./burns";
export * from "./budget";
export * from "./ladder";
export * from "./rebates";
export * from "./apiKeys";
export * from "./operator";
export * from "./region";
export * from "./trust";
export * from "./marks";
export * from "./creatorLock";
export * from "./chains";
export * from "./evm";
export * from "./evmSite";
export * from "./evmRewards";

/** The runtime's own URL (a Worker's, Node's and a browser's are one standard); this package's `lib` names no runtime. */
declare const URL: new (url: string) => { hostname: string };

const base58 = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/, "must be a base58 address");
/**
 * The links a coin can carry, in the order the launch form asks for them (owner, 2026-11-02: Telegram first, since coins
 * with one graduated nine times as often; the three the form shows first, then the rest behind "More links"). Each is
 * an optional web address on the form (on its own site's hosts for every kind but the website, `LINK_HOSTS`), a column
 * of the hosted metadata, a key of the Arweave document's extensions and a link on the coin page.
 */
export const LINK_KINDS = ["telegram", "x", "website", "discord", "tiktok", "instagram", "youtube"] as const;
export type LinkKind = (typeof LINK_KINDS)[number];
/** Every kind whose link must be on its own site; a coin's website may be anywhere. */
export type HostedLinkKind = Exclude<LinkKind, "website">;
/**
 * The hosts each kind's link may be on (#223; the owner's to change): a Telegram link that leads to another site is how
 * a visitor gets sent to a page that asks for their wallet. The first host is the one the site names in a field.
 */
export const LINK_HOSTS: Record<HostedLinkKind, readonly string[]> = {
  telegram: ["t.me", "telegram.me"],
  x: ["x.com", "twitter.com"],
  discord: ["discord.gg", "discord.com"],
  tiktok: ["tiktok.com"],
  instagram: ["instagram.com"],
  youtube: ["youtube.com", "youtu.be"],
};
/** The subdomains each of those hosts is also taken under: `www.` and the sites' mobile ones. No other subdomain is. */
export const LINK_HOST_PREFIXES = ["www.", "m.", "mobile."] as const;

/**
 * Whether a link of this kind is on one of its kind's hosts; a website is wherever it is. The address is read as a
 * browser reads it, so the host is where a click really leads: "t.me@example.com" and "example.com\@t.me" are both on
 * example.com, and a lookalike letter makes another host. An address a browser cannot read is on no host.
 */
export function linkHostAllowed(kind: LinkKind, link: string): boolean {
  if (kind === "website") return true;
  let host: string;
  try {
    host = new URL(link).hostname;
  } catch {
    return false;
  }
  return LINK_HOSTS[kind].some((h) => host === h || LINK_HOST_PREFIXES.some((p) => host === p + h));
}

/** A kind's hosts as a sentence names them: "t.me or telegram.me". */
export const linkHostsText = (kind: HostedLinkKind) => LINK_HOSTS[kind].join(" or ");

/** The longest address a link may be. */
export const LINK_MAX_LENGTH = 200;
const webAddress = z.union([z.url({ protocol: /^https?$/ }).max(LINK_MAX_LENGTH), z.literal("")]);
/**
 * One link of the launch form: empty, or a web address over http or https of up to `LINK_MAX_LENGTH` characters that,
 * for every kind but the website, is on its kind's hosts. A link on another host is refused with one issue at the
 * field's own path, whose message names the hosts.
 */
const linkField = (kind: LinkKind) =>
  (kind === "website"
    ? webAddress
    : webAddress.refine((v) => v === "" || linkHostAllowed(kind, v), {
        error: `must be a link on ${linkHostsText(kind)}`,
        // An address that is no web address at all has been told so already.
        when: (payload) => payload.issues.length === 0,
      })
  )
    .optional()
    .transform((v) => v || undefined);

/** A coin's links as the API answers them: every kind, null where the Creator gave none. */
export const LaunchLinks = z.object(Object.fromEntries(LINK_KINDS.map((k) => [k, z.string().nullable()])) as Record<LinkKind, z.ZodNullable<z.ZodString>>);
export type LaunchLinks = z.infer<typeof LaunchLinks>;

export const LAUNCH_IMAGE_MAX_BYTES = 2 * 1024 * 1024;
export const LAUNCH_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;

/** Text fields of the launch form; the image travels alongside as a multipart file. */
export const PrepareLaunchFields = z.object({
  creator: base58,
  /** The Quote Asset's mint; see GET /v1/quotes. */
  quoteMint: base58,
  name: z.string().trim().min(1).max(32),
  symbol: z.string().trim().min(1).max(10).regex(/^[A-Za-z0-9$]+$/, "letters, digits and $ only"),
  description: z.string().trim().max(1000).default(""),
  website: linkField("website"),
  x: linkField("x"),
  telegram: linkField("telegram"),
  discord: linkField("discord"),
  tiktok: linkField("tiktok"),
  instagram: linkField("instagram"),
  youtube: linkField("youtube"),
}).extend(LaunchModeFields.shape);
export type PrepareLaunchFields = z.infer<typeof PrepareLaunchFields>;

/** The launch types by the names the form's fields carry: `rewardTax` makes a Reward Launch, `liquidityTax` a Stoke Launch. An EVM chain has no airdrop at launch. */
const evmModeFields = LaunchModeFields.omit({ airdrop: true });

/**
 * Text fields of POST /v1/launches/prepare for an EVM chain (`chain` names it, #253); the image travels alongside as a
 * multipart file on the first call. A First Buy in an ERC-20 takes two calls: the first answers with a step to do in the
 * wallet (`approve` or `permit`), the second carries `salt` back, and with it the permit's signature, and answers the
 * launch itself. The second call needs no image: the coin's address already names the one stored.
 */
export const PrepareEvmLaunchFields = z
  .object({
    chain: EvmChain,
    creator: EvmAddress,
    /** The Quote Asset's contract; `EVM_NATIVE` for the chain's native asset. It must be listed. */
    quote: EvmAddress,
    name: z.string().trim().min(1).max(32),
    symbol: z.string().trim().min(1).max(10).regex(/^[A-Za-z0-9$]+$/, "letters, digits and $ only"),
    description: z.string().trim().max(1000).default(""),
    website: linkField("website"),
    x: linkField("x"),
    telegram: linkField("telegram"),
    discord: linkField("discord"),
    tiktok: linkField("tiktok"),
    instagram: linkField("instagram"),
    youtube: linkField("youtube"),
    /** The salt an earlier answer gave for this coin; empty on the first call, when the API chooses one. */
    salt: z.union([EvmHash, z.literal("")]).optional().transform((v) => v || undefined),
    /** The deadline of the permit the Creator signed, as the earlier answer gave it. */
    permitDeadline: z.union([z.string().regex(/^\d+$/), z.literal("")]).optional().transform((v) => v || undefined),
    permitSignature: z.union([EvmSignature, z.literal("")]).optional().transform((v) => v || undefined),
  })
  .extend(evmModeFields.shape);
export type PrepareEvmLaunchFields = z.infer<typeof PrepareEvmLaunchFields>;

/**
 * Why a chain's own rules refuse a launch's text (#253): on Robinhood Chain the chain's marks and their look-alikes in a
 * name, ticker, description or link, the ticker HOOD, a listed Stock Token's symbol as a ticker, and "Robinhood Token"
 * in a name (ADR 0028). `field` is the form's field; `reason` is the sentence the form shows and a prepare refuses with.
 */
export const LaunchRefusal = z.object({
  field: z.enum(["name", "symbol", "description", ...LINK_KINDS]),
  reason: z.string(),
});
export type LaunchRefusal = z.infer<typeof LaunchRefusal>;

export const PreparedLaunch = z.object({
  /** Base64 v0 transaction, already signed by the new mint; the Creator's wallet signs as fee payer and sends it. */
  transaction: z.string(),
  mint: base58,
  pool: base58,
  metadataUri: z.string(),
  lastValidBlockHeight: z.number().int(),
  /** Fixed in the transaction from the Quote Asset's price at the moment it was first prepared; a retry keeps it. */
  graduationTarget: GraduationTarget,
}).extend(LaunchModesSummary.shape);
export type PreparedLaunch = z.infer<typeof PreparedLaunch>;

/** How a coin copies a protected one: its ticker, its name, its image, or a near miss (one letter off, a word like "baby" added). */
export const CopyKind = z.enum(["ticker", "name", "image", "near"]);
export type CopyKind = z.infer<typeof CopyKind>;

/** A launched coin inside its Copy Protection window (#120, ADR 0012). */
export const ProtectedCoin = z.object({
  /** The protected coin's address, on whichever chain it launched (#253: the window covers every chain). */
  mint: ChainAddress,
  /** The chain the protected coin launched on. */
  chain: Chain,
  symbol: z.string(),
  name: z.string(),
  launchedAt: z.iso.datetime(),
  /** When anyone may use its name, ticker and image again. */
  protectedUntil: z.iso.datetime(),
});
export type ProtectedCoin = z.infer<typeof ProtectedCoin>;

/**
 * What the Copy Protection check says about one field: free to use; taken by a protected coin (`of`, `kind`, and the
 * sentence a prepare would refuse with); or unchecked, for an image the API can't read (WebP and GIF are not hashed yet,
 * nor a picture under 16 pixels a side).
 */
export const CopyVerdict = z.object({
  status: z.enum(["free", "taken", "unchecked"]),
  kind: CopyKind.nullable(),
  of: ProtectedCoin.nullable(),
  reason: z.string().nullable(),
});
export type CopyVerdict = z.infer<typeof CopyVerdict>;

/** Text fields of POST /launches/check; the image, when checked, travels alongside as a multipart file. */
export const CopyCheckFields = z.object({
  /** The chain the coin would launch on (#253); Solana when left out. A chain's own rules for a name are checked too (`refusals`). */
  chain: Chain.default("solana"),
  /** The Creator's wallet: a Creator may reuse their own coins' name, ticker and image. */
  creator: ChainAddress.optional(),
  name: z.string().trim().max(32).optional(),
  symbol: z.string().trim().max(10).optional(),
  /** The description and the links, which an EVM chain's own rules read (ADR 0028); never compared with another coin's. */
  description: z.string().trim().max(1000).optional(),
  /** Every link the form holds, one a line. */
  links: z.string().max(2_000).optional(),
});
export type CopyCheckFields = z.infer<typeof CopyCheckFields>;

/** The check's answer: a verdict for each field that was sent, null for one that wasn't. */
export const CopyCheck = z.object({
  name: CopyVerdict.nullable(),
  symbol: CopyVerdict.nullable(),
  image: CopyVerdict.nullable(),
  /** The window every launch gets, in seconds. */
  protectionSeconds: z.number().int(),
  /** What the chain's own rules refuse in the text sent (#253, ADR 0028); left out on a chain with no such rules, Solana among them. */
  refusals: z.array(LaunchRefusal).optional(),
});
export type CopyCheck = z.infer<typeof CopyCheck>;

export const LaunchSummary = z.object({
  /** The chain the coin lives on (#252): `solana`, or an EVM chain such as `robinhood`. */
  chain: Chain,
  /** The coin's address: its mint on Solana, its ERC-20 contract on an EVM chain. */
  mint: ChainAddress,
  /** Its curve on Solana; its Uniswap v4 pool's id on an EVM chain, where it trades from launch for good. */
  pool: PoolRef,
  creator: ChainAddress,
  quote: QuoteRef,
  name: z.string(),
  symbol: z.string(),
  metadataUri: z.string(),
  image: z.string().nullable(),
  description: z.string().nullable(),
  links: LaunchLinks,
  /** Raw units of the Quote Asset, as a decimal string. */
  graduationTarget: z.string(),
  /**
   * The coin's total supply at launch, raw units as a decimal string: the launch shape it launched on (1T coins since
   * #166, 1B for earlier coins), which every figure about the coin divides by.
   */
  supply: z.string().regex(/^\d+$/),
  curve: CurveProgress,
  /** Set once Raydium has moved the Launch into its CPMM pool, where it trades from then on. */
  graduation: Graduation.nullable(),
  /** A Reward Launch's Reward Tax; null for a standard coin and for a Liquidity Launch, which pays its holders nothing. */
  rewardTax: RewardTax.nullable(),
  /** A Liquidity Launch's tax (#215), all of it added to the coin's own pool as locked liquidity; null for any other coin. */
  liquidityTax: LiquidityTax.nullable(),
  /** Where the Creator's earnings on the coin go (ADR 0011), fixed at launch: a coin launched without our API pays its Creator's wallet. */
  earningsDestination: CreatorEarningsDestination,
  /**
   * The Creator Lock (ADR 0023): the coins the launch kept back from its sale for the Creator, as the launch transaction
   * set them, and the share of the supply they are; null for a coin that locked nothing. What has unlocked and been
   * claimed is on `GET /v1/launches/{mint}/lock`, read from the chain.
   */
  creatorLock: CreatorLockTerms.nullable(),
  market: LaunchMarket,
  /**
   * The price over the last 24 hours, in whole Quote Asset units per whole coin: 24 points an hour apart, the latest last,
   * each the price after the last trade at or before its hour (for an hour before the coin's first trade, the curve's
   * starting price), so the last point is the price now. Empty for a coin nobody has traded. Only in a list asked for it
   * (`GET /v1/launches?fields=sparkline`); absent otherwise.
   */
  sparkline: z.array(z.number()).optional(),
  /** Copy Protection (#120, ADR 0012): until when nobody else may launch a coin here with this one's name, ticker or image. */
  protection: z.object({ until: z.iso.datetime() }),
  /**
   * The earlier coin whose name, ticker or image this one took, with how: a label on the coin, which stays listed. Inside
   * the original's window only a launch made without our API, or prepared in the minute before the original was indexed,
   * lands as one; after the window anyone may launch such a coin, and the label still says so. Null for an original.
   */
  copyOf: ProtectedCoin.extend({ kind: CopyKind }).nullable(),
  createdSignature: z.string(),
  createdAt: z.iso.datetime(),
});
export type LaunchSummary = z.infer<typeof LaunchSummary>;

export const LaunchList = z.object({
  launches: z.array(LaunchSummary),
  /** The `offset` of the next page; null on the last page. */
  nextOffset: z.number().int().nullable(),
});
export type LaunchList = z.infer<typeof LaunchList>;

export const ApiError = z.object({ error: z.string(), details: z.unknown().optional() });
export type ApiError = z.infer<typeof ApiError>;

/** Client-visible platform facts, so clients never hard-code them. */
export const PlatformInfo = z.object({
  cluster: z.enum(["localnet", "devnet", "mainnet"]),
  rpcUrl: z.string(),
  /** Raydium's LaunchLab program on this cluster, for anyone building a transaction without our API. */
  launchlabProgram: base58,
  platformConfig: base58,
  /** Every Launch's Graduation Target is worth this much SOL, in lamports, at the moment it launches. */
  graduationTargetLamports: z.string(),
  /**
   * The Graduation Fee (ADR 0015): what the platform charges when a coin graduates, in lamports, withheld from the
   * Creator's share of what it collects on the coin in the coin's Quote Asset; "0" when no fee is charged.
   */
  graduationFeeLamports: z.string(),
  platformFeeBps: z.number(),
  /** LaunchLab's on-chain creator fee on curve trades, as the chain has it: 0 on our platform (ADR 0009). */
  creatorFeeBps: z.number(),
  /** The creator fee of the CPMM config graduated pools use, which the platform collects after Graduation (1% on mainnet). */
  poolCreatorFeeBps: z.number(),
  /**
   * The share of that creator fee Raydium keeps for itself when it is collected (`creator_fee_share_rate` on the CPMM
   * config), in basis points of the fee: 500 on mainnet's 1% config, so of a pool trade's `poolCreatorFeeBps` the
   * platform receives `poolCreatorFeeBps * (1 - poolCreatorFeeShareBps / 10_000)` and Raydium the rest on top of
   * `raydiumFee.poolBps`.
   */
  poolCreatorFeeShareBps: z.number(),
  /**
   * Raydium's own fee on a trade, which a trader pays on top of the platform's: on the curve the GlobalConfig's trade
   * fee (SOL's, the same on every GlobalConfig when checked), after Graduation the CPMM config's trade fee. A trader
   * pays `platformFeeBps + creatorFeeBps + raydiumFee.curveBps` on the curve and `poolCreatorFeeBps + raydiumFee.poolBps`
   * in the pool.
   */
  raydiumFee: z.object({
    curveBps: z.number(),
    poolBps: z.number(),
    /**
     * The share of the pool trade fee that stays with the liquidity providers, in basis points of that fee (8400 on
     * mainnet's config; Raydium keeps the rest as its protocol and fund fees). Every graduated pool's liquidity is locked
     * with the platform holding its Fee Key, so this share reaches the platform.
     */
    poolLpShareBps: z.number(),
  }),
  /**
   * The Creator Forward (ADR 0009): what the platform pays a Creator out of what it collects on their coin's trades.
   * `shareBps` is the first Creator Tier's share, half: `curveBps` of every curve trade (out of the Platform Fee) and
   * `poolBps` of every pool trade (out of the pool creator fee at the rate of the CPMM config graduated pools use, less
   * Raydium's share of it). After Graduation the share of the pool creator fee climbs with the coin's Active Days,
   * by `ladder` (ADR 0020): the version in force and any announced for later. Paid in the Quote Asset once the amount
   * owed is worth `minLamports`.
   */
  creatorForward: z.object({
    shareBps: z.number().int(), curveBps: z.number(), poolBps: z.number(), minLamports: z.string(), ladder: PublishedCreatorLadder,
  }),
  /**
   * The Budget Table (ADR 0019): how what the platform keeps after the Creators' share is divided between the Burn, the
   * Flywheel, the trader programs and the treasury, as the version in force and any announced for later.
   */
  budgetTable: PublishedBudgetTable,
  /** What a referred curve trade pays its referrer, in basis points, where the Quote Asset allows a share fee. */
  referralShareBps: z.number().int(),
  /** Where buys paid with SOL on a Launch paired with anything else get their Quote Asset; null when this deployment has no route. */
  solRoute: SolRouteSource.nullable(),
  /** How much less of the Quote Asset than the price gives such a swap may deliver before the buy fails, in basis points: the route's slippage limit, fixed. */
  solRouteToleranceBps: z.number().int(),
  /**
   * Each EVM chain's fee figures, read from its contracts (#256, story 38): every EVM chain this API reads, or those
   * `?chains=` names; empty where it reads none, as Solana's deployments do.
   */
  evm: z.array(EvmChainFees).default([]),
});
export type PlatformInfo = z.infer<typeof PlatformInfo>;

/** Something the operator must act on, such as a Launch whose curve sold out but that Raydium has not migrated. */
export const OperatorAlert = z.object({
  /** `indexer_skipped`: an EVM chain's Indexer set aside a transaction it could not write (its hash is the subject), and went on (#252). */
  kind: z.enum(["graduation_stuck", "reward_tax_unlocked", "job_failed", "reward_round_stalled", "indexer_skipped", "indexer_behind", "keeper_low", "round_root_mismatch"]),
  /** What the alert is about: a Launch's mint, a job's name for `job_failed`, a round's id for `reward_round_stalled`. */
  subject: z.string(),
  message: z.string(),
  raisedAt: z.iso.datetime(),
  /** When the cause went away, such as the migration finally landing; null while it still needs attention. */
  resolvedAt: z.iso.datetime().nullable(),
});
export type OperatorAlert = z.infer<typeof OperatorAlert>;

export const OperatorAlertList = z.object({ alerts: z.array(OperatorAlert) });
export type OperatorAlertList = z.infer<typeof OperatorAlertList>;
