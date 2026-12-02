/**
 * The published deployments of Stoker's contracts (`../deployments/<chain id>.json`, #251), each written by
 * `contracts/script/deploy.sh` alone and never by hand.
 *
 * A record's `evmDeployment` block is what an API is given in `EVM_DEPLOYMENTS`. Testnet 46630's was first published
 * without the Distributor, which `EvmDeployment` had required since #279, and nothing said so (the review of #285).
 * This file holds every record's block to the type: a field the type comes to require fails the typecheck here until
 * `contracts/script/deploy.sh` writes it (its `api_block`) and `deploy.sh <chain> record` has put it into each record.
 * The lint (`scripts/evm-deployments.mjs`) fails when a record in the folder is not named here.
 *
 * Nothing imports this: an API is given a record's block in `EVM_DEPLOYMENTS` (the devnet rehearsal's is in
 * `apps/api/wrangler.jsonc`, held to testnet 46630's record by the lint, #257), and the index does not export it.
 */
import type { EvmDeployment } from "./chains";
import robinhoodTestnet from "../deployments/46630.json";

type RequiredKey<T> = { [K in keyof T]-?: undefined extends T[K] ? never : K }[keyof T];

/** A field as a JSON file holds it: an address is a plain string, and a block of addresses a block of strings. */
type Published<T> = T extends number ? number : T extends string ? string : { [K in keyof T]: Published<T[K]> };

/**
 * What a published block must carry: every field `EvmDeployment` requires, the Creator Earnings Destinations' block
 * with its three addresses among them (#254). A JSON file's addresses are plain strings, and its chain may be one the
 * API reads as another (the testnet's, `robinhood-testnet`, is read as `robinhood`, #257).
 */
type PublishedBlock = { [K in RequiredKey<EvmDeployment>]: Published<EvmDeployment[K]> };

export const PUBLISHED_DEPLOYMENTS = {
  46630: robinhoodTestnet,
} as const satisfies Record<number, { chainId: number; evmDeployment: PublishedBlock }>;
