import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { Connection, PublicKey, type ParsedAccountData } from "@solana/web3.js";
import { alias } from "drizzle-orm/pg-core";
import { and, asc, count, desc, eq, ilike, inArray, like, ne, notInArray, or, sql, type SQL } from "drizzle-orm";
import { cpmmPdas, launchlabPdas, programsFor, WSOL_MINT } from "@launchpad/chain";
import {
  Chain as Chains, ChainsParam, LaunchListQuery, LINK_KINDS, SPARKLINE_POINTS, type CoinCreatorTier, type Holder, type HolderKind, type HolderList, type LaunchLinks, type LaunchList, type LaunchQuoteList,
  type Chain, type CreatorLockTerms, type LaunchSummary, type MarketValue,
} from "@launchpad/contract";
import { curves, evmQuoteAssets, graduations, launches, launchMarkets, launchMetadata, quoteAssets, trades, type Db } from "@launchpad/db";
import { chainFilter } from "../chains/filter";
import { canonicalAddress } from "../chains/address";
import { evmQuoteRef } from "../chains/evm/quotes";
import { evmBuyers } from "../chains/evm/config";
import { operationsKey, type AppEnv, type Config } from "../env";
import { coinTiers } from "../fees/ladder";
import { toQuoteRef } from "../quotes/assets";
import { graduationFeeOf } from "./creatorEarnings";
import { curveProgress } from "./trades";

/**
 * SOL's USD price, from its own row of the Quote Registry: an EVM asset is priced in SOL alone (#254), and its USD
 * figure goes through this. The subquery names the table itself, so its column is the inner row's, never the outer
 * query's joined Quote Asset.
 */
const SOL_USD = sql`(select q.price_usd::double precision from quote_assets q where q.mint = ${WSOL_MINT.toBase58()})`;

/** The read API for Launches: the board's sorted and filtered list, one Launch, the Quote Assets in use, and holders. */
export const launchRoutes = new Hono<AppEnv>();

type Filters = Omit<LaunchListQuery, "limit" | "offset" | "sort" | "chains"> & { mint?: string; chains?: LaunchListQuery["chains"] };

/** A LIKE pattern that matches the text itself: its `%`, `_` and `\` are escaped, so "100%" finds a coin called that. */
const likeText = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/**
 * The name or ticker contains the search (any case), or the coin's address starts with it: as written on Solana, whose
 * addresses are case-sensitive, and in any case on an EVM chain, whose addresses are stored checksummed while a wallet
 * or an explorer writes them in lower case (#279).
 */
function searchClause(q: string) {
  const contains = `%${likeText(q)}%`;
  const starts = `${likeText(q)}%`;
  return or(
    ilike(launches.name, contains), ilike(launches.symbol, contains), like(launches.mint, starts),
    /^0x[0-9a-fA-F]{1,40}$/.test(q) ? and(ne(launches.chain, "solana"), ilike(launches.mint, starts)) : undefined,
  );
}

/**
 * The Launches matching `filters`, each with its market figures, in `sort` order.
 * Every figure comes from what the Indexer wrote, whatever the venue: the status from the Launch's curve and Graduation, the
 * price from its latest trade on the curve or in its pool (launch_markets), the volume from its trades, and SOL and USD
 * values from the Quote Registry's prices.
 */
