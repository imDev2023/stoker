// #255 on a stack of its own: the Reward Engine on an EVM chain (ADR 0029). A Reward Launch's round is computed from the
// indexed balances with Holding Weight exactly as on Solana, its Round Root posted to the Distributor by the round key,
// every posted root recomputed from the index with an alarm on a mismatch, and after the Round Delay the Keeper pushes
// each holder's payment. The fork's clock moves past the Round Delay, so this file starts its own chain, fork, database
// and API: the suite's shared fork must never date its coins a day ahead. Every wallet here launches, trades and claims
// as a wallet would; the file skips by name when the stack has no fork.
import { afterAll, beforeAll, describe, expect, inject, test } from "vitest";
import { encodeAbiParameters, encodeFunctionData, erc20Abi, keccak256, numberToHex, parseAbiParameters, type Address, type Hex } from "viem";
import { EvmRewardClaims, EvmRewardRound, EvmRewardRounds, type HoldingWeightStep } from "@launchpad/contract";
import { distributorAbi, NATIVE } from "@launchpad/evm";
import postgres from "postgres";
import { freePort, startApi, startRpcStandIn, startStack, type StackEnv } from "@launchpad/stack";
import { onStack } from "./client";
import { balanceOf, clients, evm, evmWallet, launchCoin, ledgerOf, operatorAlerts, runApiJob, runIndexer, runKeeper, swapExactIn, type EvmLaunch } from "./evm";
import { afterOpeningFee } from "./evm-trade-helpers";

const hasFork = inject("harness").evm !== null && !!process.env.ROBINHOOD_RPC_URL;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ONCE = 10_000n;
/** One and a half times after one Holding Day (ten seconds here), twice after thirty (five minutes), so a slow run never reaches the second. */
const QUICK: HoldingWeightStep[] = [{ afterDays: 1, weightBps: 15_000 }, { afterDays: 30, weightBps: 20_000 }];
const REWARD = { taxBps: 500, burnShareBps: 0, liquidityShareBps: 0 };

/** OpenZeppelin's `MerkleProof.verify`: each step hashes the sorted pair. */
function rootFromProof(leaf: Hex, proof: Hex[]): Hex {
  let h = leaf;
  for (const p of proof) h = BigInt(h) < BigInt(p) ? keccak256(`0x${h.slice(2)}${p.slice(2)}`) : keccak256(`0x${p.slice(2)}${h.slice(2)}`);
  return h;
}

/** The Distributor's leaf, as `leafOf` builds it: the chain, the contract, the coin, the round, the holder, the amount. */
const leafOf = (round: number, coin: Address, holder: Address, amount: bigint) =>
  keccak256(keccak256(encodeAbiParameters(parseAbiParameters("uint256, address, address, uint256, address, uint256"), [BigInt(evm()!.chainId), evm()!.distributor, coin, BigInt(round), holder, amount])));

