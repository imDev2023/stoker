// #257: the devnet rehearsal reads testnet 46630's deployment, named by its network (`robinhood-testnet`) and read as
// the chain `robinhood`. What a visitor's wallet is given is the testnet's (its chain id, its public RPC, its explorer),
// and an RPC that answers for another chain is refused by the Indexer instead of being read as a chain with no events.
// The suite's fork answers as Robinhood Chain (4663), so a second API given the same contracts as the testnet's is the
// wrong-RPC case by construction.
import { afterAll, beforeAll, describe, expect, inject, test } from "vitest";
import { EvmContractsList } from "@launchpad/contract";
import { ROBINHOOD_TESTNET } from "@launchpad/evm";
import { deploymentOf, freePort, startApi } from "@launchpad/stack";
import { env } from "./client";

const hasEvm = inject("harness").evm !== null;

describe.skipIf(!hasEvm)("EVM chain: a testnet's deployment", () => {
  let testnet: Awaited<ReturnType<typeof startApi>>;

  beforeAll(async () => {
    const e = inject("harness");
    const port = await freePort();
    testnet = await startApi({
      port, databaseUrl: e.databaseUrl,
      vars: { ...e.apiVars, PUBLIC_API_URL: `http://127.0.0.1:${port}`, EVM_DEPLOYMENTS: JSON.stringify([{ ...deploymentOf(e.evm!)[0], chain: "robinhood-testnet" }]) },
    });
  }, 240_000);

  afterAll(async () => {
    await testnet?.stop();
  });

  const read = async (path: string) => {
    const res = await fetch(`${testnet.url}${path}`);
    expect(res.status, `GET ${path}`).toBe(200);
    return res.json();
  };

  test("its coins are the chain's, and what a wallet and the contracts page are given is the testnet's", async () => {
    const options = (await read("/v1/chains/robinhood/launch-options")) as { chain: string; chainId: number; explorer: string; wallet: Record<string, unknown> };
    expect(options).toMatchObject({ chain: "robinhood", chainId: 46_630, explorer: "https://explorer.testnet.chain.robinhood.com" });
    expect(options.wallet).toMatchObject({
      chainId: "0xb626", chainName: "Robinhood Chain Testnet", rpcUrls: ["https://rpc.testnet.chain.robinhood.com"], blockExplorerUrls: [ROBINHOOD_TESTNET.explorer],
    });

    const contracts = EvmContractsList.parse(await read("/v1/contracts"));
    expect(contracts.chains.map((c) => [c.chain, c.chainId])).toEqual([["robinhood", 46_630]]);
    for (const c of contracts.chains[0]!.contracts) expect(c.source).toBe(`${ROBINHOOD_TESTNET.explorer}/address/${c.address}?tab=contract`);
  });

  test("an RPC that answers for another chain is refused by the Indexer, by both chain ids", async () => {
    const res = await fetch(`${testnet.url}/v1/operator/jobs/indexer`, { method: "POST", headers: { authorization: `Bearer ${env().operatorToken}` } });
    expect(res.status).toBe(500);
    const body = JSON.stringify(await res.json());
    expect(body).toContain("ROBINHOOD_RPC_URL answers for chain 4663, but the deployment is on Robinhood Chain Testnet (46630)");
  });
});
