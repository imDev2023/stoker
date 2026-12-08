// #320: an EVM chain's logs read through an endpoint of their own. A public RPC takes wide `eth_getLogs` but throttles
// the API's point reads, and a keyed provider's free tier takes the point reads but refuses a log read past 10 blocks,
// so `<CHAIN>_LOGS_RPC_URL`, when set, carries every `eth_getLogs` the API makes and `<CHAIN>_RPC_URL` everything else.
// Two stand-ins in front of the stack's fork (`startRpcStandIn`) count what each endpoint is asked. Every test needs the
// fork and skips by name without it.
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from "vitest";
import { ChainList, TradeList } from "@launchpad/contract";
import { ROBINHOOD_CHAIN } from "@launchpad/evm";
import { freePort, startApi, startRpcStandIn, type RpcStandIn } from "@launchpad/stack";
import { env } from "./client";
import { clients, evmWallet, launchCoin, operatorAlerts, swapExactIn } from "./evm";

const hasEvm = inject("harness").evm !== null;
const operator = () => ({ authorization: `Bearer ${env().operatorToken}` });

type Run = { logBlockRange: number; leftForLater: boolean; head: number; secondsBehind: number | null; logsBehind?: number };

/** One run of the Indexer through `base`: the job's status, its error and the chain's run. */
async function indexerRun(base: string, mine = ROBINHOOD_CHAIN.finalityDepth) {
  await clients().test.mine({ blocks: mine });
  const res = await fetch(`${base}/v1/operator/jobs/indexer`, { method: "POST", headers: operator() });
  const text = await res.text();
  const job = JSON.parse(text) as { status: string; error: string | null; summary: { chains: Run[] } | null };
  return { http: res.status, status: job.status, error: job.error, run: job.summary?.chains[0] ?? null, text };
}

/** Runs the Indexer through `base` until nothing is left for later. */
async function caughtUp(base: string, most = 40) {
  for (let runs = 1; runs <= most; runs++) {
    const { status, run, error } = await indexerRun(base);
    if (status !== "succeeded") throw new Error(`the Indexer failed while catching up: ${error}`);
    if (!run!.leftForLater) return runs;
  }
  throw new Error(`the Indexer was still behind after ${most} runs`);
}

async function get(base: string, path: string) {
  const res = await fetch(`${base}${path}`);
  expect(res.status, `GET ${path}`).toBe(200);
  return res.json();
}

