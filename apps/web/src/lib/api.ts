import {
  API_KEY_HEADER, AirdropStatus, CreatorLockStatus, PreparedCreatorLockClaim, ApiError, ApiKeyList, BudgetsPage, BurnsPage, CandleList, CoinEarnings, CoinLiquidityTax, CoinRewards, CopyCheck, CreatorEarnings, CreatorForwardList, CreatorLadderPage, FeeAnnouncement, FeeAnnouncementList, FirstBuyQuote, LaunchPermissions,
  HolderList, LaunchTrust, IssuedApiKey, MarkList, LaunchList, LaunchQuoteList, LaunchSummary, LedgerPage, OperatorAlertList, OperatorOverview, PlatformInfo, PlatformStats, PreparedAirdrop,
  PreparedFeeChange, PreparedLaunch, PreparedTrade, QuoteAsset, QuoteAssetList, Revenue, RewardRoundDetail, RewardRulesPage, TradeList,
  RebatesPage, Region, RegionGatesView, TradeQuote, WalletHolding, WalletRebates, WalletRewards,
  ChainList, EvmChainContracts, EvmContractsList, EvmCreatorEarnings, EvmCreatorLockStatus, EvmGraduationHold, EvmOutsideTrading, EvmQuoteAsset, EvmQuoteAssetList,
  PreparedEvmCreatorLockClaim, EvmLaunchOptions, EvmLaunchQuote, EvmRewardClaims, EvmTradeQuote, EvmTransactionReport, EvmWalletBalances, LaunchRefusal, PreparedEvmLaunch, PreparedEvmTrade,
  type AnnounceFeeChange, type CandleInterval, type Chain, type EvmChain, type MarkQuery, type CreateApiKey, type CurveStatus, type LaunchField, type LaunchSort,
  type PrepareEvmTradeRequest, type PrepareTradeRequest, type QuoteCategory, type QuoteIssuer, type RegionGates, type TaxKind, type TradeQuoteQuery, type TradeSide,
} from "@launchpad/contract";

/** The web app is a client of the public API like any other; it never builds transactions itself (ADR 0003). */
export const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8791").replace(/\/$/, "");

/** An error answer from the API, with its HTTP status so callers can tell a refusal from a failure. */
export class ApiRequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/**
 * Pages rendered on the server all reach the API from the web Worker's own address, so there the web app names itself
 * with an API key (`API_KEY`, a server-only secret that never reaches a browser) and is not counted as one anonymous
 * IP. In a browser the visitor's own address is counted, like any other caller's.
 */
function apiFetch(url: string, init: RequestInit = {}) {
  const key = typeof window === "undefined" ? process.env.API_KEY : undefined;
  if (!key) return fetch(url, init);
  const headers = new Headers(init.headers);
  headers.set(API_KEY_HEADER, key);
  return fetch(url, { ...init, headers });
}

async function read<T>(res: Response, schema: { parse: (v: unknown) => T }): Promise<T> {
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const err = ApiError.safeParse(body);
    throw new ApiRequestError(err.success ? err.data.error : `Request failed (${res.status})`, res.status);
  }
  return schema.parse(body);
}

/**
 * The platform's facts. `chains` names the chains whose EVM fee figures are wanted (#256): `/fees` asks for the chains
 * it shows; every other page asks for Solana's alone, so it never waits on an EVM chain's reads.
 */
export async function getPlatform(chains: readonly Chain[] = ["solana"]) {
  return read(await apiFetch(`${API_URL}/v1/platform?chains=${chains.join(",")}`, { cache: "no-store" }), PlatformInfo);
}

/** The region gate, asked from the browser so the edge reads the visitor's own address (RegionGate.tsx). */
export async function getRegion() {
  return read(await apiFetch(`${API_URL}/v1/region`, { cache: "no-store" }), Region);
}

