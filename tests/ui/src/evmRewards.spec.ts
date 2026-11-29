// The rewards page of an EVM wallet (#255, ADR 0029), on the stack's fork of Robinhood Chain: a Reward Launch's holder
// sees the round computed from its holding, in its Round Delay with the time it opens, and the claim it can send for
// itself once it has. The fork's clock is never moved, so the round stays in its delay. Skipped on a stack without a fork.
import { createWalletClient, http, keccak256, parseAbi, toHex, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { EvmRewardClaims, PreparedEvmTrade } from "@launchpad/contract";
import { expect, expectHydrated, SCHEME_COOKIE, stackEnv, test } from "./fixtures";
import { afterOpeningFee, evmStack, fundedEvmKey, hasEvm, mineBlocks, showPreviewChains } from "./evm";

test.skip(() => !hasEvm(), "the stack has no EVM fork: ROBINHOOD_RPC_URL is not set");

const factoryAbi = parseAbi([
  "function launch((string name, string symbol, address quote, bytes32 salt, address creatorDestination, uint256 firstBuy, uint8 launchType, uint16 taxBps, uint16 burnShareBps, uint16 liquidityShareBps, uint8 payoutAsset, uint16 creatorLockBps, uint32 creatorLockCliff, uint32 creatorLockUnlock) p) payable returns (address coin, bytes32 poolId)",
]);
const NATIVE: Address = "0x0000000000000000000000000000000000000000";
/** Mines past the chain's finality depth, then runs one of the API's jobs as the operator does; it must succeed. */
async function job(name: string) {
  await mineBlocks(30);
  const { apiUrl, operatorToken } = stackEnv();
  const res = await fetch(`${apiUrl}/v1/operator/jobs/${name}`, { method: "POST", headers: { authorization: `Bearer ${operatorToken}` } });
  const run = (await res.json()) as { status: string; error: string | null };
  expect(run.status, `${name}: ${run.error}`).toBe("succeeded");
}

test("an EVM holder's rewards page shows a round in its Round Delay with the time it opens, and the holder's own claim", async ({ page, context, baseURL }) => {
  test.setTimeout(300_000);
  const e = evmStack();
  const holder = await fundedEvmKey({ eth: 5n });
  const chain = { id: e.chainId, name: "Robinhood Chain", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [e.rpcUrl] } } };
  const wallet = createWalletClient({ chain, transport: http(e.rpcUrl, { timeout: 60_000 }), account: privateKeyToAccount(holder.key) });
  const pub = (await import("viem")).createPublicClient({ chain, transport: http(e.rpcUrl, { timeout: 60_000 }) });
  // A Reward Launch with a 5% Reward Tax, all of it the holders', paid in the Quote Asset.
  // A fixed name and ticker: the coin is on the board the EVM site's shots take of the chain (`evmSite.spec.ts`), so a
  // name drawn per run made those baselines a lottery (the review of PR #307). Every UI run starts on a fresh stack.
  const tag = "HRTH";
  const launch = await pub.waitForTransactionReceipt({
    hash: await wallet.writeContract({
      address: e.factory, abi: factoryAbi, functionName: "launch", gas: 1_500_000n,
      args: [{ name: "Hearth Holders", symbol: tag, quote: NATIVE, salt: keccak256(toHex(tag)), creatorDestination: NATIVE, firstBuy: 0n, launchType: 1, taxBps: 500, burnShareBps: 0, liquidityShareBps: 0, payoutAsset: 0, creatorLockBps: 0, creatorLockCliff: 0, creatorLockUnlock: 0 }],
    }),
  });
  expect(launch.status).toBe("success");
  // The factory's `Launched` names the coin as its second indexed topic, after the pool's id.
  const launched = launch.logs.find((l) => l.address.toLowerCase() === e.factory.toLowerCase() && l.topics.length === 4)!;
  const coin = (await import("viem")).getAddress(`0x${launched.topics[2]!.slice(26)}`);
  await job("indexer");
  await afterOpeningFee((await pub.getBlock({ blockNumber: launch.blockNumber })).timestamp);
  // The holder buys as the site's trade panel would: the transaction the API prepares, sent as it is.
  const res = await fetch(`${stackEnv().apiUrl}/v1/trades/prepare`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mint: coin, trader: holder.address, side: "buy", amount: (5n * 10n ** 17n).toString() }),
  });
  const prepared = PreparedEvmTrade.parse(await res.json());
  const tx = prepared.transaction!;
  expect((await pub.waitForTransactionReceipt({ hash: await wallet.sendTransaction({ to: tx.to as Address, data: tx.data as Hex, value: BigInt(tx.value), gas: BigInt(tx.gas) }) })).status).toBe("success");
  await job("indexer");
  // The Keeper hands the holders' part to the Distributor; the Reward Engine computes the round and posts its root.
  await job("keeper");
  await job("indexer");
  await job("evm-rewards");
  await job("indexer");
  const claims = EvmRewardClaims.parse(await (await fetch(`${stackEnv().apiUrl}/v1/chains/${e.chain}/rewards/claims/${holder.address}`)).json()).claims;
  const claim = claims.find((c) => c.coin === coin)!;
  expect(claim).toMatchObject({ status: "owed", roundStatus: "delay" });

  await showPreviewChains(context, baseURL);
  await page.goto(`/rewards/${holder.address}`);
  await expectHydrated(page);
  const row = page.locator(`[data-round="${claim.round}"]`);
  await expect(row).toContainText(`${tag} · round ${claim.round} · in its Round Delay`);
  // The time it opens, as every page writes a time, and the claim itself: what the holder is owed.
  const opens = `${new Date(claim.payableAt!).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" })} UTC`;
  await expect(row.locator('[data-claim="waits"]')).toHaveText(`opens ${opens}`);
  // Four places, cut rather than rounded, as the site writes an amount.
  const raw = BigInt(claim.amount);
  const fraction = (raw % 10n ** 18n).toString().padStart(18, "0").slice(0, 4).replace(/0+$/, "");
  await expect(row).toContainText(`${(raw / 10n ** 18n).toLocaleString("en-US")}${fraction ? `.${fraction}` : ""} ETH`);

  // The page at 1440 and 390, light and dark, for a PR's review, when asked for: no baseline, since the round's figures
  // and times are the run's own.
  const shots = process.env.REVIEW_SHOTS;
  if (shots) {
    for (const [name, width, height] of [["desktop", 1440, 900], ["phone", 390, 844]] as const) {
      for (const scheme of ["light", "dark"] as const) {
        await page.setViewportSize({ width, height });
        await context.addCookies([{ name: SCHEME_COOKIE, value: scheme, url: baseURL! }]);
        await page.reload();
        await expectHydrated(page);
        await page.screenshot({ path: `${shots}/rewards-evm-${name}-${scheme}.png`, fullPage: true });
      }
    }
  }
});
