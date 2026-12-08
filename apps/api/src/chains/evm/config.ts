import type { Hex } from "viem";
import { checksum, EVM_NETWORKS, isEvmNetwork, type EvmChainProfile, type EvmDeployment } from "@launchpad/evm";
import type { Bindings, Config } from "../../env";

/**
 * One EVM chain this API reads: its profile, the deployment of our contracts on it, the RPC the Worker reads it
 * through, and the server keys this API holds on it (ADR 0030, #254): the Keeper, which pays the gas of every call
 * anyone may make and the chain's Volume Rebates, and the ladder key, which raises a coin's Creator Tier. Each is the
 * Worker secret `<CHAIN>_KEEPER_KEY` or `<CHAIN>_LADDER_KEY`, a 32-byte hex private key, and either may be absent: the
 * jobs that need it then do nothing on that chain and say so. The round key, `<CHAIN>_ROUND_KEY`, posts each Reward
 * Round's Round Root to the Distributor (#255, ADR 0029); without it rounds are computed and wait. `logsRpcUrl` is the
 * chain's endpoint for logs alone (#320), or null when its logs are read through `rpcUrl` too. Its Indexer is also given the
 * platform's own settings a launch's record is written with (#253): where coins' permanent metadata is read, and how
 * long Copy Protection lasts.
 */
export type EvmChainConfig = EvmDeployment & {
  profile: EvmChainProfile; rpcUrl: string; logsRpcUrl: string | null; keeperKey: Hex | null; ladderKey: Hex | null; roundKey: Hex | null; platform?: Pick<Config, "arweave" | "copyProtectionSeconds" | "holdingDaySeconds">;
};

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

function deployment(raw: unknown, i: number): EvmDeployment {
  const d = raw as Record<string, unknown>;
  const fail = (what: string) => new Error(`EVM_DEPLOYMENTS[${i}]: ${what}`);
  // A testnet is named by its network (`robinhood-testnet`), and its coins are the chain's (#257).
  if (typeof d?.chain !== "string" || !isEvmNetwork(d.chain)) throw fail(`chain must be one of ${Object.keys(EVM_NETWORKS).join(", ")}`);
  const network = d.chain;
  const chain = EVM_NETWORKS[network].chain;
  const addr = (key: string) => {
    const v = d[key];
    if (typeof v !== "string" || !ADDRESS.test(v)) throw fail(`${key} must be an address`);
    return checksum(v);
  };
  if (!Number.isSafeInteger(d.fromBlock) || (d.fromBlock as number) < 0) throw fail("fromBlock must be a block number");
  const positive = (key: string) => {
    const v = d[key];
    if (v === undefined) return undefined;
    if (!Number.isSafeInteger(v) || (v as number) < 1) throw fail(`${key} must be a whole number above zero`);
    return v as number;
  };
  // Required (the review of PR #293): without them a coin whose earnings go to a Destination would be read as a wallet's.
  const destinations = (() => {
    const o = d.destinations as Record<string, unknown> | null;
    if (typeof o !== "object" || o === null) throw fail("destinations must name the holders, burn and liquidity Destinations");
    const one = (key: string) => {
      const v = o?.[key];
      if (typeof v !== "string" || !ADDRESS.test(v)) throw fail(`destinations.${key} must be an address`);
      return checksum(v);
    };
    return { holders: one("holders"), burn: one("burn"), liquidity: one("liquidity") };
  })();
  const whole = (key: string) => {
    const v = d[key];
    if (v === undefined) return undefined;
    if (typeof v !== "string" || !/^\d+$/.test(v)) throw fail(`${key} must be a whole number, as a string`);
    return BigInt(v);
  };
  const [keeperMinBalance, gasCeiling, keeperMinLamports] = [whole("keeperMinBalance"), whole("gasCeiling"), whole("keeperMinLamports")];
  const quotes = d.quotes;
  if (quotes !== undefined && !(Array.isArray(quotes) && quotes.every((q) => typeof q === "string" && ADDRESS.test(q)))) throw fail("quotes must be a list of addresses");
  return {
    quotes: (quotes as string[] | undefined)?.map(checksum),
    destinations, behindAlertSeconds: positive("behindAlertSeconds"),
    ...(keeperMinBalance !== undefined ? { keeperMinBalance } : {}), ...(gasCeiling !== undefined ? { gasCeiling } : {}),
    ...(keeperMinLamports !== undefined ? { keeperMinLamports } : {}),
    chain, ...(network !== chain ? { network } : {}), factory: addr("factory"), hook: addr("hook"), registry: addr("registry"), keys: addr("keys"), taxVault: addr("taxVault"), distributor: addr("distributor"),
    fromBlock: d.fromBlock as number, logBlockRange: positive("logBlockRange"), maxRangesPerRun: positive("maxRangesPerRun"), maxRunSeconds: positive("maxRunSeconds"),
    maxRequestsPerRun: positive("maxRequestsPerRun"), maxVaultCoins: positive("maxVaultCoins"), retryRuns: positive("retryRuns"), retryRunsUnclear: positive("retryRunsUnclear"),
  };
}