export async function listQuotes() {
  return read(await apiFetch(`${API_URL}/v1/quotes`, { cache: "no-store" }), QuoteAssetList);
}

/** One Quote Asset as the Quote Registry has it, its Quote Risk Labels included; null when the mint is no Quote Asset. */
export async function getQuoteAsset(mint: string): Promise<QuoteAsset | null> {
  const res = await apiFetch(`${API_URL}/v1/quotes/${encodeURIComponent(mint)}`, { cache: "no-store" });
  if (res.status === 404) return null;
  return read(res, QuoteAsset);
}

/** How many coins the board shows at once. */
export const BOARD_SIZE = 60;

/** The board's sort and filters, as both the API and the page's URL take them. */
/** The board's query; `chain` narrows it to one of the chains shown (#256), null for every chain shown. */
export type BoardQuery = { sort: LaunchSort; category: QuoteCategory | null; issuer: QuoteIssuer | null; quote: string | null; q: string; chain: Chain | null };

/**
 * A page of the board. `chains` is required: every list names the chains this site shows (src/lib/chains.ts), so a chain
 * the API has begun to read never appears on a site that is not ready for it (#253).
 */
export async function listLaunches(
  q: Partial<BoardQuery> & { chains: readonly Chain[]; status?: CurveStatus; creator?: string; limit?: number; offset?: number; fields?: LaunchField[] },
  signal?: AbortSignal,
) {
  const query = new URLSearchParams({ limit: String(q.limit ?? BOARD_SIZE), chains: q.chains.join(",") });
  if (q.offset) query.set("offset", String(q.offset));
  if (q.fields?.length) query.set("fields", q.fields.join(","));
  for (const key of ["sort", "category", "issuer", "quote", "status", "creator", "q", "chain"] as const) {
    const value = q[key];
    if (value) query.set(key, value);
  }
  return read(await apiFetch(`${API_URL}/v1/launches?${query}`, { cache: "no-store", signal }), LaunchList);
}

/** The Quote Assets Launches are paired with on the chains this site shows, most used first; `chain` narrows them to one of those (#256). */
export async function listLaunchQuotes(chains: readonly Chain[], chain: Chain | null = null) {
  const query = new URLSearchParams({ chains: chains.join(",") });
  if (chain) query.set("chain", chain);
  return read(await apiFetch(`${API_URL}/v1/launches/quotes?${query}`, { cache: "no-store" }), LaunchQuoteList);
}

/** Top holders and the Creator's holding, read from the chain by the API. */
export async function getHolders(mint: string) {
  return read(await apiFetch(`${API_URL}/v1/launches/${encodeURIComponent(mint)}/holders`, { cache: "no-store" }), HolderList);
}

export async function getTrust(mint: string) {
  return read(await apiFetch(`${API_URL}/v1/launches/${encodeURIComponent(mint)}/trust`, { cache: "no-store" }), LaunchTrust);
}

export async function getLaunch(mint: string): Promise<LaunchSummary | null> {
  const res = await apiFetch(`${API_URL}/v1/launches/${encodeURIComponent(mint)}`, { cache: "no-store" });
  if (res.status === 404) return null;
  return read(res, LaunchSummary);
}

export async function prepareLaunch(form: FormData) {
  return read(await apiFetch(`${API_URL}/v1/launches/prepare`, { method: "POST", body: form }), PreparedLaunch);
}

/**
 * Copy Protection (#120): what prepare would say about a name, a ticker and an image before the Creator sends the form;
 * the fields and the file travel as prepare's do, each optional.
 */
export async function checkCopy(form: FormData, signal?: AbortSignal) {
  return read(await apiFetch(`${API_URL}/v1/launches/check`, { method: "POST", body: form, signal }), CopyCheck);
}

/** Prepares an earlier launch again, for the same coin address; a 409 means that coin has already launched. */
export async function retryLaunch(mint: string) {
  return read(await apiFetch(`${API_URL}/v1/launches/${encodeURIComponent(mint)}/prepare`, { method: "POST" }), PreparedLaunch);
}

