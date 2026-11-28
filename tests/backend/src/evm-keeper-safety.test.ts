// #254, the main session's review of PR #293: what the Keeper may spend and what the Ledger may say. A transaction that
// landed is never recorded as dropped when its receipt cannot be read; an owner the asset refuses is left out of the
// next runs instead of being sent a Payout Call each time; nothing is sent while gas is above the deployment's ceiling
// or for less than its least worth; and a Payout Call read again writes nothing new.
import { afterAll, beforeAll, describe, expect, inject, test } from "vitest";
import { parseEventLogs, type Address, type Hex } from "viem";
import { NATIVE, stokerHookAbi } from "@launchpad/evm";
import { deploymentOf, freePort, startApi, startRpcStandIn, type RpcStandIn } from "@launchpad/stack";
import { env } from "./client";
import { balanceOf, clients, evm, evmWallet, launchCoin, ledgerOf, runApiJob, runIndexer, runKeeper, swapExactIn } from "./evm";

const hasEvm = inject("harness").evm !== null;
const operator = () => ({ authorization: `Bearer ${env().operatorToken}`, "content-type": "application/json" });
const REVERTS: Hex = "0x60006000fd";
const creditOf = (owner: Address) => clients().public.readContract({ address: evm()!.hook, abi: stokerHookAbi, functionName: "creditOf", args: [owner, NATIVE] });

type KeeperChain = { settled: { hash: Hex; purpose: string; status: string }[]; paid: { hash: Hex }[]; waits: string[]; resting: string[] };

/** A second API on the suite's database and fork, with the deployment's settings changed, through `rpcUrl` when given. */
async function secondApi(settings: Record<string, unknown>, rpcUrl?: string) {
  const e = inject("harness");
  const port = await freePort();
  return startApi({
    port, databaseUrl: e.databaseUrl,
    vars: { ...e.apiVars, PUBLIC_API_URL: `http://127.0.0.1:${port}`, ...(rpcUrl ? { ROBINHOOD_RPC_URL: rpcUrl } : {}), EVM_DEPLOYMENTS: JSON.stringify([{ ...deploymentOf(e.evm!)[0], ...settings }]) },
  });
}

describe.skipIf(!hasEvm)("EVM chain: what the Keeper may send", () => {
  let rpc: RpcStandIn;
  let flaky: Awaited<ReturnType<typeof startApi>>;

  beforeAll(async () => {
    rpc = await startRpcStandIn(inject("harness").evm!.rpcUrl, await freePort());
    flaky = await secondApi({}, rpc.url);
  }, 240_000);

  afterAll(async () => {
    await flaky?.stop();
    await rpc?.stop();
  });

  test("a transaction whose receipt cannot be read stays pending and is settled as landed once it can, never dropped", async () => {
    const creator = await evmWallet();
    const l = await launchCoin(creator);
    await swapExactIn(await evmWallet(), l, "buy", 10n ** 16n);
    await runIndexer();
    const owed = await creditOf(creator.address);
    const before = await balanceOf(NATIVE, creator.address);
    // The provider throttles every receipt read: the Payout Call lands, and the run cannot see it land.
    const fault = rpc.fail({ method: "eth_getTransactionReceipt", fault: { http: 429 } });
    await clients().test.mine({ blocks: 40 });
    expect((await runApiJob("keeper", flaky.url)).status).toBe("succeeded");
    expect(await balanceOf(NATIVE, creator.address)).toBe(before + owed);
    const blind = await runApiJob("keeper", flaky.url);
    expect((blind.summary.chains[0] as KeeperChain).settled.filter((s) => s.status === "dropped")).toEqual([]);
    fault.stop();
    const seen = (await runApiJob("keeper", flaky.url)).summary.chains[0] as KeeperChain;
    const payouts = seen.settled.filter((s) => s.purpose === "payout");
    expect(payouts.length).toBeGreaterThan(0);
    for (const p of payouts) {
      expect((await clients().public.getTransactionReceipt({ hash: p.hash })).status).toBe("success");
      expect(p.status).toBe("landed");
    }
    // Paid once, whatever the runs saw.
    expect(await balanceOf(NATIVE, creator.address)).toBe(before + owed);
  }, 600_000);

  test("an owner the asset refuses is left out of the next runs, so no Payout Call is sent for it alone", async () => {
    const refusing = (await evmWallet(0n)).address;
    await clients().test.setCode({ address: refusing, bytecode: REVERTS });
    const l = await launchCoin(await evmWallet(), { destination: refusing });
    await swapExactIn(await evmWallet(), l, "buy", 10n ** 16n);
    await runIndexer();
    await runKeeper();
    expect(await creditOf(refusing)).toBeGreaterThan(0n);
    for (let run = 0; run < 2; run++) {
      const next = (await runKeeper()) as unknown as KeeperChain;
      expect(next.resting).toContain(refusing);
      for (const p of next.paid) {
        const logs = parseEventLogs({ abi: stokerHookAbi, logs: (await clients().public.getTransactionReceipt({ hash: p.hash })).logs, eventName: "CreditRefused" });
        expect(logs.map((x) => x.args.owner)).not.toContain(refusing);
      }
    }
  }, 400_000);

  test("nothing is sent while gas is above the deployment's ceiling, or for less than its least worth", async () => {
    // The least worth is judged at a price: the chain's native asset has one once the price job has run.
    expect((await runApiJob("evm-quotes")).status).toBe("succeeded");
    const creator = await evmWallet();
    const l = await launchCoin(creator);
    await swapExactIn(await evmWallet(), l, "buy", 10n ** 16n);
    await runIndexer();
    const owed = await creditOf(creator.address);
    expect(owed).toBeGreaterThan(0n);
    for (const settings of [{ gasCeiling: "1" }, { keeperMinLamports: "1000000000000" }]) {
      const api = await secondApi(settings);
      try {
        await clients().test.mine({ blocks: 40 });
        const run = await runApiJob("keeper", api.url);
        expect(run.status, JSON.stringify(settings)).toBe("succeeded");
        const chain = run.summary.chains[0] as KeeperChain;
        expect(chain.paid, JSON.stringify(settings)).toEqual([]);
        expect(chain.waits.join(" "), JSON.stringify(settings)).toMatch(settings.gasCeiling ? /ceiling/ : /least/);
        expect(await creditOf(creator.address)).toBe(owed);
      } finally {
        await api.stop();
      }
    }
    // The suite's own deployment pays it.
    await runKeeper();
    expect(await creditOf(creator.address)).toBe(0n);
  }, 400_000);
});

