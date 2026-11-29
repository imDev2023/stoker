// The Reward Engine on an EVM chain (#255, ADR 0029): each Reward Round computed off-chain from the indexed balances
// with the Holding Weight exactly as on Solana (`rewards/weights.ts`), published whole, and its Round Root posted to the
// Distributor by the round key. A round of source `tax` pays a Reward Launch's holders' part, which the Keeper hands
// from the Tax Vault to the Distributor; a round of source `earnings` pays a coin's Creator earnings to its holders
// (Holder Dividends), from its own pot there. Nothing here pays anyone: after the Round Delay the Keeper pushes each
// holder's claim (`keeper.ts`), and every posted root is recomputed from the index by the chain's Indexer (`roots.ts`).
//
// A run decides on what the chain's Indexer has read through: its snapshot is the Indexer's last block, never a later
// one, so a round never counts part of a block. The Distributor numbers rounds one by one, so a root is sent only while
// no other of ours is settling; one it refuses (another root took the number, or the pot moved) is marked `failed` and
// its coin computed again on the next run, under the next number.
import { and, asc, desc, eq, inArray, isNull, lte } from "drizzle-orm";
import { encodeFunctionData, parseEventLogs, type Address, type Hex, type PublicClient } from "viem";
import { distributorAbi } from "@launchpad/evm";
import { chainCursors, evmJobTransactions, evmQuoteAssets, evmRoundClaims, evmRounds, indexerFailures, type Db } from "@launchpad/db";
import type { HoldingWeightStep } from "@launchpad/contract";
import type { Bindings, Config } from "../../env";
import { allPrices, worthOn } from "../../fees/value";
import { rulesInForce, type RewardRule } from "../../rewards/engine";
import { roundPayouts } from "../../rewards/weights";
import type { EvmChainConfig } from "./config";
import { balancesAt, lotsAt, roundCoins, runEvmHoldingChecks } from "./holdings";
import { evmClient } from "./indexer";
import { keeperLeastOf, perChain } from "./keeper";
import { roundTree } from "./merkle";
import { EvmSender, Refused } from "./sender";

/** The decimals Solana's rules count a coin's raw units in (the Launch Shape's six): an EVM coin's 18 are scaled to them. */
const RULES_DECIMALS = 6;

export type EvmRewardsRun = {
  chain: string;
  /** The block the run's checks and rounds read balances at, the last the chain's Indexer has read through, and its time. */
  snapshot: { block: number; at: string } | null;
  checked: { coin: string; wallets: number; opened: number; reduced: number; removed: number }[];
  opened: { coin: string; source: "tax" | "earnings"; round: number | null; holders: number; total: string }[];
  posted: { coin: string; round: number; hash: Hex }[];
  failed: { coin: string; round: number | null; reason: string }[];
  waits: string[];
};

/** One run on every EVM chain (job `evm-rewards`), after the Keeper's, which hands the holders' parts to the Distributor. */
export const runEvmRewards = (env: Bindings, cfg: Config, db: Db) => perChain(env, (c) => rewardChain(db, cfg, c));

type Coin = Awaited<ReturnType<typeof roundCoins>>[number];