async function queryLaunches(db: Db, notHolders: string[], given: Filters, sort: LaunchListQuery["sort"] = "new", limit = 1, offset = 0) {
  // A caller's EVM address in any case finds the checksummed one the Indexer wrote (#252).
  const filters: Filters = {
    ...given,
    ...(given.mint ? { mint: canonicalAddress(given.mint) } : {}),
    ...(given.quote ? { quote: canonicalAddress(given.quote) } : {}),
    ...(given.creator ? { creator: canonicalAddress(given.creator) } : {}),
  };
  // The protected coin a copy launched against (Copy Protection, #120), for its label.
  const original = alias(launches, "original");
  const volume = db.$with("volume").as(
    db
      .select({ mint: trades.mint, raw: sql<string>`sum(${trades.quoteAmount})`.as("raw") })
      .from(trades)
      .where(sql`${trades.blockTime} > now() - interval '24 hours'`)
      .groupBy(trades.mint),
  );
  // Who holds the coin by the trades alone: a trader whose buys outweigh their sells. A floor on the chain's count
  // (transfers and airdrops move coins without a trade), cheap enough for every row of the board. The operations
  // wallet is never a holder: what it buys for a Creator's buyback it burns or locks in the pool in the same
  // transaction (ADR 0011), and what it sells is a Reward Launch's tax.
  const holding = db.$with("holding").as(
    db
      .select({ mint: trades.mint, trader: trades.trader })
      .from(trades)
      .where(notInArray(trades.trader, notHolders))
      .groupBy(trades.mint, trades.trader)
      .having(sql`sum(case when ${trades.side} = 'buy' then ${trades.baseAmount} else -${trades.baseAmount} end) > 0`),
  );
  const holders = db.$with("holders").as(db.select({ mint: holding.mint, n: sql<number>`count(*)::int`.as("n") }).from(holding).groupBy(holding.mint));
  // Graduated once Raydium has migrated it (the same rule as curveProgress); otherwise the curve's status, live until it
  // sells out. A Launch nobody has traded yet has no curve row.
  const status = sql<string>`case when ${graduations.mint} is not null then 'graduated' else coalesce(${curves.status}, 'live') end`;
  const whole = (raw: SQL | typeof launches.supply, decimals: SQL | typeof launches.decimals) =>
    sql`(${raw}::double precision / power(10::double precision, ${decimals}))`;
  const capQuote = sql`(${launchMarkets.price} * ${whole(launches.supply, launches.decimals)})`;
  const volRaw = sql`coalesce(${volume.raw}, 0)`;
  // A Solana coin's Quote Asset is in the Quote Registry; an EVM coin's in its chain's (#252), priced in SOL alone
  // (#254), so its USD figure goes through SOL's own (#257: the board read the Quote Registry's prices only, and every
  // EVM coin had no value in SOL or USD, sorted last by market cap and by trend, with no USD chart).
  const quoteDecimals = sql`coalesce(${quoteAssets.decimals}, ${evmQuoteAssets.decimals})`;
  const volQuote = whole(volRaw, quoteDecimals);
  const inSol = (v: SQL) => sql<number | null>`${v} * coalesce(${quoteAssets.priceSol}::double precision, ${evmQuoteAssets.priceSol}::double precision)`;
  const inUsd = (v: SQL) => sql<number | null>`${v} * coalesce(${quoteAssets.priceUsd}::double precision, ${evmQuoteAssets.priceSol}::double precision * ${SOL_USD})`;
  const progress = sql`coalesce(${curves.realQuote}, 0) / nullif(${launches.graduationTarget}, 0)`;
  // The price 24 hours ago, for the day's change: after the last trade before the window, or, for a coin younger than
  // that, before its first trade (the curve's starting price). Null until the coin has traded at all.
  const priceBefore = (window: SQL) => sql<number | null>`coalesce(
    (select ${trades.priceAfter} from ${trades} where ${trades.mint} = ${launches.mint} and ${trades.blockTime} <= ${window} order by ${trades.slot} desc, ${trades.eventIndex} desc limit 1),
    (select ${trades.priceBefore} from ${trades} where ${trades.mint} = ${launches.mint} and ${trades.blockTime} > ${window} order by ${trades.slot} asc, ${trades.eventIndex} asc limit 1)
  )`;
  const priceAgo = priceBefore(sql`now() - interval '24 hours'`);
  // The same five minutes back, for the board's short change.
  const priceAgo5m = priceBefore(sql`now() - interval '5 minutes'`);

  const order: Record<LaunchListQuery["sort"], SQL[]> = {
    new: [],
    trending: [sql`${inSol(volQuote)} desc nulls last`, sql`${launchMarkets.lastTradeAt} desc nulls last`],
    market_cap: [sql`${inSol(capQuote)} desc nulls last`],
    graduation: [sql`case ${status} when 'live' then 0 when 'graduating' then 1 else 2 end`, sql`${progress} desc nulls last`],
  };
  const where = and(
    filters.mint ? eq(launches.mint, filters.mint) : undefined,
    filters.q ? searchClause(filters.q) : undefined,
    filters.quote ? eq(launches.quoteMint, filters.quote) : undefined,
    filters.chain ? eq(launches.chain, filters.chain) : undefined,
    // The chains a site shows (#253): a chain it did not name is left out, whatever else was asked.
    filters.chains ? inArray(launches.chain, filters.chains) : undefined,
    filters.category ? sql`coalesce(${quoteAssets.category}, ${evmQuoteAssets.category}) = ${filters.category}` : undefined,
    filters.issuer ? eq(quoteAssets.issuer, filters.issuer) : undefined,
    filters.status ? sql`${status} = ${filters.status}` : undefined,
    filters.creator ? eq(launches.creator, filters.creator) : undefined,
  );

  return db
    .with(volume, holding, holders)
    .select({
      launch: launches,
      metadata: launchMetadata,
      original,
      curve: curves,
      graduation: graduations,
      quote: quoteAssets,
      evmQuote: evmQuoteAssets,
      market: launchMarkets,
      capQuote: sql<number | null>`${capQuote}`,
      capSol: inSol(capQuote),
      capUsd: inUsd(capQuote),
      volRaw: sql<string>`${volRaw}::text`,
      volQuote: sql<number>`${volQuote}`,
      volSol: inSol(volQuote),
      volUsd: inUsd(volQuote),
      priceAgo,
      priceAgo5m,
      holders: sql<number | null>`${holders.n}`,
    })
    .from(launches)
    .leftJoin(launchMetadata, eq(launchMetadata.id, launches.mint))
    .leftJoin(original, eq(original.mint, launches.copyOf))
    .leftJoin(curves, eq(curves.mint, launches.mint))
    .leftJoin(graduations, eq(graduations.mint, launches.mint))
    .leftJoin(launchMarkets, eq(launchMarkets.mint, launches.mint))
    .leftJoin(volume, eq(volume.mint, launches.mint))
    .leftJoin(holders, eq(holders.mint, launches.mint))
    // Amounts need the Quote Asset's decimals, so a Launch shows once the registry lists its Quote Asset. Every Launch the API
    // built already is; only one sent straight to a GlobalConfig newer than the last refresh waits for the next one. An
    // EVM coin's Quote Asset is read by its chain's Indexer before the coin is written (#252).
    .leftJoin(quoteAssets, and(eq(launches.chain, "solana"), eq(quoteAssets.mint, launches.quoteMint)))
    .leftJoin(evmQuoteAssets, and(eq(evmQuoteAssets.chain, launches.chain), eq(evmQuoteAssets.address, launches.quoteMint)))
    .where(and(where, sql`(${quoteAssets.mint} is not null or ${evmQuoteAssets.address} is not null)`))
    // Newest first by time across chains, since a slot and a block number cannot be compared; within Solana the order is
    // the slot's as before, a later slot never having an earlier block time.
    .orderBy(...order[sort], desc(launches.createdAt), desc(launches.createdSlot), asc(launches.mint))
    .limit(limit)
    .offset(offset);
}