/**
 * The EVM chains this deployment of the API reads (#252), from `EVM_DEPLOYMENTS`: none unless it is set, so the mainnet
 * API reads Solana alone until a deployment of the contracts exists there (#251); the devnet rehearsal reads testnet
 * 46630's (#257), named `robinhood-testnet` and read as `robinhood`, with its secrets under that name (`ROBINHOOD_RPC_URL`). Each chain's RPC is
 * the secret `<CHAIN>_RPC_URL` (`ROBINHOOD_RPC_URL`), whose key is never logged; a deployment without one is refused.
 * `<CHAIN>_LOGS_RPC_URL`, when set, carries every `eth_getLogs` and `<CHAIN>_RPC_URL` everything else (#320): a public
 * endpoint takes wide log reads but throttles point reads, and a keyed provider's free tier the other way round.
 */
export function evmChains(env: Bindings): EvmChainConfig[] {
  if (!env.EVM_DEPLOYMENTS) return [];
  const list: unknown = JSON.parse(env.EVM_DEPLOYMENTS);
  if (!Array.isArray(list)) throw new Error("EVM_DEPLOYMENTS must be a JSON list of deployments");
  const deployments = list.map(deployment);
  // One deployment a chain: two would share the chain's coins and its Indexer's work (the review of #252, item 14).
  const twice = deployments.find((d, i) => deployments.findIndex((o) => o.chain === d.chain) !== i);
  if (twice) throw new Error(`EVM_DEPLOYMENTS names ${twice.chain} twice`);
  return deployments.map((d) => {
    const rpcUrl = (env as unknown as Record<string, string | undefined>)[`${d.chain.toUpperCase()}_RPC_URL`];
    if (!rpcUrl) throw new Error(`EVM_DEPLOYMENTS names ${d.chain}, but ${d.chain.toUpperCase()}_RPC_URL is not set`);
    const logsRpcUrl = (env as unknown as Record<string, string | undefined>)[`${d.chain.toUpperCase()}_LOGS_RPC_URL`] || null;
    return { ...d, profile: EVM_NETWORKS[d.network ?? d.chain], rpcUrl, logsRpcUrl, keeperKey: serverKey(env, `${d.chain.toUpperCase()}_KEEPER_KEY`), ladderKey: serverKey(env, `${d.chain.toUpperCase()}_LADDER_KEY`),
      roundKey: serverKey(env, `${d.chain.toUpperCase()}_ROUND_KEY`),
    };
  });
}

/**
 * An error from a chain's RPC with its URLs taken out, the logs endpoint's too (#320): viem names the URL it called in
 * every request error, and an RPC URL carries the provider's key, which must never reach a log, a job's record or the
 * operator's alert. The longer URL goes first, so one that begins with the other is never left half named.
 */
export function withoutRpcUrl(e: unknown, c: Pick<EvmChainConfig, "chain" | "rpcUrl" | "logsRpcUrl">): Error {
  const name = c.chain.toUpperCase();
  const urls: [string, string][] = [[c.rpcUrl, `<${name}_RPC_URL>`], ...(c.logsRpcUrl ? [[c.logsRpcUrl, `<${name}_LOGS_RPC_URL>`] as [string, string]] : [])];
  let message = String((e as Error)?.message ?? e);
  for (const [url, label] of urls.sort((a, b) => b[0].length - a[0].length)) message = message.replaceAll(url, label);
  return new Error(message);
}

/** The platform's own contracts on the EVM chains that buy coins (the Tax Vaults), which are never holders; none when unreadable. */
export function evmBuyers(env: Bindings): string[] {
  try {
    return evmChains(env).map((c) => c.taxVault);
  } catch {
    return [];
  }
}

/** A server key from its Worker secret, or null when it is not set; a malformed one is refused without being repeated. */
function serverKey(env: Bindings, name: string): Hex | null {
  const v = (env as unknown as Record<string, string | undefined>)[name]?.trim();
  if (!v) return null;
  const key = v.startsWith("0x") ? v : `0x${v}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error(`${name} must be a 32-byte private key in hex`);
  return key as Hex;
}

/** Every address of a deployment that is ours (#254): never a trader earning a rebate, never a Creator or a referrer. */
export const ourAddresses = (c: EvmChainConfig) =>
  [c.factory, c.hook, c.registry, c.keys, c.taxVault, c.distributor, ...Object.values(c.destinations)].map((a) => a.toLowerCase());
