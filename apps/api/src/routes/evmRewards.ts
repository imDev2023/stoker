// Reward Rounds on an EVM chain, as anyone reads them (#255, ADR 0029): every round with where it stands and the
// API's verdict on its Round Root, a round's full figures with every holder's proof so anyone can recompute a share and
// the root, and a wallet's own claims with the call that makes each one. Roots posted by anyone else are listed too.
import { Hono } from "hono";
import { and, desc, eq, inArray, isNotNull, notInArray, sql } from "drizzle-orm";
import { encodeFunctionData, type Address, type Hex } from "viem";
import { distributorAbi } from "@launchpad/evm";
import type { EvmRewardClaims, EvmRewardRound, EvmRewardRoundSummary, EvmRewardRounds } from "@launchpad/contract";
import { evmPostedRoots, evmQuoteAssets, evmRoundClaims, evmRounds, launches, type Db } from "@launchpad/db";
import type { AppEnv } from "../env";
import type { EvmChainConfig } from "../chains/evm/config";
import { readableChains } from "../chains/evm/keeper";
import { roundTree } from "../chains/evm/merkle";

export const evmRewardRoutes = new Hono<AppEnv>();

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
type Ours = typeof evmRounds.$inferSelect;
type Posted = typeof evmPostedRoots.$inferSelect;
const iso = (d: Date | null) => d?.toISOString() ?? null;

function chainOf(c: { env: AppEnv["Bindings"]; req: { param: (k: string) => string } }): EvmChainConfig | null {
  return readableChains(c.env).chains.find((x) => x.chain === c.req.param("chain")) ?? null;
}

async function decimalsOf(db: Db, c: EvmChainConfig, asset: string, coin: string) {
  if (asset.toLowerCase() === coin.toLowerCase()) return (await db.select({ d: launches.decimals }).from(launches).where(eq(launches.mint, coin)).limit(1))[0]?.d ?? 18;
  if (/^0x0{40}$/.test(asset)) return c.profile.native.decimals;
  return (await db.select({ d: evmQuoteAssets.decimals }).from(evmQuoteAssets).where(and(eq(evmQuoteAssets.chain, c.chain), eq(evmQuoteAssets.address, asset))).limit(1))[0]?.d ?? 18;
}

/** A round as the pages show it: ours with its posted root's verdict, or a root posted by anyone else with its own. */
async function summary(db: Db, c: EvmChainConfig, ours: Ours | null, posted: Posted | null): Promise<EvmRewardRoundSummary> {
  if (ours) {
    return {
      chain: c.chain as EvmRewardRoundSummary["chain"], round: ours.round, coin: ours.mint, source: ours.source, status: posted?.cancelledAt ? "cancelled" : ours.status,
      verdict: posted?.verdict ?? null, ours: true, root: ours.root, asset: { address: ours.asset, decimals: ours.assetDecimals }, pot: ours.pot, total: ours.total, paid: ours.paid,
      holders: ours.holders, rulesVersion: ours.rulesVersion, snapshotBlock: ours.snapshotBlock, snapshotAt: iso(ours.snapshotAt), postedHash: ours.postedHash ?? posted?.transaction ?? null,
      postedAt: iso(ours.postedAt ?? posted?.postedAt ?? null), payableAt: iso(ours.payableAt ?? posted?.payableAt ?? null), cancelledAt: iso(ours.cancelledAt ?? posted?.cancelledAt ?? null),
    };
  }
  const p = posted!;
  return {
    chain: c.chain as EvmRewardRoundSummary["chain"], round: p.round, coin: p.coin, source: p.source, status: p.cancelledAt ? "cancelled" : p.payableAt.getTime() > Date.now() ? "delay" : "paying",
    verdict: p.verdict ?? null, ours: false, root: p.root, asset: { address: p.asset, decimals: await decimalsOf(db, c, p.asset, p.coin) }, pot: p.total, total: p.total, paid: "0", holders: 0,
    rulesVersion: null, snapshotBlock: null, snapshotAt: null, postedHash: p.transaction, postedAt: iso(p.postedAt), payableAt: iso(p.payableAt), cancelledAt: iso(p.cancelledAt),
  };
}

const ourRounds = (c: EvmChainConfig) => and(eq(evmRounds.chain, c.chain), eq(evmRounds.distributor, c.distributor), notInArray(evmRounds.status, ["failed"]));
const postedRoots = (c: EvmChainConfig) => and(eq(evmPostedRoots.chain, c.chain), eq(evmPostedRoots.distributor, c.distributor));

/** Every round on the chain, newest first, or one coin's: ours, and roots posted by anyone else. */
evmRewardRoutes.get("/chains/:chain/rewards/rounds", async (c) => {
  const chain = chainOf(c);
  if (!chain) return c.json({ error: `no EVM chain ${c.req.param("chain")} is read here` }, 404);
  const coin = c.req.query("coin");
  if (coin !== undefined && !ADDRESS.test(coin)) return c.json({ error: "coin must be an EVM address" }, 400);
  const db = c.get("db");
  const [ours, posted] = await Promise.all([
    db.select().from(evmRounds).where(and(ourRounds(chain), coin ? sql`lower(${evmRounds.mint}) = ${coin.toLowerCase()}` : undefined)).orderBy(desc(evmRounds.createdAt)).limit(200),
    db.select().from(evmPostedRoots).where(and(postedRoots(chain), coin ? sql`lower(${evmPostedRoots.coin}) = ${coin.toLowerCase()}` : undefined)).orderBy(desc(evmPostedRoots.round)).limit(200),
  ]);
  const byRound = new Map(posted.map((p) => [p.round, p]));
  const rounds = await Promise.all(ours.map((r) => summary(db, chain, r, r.round !== null ? (byRound.get(r.round) ?? null) : null)));
  const claimed = new Set(ours.flatMap((r) => (r.round !== null ? [r.round] : [])));
  for (const p of posted) if (!claimed.has(p.round)) rounds.push(await summary(db, chain, null, p));
  rounds.sort((a, b) => (b.round ?? Number.MAX_SAFE_INTEGER) - (a.round ?? Number.MAX_SAFE_INTEGER));
  return c.json({ rounds } satisfies EvmRewardRounds);
});