/**
 * What a first buy of `firstBuy` raw Quote Asset units gets on a new coin, less the coin's own tax (`tax`: a Reward
 * Launch's Reward Tax, or a Liquidity Launch's tax, #215; null for a standard coin); a Creator Lock (`lockBps`) takes
 * its coins out of the sale, so the same buy gets fewer.
 */
export async function getLaunchQuote(quoteMint: string, firstBuy: string, tax: { kind: TaxKind; bps: number } | null, lockBps: number | null, signal?: AbortSignal) {
  const query = new URLSearchParams({
    quoteMint, firstBuy,
    ...(tax ? { [tax.kind === "liquidity" ? "liquidityTax" : "rewardTax"]: String(tax.bps) } : {}),
    ...(lockBps ? { lockBps: String(lockBps) } : {}),
  });
  return read(await apiFetch(`${API_URL}/v1/launch-quote?${query}`, { cache: "no-store", signal }), FirstBuyQuote);
}

/** A coin's Creator Lock read from the chain: its schedule, what has unlocked and what its Creator has claimed (ADR 0023). */
export async function getCreatorLock(mint: string, signal?: AbortSignal) {
  return read(await apiFetch(`${API_URL}/v1/launches/${encodeURIComponent(mint)}/lock`, { cache: "no-store", signal }), CreatorLockStatus);
}

/** The claim of what has unlocked of a Creator Lock, for the wallet holding the share to sign; refused with the reason while it could not land. */
export async function prepareCreatorLockClaim(mint: string, wallet: string) {
  return read(
    await apiFetch(`${API_URL}/v1/launches/${encodeURIComponent(mint)}/lock/claim`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ wallet }),
    }),
    PreparedCreatorLockClaim,
  );
}

/** What the launch form offers this Creator wallet. */
export async function getLaunchPermissions(wallet: string, signal?: AbortSignal) {
  return read(await apiFetch(`${API_URL}/v1/creators/${encodeURIComponent(wallet)}/launch-permissions`, { cache: "no-store", signal }), LaunchPermissions);
}

/** A coin's airdrop and which wallets it has paid; null if the coin has none. */
export async function getAirdrop(mint: string): Promise<AirdropStatus | null> {
  const res = await apiFetch(`${API_URL}/v1/launches/${encodeURIComponent(mint)}/airdrop`, { cache: "no-store" });
  if (res.status === 404) return null;
  return read(res, AirdropStatus);
}

export async function prepareAirdrop(mint: string) {
  return read(await apiFetch(`${API_URL}/v1/launches/${encodeURIComponent(mint)}/airdrop/prepare`, { method: "POST" }), PreparedAirdrop);
}

export async function getQuote(mint: string, q: TradeQuoteQuery, signal?: AbortSignal) {
  const query = new URLSearchParams({ side: q.side, amount: q.amount, slippageBps: String(q.slippageBps), payWith: q.payWith });
  if (q.referrer) query.set("referrer", q.referrer);
  return read(await apiFetch(`${API_URL}/v1/launches/${encodeURIComponent(mint)}/quote?${query}`, { cache: "no-store", signal }), TradeQuote);
}