async function rewardChain(db: Db, cfg: Config, c: EvmChainConfig): Promise<EvmRewardsRun> {
  const run: EvmRewardsRun = { chain: c.chain, snapshot: null, checked: [], opened: [], posted: [], failed: [], waits: [] };
  const client = evmClient(c);
  const [cursor] = await db.select({ block: chainCursors.indexedBlock }).from(chainCursors).where(and(eq(chainCursors.chain, c.chain), eq(chainCursors.factory, c.factory))).limit(1);
  if (!cursor) return { ...run, waits: ["the chain's Indexer has read no block yet"] };
  const block = cursor.block;
  const at = new Date(Number((await client.getBlock({ blockNumber: BigInt(block) })).timestamp) * 1000);
  run.snapshot = { block, at: at.toISOString() };
  const gaps = await unwrittenCoins(db, c, client, block);
  const gapped = (mint: string) => gaps.all || gaps.coins.has(mint.toLowerCase());
  if (gaps.all) run.waits.push(`the Indexer could not write a transaction at or below block ${block} whose receipt cannot be read now: every Holding Check and round waits for it`);
  run.checked = await runEvmHoldingChecks(db, c, cfg.holdingDaySeconds, block, at, gapped);
  if (!c.roundKey) return { ...run, waits: [...run.waits, `no round key: the secret ${c.chain.toUpperCase()}_ROUND_KEY is not set, so no round is computed or posted`] };

  const sender = new EvmSender(db, c, c.roundKey, "evm-rewards");
  for (const t of await sender.settle()) if (t.purpose === "root" && t.status !== "pending") await settlePost(db, c, client, t.subject, t.status, t.receipt?.logs);
  const settling = await stillSettling(db, c, client);
  if (settling) return { ...run, waits: [...run.waits, `${settling} Round Root${settling === 1 ? " is" : "s are"} still settling: the Distributor numbers rounds one by one`] };

  const rules = await rulesInForce(db, at);
  const prices = await allPrices(db);
  const least = keeperLeastOf(c, cfg);
  for (const coin of await roundCoins(db, c)) {
    if (gapped(coin.mint)) {
      if (!gaps.all) run.waits.push(`${coin.symbol}: the Indexer could not write a transaction naming it at or below block ${block}, so its Holding Check and rounds wait until it is written`);
      continue;
    }
    const sources: ("tax" | "earnings")[] = [...(coin.taxKind === "reward" ? ["tax" as const] : []), ...(coin.earnings === "holders" ? ["earnings" as const] : [])];
    for (const source of sources) {
      try {
        const opened = await openRound(db, cfg, c, client, coin, source, rules, block, at, (asset, amount) => (worthOn(c.chain, asset, amount, prices) ?? least) >= least);
        if (typeof opened === "string") run.waits.push(`${coin.symbol} (${source}): ${opened}`);
        else if (opened) run.opened.push({ coin: coin.mint, source, round: null, holders: opened.holders, total: opened.total });
      } catch (e) {
        run.failed.push({ coin: coin.mint, round: null, reason: (e as Error).message.split("\n")[0]! });
      }
    }
  }

  const computed = await db.select().from(evmRounds).where(and(eq(evmRounds.chain, c.chain), eq(evmRounds.distributor, c.distributor), eq(evmRounds.status, "computed"))).orderBy(asc(evmRounds.createdAt));
  for (const r of computed) {
    const posted = await post(db, c, client, sender, r);
    if (posted.round !== null) for (const o of run.opened) if (o.coin === r.mint && o.source === r.source) o.round = posted.round;
    if (posted.hash) run.posted.push({ coin: r.mint, round: posted.round!, hash: posted.hash });
    else if (posted.reason) run.failed.push({ coin: r.mint, round: posted.round, reason: posted.reason });
    if (posted.pending) {
      run.waits.push(`the Round Root of round ${posted.round} is still settling`);
      break;
    }
  }
  return run;
}

/**
 * The coins whose balances the index may lack at `block` (#279): those named by a transaction at or below it that the
 * chain's Indexer could not write and has not written since, set aside or still being tried. The Indexer's cursor
 * passes a transaction it has set aside, so a balance read there may miss a transfer: a round would weigh the wrong
 * holders, and the recomputation of its root would read the same gap and agree with it. Their Holding Checks and
 * rounds wait until it is written; a failed transaction whose receipt cannot be read now holds every coin.
 */
async function unwrittenCoins(db: Db, c: EvmChainConfig, client: PublicClient, block: number): Promise<{ all: boolean; coins: Set<string> }> {
  const open = await db
    .select({ hash: indexerFailures.transaction })
    .from(indexerFailures)
    .where(and(eq(indexerFailures.chain, c.chain), eq(indexerFailures.factory, c.factory), isNull(indexerFailures.resolvedAt), lte(indexerFailures.block, block)));
  const coins = new Set<string>();
  for (const f of open) {
    const receipt = await client.getTransactionReceipt({ hash: f.hash as Hex }).catch(() => null);
    if (!receipt) return { all: true, coins };
    for (const l of receipt.logs) coins.add(l.address.toLowerCase());
  }
  return { all: false, coins };
}

/**
 * How many Round Roots are still settling, once every round marked `posting` is brought in step with its transaction:
 * one whose root was never recorded as sent (the provider failed while it was simulated or signed, or the run died
 * first) goes back to `computed`, to be numbered and posted again; one whose transaction settled without the round
 * hearing of it is settled from the transaction's record; one whose transaction is pending, or landed with a receipt
 * that cannot be read now, still waits. Without this, a round left `posting` with nothing sent held the chain's
 * rounds for good.
 */