/** One posted round by the Distributor's number, with every holder's figures and proof when it is ours. */
evmRewardRoutes.get("/chains/:chain/rewards/rounds/:round{[0-9]+}", async (c) => {
  const chain = chainOf(c);
  if (!chain) return c.json({ error: `no EVM chain ${c.req.param("chain")} is read here` }, 404);
  const round = Number(c.req.param("round"));
  const db = c.get("db");
  const [ours] = await db.select().from(evmRounds).where(and(ourRounds(chain), eq(evmRounds.round, round), notInArray(evmRounds.status, ["computed"]))).orderBy(desc(evmRounds.createdAt)).limit(1);
  const [posted] = await db.select().from(evmPostedRoots).where(and(postedRoots(chain), eq(evmPostedRoots.round, round))).limit(1);
  if (!ours && !posted) return c.json({ error: `round ${round} is not on ${chain.profile.name}'s Distributor` }, 404);
  const head = await summary(db, chain, ours ?? null, posted ?? null);
  let payouts: EvmRewardRound["payouts"] = [];
  if (ours) {
    const claims = await db.select().from(evmRoundClaims).where(eq(evmRoundClaims.roundId, ours.id));
    const { proofOf } = roundTree(chain.profile.chainId, chain.distributor, round, ours.mint as Address, claims.map((x) => ({ wallet: x.wallet, amount: BigInt(x.amount) })));
    payouts = claims
      .map((x) => ({ wallet: x.wallet, holding: x.holding, weightedHolding: x.weightedHolding, amount: x.amount, proof: proofOf.get(x.wallet.toLowerCase())!, status: x.status }))
      .sort((a, b) => (a.wallet.toLowerCase() < b.wallet.toLowerCase() ? -1 : 1));
  }
  return c.json({ ...head, distributor: chain.distributor, weightedTotal: ours?.weightedTotal ?? "0", payouts } satisfies EvmRewardRound);
});

/** A wallet's claims on every posted round of ours, each with its proof: what the Keeper pushes, and what the wallet may submit itself. */
evmRewardRoutes.get("/chains/:chain/rewards/claims/:wallet", async (c) => {
  const chain = chainOf(c);
  if (!chain) return c.json({ error: `no EVM chain ${c.req.param("chain")} is read here` }, 404);
  const wallet = c.req.param("wallet");
  if (!ADDRESS.test(wallet)) return c.json({ error: "wallet must be an EVM address" }, 400);
  const db = c.get("db");
  const mine = await db
    .select({ claim: evmRoundClaims, round: evmRounds, symbol: launches.symbol })
    .from(evmRoundClaims)
    .innerJoin(evmRounds, eq(evmRounds.id, evmRoundClaims.roundId))
    .innerJoin(launches, eq(launches.mint, evmRounds.mint))
    .where(and(eq(evmRoundClaims.chain, chain.chain), sql`lower(${evmRoundClaims.wallet}) = ${wallet.toLowerCase()}`, ourRounds(chain), inArray(evmRounds.status, ["posting", "delay", "paying", "paid", "cancelled"]), isNotNull(evmRounds.round)))
    .orderBy(desc(evmRounds.round))
    .limit(200);
  const claims: EvmRewardClaims["claims"] = [];
  for (const { claim, round, symbol } of mine) {
    const all = await db.select({ wallet: evmRoundClaims.wallet, amount: evmRoundClaims.amount }).from(evmRoundClaims).where(eq(evmRoundClaims.roundId, round.id));
    const { proofOf } = roundTree(chain.profile.chainId, chain.distributor, round.round!, round.mint as Address, all.map((x) => ({ wallet: x.wallet, amount: BigInt(x.amount) })));
    claims.push({
      chain: chain.chain as EvmRewardClaims["claims"][number]["chain"], distributor: chain.distributor, round: round.round!, coin: round.mint, symbol, source: round.source,
      asset: { address: round.asset, decimals: round.assetDecimals }, amount: claim.amount, proof: proofOf.get(wallet.toLowerCase())!, status: claim.status, roundStatus: round.status,
      payableAt: iso(round.payableAt), paidHash: claim.paidHash,
      transaction: claimTransaction(chain, round.round!, claim.wallet as Address, BigInt(claim.amount), proofOf.get(wallet.toLowerCase())!),
    });
  }
  return c.json({ wallet, claims } satisfies EvmRewardClaims);
});

/** A claim's own gas: the call, the payment (all the gas there is goes to a holder claiming for itself) and the proof's steps. */
const CLAIM_GAS = 150_000n;
const PROOF_STEP_GAS = 3_000n;

/** One holder's claim as a transaction anyone may send: the payment always goes to the holder. */
function claimTransaction(c: EvmChainConfig, round: number, holder: Address, amount: bigint, proof: Hex[]) {
  return {
    chainId: c.profile.chainId, to: c.distributor, value: "0", gas: (CLAIM_GAS + PROOF_STEP_GAS * BigInt(proof.length)).toString(),
    data: encodeFunctionData({ abi: distributorAbi, functionName: "claim", args: [[{ round: BigInt(round), holder, amount, proof }]] }),
  };
}