export async function prepareTrade(body: PrepareTradeRequest) {
  return read(
    await apiFetch(`${API_URL}/v1/trades/prepare`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    PreparedTrade,
  );
}

export async function listTrades(mint: string) {
  return read(await apiFetch(`${API_URL}/v1/launches/${encodeURIComponent(mint)}/trades?limit=50`, { cache: "no-store" }), TradeList);
}

/** A coin's candles of one interval: the latest `limit`, or with `before` (Unix seconds) the latest that start before it. */
export async function getCandles(mint: string, interval: CandleInterval, page: { before?: number; limit?: number; signal?: AbortSignal } = {}) {
  const query = new URLSearchParams({ interval });
  if (page.before !== undefined) query.set("before", String(page.before));
  if (page.limit !== undefined) query.set("limit", String(page.limit));
  const url = `${API_URL}/v1/launches/${encodeURIComponent(mint)}/candles?${query}`;
  return read(await apiFetch(url, { cache: "no-store", signal: page.signal }), CandleList);
}

/** The marks on a coin's chart (#160): the key wallets' trades (or every trade) and the posts on X that named it, by candle. */
export async function getMarks(mint: string, query: MarkQuery, signal?: AbortSignal) {
  const params = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)]));
  return read(await apiFetch(`${API_URL}/v1/launches/${encodeURIComponent(mint)}/marks?${params}`, { cache: "no-store", signal }), MarkList);
}

/** A Creator's earnings per Quote Asset and per Launch (ADR 0009); null if the address isn't a valid wallet address. */
export async function getCreatorEarnings(creator: string): Promise<CreatorEarnings | null> {
  const res = await apiFetch(`${API_URL}/v1/creators/${encodeURIComponent(creator)}/earnings`, { cache: "no-store" });
  if (res.status === 400) return null;
  return read(res, CreatorEarnings);
}

/**
 * Where one coin's Creator Earnings go and what has become of them (ADR 0011): the rule its Creator fixed at launch, its
 * pot, and the rule's rounds or buybacks; null when there is no such coin.
 */
export async function getCoinEarnings(mint: string): Promise<CoinEarnings | null> {
  const res = await apiFetch(`${API_URL}/v1/launches/${encodeURIComponent(mint)}/earnings`, { cache: "no-store" });
  if (res.status === 404) return null;
  return read(res, CoinEarnings);
}

/** What the platform has sent a Creator (ADR 0009), newest first. */
export async function listCreatorForwards(creator: string) {
  return read(await apiFetch(`${API_URL}/v1/creators/${encodeURIComponent(creator)}/forwards?limit=100`, { cache: "no-store" }), CreatorForwardList);
}

/** Platform revenue per asset and per day, summed from the Ledger. */
export async function getRevenue() {
  return read(await apiFetch(`${API_URL}/v1/revenue`, { cache: "no-store" }), Revenue);
}

/** A page of the Ledger, newest first; pass the previous page's `next` to go further back. */
export async function listLedger(before?: string | null) {
  const query = new URLSearchParams({ limit: "25", ...(before ? { before } : {}) });
  return read(await apiFetch(`${API_URL}/v1/ledger?${query}`, { cache: "no-store" }), LedgerPage);
}

/** A Reward Launch's Holder Rewards: tax waiting, rules and rounds; null for a standard coin and for a Liquidity Launch. */
export async function getCoinRewards(mint: string): Promise<CoinRewards | null> {
  const res = await apiFetch(`${API_URL}/v1/launches/${encodeURIComponent(mint)}/rewards`, { cache: "no-store" });
  if (res.status === 404) return null;
  return read(res, CoinRewards);
}

/** A Liquidity Launch's tax (#215): what waits for the coin's pool and what every addition has put into it; null for any other coin. */
export async function getCoinLiquidityTax(mint: string): Promise<CoinLiquidityTax | null> {
  const res = await apiFetch(`${API_URL}/v1/launches/${encodeURIComponent(mint)}/liquidity-tax`, { cache: "no-store" });
  if (res.status === 404) return null;
  return read(res, CoinLiquidityTax);
}

/** Burn and Flywheel: shares, rule, budgets and every buy and burn so far. */
export async function getBurns() {
  return read(await apiFetch(`${API_URL}/v1/burns`, { cache: "no-store" }), BurnsPage);
}

/** The platform's figures in one read: what has launched here since the first coin, and the last day's volume (#133). */
export async function getStats() {
  return read(await apiFetch(`${API_URL}/v1/stats`, { cache: "no-store" }), PlatformStats);
}

