// Every published deployment of the EVM contracts is whole and is held to the API's type (#251).
//
// `packages/evm/deployments/<chain id>.json` is the one place the API and integrators read a deployment's addresses,
// and `contracts/script/deploy.sh` alone writes it. Testnet 46630's record was first published with an API block that
// lacked the Distributor, which the API's parser had required since #279, and nothing failed (the review of #285).
// This check fails the lint when a record's name is not its chain id, when one of its nine addresses is missing, when
// its API block does not repeat the record's own addresses and first block, when the block lacks one of them (the
// chain, the first block, the six contracts the API reads, the three Creator Earnings Destinations), or when
// `packages/evm/src/deployments.ts` does not name it: that file holds each block to `EvmDeployment`, so a field the
// type comes to require fails the typecheck. The typecheck is the guard on the type; this one says by name what a
// block is missing, which a block published before #254 was (its `destinations`), and the first version of this check
// read only the keys a block had. `contracts/script/deploy.sh <chain> record` writes a record's API block again;
// nothing here writes.
/* global console, process */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const folder = resolve(root, "packages/evm/deployments");
const typed = readFileSync(resolve(root, "packages/evm/src/deployments.ts"), "utf8");

const CONTRACTS = [
  "keys", "registry", "distributor", "taxVault", "factory", "hook",
  "burnDestination", "liquidityDestination", "holdersDestination",
];
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
// The block's `destinations` (#254) names the three Creator Earnings Destinations by what they pay; each is one of
// the record's own nine.
const DESTINATIONS = { holders: "holdersDestination", burn: "burnDestination", liquidity: "liquidityDestination" };
// What a block must repeat of its record: everything the record can give it. The six contracts are named in the
// block as in the record; the other three are its `destinations`.
const BLOCK_KEYS = [
  "chain", "fromBlock",
  ...CONTRACTS.filter((name) => !Object.values(DESTINATIONS).includes(name)),
  "destinations",
];

const problems = [];
const files = readdirSync(folder).filter((f) => f.endsWith(".json")).sort();
for (const file of files) {
  const say = (what) => problems.push(`${file}: ${what}`);
  let record;
  try {
    record = JSON.parse(readFileSync(resolve(folder, file), "utf8"));
  } catch (e) {
    say(`not JSON (${e.message})`);
    continue;
  }
  if (file !== `${record.chainId}.json`) say(`its chainId is ${record.chainId}: a record is named by its chain id`);
  for (const name of CONTRACTS) {
    if (!ADDRESS.test(record.contracts?.[name] ?? "")) say(`contracts.${name} is not an address`);
  }
  if (!Number.isSafeInteger(record.fromBlock) || record.fromBlock < 0) say("fromBlock is not a block number");
  const block = record.evmDeployment;
  if (typeof block !== "object" || block === null) {
    say("it has no evmDeployment block");
  } else {
    for (const key of BLOCK_KEYS) {
      if (!Object.hasOwn(block, key)) say(`evmDeployment has no ${key}, which the record holds`);
    }
    for (const [key, value] of Object.entries(block)) {
      if (key === "destinations") {
        if (typeof value !== "object" || value === null) {
          say("evmDeployment.destinations is not a block of addresses");
          continue;
        }
        for (const [kind, address] of Object.entries(value)) {
          const name = Object.hasOwn(DESTINATIONS, kind) ? DESTINATIONS[kind] : undefined;
          if (name === undefined) say(`evmDeployment.destinations.${kind} is nothing the record holds`);
          else if (address !== record.contracts?.[name]) say(`evmDeployment.destinations.${kind} is not the record's own ${name}`);
        }
        for (const kind of Object.keys(DESTINATIONS)) {
          if (!Object.hasOwn(value, kind)) say(`evmDeployment.destinations has no ${kind}`);
        }
        continue;
      }
      const own = key === "chain" ? record.chain : key === "fromBlock" ? record.fromBlock : record.contracts?.[key];
      if (own === undefined) say(`evmDeployment.${key} is nothing the record holds`);
      else if (value !== own) say(`evmDeployment.${key} is not the record's own ${key}`);
    }
  }
  if (!typed.includes(`"../deployments/${file}"`)) {
    say("packages/evm/src/deployments.ts does not name it, so nothing holds its API block to EvmDeployment");
  }
}

// An API's `EVM_DEPLOYMENTS` in a Worker's settings (#257): each deployment that names a chain with a published record
// carries that record's own addresses and first block, so the devnet rehearsal never reads a set that was replaced.
// wrangler.jsonc holds whole-line comments only, so those lines are dropped before it is read as JSON.
const records = files.map((file) => JSON.parse(readFileSync(resolve(folder, file), "utf8"))).filter((r) => r.evmDeployment);
const wranglerPath = resolve(root, "apps/api/wrangler.jsonc");
const wrangler = JSON.parse(readFileSync(wranglerPath, "utf8").split("\n").filter((line) => !line.trim().startsWith("//")).join("\n"));
const environments = [["(top level)", wrangler.vars ?? {}], ...Object.entries(wrangler.env ?? {}).map(([name, e]) => [name, e.vars ?? {}])];
for (const [name, vars] of environments) {
  if (!vars.EVM_DEPLOYMENTS) continue;
  const say = (what) => problems.push(`apps/api/wrangler.jsonc, ${name}: ${what}`);
  let list;
  try {
    list = JSON.parse(vars.EVM_DEPLOYMENTS);
  } catch (e) {
    say(`EVM_DEPLOYMENTS is not JSON (${e.message})`);
    continue;
  }
  for (const d of Array.isArray(list) ? list : []) {
    const record = records.find((r) => r.evmDeployment.chain === d.chain);
    if (!record) {
      say(`EVM_DEPLOYMENTS names ${d.chain}, which has no published record`);
      continue;
    }
    for (const [key, value] of Object.entries(record.evmDeployment)) {
      if (JSON.stringify(d[key]) !== JSON.stringify(value)) say(`EVM_DEPLOYMENTS' ${d.chain} has another ${key} than ${record.chainId}.json's`);
    }
  }
}

if (problems.length > 0) {
  for (const p of problems) console.error(`EVM deployments: ${p}`);
  console.error("EVM deployments: a record is never written by hand; `contracts/script/deploy.sh <chain> record` writes its API block again.");
  process.exit(1);
}
console.log(`EVM deployments: ${files.length} published record${files.length === 1 ? "" : "s"}, each whole and held to EvmDeployment.`);