type Row = Awaited<ReturnType<typeof queryLaunches>>[number];

/**
 * Wallets the board never counts as holders: the operations wallet (what it buys for a Creator it burns or locks) and
 * each EVM chain's Tax Vault (what it buys it burns or hands to the holders, #245).
 */
const notHolders = (env: AppEnv["Bindings"]) => [operationsKey(env).publicKey.toBase58(), ...evmBuyers(env)];

/** Postgres returns doubles computed from numerics as numbers or strings depending on the path; normalise to a number. */
const num = (v: number | string | null) => (v === null ? null : Number(v));

/** The day's price change as a fraction; null without a trade to measure from (see LaunchMarket.change24h). */
const change24h = (price: number | null, ago: number | null) => (price === null || ago === null || ago <= 0 ? null : price / ago - 1);

/** A coin's Creator Lock as the launch transaction set it, with the share of the supply it is; null without one. */
export function creatorLockTerms(l: Pick<typeof launches.$inferSelect, "lockedAmount" | "lockCliffSeconds" | "lockUnlockSeconds" | "supply">): CreatorLockTerms | null {
  if (l.lockedAmount === null) return null;
  return {
    bps: Number((BigInt(l.lockedAmount) * 10_000n) / BigInt(l.supply)),
    amount: l.lockedAmount,
    cliffSeconds: l.lockCliffSeconds ?? 0,
    unlockSeconds: l.lockUnlockSeconds ?? 0,
  };
}