async function stillSettling(db: Db, c: EvmChainConfig, client: PublicClient): Promise<number> {
  const posting = await db.select({ id: evmRounds.id }).from(evmRounds).where(and(eq(evmRounds.chain, c.chain), eq(evmRounds.distributor, c.distributor), eq(evmRounds.status, "posting")));
  let waiting = 0;
  for (const r of posting) {
    const [t] = await db
      .select({ hash: evmJobTransactions.hash, status: evmJobTransactions.status })
      .from(evmJobTransactions)
      .where(and(eq(evmJobTransactions.chain, c.chain), eq(evmJobTransactions.purpose, "root"), eq(evmJobTransactions.subject, r.id)))
      .orderBy(desc(evmJobTransactions.createdAt))
      .limit(1);
    if (!t) {
      await db.update(evmRounds).set({ status: "computed", round: null, root: null }).where(and(eq(evmRounds.id, r.id), eq(evmRounds.status, "posting")));
      continue;
    }
    if (t.status === "pending") {
      waiting++;
      continue;
    }
    if (t.status !== "landed") {
      await settlePost(db, c, client, r.id, t.status);
      continue;
    }
    const receipt = await client.getTransactionReceipt({ hash: t.hash as Hex }).catch(() => null);
    if (receipt) await settlePost(db, c, client, r.id, "landed", receipt.logs);
    else waiting++;
  }
  return waiting;
}

/** What the asset of a coin's round is, with its decimals: the coin or its Quote Asset. */
async function assetOf(db: Db, c: EvmChainConfig, coin: Coin, source: "tax" | "earnings") {
  if (source === "tax" && coin.payout === "coin") return { asset: coin.mint, decimals: coin.decimals };
  const [q] = await db.select({ decimals: evmQuoteAssets.decimals }).from(evmQuoteAssets).where(and(eq(evmQuoteAssets.chain, c.chain), eq(evmQuoteAssets.address, coin.quoteMint))).limit(1);
  if (!q) throw new Error(`${coin.quoteMint} is not among the chain's Quote Assets`);
  return { asset: coin.quoteMint, decimals: q.decimals };
}

/**
 * A round's figures from the index (ADR 0022 as on Solana): every holder at `block` with at least the rules' minimum
 * holding (scaled from Solana's six decimals to the coin's), each one's Weighted Holding from its lots as the Holding
 * Checks up to `at` left them, weighed at `at` by the rules' steps, and each one's share of `pot`. No wallet counts
 * flat: the treasury is Solana's, and nothing of ours holds a coin on an EVM chain.
 */
export async function roundFigures(db: Db, c: EvmChainConfig, daySeconds: number, r: { mint: string; decimals: number; block: number; at: Date; steps: HoldingWeightStep[]; minHolding: string; pot: bigint }) {
  const min = BigInt(r.minHolding) * 10n ** BigInt(Math.max(0, r.decimals - RULES_DECIMALS));
  const holders = [...(await balancesAt(db, c, r.mint, r.block))]
    .filter(([, amount]) => amount >= min)
    .map(([wallet, amount]) => ({ wallet, amount }))
    .sort((a, b) => (a.amount === b.amount ? a.wallet.localeCompare(b.wallet) : a.amount > b.amount ? -1 : 1));
  const lots = holders.length ? await lotsAt(db, c, r.mint, r.at) : new Map();
  return { eligible: holders.length, ...roundPayouts(holders, lots, { steps: r.steps, at: r.at, daySeconds, flatWallet: null }, r.pot) };
}

/**
 * Computes a coin's next round of one source when its pot is worth one: written with every holder's claim, all in one
 * transaction, and posted after. Answers what it opened, or why it opened nothing (a string), or null for nothing to do.
 */
async function openRound(
  db: Db, cfg: Config, c: EvmChainConfig, client: PublicClient, coin: Coin, source: "tax" | "earnings", rules: RewardRule, block: number, at: Date,
  worth: (asset: string, amount: bigint) => boolean,
): Promise<{ holders: number; total: string } | string | null> {
  const [unfinished] = await db
    .select({ id: evmRounds.id })
    .from(evmRounds)
    .where(and(eq(evmRounds.chain, c.chain), eq(evmRounds.mint, coin.mint), eq(evmRounds.source, source), inArray(evmRounds.status, ["computed", "posting", "delay"])))
    .limit(1);
  if (unfinished) return null;
  const { asset, decimals } = await assetOf(db, c, coin, source);
  const pot = await client.readContract({
    address: c.distributor, abi: distributorAbi, functionName: source === "tax" ? "availableOf" : "earningsAvailableOf", args: [coin.mint as Address, asset as Address],
  });
  if (pot === 0n) return null;
  // In the coin, Solana's threshold in its raw units, scaled; in a Quote Asset, the Keeper's least worth of a call.
  const enough = asset === coin.mint ? pot >= BigInt(rules.roundThreshold) * 10n ** BigInt(Math.max(0, coin.decimals - RULES_DECIMALS)) : worth(asset, pot);
  if (!enough) return `a pot of ${pot} waits until it is worth a round`;
  const figures = await roundFigures(db, c, cfg.holdingDaySeconds, { mint: coin.mint, decimals: coin.decimals, block, at, steps: rules.holdingWeights, minHolding: rules.minHolding, pot });
  if (figures.payouts.length === 0) return `no holder at block ${block} holds the rules' minimum`;
  const id = crypto.randomUUID();
  const total = figures.payouts.reduce((s, p) => s + BigInt(p.amount), 0n);
  await db.transaction(async (tx) => {
    await tx.insert(evmRounds).values({
      chain: c.chain, id, distributor: c.distributor, mint: coin.mint, source, rulesVersion: rules.version, status: "computed", snapshotBlock: block, snapshotAt: at, asset, assetDecimals: decimals,
      pot: pot.toString(), total: total.toString(), weightedTotal: figures.weightedTotal.toString(), holders: figures.payouts.length,
    });
    await tx.insert(evmRoundClaims).values(figures.payouts.map((p) => ({ chain: c.chain, roundId: id, wallet: p.wallet, holding: p.holding, weightedHolding: p.weightedHolding, amount: p.amount })));
  });
  return { holders: figures.payouts.length, total: total.toString() };
}