describe.skipIf(!hasFork)("EVM chain: the Reward Engine with Round Roots, on a stack of its own", () => {
  let own: { env: StackEnv; stop: () => Promise<void> };
  const operator = () => ({ authorization: `Bearer ${own.env.operatorToken}`, "content-type": "application/json" });
  const api = async (path: string) => {
    const res = await fetch(`${own.env.apiUrl}${path}`);
    if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
    return res.json();
  };
  const roundsOf = async (coin: string) => EvmRewardRounds.parse(await api(`/v1/chains/robinhood/rewards/rounds?coin=${coin}`)).rounds;
  const roundDetail = async (round: number) => EvmRewardRound.parse(await api(`/v1/chains/robinhood/rewards/rounds/${round}`));
  const claimsOf = async (wallet: string) => EvmRewardClaims.parse(await api(`/v1/chains/robinhood/rewards/claims/${wallet}`));
  const engine = async () => {
    const run = await runApiJob("evm-rewards", own.env.apiUrl);
    expect(run.status, run.error ?? "").toBe("succeeded");
    return run.summary.chains[0] as { checked: { coin: string }[]; opened: { coin: string; round: number; holders: number; total: string }[]; waits: string[] };
  };
  const coinsOf = (l: EvmLaunch, who: Address) => clients().public.readContract({ address: l.coin, abi: erc20Abi, functionName: "balanceOf", args: [who] });
  const chainNow = async () => Number((await clients().public.getBlock({ blockTag: "latest" })).timestamp);
  /** Moves the fork's clock on by `seconds` and mines a block there. */
  const warp = async (seconds: number) => {
    await clients().test.setNextBlockTimestamp({ timestamp: BigInt((await chainNow()) + seconds) });
    await clients().test.mine({ blocks: 1 });
  };
  const roundDelay = () => clients().public.readContract({ address: evm()!.distributor, abi: distributorAbi, functionName: "ROUND_DELAY" });

  let coin: EvmLaunch;
  const [alice, bob] = [{ key: "0x" as Hex, address: "0x" as Address }, { key: "0x" as Hex, address: "0x" as Address }];
  let first: number;

  beforeAll(async () => {
    own = await startStack({ holdingDaySeconds: 10 });
    // The steps this file weighs by, in force a minute from now (the rules' least notice).
    const effectiveAt = new Date(Date.now() + 65_000).toISOString();
    const res = await fetch(`${own.env.apiUrl}/v1/operator/rewards/rules`, {
      method: "POST", headers: operator(), body: JSON.stringify({ minHolding: "10000000000", roundThreshold: "100000000000", holdingWeights: QUICK, effectiveAt }),
    });
    expect(res.status, await res.clone().text()).toBe(201);
    while (Date.now() < Date.parse(effectiveAt) + 1_000) await sleep(1_000);
  }, 900_000);

  afterAll(async () => {
    await own?.stop();
  });

  test("a Reward Launch's round gives each holder the share Solana's rules give the same balances and ages, and the published figures recompute to the posted root", async () => {
    await onStack(own.env, async () => {
      Object.assign(alice, await evmWallet(5n));
      Object.assign(bob, await evmWallet(5n));
      coin = await launchCoin(await evmWallet(), { reward: REWARD });
      await afterOpeningFee([coin]);
      // Alice buys first and is seen by a Holding Check; Bob buys more than a Holding Day later.
      await swapExactIn(alice, coin, "buy", 5n * 10n ** 17n);
      await runIndexer(own.env.apiUrl);
      expect((await engine()).checked.map((c) => c.coin)).toContain(coin.coin);
      await sleep(12_000);
      await swapExactIn(bob, coin, "buy", 8n * 10n ** 17n);
      await runIndexer(own.env.apiUrl);
      // The Keeper hands the coin's holders' part from the Tax Vault to the Distributor; the engine opens a round on it.
      await runKeeper(own.env.apiUrl);
      const pot = await clients().public.readContract({ address: evm()!.distributor, abi: distributorAbi, functionName: "availableOf", args: [coin.coin, NATIVE] });
      expect(pot).toBeGreaterThan(0n);
      const run = await engine();
      const opened = run.opened.find((o) => o.coin === coin.coin);
      expect(opened, JSON.stringify(run)).toBeDefined();
      first = opened!.round;
      await runIndexer(own.env.apiUrl);

      const round = await roundDetail(first);
      expect(round).toMatchObject({ chain: "robinhood", coin: coin.coin, source: "tax", round: first, status: "delay", verdict: "matches", asset: { address: NATIVE } });
      // Solana's arithmetic on the chain's own balances at the snapshot: Alice's coins are more than a Holding Day old and
      // count one and a half times, Bob's are new and count once; each share is pot * weighted / total, rounded down.
      // Neither has moved a coin since the snapshot, so what each holds now is what it held then (the stack's anvil keeps
      // no state of old blocks to read).
      const held = (w: Address) => coinsOf(coin, w);
      const [a, b] = [await held(alice.address), await held(bob.address)];
      const weighted = { [alice.address]: (a * 15_000n), [bob.address]: (b * ONCE) };
      const total = weighted[alice.address]! + weighted[bob.address]!;
      expect(BigInt(round.weightedTotal)).toBe(total);
      expect(round.payouts.map((p) => p.wallet).sort()).toEqual([alice.address, bob.address].sort());
      for (const p of round.payouts) {
        expect(BigInt(p.holding)).toBe(p.wallet === alice.address ? a : b);
        expect(BigInt(p.weightedHolding)).toBe(weighted[p.wallet]);
        expect(BigInt(p.amount)).toBe((BigInt(round.pot) * weighted[p.wallet]!) / total);
      }
      // The published figures recompute to the root the Distributor holds, and every proof leads to it.
      const onChain = await clients().public.readContract({ address: evm()!.distributor, abi: distributorAbi, functionName: "roundOf", args: [BigInt(first)] });
      expect(round.root).toBe(onChain.root);
      expect(BigInt(round.total)).toBe(onChain.total);
      expect(round.payouts.reduce((s, p) => s + BigInt(p.amount), 0n)).toBe(onChain.total);
      for (const p of round.payouts) expect(rootFromProof(leafOf(first, coin.coin, p.wallet as Address, BigInt(p.amount)), p.proof as Hex[])).toBe(onChain.root);
      expect(round.payableAt).toBe(new Date((onChain.postedAt + Number(await roundDelay())) * 1000).toISOString());
      // A round posted by the engine raises no alarm.
      expect((await operatorAlerts(own.env.apiUrl)).filter((x) => x.kind === "round_root_mismatch" && !x.resolvedAt)).toHaveLength(0);
    });
  }, 600_000);

  test("nothing is paid inside the Round Delay; after it one scheduled run pays every holder, each payment on the Ledger with its chain", async () => {
    await onStack(own.env, async () => {
      const round = await roundDetail(first);
      const before = { a: await balanceOf(NATIVE, alice.address), b: await balanceOf(NATIVE, bob.address) };
      await runKeeper(own.env.apiUrl);
      expect(await balanceOf(NATIVE, alice.address)).toBe(before.a);
      expect(await balanceOf(NATIVE, bob.address)).toBe(before.b);
      expect((await claimsOf(alice.address)).claims.find((c) => c.round === first)).toMatchObject({ status: "owed", payableAt: round.payableAt });

      // The delay is the Distributor's own, read from the chain.
      await warp(Number(await roundDelay()) + 1);
      await runKeeper(own.env.apiUrl);
      const owed = Object.fromEntries(round.payouts.map((p) => [p.wallet, BigInt(p.amount)]));
      expect(await balanceOf(NATIVE, alice.address)).toBe(before.a + owed[alice.address]!);
      expect(await balanceOf(NATIVE, bob.address)).toBe(before.b + owed[bob.address]!);
      expect((await roundDetail(first)).status).toBe("paid");
      const entries = (await ledgerOf("chain=robinhood&kind=reward_claim", own.env.apiUrl)).filter((e) => e.launch?.mint === coin.coin);
      for (const w of [alice.address, bob.address]) {
        expect(entries.find((e) => e.destination === w)).toMatchObject({ chain: "robinhood", amount: owed[w]!.toString(), source: evm()!.distributor, asset: { mint: NATIVE } });
      }
      // A second run pays nobody twice.
      await runKeeper(own.env.apiUrl);
      expect(await balanceOf(NATIVE, alice.address)).toBe(before.a + owed[alice.address]!);
    });
  }, 600_000);

  test("a root posted straight to the Distributor that the index does not reproduce raises the alarm, and a cancelled root is shown as cancelled and never paid", async () => {
    await onStack(own.env, async () => {
      await swapExactIn(alice, coin, "buy", 3n * 10n ** 17n);
      await runIndexer(own.env.apiUrl);
      await runKeeper(own.env.apiUrl);
      const pot = await clients().public.readContract({ address: evm()!.distributor, abi: distributorAbi, functionName: "availableOf", args: [coin.coin, NATIVE] });
      expect(pot).toBeGreaterThan(0n);
      // The round key, stolen, pays the whole pot to a thief.
      const thief = (await evmWallet(0n)).address;
      const next = Number(await clients().public.readContract({ address: evm()!.distributor, abi: distributorAbi, functionName: "roundCount" })) + 1;
      const root = leafOf(next, coin.coin, thief, pot);
      const rk = clients().wallet(own.env.evm!.serverKeys.round.key);
      await clients().public.waitForTransactionReceipt({ hash: await rk.writeContract({ address: evm()!.distributor, abi: distributorAbi, functionName: "postRoot", args: [BigInt(next), coin.coin, NATIVE, root, pot] }) });
      await runIndexer(own.env.apiUrl);

      const alarm = (await operatorAlerts(own.env.apiUrl)).find((x) => x.kind === "round_root_mismatch" && x.subject === `robinhood:${next}`);
      expect(alarm, JSON.stringify(await operatorAlerts(own.env.apiUrl))).toBeDefined();
      expect(alarm!.resolvedAt).toBeNull();
      // It names the root, the coin and the one action that stops it: the Guard's cancel, from the hardware wallet.
      expect(alarm!.message).toContain(root);
      expect(alarm!.message).toContain(coin.coin);
      expect(alarm!.message).toContain(`cancelRoot(${next})`);
      expect((await roundsOf(coin.coin)).find((r) => r.round === next)).toMatchObject({ status: "delay", verdict: "mismatch", root });

      // The Guard cancels it inside the delay.
      const admin = clients().wallet(evm()!.admin.key);
      await clients().public.waitForTransactionReceipt({ hash: await admin.writeContract({ address: evm()!.distributor, abi: distributorAbi, functionName: "cancelRoot", args: [BigInt(next)] }) });
      await runIndexer(own.env.apiUrl);
      expect((await roundsOf(coin.coin)).find((r) => r.round === next)).toMatchObject({ status: "cancelled" });
      expect((await operatorAlerts(own.env.apiUrl)).find((x) => x.kind === "round_root_mismatch" && x.subject === `robinhood:${next}`)!.resolvedAt).not.toBeNull();
      await warp(Number(await roundDelay()) + 1);
      await runKeeper(own.env.apiUrl);
      expect((await clients().public.readContract({ address: evm()!.distributor, abi: distributorAbi, functionName: "roundOf", args: [BigInt(next)] })).paid).toBe(0n);
      expect(await balanceOf(NATIVE, thief)).toBe(0n);
    });
  }, 600_000);

  test("with gas above the ceiling the Keeper pays nothing and a holder's own claim succeeds; a holder the asset refuses stays owed and is tried again on a later run", async () => {
    await onStack(own.env, async () => {
      // Two more holders: Dave, whose wallet will refuse ether, and Erin, who claims for herself.
      const [dave, erin] = [await evmWallet(5n), await evmWallet(5n)];
      await swapExactIn(dave, coin, "buy", 4n * 10n ** 17n);
      await swapExactIn(erin, coin, "buy", 4n * 10n ** 17n);
      expect(await coinsOf(coin, dave.address)).toBeGreaterThan(0n);
      await runIndexer(own.env.apiUrl);
      await runKeeper(own.env.apiUrl);
      await sleep(11_000);
      const run = await engine();
      const opened = run.opened.find((o) => o.coin === coin.coin);
      expect(opened, JSON.stringify(run)).toBeDefined();
      const second = opened!.round;
      await runIndexer(own.env.apiUrl);
      const round = await roundDetail(second);
      const owed = Object.fromEntries(round.payouts.map((p) => [p.wallet, BigInt(p.amount)]));
      expect(owed[dave.address]).toBeGreaterThan(0n);
      expect(owed[erin.address]).toBeGreaterThan(0n);
      await clients().test.setCode({ address: dave.address, bytecode: "0x60006000fd" });
      await warp(Number(await roundDelay()) + 1);

      // Gas above the deployment's ceiling (2 gwei): the Keeper sends nothing.
      await clients().test.request({ method: "anvil_setNextBlockBaseFeePerGas" as never, params: [numberToHex(50_000_000_000n)] as never });
      await clients().test.mine({ blocks: 1 });
      const held = await runApiJob("keeper", own.env.apiUrl);
      expect(held.status, held.error ?? "").toBe("succeeded");
      expect(JSON.stringify(held.summary)).toContain("above the ceiling");
      expect((await clients().public.readContract({ address: evm()!.distributor, abi: distributorAbi, functionName: "roundOf", args: [BigInt(second)] })).paid).toBe(0n);
      // Erin claims her own with the proof the API publishes, and is paid.
      const mine = (await claimsOf(erin.address)).claims.find((c) => c.round === second)!;
      expect(mine).toMatchObject({ status: "owed", distributor: evm()!.distributor, transaction: { to: evm()!.distributor, value: "0" } });
      expect(mine.transaction.data).toBe(encodeFunctionData({ abi: distributorAbi, functionName: "claim", args: [[{ round: BigInt(second), holder: erin.address, amount: BigInt(mine.amount), proof: mine.proof as Hex[] }]] }));
      const erinBefore = await balanceOf(NATIVE, erin.address);
      const claimed = await clients().public.waitForTransactionReceipt({
        hash: await clients().wallet(erin.key).sendTransaction({
          // The transaction the API publishes for her, sent as it is.
          to: mine.transaction.to as Address, data: mine.transaction.data as Hex, gas: BigInt(mine.transaction.gas),
          maxFeePerGas: 200_000_000_000n, maxPriorityFeePerGas: 1n,
        }),
      });
      expect(claimed.status).toBe("success");
      expect(await balanceOf(NATIVE, erin.address)).toBe(erinBefore + owed[erin.address]! - claimed.gasUsed * claimed.effectiveGasPrice);

      // Gas falls back: the Keeper pays the others, Dave's payment is refused and he stays owed.
      await clients().test.request({ method: "anvil_setNextBlockBaseFeePerGas" as never, params: [numberToHex(10_000_000n)] as never });
      await clients().test.mine({ blocks: 1 });
      const bobBefore = await balanceOf(NATIVE, bob.address);
      await runKeeper(own.env.apiUrl);
      expect(await balanceOf(NATIVE, bob.address)).toBe(bobBefore + owed[bob.address]!);
      expect((await claimsOf(dave.address)).claims.find((c) => c.round === second)).toMatchObject({ status: "owed" });
      expect((await claimsOf(erin.address)).claims.find((c) => c.round === second)).toMatchObject({ status: "paid" });
      expect((await roundDetail(second)).status).toBe("paying");

      // Dave's wallet takes ether again; a later run, past his rest, pays him.
      await clients().test.setCode({ address: dave.address, bytecode: "0x" });
      await warp(2 * 3600);
      const daveBefore = await balanceOf(NATIVE, dave.address);
      await runKeeper(own.env.apiUrl);
      expect(await balanceOf(NATIVE, dave.address)).toBe(daveBefore + owed[dave.address]!);
      expect((await claimsOf(dave.address)).claims.find((c) => c.round === second)).toMatchObject({ status: "paid" });
      expect((await roundDetail(second)).status).toBe("paid");
    });
  }, 900_000);

  test("a coin's round waits while the Indexer has set aside a transaction naming it, and a root whose send never began is posted on the next run", async () => {
    // The review of PR #301: a set-aside transaction lets the Indexer's cursor pass a transfer it never wrote, and a
    // provider that failed while a root was simulated left its round `posting` with nothing sent, holding every round.
    const standIn = await startRpcStandIn(own.env.evm!.rpcUrl, await freePort());
    const port = await freePort();
    const flaky = await startApi({ port, databaseUrl: own.env.databaseUrl, vars: { ...own.env.apiVars, PUBLIC_API_URL: `http://127.0.0.1:${port}`, ROBINHOOD_RPC_URL: standIn.url } });
    const sql = postgres(own.env.databaseUrl, { max: 1 });
    try {
      await onStack(own.env, async () => {
        const frank = await evmWallet(5n);
        const l = await launchCoin(await evmWallet(), { reward: REWARD });
        await afterOpeningFee([l]);
        const { receipt } = await swapExactIn(frank, l, "buy", 8n * 10n ** 17n);
        await runIndexer(own.env.apiUrl);
        await runKeeper(own.env.apiUrl);
        expect(await clients().public.readContract({ address: evm()!.distributor, abi: distributorAbi, functionName: "availableOf", args: [l.coin, NATIVE] })).toBeGreaterThan(0n);

        // Frank's buy, written by the Indexer, stands for a transaction it set aside: the coin's check and round wait.
        await sql`insert into indexer_failures (chain, factory, transaction, block, error, set_aside_at)
          values ('robinhood', ${evm()!.factory}, ${receipt.transactionHash}, ${Number(receipt.blockNumber)}, 'set aside by the test', now())`;
        const held = await engine();
        expect(held.opened.find((o) => o.coin === l.coin)).toBeUndefined();
        expect(held.checked.find((c) => c.coin === l.coin)).toBeUndefined();
        expect(held.waits.join("\n")).toContain(`the Indexer could not write a transaction naming it at or below block`);
        expect(await roundsOf(l.coin)).toEqual([]);
        await sql`update indexer_failures set resolved_at = now() where transaction = ${receipt.transactionHash}`;

        // The provider fails while the Round Root is simulated, through viem's own retries: the round is computed and
        // nothing is sent. viem simulates a local account's call with `eth_fillTransaction` where the node has it.
        const internal = { rpc: { code: -32603, message: "Internal error" } };
        const faults = ["eth_fillTransaction", "eth_estimateGas"].map((method) => standIn.fail({ method, to: evm()!.distributor, fault: internal }));
        const broken = await runApiJob("evm-rewards", flaky.url);
        expect(broken.status).toBe("failed");
        expect(faults.reduce((n, f) => n + f.answered(), 0)).toBeGreaterThan(0);
        faults.forEach((f) => f.stop());
        // The next run posts it, under the Distributor's next number, and the index reproduces it.
        const next = (await runApiJob("evm-rewards", own.env.apiUrl)) as { status: string; error: string | null; summary: { chains: { posted: { coin: string; round: number }[] }[] } };
        expect(next.status, next.error ?? "").toBe("succeeded");
        const posted = next.summary.chains[0]!.posted.find((p) => p.coin === l.coin);
        expect(posted, JSON.stringify(next.summary)).toBeDefined();
        await runIndexer(own.env.apiUrl);
        expect(await roundDetail(posted!.round)).toMatchObject({ coin: l.coin, status: "delay", verdict: "matches" });
        expect((await roundsOf(l.coin)).map((r) => r.round)).toEqual([posted!.round]);
      });
    } finally {
      await sql.end();
      await Promise.all([flaky.stop(), standIn.stop()]);
    }
  }, 600_000);

  // Last in the file: it moves the fork's clock past a Round Delay with two false roots never cancelled, so each holds
  // its unit of the coin's pot for good.
  test("a false root found after its Round Delay, or still open when the delay ends, is alarmed as past cancelling, naming no cancelRoot", async () => {
    // #312: the testnet rehearsal's alarms for rounds found days after they were posted told the Guard to call
    // `cancelRoot` before a time already past, and that call reverts with `DelayOver`.
    await onStack(own.env, async () => {
      await swapExactIn(alice, coin, "buy", 2n * 10n ** 17n);
      await runIndexer(own.env.apiUrl);
      await runKeeper(own.env.apiUrl);
      const available = () => clients().public.readContract({ address: evm()!.distributor, abi: distributorAbi, functionName: "availableOf", args: [coin.coin, NATIVE] });
      expect(await available()).toBeGreaterThan(1n);
      const thief = (await evmWallet(0n)).address;
      const rk = clients().wallet(own.env.evm!.serverKeys.round.key);
      const post = async () => {
        const round = Number(await clients().public.readContract({ address: evm()!.distributor, abi: distributorAbi, functionName: "roundCount" })) + 1;
        const root = leafOf(round, coin.coin, thief, 1n);
        await clients().public.waitForTransactionReceipt({ hash: await rk.writeContract({ address: evm()!.distributor, abi: distributorAbi, functionName: "postRoot", args: [BigInt(round), coin.coin, NATIVE, root, 1n] }) });
        return { round, root };
      };
      const alarmOf = async (round: number) => (await operatorAlerts(own.env.apiUrl)).find((x) => x.kind === "round_root_mismatch" && x.subject === `robinhood:${round}`);

      // One false root is seen inside its delay, and its alarm names the Guard's cancel.
      const early = await post();
      await runIndexer(own.env.apiUrl);
      expect((await alarmOf(early.round))!.message).toContain(`cancelRoot(${early.round})`);
      // Another is posted and nobody reads it until both delays have ended, as the rehearsal's API met #251's rounds.
      const late = await post();
      await warp(Number(await roundDelay()) + 1);
      const admin = clients().wallet(evm()!.admin.key);
      for (const r of [early, late]) {
        await expect(clients().public.simulateContract({ account: admin.account!, address: evm()!.distributor, abi: distributorAbi, functionName: "cancelRoot", args: [BigInt(r.round)] })).rejects.toThrow(/DelayOver/);
      }
      await runIndexer(own.env.apiUrl);

      for (const r of [early, late]) {
        const alarm = await alarmOf(r.round);
        expect(alarm, JSON.stringify(await operatorAlerts(own.env.apiUrl))).toBeDefined();
        expect(alarm!.resolvedAt).toBeNull();
        expect(alarm!.message).toContain(r.root);
        expect(alarm!.message).toContain(coin.coin);
        // No call it names can work any more: it says so, and what remains.
        expect(alarm!.message).not.toContain("cancelRoot");
        expect(alarm!.message).toContain("can no longer be cancelled");
        expect(alarm!.message).toContain("revoke it in StokerKeys");
        expect(alarm!.message).toContain(`1 raw units of ${NATIVE} it reserved are out of the coin's pot for good`);
      }
    });
  }, 600_000);
});