/** The transaction that gave a coin's tax authority up after Graduation, for a Reward Tax and a Liquidity Launch's tax alike; null until then. */
const taxLocked = (l: { rewardTaxLockedSignature: string | null; rewardTaxLockedAt: Date | null }) =>
  l.rewardTaxLockedSignature && l.rewardTaxLockedAt ? { signature: l.rewardTaxLockedSignature, at: l.rewardTaxLockedAt.toISOString() } : null;

function toSummary(cfg: Config, r: Row, creatorTier: CoinCreatorTier | null = null): LaunchSummary {
  const l = r.launch;
  const m = r.metadata;
  const cap: MarketValue | null = r.capQuote === null ? null : { quote: num(r.capQuote)!, sol: num(r.capSol), usd: num(r.capUsd) };
  return {
    chain: l.chain as Chain,
    mint: l.mint,
    pool: l.pool,
    creator: l.creator,
    quote: r.quote ? toQuoteRef(r.quote) : evmQuoteRef(r.evmQuote!),
    name: l.name,
    symbol: l.symbol,
    metadataUri: l.metadataUri,
    image: m ? `${cfg.publicApiUrl}/metadata/${l.mint}/image` : null,
    description: m?.description ?? null,
    links: Object.fromEntries(LINK_KINDS.map((k) => [k, m?.[k] ?? null])) as LaunchLinks,
    graduationTarget: l.graduationTarget,
    supply: l.supply,
    curve: curveProgress(r.curve, r.graduation !== null),
    graduation: r.graduation && {
      pool: r.graduation.pool,
      signature: r.graduation.signature,
      graduatedAt: r.graduation.graduatedAt.toISOString(),
      price: r.graduation.price,
      fee: graduationFeeOf(r.graduation),
      creatorTier,
    },
    rewardTax:
      l.rewardTaxBps === null || l.taxKind === "liquidity"
        ? null
        : {
            bps: l.rewardTaxBps,
            payout: l.rewardPayout ?? "coin",
            burnBps: l.rewardBurnBps ?? 0,
            liquidityBps: l.rewardLiquidityBps ?? 0,
            locked: taxLocked(l),
          },
    liquidityTax: l.rewardTaxBps !== null && l.taxKind === "liquidity" ? { bps: l.rewardTaxBps, locked: taxLocked(l) } : null,
    earningsDestination: l.earningsDestination,
    creatorLock: creatorLockTerms(l),
    market: {
      price: r.market?.price ?? null,
      marketCap: cap,
      volume24h: { raw: r.volRaw, quote: num(r.volQuote)!, sol: num(r.volSol), usd: num(r.volUsd) },
      change24h: change24h(r.market?.price ?? null, num(r.priceAgo)),
      change5m: change24h(r.market?.price ?? null, num(r.priceAgo5m)),
      holders: num(r.holders) ?? 0,
      lastTradeAt: r.market?.lastTradeAt?.toISOString() ?? null,
    },
    protection: { until: new Date(l.createdAt.getTime() + cfg.copyProtectionSeconds * 1000).toISOString() },
    copyOf:
      l.copyOf && l.copyKind && r.original
        ? {
            mint: r.original.mint,
            chain: r.original.chain as Chain,
            symbol: r.original.symbol,
            name: r.original.name,
            launchedAt: r.original.createdAt.toISOString(),
            protectedUntil: new Date(r.original.createdAt.getTime() + cfg.copyProtectionSeconds * 1000).toISOString(),
            kind: l.copyKind,
          }
        : null,
    createdSignature: l.createdSignature,
    createdAt: l.createdAt.toISOString(),
  };
}

/**
 * Each traded Launch's price over the last 24 hours (LaunchSummary.sparkline, #161): one point an hour, the latest last,
 * each the price after the last trade at or before its hour, or the curve's starting price (the price before the first
 * trade) for an hour before any. One query for the whole page, so the board's cards cost one request; a Launch nobody
 * has traded gets no rows and so an empty line.
 */