/**
 * Posts a computed round's Round Root under the Distributor's next number, by the round key: the tree is built for that
 * number (the leaves carry it), the row takes the number and the root, the call is simulated, recorded and sent.
 */
async function post(db: Db, c: EvmChainConfig, client: PublicClient, sender: EvmSender, r: typeof evmRounds.$inferSelect) {
  const round = Number(await client.readContract({ address: c.distributor, abi: distributorAbi, functionName: "roundCount" })) + 1;
  const claims = await db.select({ wallet: evmRoundClaims.wallet, amount: evmRoundClaims.amount }).from(evmRoundClaims).where(eq(evmRoundClaims.roundId, r.id));
  const { root } = roundTree(c.profile.chainId, c.distributor, round, r.mint as Address, claims.map((x) => ({ wallet: x.wallet, amount: BigInt(x.amount) })));
  await db.update(evmRounds).set({ round, root, status: "posting" }).where(and(eq(evmRounds.id, r.id), eq(evmRounds.status, "computed")));
  const args = [BigInt(round), r.mint as Address, r.asset as Address, root, BigInt(r.total)] as const;
  const call = { to: c.distributor, data: encodeCall(r.source, args) };
  let estimate: bigint;
  try {
    estimate = await sender.simulate(call, distributorAbi);
  } catch (e) {
    if (!(e instanceof Refused)) throw e;
    await db.update(evmRounds).set({ status: "failed" }).where(and(eq(evmRounds.id, r.id), eq(evmRounds.status, "posting")));
    return { round, reason: e.reason, hash: null, pending: false };
  }
  const receipt = await sender.send("root", r.id, call, estimate);
  if (!receipt) return { round, hash: null, reason: null, pending: true };
  await settlePost(db, c, client, r.id, receipt.status === "success" ? "landed" : "failed", receipt.logs);
  return receipt.status === "success" ? { round, hash: receipt.transactionHash, reason: null, pending: false } : { round, hash: null, reason: `reverted on-chain in ${receipt.transactionHash}`, pending: false };
}

function encodeCall(source: "tax" | "earnings", args: readonly [bigint, Address, Address, Hex, bigint]) {
  return encodeFunctionData({ abi: distributorAbi, functionName: source === "tax" ? "postRoot" : "postEarningsRoot", args });
}

/** A root's transaction settled: landed, the round enters its Round Delay as the Distributor's `RootPosted` dates it; otherwise it failed. */
async function settlePost(db: Db, c: EvmChainConfig, client: PublicClient, id: string, status: string, logs?: Parameters<typeof parseEventLogs>[0]["logs"]) {
  const posting = and(eq(evmRounds.id, id), eq(evmRounds.status, "posting"));
  const event = status === "landed" && logs
    ? parseEventLogs({ abi: distributorAbi, logs: logs.filter((l) => l.address.toLowerCase() === c.distributor.toLowerCase()), eventName: "RootPosted" })[0]
    : undefined;
  if (!event) return void (await db.update(evmRounds).set({ status: "failed" }).where(posting));
  const block = await client.getBlock({ blockNumber: event.blockNumber! });
  await db
    .update(evmRounds)
    .set({ status: "delay", postedHash: event.transactionHash, postedAt: new Date(Number(block.timestamp) * 1000), payableAt: new Date(Number(event.args.payableAt) * 1000) })
    .where(posting);
}