export async function getRewardRules() {
  return read(await apiFetch(`${API_URL}/v1/rewards/rules`, { cache: "no-store" }), RewardRulesPage);
}

export async function getRewardRound(id: string): Promise<RewardRoundDetail | null> {
  const res = await apiFetch(`${API_URL}/v1/rewards/rounds/${encodeURIComponent(id)}`, { cache: "no-store" });
  if (res.status === 404) return null;
  return read(res, RewardRoundDetail);
}

/** A wallet's Holder Rewards across every Reward Launch; null if the address isn't a valid wallet address. */
/** A wallet's claims on an EVM chain's Reward Rounds (#255), each with the transaction that makes it; null for an address the API refuses. */
export async function getEvmRewardClaims(chain: string, wallet: string): Promise<EvmRewardClaims | null> {
  const res = await apiFetch(`${API_URL}/v1/chains/${encodeURIComponent(chain)}/rewards/claims/${encodeURIComponent(wallet)}`, { cache: "no-store" });
  if (res.status === 400 || res.status === 404) return null;
  return read(res, EvmRewardClaims);
}

export async function getWalletRewards(wallet: string): Promise<WalletRewards | null> {
  const res = await apiFetch(`${API_URL}/v1/wallets/${encodeURIComponent(wallet)}/rewards`, { cache: "no-store" });
  if (res.status === 400) return null;
  return read(res, WalletRewards);
}

/**
 * A wallet's Holding Lots of a coin (ADR 0022) as the coin's latest Holding Check left them, each at the weight it has
 * now under the rules in force; null when the coin or the wallet's address is not one the API knows.
 */
export async function getWalletHolding(mint: string, wallet: string): Promise<WalletHolding | null> {
  const res = await apiFetch(`${API_URL}/v1/launches/${encodeURIComponent(mint)}/holdings/${encodeURIComponent(wallet)}`, { cache: "no-store" });
  if (res.status === 400 || res.status === 404) return null;
  return read(res, WalletHolding);
}

/** Volume rebates (ADR 0021): the program as it stands and the settled Rebate Weeks, the latest first. */
export async function getRebates() {
  return read(await apiFetch(`${API_URL}/v1/rebates`, { cache: "no-store" }), RebatesPage);
}

/** A wallet's Volume Rebates, week by week, and what this week's trades would earn it; null if the address isn't a valid wallet address. */
export async function getWalletRebates(wallet: string): Promise<WalletRebates | null> {
  const res = await apiFetch(`${API_URL}/v1/wallets/${encodeURIComponent(wallet)}/rebates`, { cache: "no-store" });
  if (res.status === 400) return null;
  return read(res, WalletRebates);
}

/** Tells the API about a confirmed launch, trade or claim so it shows up without waiting for the webhook. */
export async function reportTransaction(signature: string) {
  await apiFetch(`${API_URL}/v1/transactions/${signature}`, { method: "POST" }).catch(() => undefined);
}

/**
 * Reports a launch that has just confirmed and waits until the API has indexed it, so the coin's page finds its coin.
 * The API reads the transaction from its own node, which can be a few seconds behind the one the wallet's browser
 * confirmed on: it then answers 404 "not found or not confirmed yet", and a page opened at once says "No coin at this
 * address" for a coin that exists (the devnet rehearsal, 2026-11-17, #222). So the report is sent again until it is
 * taken, for about twenty seconds; after that the Indexer's own poll is what finds the coin. True once it is indexed.
 */
export async function reportLaunch(signature: string, { attempts = 14, waitMs = 1_500 }: { attempts?: number; waitMs?: number } = {}) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
    try {
      if ((await apiFetch(`${API_URL}/v1/transactions/${signature}`, { method: "POST" })).ok) return true;
    } catch {
      // Not seen yet, or the API was out of reach for a moment: ask again.
    }
  }
  return false;
}

// ------------------------------------------------------------------------------------------------------ EVM chains (#253)