async function sparklines(db: Db, mints: string[]) {
  const lines = new Map<string, number[]>(mints.map((m) => [m, []]));
  if (mints.length === 0) return lines;
  const list = sql.join(mints.map((m) => sql`${m}`), sql`, `);
  const rows = await db.execute<{ mint: string; close: number | string }>(sql`
    select m.mint, coalesce(
      (select ${trades.priceAfter} from ${trades}
        where ${trades.mint} = m.mint and ${trades.blockTime} <= now() - make_interval(hours => ${SPARKLINE_POINTS - 1} - h.i)
        order by ${trades.slot} desc, ${trades.eventIndex} desc limit 1),
      (select ${trades.priceBefore} from ${trades} where ${trades.mint} = m.mint order by ${trades.slot} asc, ${trades.eventIndex} asc limit 1)
    ) as close
    from unnest(array[${list}]::text[]) as m(mint)
    cross join generate_series(0, ${SPARKLINE_POINTS - 1}) as h(i)
    where exists (select 1 from ${trades} where ${trades.mint} = m.mint)
    order by m.mint, h.i`);
  for (const r of rows) lines.get(r.mint)?.push(Number(r.close));
  return lines;
}

/** The board: every Launch, sorted and filtered (see LaunchListQuery), a page at a time. */
launchRoutes.get("/launches", async (c) => {
  const query = LaunchListQuery.safeParse(c.req.query());
  if (!query.success) return c.json({ error: "invalid launch list query", details: query.error.issues }, 400);
  const { sort, limit, offset, fields = [], ...filters } = query.data;
  const db = c.get("db");
  const found = await queryLaunches(db, notHolders(c.env), filters, sort, limit + 1, offset);
  const rows = found.slice(0, limit);
  const lines = fields.includes("sparkline") ? await sparklines(db, rows.map((r) => r.launch.mint)) : null;
  const body: LaunchList = {
    launches: rows.map((r) => {
      const summary = toSummary(c.get("cfg"), r);
      if (!lines) return summary;
      // The last point is the price now, the market's own: within one slot the trade indexed last sets it (insertTrade).
      const line = lines.get(r.launch.mint) ?? [];
      if (line.length > 0 && summary.market.price !== null) line[line.length - 1] = summary.market.price;
      return { ...summary, sparkline: line };
    }),
    nextOffset: found.length > limit ? offset + limit : null,
  };
  return c.json(body);
});

/**
 * The Quote Assets Launches are paired with, most used first: the choices a Quote Asset filter can offer, each with
 * the day's volume across its coins, so the board's asset bar and the directory say what trades where.
 */
launchRoutes.get("/launches/quotes", async (c) => {
  const db = c.get("db");
  const launchCount = count(launches.mint);
  const volume = db.$with("quote_volume").as(
    db
      .select({ quoteMint: launches.quoteMint, raw: sql<string>`sum(${trades.quoteAmount})`.as("raw") })
      .from(trades)
      .innerJoin(launches, eq(launches.mint, trades.mint))
      .where(sql`${trades.blockTime} > now() - interval '24 hours'`)
      .groupBy(launches.quoteMint),
  );
  const volQuote = sql`(coalesce(${volume.raw}, 0)::double precision / power(10::double precision, ${quoteAssets.decimals}))`;
  const rows = await db
    .with(volume)
    .select({
      quote: quoteAssets,
      launches: launchCount,
      volQuote: sql<number>`${volQuote}`,
      volSol: sql<number | null>`${volQuote} * ${quoteAssets.priceSol}::double precision`,
      volUsd: sql<number | null>`${volQuote} * ${quoteAssets.priceUsd}::double precision`,
    })
    .from(launches)
    .innerJoin(quoteAssets, eq(quoteAssets.mint, launches.quoteMint))
    .leftJoin(volume, eq(volume.quoteMint, launches.quoteMint))
    .groupBy(quoteAssets.mint, volume.raw)
    .orderBy(desc(launchCount), sql`${quoteAssets.symbol} asc nulls last`, asc(quoteAssets.mint));
  const chain = chainFilter(c);
  // The chains a site shows (#253), as the board's own list takes them: a chain it did not name is left out.
  const chains = ChainsParam.safeParse(c.req.query("chains"));
  if (!chains.success) throw new HTTPException(400, { message: `chains must name ${Chains.options.join(", ")}, comma separated` });
  const shown = (of: Chain) => (chain === undefined || chain === of) && (chains.data === undefined || chains.data.includes(of));
  const solana = shown("solana") ? rows : [];
  const evm = chain === "solana" || chains.data?.every((of) => of === "solana") ? [] : (await evmLaunchQuotes(db, chain)).filter((q) => shown(q.chain));
  const body: LaunchQuoteList = {
    quotes: [
      ...solana.map((r) => ({ ...toQuoteRef(r.quote), launches: r.launches, volume24h: { quote: num(r.volQuote)!, sol: num(r.volSol), usd: num(r.volUsd) } })),
      ...evm,
    ].sort((a, b) => b.launches - a.launches),
  };
  return c.json(body);
});