describe.skipIf(!hasEvm)("EVM chain: a Payout Call read again", () => {
  test("writes nothing new: no revenue that was never paid, and the Platform Net does not move", async () => {
    const creator = await evmWallet();
    const trader = await evmWallet();
    const l = await launchCoin(creator);
    expect((await runApiJob("evm-quotes")).status).toBe("succeeded");
    const start = await balanceOf(NATIVE, creator.address);
    await swapExactIn(trader, l, "buy", 3n * 10n ** 16n);
    await runIndexer();
    await runKeeper();
    await swapExactIn(trader, l, "buy", 10n ** 16n);
    await runIndexer();
    await runKeeper();
    const received = (await balanceOf(NATIVE, creator.address)) - start;
    // Every page: an entry a replay writes lands at its old block, far down a busy Ledger.
    const toCreator = async () => {
      const all: Awaited<ReturnType<typeof ledgerOf>> = [];
      for (let before = ""; ; ) {
        const page = (await (await fetch(`${env().apiUrl}/v1/ledger?chain=robinhood&limit=100${before ? `&before=${before}` : ""}`)).json()) as { entries: typeof all; next: string | null };
        all.push(...page.entries);
        if (!page.next) break;
        before = page.next;
      }
      return all.filter((e) => e.destination === creator.address);
    };
    const net = async () => ((await (await fetch(`${env().apiUrl}/v1/revenue`)).json()) as { platformNet: { lamports: string } }).platformNet.lamports;
    const before = await toCreator();
    const netBefore = await net();
    expect(before.map((e) => e.kind)).toEqual(["creator_credit", "creator_credit"]);
    expect(before.reduce((sum, e) => sum + BigInt(e.amount), 0n)).toBe(received);
    const first = [...before].sort((a, b) => a.slot - b.slot)[0]!;
    const replay = await fetch(`${env().apiUrl}/v1/operator/indexer/replay`, { method: "POST", headers: operator(), body: JSON.stringify({ chain: "robinhood", transaction: first.signature }) });
    expect(replay.status).toBe(200);
    expect(await toCreator()).toEqual(before);
    expect(await net()).toBe(netBefore);
  }, 400_000);
});