/** An API refusal of a launch that names what a chain's own rules refuse, field by field, beside the sentence. */
export class LaunchRefusedError extends ApiRequestError {
  constructor(message: string, status: number, readonly refusals: LaunchRefusal[]) {
    super(message, status);
  }
}

/** The chains this deployment of the API reads, each with its name in full and its block explorer. */
export async function listChains() {
  return read(await apiFetch(`${API_URL}/v1/chains`, { cache: "no-store" }), ChainList);
}

/** Everything an EVM chain offers a Launch, read from the chain's contracts: its Quote Assets, launch types, limits and addresses. */
export async function getEvmLaunchOptions(chain: EvmChain, signal?: AbortSignal) {
  return read(await apiFetch(`${API_URL}/v1/chains/${chain}/launch-options`, { cache: "no-store", signal }), EvmLaunchOptions);
}

/**
 * What a First Buy would buy on an EVM chain and what the launch would cost in the chain's native asset, as the form's
 * choices stand. `quote` is the Quote Asset's address; the rest may be left out.
 */
export async function getEvmLaunchQuote(
  chain: EvmChain,
  q: { quote: string; creator?: string | null; firstBuy?: string | null; taxBps?: number; lockBps?: number },
  signal?: AbortSignal,
) {
  const query = new URLSearchParams({ quote: q.quote });
  if (q.creator) query.set("creator", q.creator);
  if (q.firstBuy) query.set("firstBuy", q.firstBuy);
  if (q.taxBps) query.set("taxBps", String(q.taxBps));
  if (q.lockBps) query.set("lockBps", String(q.lockBps));
  return read(await apiFetch(`${API_URL}/v1/chains/${chain}/launch-quote?${query}`, { cache: "no-store", signal }), EvmLaunchQuote);
}

/**
 * Prepares a launch on an EVM chain: the form's fields with `chain`, and the image on the first call. The answer's
 * `step` says what the wallet does next. A refusal by the chain's own rules arrives as `LaunchRefusedError`, with each
 * refused field's sentence.
 */
export async function prepareEvmLaunch(form: FormData) {
  const res = await apiFetch(`${API_URL}/v1/launches/prepare`, { method: "POST", body: form });
  if (!res.ok) {
    const body: unknown = await res.clone().json().catch(() => null);
    const refusals = LaunchRefusal.array().safeParse((body as { refusals?: unknown } | null)?.refusals);
    const err = ApiError.safeParse(body);
    if (refusals.success && refusals.data.length > 0) throw new LaunchRefusedError(err.success ? err.data.error : refusals.data[0]!.reason, res.status, refusals.data);
  }
  return read(res, PreparedEvmLaunch);
}

/** What a trade of a coin on an EVM chain pays and what reaches the wallet, read from the chain at one block. */
export async function getEvmQuote(coin: string, q: { side: TradeSide; amount: string; slippageBps: number; referrer?: string | null }, signal?: AbortSignal) {
  const query = new URLSearchParams({ side: q.side, amount: q.amount, slippageBps: String(q.slippageBps) });
  if (q.referrer) query.set("referrer", q.referrer);
  return read(await apiFetch(`${API_URL}/v1/launches/${encodeURIComponent(coin)}/quote?${query}`, { cache: "no-store", signal }), EvmTradeQuote);
}