/**
 * The EVM chains' Quote Assets in use, with their coins' count and the day's volume (#252); no SOL or USD value until an
 * EVM chain's Quote Assets are priced (#254).
 */
async function evmLaunchQuotes(db: Db, chain: Chain | undefined) {
  const launchCount = count(launches.mint);
  const volume = db.$with("evm_quote_volume").as(
    db
      .select({ chain: launches.chain, quoteMint: launches.quoteMint, raw: sql<string>`sum(${trades.quoteAmount})`.as("raw") })
      .from(trades)
      .innerJoin(launches, eq(launches.mint, trades.mint))
      .where(sql`${trades.blockTime} > now() - interval '24 hours' and ${launches.chain} <> 'solana'`)
      .groupBy(launches.chain, launches.quoteMint),
  );
  const rows = await db
    .with(volume)
    .select({
      quote: evmQuoteAssets,
      launches: launchCount,
      volQuote: sql<number>`(coalesce(${volume.raw}, 0)::double precision / power(10::double precision, ${evmQuoteAssets.decimals}))`,
      // In SOL by the asset's own price (#254), and in USD through SOL's (#257); null while the asset has no price.
      volSol: sql<number | null>`(coalesce(${volume.raw}, 0)::double precision / power(10::double precision, ${evmQuoteAssets.decimals})) * ${evmQuoteAssets.priceSol}::double precision`,
      solUsd: sql<number | null>`${SOL_USD}`,
    })
    .from(launches)
    .innerJoin(evmQuoteAssets, and(eq(evmQuoteAssets.chain, launches.chain), eq(evmQuoteAssets.address, launches.quoteMint)))
    .leftJoin(volume, and(eq(volume.chain, launches.chain), eq(volume.quoteMint, launches.quoteMint)))
    .where(chain ? eq(launches.chain, chain) : undefined)
    .groupBy(evmQuoteAssets.chain, evmQuoteAssets.address, volume.raw);
  return rows.map((r) => {
    const sol = num(r.volSol);
    const solUsd = num(r.solUsd);
    return { ...evmQuoteRef(r.quote), launches: r.launches, volume24h: { quote: num(r.volQuote)!, sol, usd: sol !== null && solUsd !== null ? sol * solUsd : null } };
  });
}

launchRoutes.get("/launches/:mint", async (c) => {
  const [row] = await queryLaunches(c.get("db"), notHolders(c.env), { mint: c.req.param("mint") });
  if (!row) return c.json({ error: "launch not found" }, 404);
  const cfg = c.get("cfg");
  // A graduated coin's place on the Creator Ladder (ADR 0020), which only this answer carries.
  // Solana's Creator Ladder alone: an EVM coin's tier is raised by the ladder key on its chain (#248).
  // A graduated coin's place on the Creator Ladder, on either chain (#254): on an EVM chain the tier the ladder key raised.
  const tier = row.graduation ? (await coinTiers(c.get("db"), [row.launch.mint])).get(row.launch.mint)! : null;
  return c.json(toSummary(cfg, row, tier));
});

/** How many of the largest token accounts the chain reports: getTokenLargestAccounts returns at most 20. */
const HOLDER_ACCOUNTS = 20;