describe.skipIf(!hasEvm)("EVM chain: logs through an endpoint of their own", () => {
  /** What `<CHAIN>_RPC_URL` names. */
  let main: RpcStandIn;
  /** What `<CHAIN>_LOGS_RPC_URL` names. */
  let logs: RpcStandIn;
  /** Both endpoints set, the deployment as the suite's. */
  let split: Awaited<ReturnType<typeof startApi>>;
  /** `<CHAIN>_RPC_URL` alone. */
  let single: Awaited<ReturnType<typeof startApi>>;
  /** Both endpoints set, with a range of its own, so the range it learns is not the suite's (docs/agents/traps/backend-tests.md). */
  let narrow: Awaited<ReturnType<typeof startApi>>;
  /** Both endpoints set, alerted two seconds behind the chain's head. */
  let alerted: Awaited<ReturnType<typeof startApi>>;

  beforeAll(async () => {
    const e = inject("harness");
    [main, logs] = await Promise.all([startRpcStandIn(e.evm!.rpcUrl, await freePort()), startRpcStandIn(e.evm!.rpcUrl, await freePort())]);
    const [deployment] = JSON.parse(e.apiVars.EVM_DEPLOYMENTS!) as Record<string, unknown>[];
    const start = async (vars: Record<string, string>, settings: Record<string, number> = {}) => {
      const port = await freePort();
      return startApi({
        port, databaseUrl: e.databaseUrl,
        vars: { ...e.apiVars, PUBLIC_API_URL: `http://127.0.0.1:${port}`, EVM_DEPLOYMENTS: JSON.stringify([{ ...deployment, ...settings }]), ...vars },
      });
    };
    [split, single, narrow, alerted] = await Promise.all([
      start({ ROBINHOOD_RPC_URL: main.url, ROBINHOOD_LOGS_RPC_URL: logs.url }),
      start({ ROBINHOOD_RPC_URL: main.url }),
      start({ ROBINHOOD_RPC_URL: main.url, ROBINHOOD_LOGS_RPC_URL: logs.url }, { logBlockRange: 48 }),
      start({ ROBINHOOD_RPC_URL: main.url, ROBINHOOD_LOGS_RPC_URL: logs.url }, { behindAlertSeconds: 2 }),
    ]);
  }, 300_000);

  afterAll(async () => {
    await Promise.all([split?.stop(), single?.stop(), narrow?.stop(), alerted?.stop(), main?.stop(), logs?.stop()]);
  });

  beforeEach(() => {
    main.reset();
    logs.reset();
  });

  test("with a logs endpoint set, every eth_getLogs goes to it, and nothing else does but its chain id and head checks", async () => {
    await caughtUp(split.url);
    const l = await launchCoin(await evmWallet(), { firstBuy: 10n ** 15n });
    await swapExactIn(await evmWallet(), l, "buy", 10n ** 15n);
    main.reset();
    logs.reset();

    await caughtUp(split.url);
    // The site's reads: the chain's head, the coin the run wrote, what a launch is offered.
    const chains = ChainList.parse(await get(split.url, "/v1/chains"));
    expect(chains.chains.find((c) => c.chain === "robinhood")?.indexer.head).not.toBeNull();
    await get(split.url, `/v1/launches/${l.coin}`);
    await get(split.url, "/v1/chains/robinhood/launch-options");

    expect(logs.calls.eth_getLogs).toBeGreaterThan(0);
    // Besides the logs, only what each run asks to check it: its chain id and its head.
    expect(Object.keys(logs.calls).sort()).toEqual(["eth_blockNumber", "eth_chainId", "eth_getLogs"]);
    expect(main.calls.eth_getLogs).toBeUndefined();
    // The launch's receipt, its coin's name and ticker, the heads: all through the main endpoint.
    expect(main.calls.eth_getBlockByNumber).toBeGreaterThan(0);
    expect(main.calls.eth_getTransactionReceipt).toBeGreaterThan(0);
    expect(main.calls.eth_call).toBeGreaterThan(0);
  });

  test("unset, every call goes to <CHAIN>_RPC_URL, eth_getLogs included", async () => {
    await caughtUp(single.url);
    const l = await launchCoin(await evmWallet());
    main.reset();
    await caughtUp(single.url);
    await get(single.url, `/v1/launches/${l.coin}`);

    expect(main.calls.eth_getLogs).toBeGreaterThan(0);
    expect(main.calls.eth_getTransactionReceipt).toBeGreaterThan(0);
    expect(logs.calls).toEqual({});
  });

  test("a range the logs endpoint refuses is halved there, and the main endpoint is never asked for logs", async () => {
    logs.behaviour.maxLogRange = 24;
    const { status, run, error } = await indexerRun(narrow.url, 120);
    expect(status, error ?? "").toBe("succeeded");
    expect(run!.logBlockRange).toBeLessThanOrEqual(24);
    expect(logs.logRanges).toContain(48);
    expect(logs.logRanges.some((w) => w <= 24)).toBe(true);
    expect(main.logRanges).toEqual([]);
    logs.behaviour.maxLogRange = null;
    await caughtUp(narrow.url);
  });

  test("a logs endpoint behind the main one never lets the Indexer pass a block whose logs it did not see", async () => {
    await caughtUp(split.url);
    const l = await launchCoin(await evmWallet());
    await caughtUp(split.url);
    // A trade at block B; the logs provider is 80 blocks behind when the next run sees the head at B + 60.
    const { receipt } = await swapExactIn(await evmWallet(), l, "buy", 10n ** 15n);
    logs.behaviour.lagBlocks = 80;
    logs.behaviour.headLagBlocks = 80;
    try {
      const { status, error } = await indexerRun(split.url, 60);
      expect(status, error ?? "").toBe("succeeded");
    } finally {
      logs.behaviour.lagBlocks = 0;
      logs.behaviour.headLagBlocks = 0;
    }
    await caughtUp(split.url);
    const trades = TradeList.parse(await get(split.url, `/v1/launches/${l.coin}/trades`)).trades;
    expect(trades.map((t) => t.signature)).toContain(receipt.transactionHash);
  });

  test("a logs endpoint that stalls holds the Indexer back and raises the chain's alert, measured from the chain's own head", async () => {
    const open = async () => (await operatorAlerts()).find((a) => a.kind === "indexer_behind" && a.subject === "robinhood" && a.resolvedAt === null);
    await caughtUp(alerted.url);
    expect(await open()).toBeUndefined();
    // Seconds pass on the chain while the logs provider stays where it was.
    logs.behaviour.lagBlocks = 30;
    logs.behaviour.headLagBlocks = 30;
    try {
      await new Promise((r) => setTimeout(r, 3_500));
      const before = Number(await clients().public.getBlockNumber());
      const { status, error, run } = await indexerRun(alerted.url, 30);
      expect(status, error ?? "").toBe("succeeded");
      // The run's head is the chain's; it read nothing past the logs endpoint's, and says how far behind that is.
      expect(run!.head).toBe(before + 30);
      expect(run!.logsBehind).toBe(30);
      expect(run!.secondsBehind).toBeGreaterThan(2);
      // It read all the logs endpoint had, so that endpoint is named as the cause.
      expect((await open())?.message).toMatch(/past the \d+ it may be: its logs endpoint \(ROBINHOOD_LOGS_RPC_URL\) is 30 blocks behind/);
    } finally {
      logs.behaviour.lagBlocks = 0;
      logs.behaviour.headLagBlocks = 0;
    }
    const { status, run } = await indexerRun(alerted.url);
    expect(status).toBe("succeeded");
    expect(run!.secondsBehind).toBeLessThanOrEqual(2);
    expect(run!.logsBehind).toBeUndefined();
    expect(await open()).toBeUndefined();
  });

  test("a logs endpoint a block or two behind is not named as the cause when a rate limit is what holds the run back", async () => {
    const open = async () => (await operatorAlerts()).find((a) => a.kind === "indexer_behind" && a.subject === "robinhood" && a.resolvedAt === null);
    await caughtUp(alerted.url);
    expect(await open()).toBeUndefined();
    // The ordinary state between two providers: the logs one a couple of blocks behind; and it refuses every log.
    logs.behaviour.lagBlocks = 2;
    logs.behaviour.headLagBlocks = 2;
    const limit = logs.fail({ method: "eth_getLogs", fault: { http: 429 } });
    try {
      await new Promise((r) => setTimeout(r, 3_500));
      const { status, run, text } = await indexerRun(alerted.url, 30);
      expect(status).toBe("succeeded");
      expect(text).toContain('"rateLimited":true');
      expect(run!.logsBehind).toBe(2);
      expect(run!.secondsBehind).toBeGreaterThan(2);
      const message = (await open())?.message ?? "";
      expect(message).toMatch(/a rate limit that lasts/);
      expect(message).not.toMatch(/past the \d+ it may be: its logs endpoint/);
    } finally {
      limit.stop();
      logs.behaviour.lagBlocks = 0;
      logs.behaviour.headLagBlocks = 0;
    }
    await caughtUp(alerted.url);
    expect(await open()).toBeUndefined();
  });

  test("a logs endpoint that answers for another chain is refused by name", async () => {
    const wrong = logs.fail({ method: "eth_chainId", fault: { result: "0xb626" } });
    try {
      const { http, status, text } = await indexerRun(split.url);
      expect([http, status]).toEqual([500, "failed"]);
      expect(text).toContain("ROBINHOOD_LOGS_RPC_URL answers for chain 46630, but the deployment is on Robinhood Chain (4663)");
    } finally {
      wrong.stop();
    }
    await caughtUp(split.url);
  });

  test("the logs endpoint's URL never reaches a job's record: an error from it names the variable instead", async () => {
    const down = logs.fail({ method: "eth_getLogs", fault: { http: 503 } });
    try {
      const { http, status, text } = await indexerRun(split.url);
      expect([http, status]).toEqual([500, "failed"]);
      expect(down.answered()).toBeGreaterThan(0);
      expect(text).not.toContain(logs.url);
      expect(text).not.toContain(logs.url.replace("http://", ""));
      expect(text).toContain("<ROBINHOOD_LOGS_RPC_URL>");
    } finally {
      down.stop();
    }
    await caughtUp(split.url);
  });
});