/** Prepares a trade of a coin on an EVM chain; the answer's `step` says what the wallet does next. */
export async function prepareEvmTrade(body: PrepareEvmTradeRequest) {
  return read(
    await apiFetch(`${API_URL}/v1/trades/prepare`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    PreparedEvmTrade,
  );
}

/** What a wallet holds on an EVM chain at one block: the native asset, and each ERC-20 named (at most 8). */
export async function getEvmWalletBalances(chain: EvmChain, wallet: string, assets: readonly string[], signal?: AbortSignal) {
  const query = assets.length > 0 ? `?${new URLSearchParams({ assets: assets.join(",") })}` : "";
  return read(await apiFetch(`${API_URL}/v1/chains/${chain}/wallets/${encodeURIComponent(wallet)}${query}`, { cache: "no-store", signal }), EvmWalletBalances);
}

/**
 * Reports a transaction the site sent on an EVM chain and waits until the API has written its events, so the coin's page
 * finds its coin and a trade shows at once. `pending` means the chain has not made it final yet, and an answer that is
 * no report means the API has not seen it: either way it is asked again, for about a minute, as `reportLaunch` does on
 * Solana; after that the Indexer's own run is what finds it. The transaction's block once it is indexed, or null.
 */
export async function reportEvmTransaction(chain: EvmChain, hash: string, { attempts = 40, waitMs = 1_500 }: { attempts?: number; waitMs?: number } = {}) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
    try {
      const res = await apiFetch(`${API_URL}/v1/transactions/${hash}?${new URLSearchParams({ chain })}`, { method: "POST" });
      if (!res.ok) continue;
      const report = EvmTransactionReport.safeParse(await res.json().catch(() => null));
      if (report.success && report.data.status === "indexed") return { block: report.data.block };
    } catch {
      // Not seen yet, or the API was out of reach for a moment: ask again.
    }
  }
  return null;
}

/** Every announced Platform Fee or Creator Fee change, newest effective time first; public, so none comes as a surprise. */
export async function listAnnouncements() {
  return read(await apiFetch(`${API_URL}/v1/announcements`, { cache: "no-store" }), FeeAnnouncementList);
}

/** The Budget Table's every version and each row's allotment, spending and remainder (ADR 0019). */
export async function getBudgets() {
  return read(await apiFetch(`${API_URL}/v1/budgets`, { cache: "no-store" }), BudgetsPage);
}

/** The Creator Ladder's every version, and which is in force (ADR 0020). */
export async function getCreatorLadder() {
  return read(await apiFetch(`${API_URL}/v1/creator-ladder`, { cache: "no-store" }), CreatorLadderPage);
}

// The operator view, behind the operator token, which the operator's browser keeps for the session only.
const operator = (token: string, body?: unknown, method = body === undefined ? "GET" : "POST") => ({
  method,
  headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
  body: body === undefined ? undefined : JSON.stringify(body),
  cache: "no-store" as const,
});

export async function getOperatorOverview(token: string) {
  return read(await apiFetch(`${API_URL}/v1/operator/overview`, operator(token)), OperatorOverview);
}

export async function listOperatorAlerts(token: string) {
  return read(await apiFetch(`${API_URL}/v1/operator/alerts`, operator(token)), OperatorAlertList);
}

export async function getRegionGates(token: string) {
  return read(await apiFetch(`${API_URL}/v1/operator/region-gates`, operator(token)), RegionGatesView);
}

/** Replaces the table whole. */
export async function putRegionGates(token: string, gates: RegionGates) {
  return read(await apiFetch(`${API_URL}/v1/operator/region-gates`, operator(token, { gates }, "PUT")), RegionGatesView);
}

export async function announceFeeChange(token: string, body: AnnounceFeeChange) {
  return read(await apiFetch(`${API_URL}/v1/operator/fees/announce`, operator(token, body)), FeeAnnouncement);
}

export async function prepareFeeChange(token: string, id: string) {
  return read(await apiFetch(`${API_URL}/v1/operator/fees/prepare`, operator(token, { id })), PreparedFeeChange);
}

/** API keys (#21): the operator issues, lists and revokes them; a key is answered once, when issued. */
export async function listApiKeys(token: string) {
  return read(await apiFetch(`${API_URL}/v1/operator/api-keys`, operator(token)), ApiKeyList);
}

export async function createApiKey(token: string, body: CreateApiKey) {
  return read(await apiFetch(`${API_URL}/v1/operator/api-keys`, operator(token, body)), IssuedApiKey);
}