/**
 * The coin's top holders and the Creator's holding, read from the chain rather than summed from indexed trades: balances
 * also move by plain transfers, airdrops and Reward Tax, none of which are trades. Program-owned holdings are labelled by
 * their owner, the curve's vault authority before Graduation and the CPMM pool authority after, so the list stays right as
 * the coins move from the curve to the pool; after Graduation the curve's vault holds only a Creator Lock (`lock`).
 */
launchRoutes.get("/launches/:mint/holders", async (c) => {
  const cfg = c.get("cfg");
  const [launch] = await c
    .get("db")
    .select({ mint: launches.mint, creator: launches.creator, lockedAmount: launches.lockedAmount, graduated: graduations.mint })
    .from(launches)
    .leftJoin(graduations, eq(graduations.mint, launches.mint))
    .where(eq(launches.mint, c.req.param("mint")))
    .limit(1);
  if (!launch) return c.json({ error: "launch not found" }, 404);
  const mint = new PublicKey(launch.mint);
  const creator = new PublicKey(launch.creator);
  const connection = new Connection(cfg.rpcUrl, "confirmed");

  const [largest, supply, creatorAccounts, [bought]] = await Promise.all([
    connection.getTokenLargestAccounts(mint, "confirmed"),
    connection.getTokenSupply(mint, "confirmed"),
    connection.getParsedTokenAccountsByOwner(creator, { mint }, "confirmed"),
    c.get("db")
      .select({ n: count() })
      .from(trades)
      .where(and(eq(trades.mint, launch.mint), eq(trades.trader, launch.creator), eq(trades.side, "buy"))),
  ]).catch((e: unknown) => {
    console.error("reading holders failed", e);
    throw new HTTPException(503, { message: "Couldn't read this coin's holders from the chain. Try again in a moment." });
  });
  const accounts = largest.value.filter((a) => a.amount !== "0").slice(0, HOLDER_ACCOUNTS);
  const parsed = await connection.getMultipleParsedAccounts(accounts.map((a) => a.address), { commitment: "confirmed" });

  const total = BigInt(supply.value.amount);
  const share = (amount: bigint) => (total === 0n ? 0 : Number((amount * 1_000_000_000n) / total) / 1_000_000_000);
  // LaunchLab's authority owns the curve's vault, which after Graduation holds only a Creator Lock's unclaimed coins.
  const lockOnly = launch.lockedAmount !== null && launch.graduated !== null;
  const labels = new Map<string, HolderKind>([
    [launchlabPdas(cfg.launchlab).authority.toBase58(), lockOnly ? "lock" : "curve"],
    [cpmmPdas(programsFor(cfg.cluster).cpmm).authority.toBase58(), "pool"],
    [launch.creator, "creator"],
    [operationsKey(c.env).publicKey.toBase58(), "operations"],
    ...(cfg.treasury ? [[cfg.treasury.toBase58(), "treasury"] as const] : []),
  ]);
  const byOwner = new Map<string, bigint>();
  accounts.forEach((a, i) => {
    const data = parsed.value[i]?.data as ParsedAccountData | undefined;
    const owner = (data?.parsed as { info?: { owner?: string } } | undefined)?.info?.owner;
    if (owner) byOwner.set(owner, (byOwner.get(owner) ?? 0n) + BigInt(a.amount));
  });
  const holders: Holder[] = [...byOwner]
    .sort(([, a], [, b]) => (a === b ? 0 : a > b ? -1 : 1))
    .map(([owner, amount]) => ({ owner, kind: labels.get(owner) ?? "holder", amount: amount.toString(), share: share(amount) }));

  const held = creatorAccounts.value.reduce((sum, a) => sum + BigInt((a.account.data.parsed as { info: { tokenAmount: { amount: string } } }).info.tokenAmount.amount), 0n);
  const body: HolderList = {
    // Read from Solana: an EVM coin's holders come with its chain's own reads (`app.use` in index.ts answers 404 meanwhile).
    chain: "solana",
    slot: largest.context.slot,
    supply: total.toString(),
    holders,
    creator: {
      address: launch.creator,
      amount: held.toString(),
      share: share(held),
      status: held > 0n ? "holding" : (bought?.n ?? 0) > 0 ? "sold" : "none",
    },
  };
  return c.json(body);
});
