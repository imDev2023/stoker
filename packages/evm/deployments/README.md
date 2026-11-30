# Where Stoker's EVM contracts are deployed

The one place the API and integrators read a deployment's addresses (#251, user story 44 of #231).
One file per chain, named by its chain id: `<chain id>.json`.
The ABIs are beside it, in `../src/generated/abis.ts`, written from the contracts' own build.

A file here is never written by hand.
`contracts/script/deploy.sh <chain> live` writes it, and only after `contracts/script/CheckDeployment.s.sol` has found every contract on the chain and passed every check there: a script that only simulated a deployment once left a record of contracts that were never sent, elsewhere, and this folder is kept out of that.
A fork's record stays under `contracts/cache/` and is never published.
When the API's shape grows, `contracts/script/deploy.sh <chain> record` writes a record's `evmDeployment` block again from the record's own addresses, and changes nothing else.
`../src/deployments.ts` holds every record's block to `EvmDeployment` at typecheck, and the lint (`scripts/evm-deployments.mjs`) fails when a record is not whole, when its block does not repeat its own addresses or lacks one of them, or when it is not named there: a new record is added to that file in the commit that publishes it.

## The shape

| Field | What it is |
| --- | --- |
| `chain`, `chainId`, `name`, `explorer` | The chain, as its settings file `contracts/script/config/<chain>.json` names it. |
| `deployedAt`, `commit` | When the record was written, and the commit of this repository the contracts were built from. |
| `poolManager` | Uniswap v4's PoolManager on the chain, which every pool of ours lives in. |
| `admin` | The Admin: it writes the Quote Registry, holds the Guard, replaces a server key and receives the platform's share (ADR 0030). |
| `deployer` | The throwaway address that sent the deployment. It holds no power: no contract has an owner. |
| `fromBlock` | The block of the first contract, as the chain's RPC numbers it: an Indexer starts there. |
| `contracts` | The nine addresses: `keys`, `registry`, `distributor`, `taxVault`, `factory`, `hook`, `burnDestination`, `liquidityDestination`, `holdersDestination`. |
| `transactions` | For each of the nine, the transaction that created it and its block. The hook is created by the factory's. |
| `hookSalt` | The CREATE2 salt the factory deployed the hook at; with it, anyone can recompute the hook's address from its creation code. |
| `settings` | Every figure the set was deployed with, the Distributor's Round Delay among them from the second testnet set on (`roundDelay`, in seconds; the first set had 24 hours in its source). A Launch's opening figures are not here: they are each Listing's, read from the registry. |
| `evmDeployment` | The same addresses in the shape the API takes in `EVM_DEPLOYMENTS` (`EvmDeployment` in `../src/chains.ts`): the chain, `factory`, `hook`, `registry`, `keys`, `taxVault`, `distributor`, `fromBlock`, and `destinations` with the `holders`, `burn` and `liquidity` Destinations' addresses, which the API requires since #254. |

The launch form offers a Creator Earnings Destination of the burn, the liquidity or the holders only by the three addresses in `contracts` of the chain's own file.
A Destination serves one hook, so earnings sent to another deployment's, and a Referrer Fee a trade names to one, are stranded for good.

## Checking a file against its chain

```sh
cd contracts
script/deploy.sh <chain> check        # every check of the deployment, against the chain as it is now
script/deploy.sh <chain> check keys   # and the three server keys held, apart from the Admin and each other
script/deploy.sh <chain> record       # the API block written again from the record's own addresses, then the checks
```

None of them sends anything.

## The chains

- `46630.json`, Robinhood Chain's testnet: the rehearsal of #251, with a test Admin whose key is a throwaway.
  It is a rehearsal and no coin on it is a Launch of Stoker's; the API reads it as `robinhood` through the profile `ROBINHOOD_TESTNET` (`../src/chains.ts`, #257), and the devnet rehearsal's `EVM_DEPLOYMENTS` (`apps/api/wrangler.jsonc`) carries its block, which the lint holds to this file.
  It is the second set, deployed on 2026-11-28 from commit `67a97384` with a Round Delay of 300 seconds: 76 checks passed on the chain, 79 once the three server keys were held, all nine sources are verified on its explorer, and the whole rehearsal ran on it.
  The first set, deployed that morning from `8e80f16c` with 24 hours in its source, is this file as it was at commit `3e93e1df`: its block was first published without the Distributor and written again by `record`, and once more with the three Destinations, which `EvmDeployment` came to require when #254 landed.
- `4663.json`, Robinhood Chain: not deployed.
  The owner deploys it, with the hardware wallet's address as the Admin (`docs/runbooks/evm-mainnet.md`).