export async function revokeApiKey(token: string, id: string) {
  const res = await apiFetch(`${API_URL}/v1/operator/api-keys/${id}`, operator(token, undefined, "DELETE"));
  if (!res.ok) throw new ApiRequestError(res.status === 401 ? "unauthorized" : `revoking the key failed (${res.status})`, res.status);
}

export async function runOperatorJob(token: string, job: "quote-registry" | "fee-collector" | "creator-forward" | "rebates" | "reward-rounds" | "burn" | "metadata-upload") {
  const res = await apiFetch(`${API_URL}/v1/operator/jobs/${job}`, operator(token, {}));
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok && res.status === 401) throw new ApiRequestError("unauthorized", 401);
  return body as { status: string; error: string | null };
}

// ------------------------------------------------------------------------------------------- EVM chains, the site (#256)

/** A read of an EVM coin's page that a missing coin or feature answers with 404: null then. */
async function orNull<T>(res: Response, schema: { parse: (v: unknown) => T }): Promise<T | null> {
  if (res.status === 404) return null;
  return read(res, schema);
}

/** An EVM coin's Graduation Hold, read from the hook at one block. */
export async function getEvmGraduation(coin: string, signal?: AbortSignal) {
  return orNull(await apiFetch(`${API_URL}/v1/launches/${coin}/graduation`, { cache: "no-store", signal }), EvmGraduationHold);
}

/** An EVM coin's Creator Lock, read from its contract; null for a coin with none. */
export async function getEvmCreatorLock(coin: string, signal?: AbortSignal) {
  return orNull(await apiFetch(`${API_URL}/v1/launches/${coin}/lock`, { cache: "no-store", signal }), EvmCreatorLockStatus);
}

export async function prepareEvmCreatorLockClaim(coin: string, wallet: string) {
  return read(
    await apiFetch(`${API_URL}/v1/launches/${coin}/lock/claim`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ wallet }), cache: "no-store" }),
    PreparedEvmCreatorLockClaim,
  );
}

/** The share of an EVM coin's trading outside its Stoker pool. */
export async function getEvmOutsideTrading(coin: string) {
  return orNull(await apiFetch(`${API_URL}/v1/launches/${coin}/outside`, { cache: "no-store" }), EvmOutsideTrading);
}

/** The contracts of the EVM chains named, with their verified source and ABIs. */
export async function listEvmContracts(chains: readonly Chain[]) {
  return read(await apiFetch(`${API_URL}/v1/contracts?chains=${chains.join(",")}`, { cache: "no-store" }), EvmContractsList);
}

/** One EVM chain's contracts; null for a chain this API does not read. */
export async function getEvmContracts(chain: EvmChain): Promise<EvmChainContracts | null> {
  return (await listEvmContracts([chain])).chains[0] ?? null;
}

/** An EVM chain's listed Quote Assets with their labels. */
export async function listEvmQuoteAssets(chain: EvmChain, signal?: AbortSignal) {
  return read(await apiFetch(`${API_URL}/v1/chains/${chain}/quotes`, { cache: "no-store", signal }), EvmQuoteAssetList);
}

/** One listed Quote Asset on an EVM chain; null for one the registry does not list. */
export async function getEvmQuoteAsset(chain: EvmChain, address: string): Promise<EvmQuoteAsset | null> {
  return orNull(await apiFetch(`${API_URL}/v1/chains/${chain}/quotes/${address}`, { cache: "no-store" }), EvmQuoteAsset);
}

/** What a wallet's coins on an EVM chain have earned. */
export async function getEvmCreatorEarnings(chain: EvmChain, wallet: string, signal?: AbortSignal) {
  return read(await apiFetch(`${API_URL}/v1/chains/${chain}/creators/${wallet}/earnings`, { cache: "no-store", signal }), EvmCreatorEarnings);
}
