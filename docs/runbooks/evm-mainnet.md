# Robinhood Chain mainnet: deploying Stoker's contracts (#251, for #257)

What the owner does to put Stoker's EVM contracts on Robinhood Chain (4663), in order, and how each step is checked.
No agent deploys to a mainnet: every step here that sends a transaction is the owner's.
The contracts have not been audited by an independent firm (ADR 0030); `contracts/GATE.md` is what stands in an audit's place and what it does not cover.

## 0. Before anything is sent

Each of these is a condition, not advice.

- The rehearsal on testnet 46630 has run whole: the contracts' on #251, and through the site on #257.
- #250 is answered: Robinhood has said what the site may show.
- The API's two alarms exist (#254, #255) and the EVM Indexer is on (#279 closed): the API recomputes every posted Round Root and wakes the owner on a mismatch, and it alarms on a `CreatorTierRaised` its own job did not send.
  Without the first, the Guard's 24 hours protect nothing.
- A security contact is named for the contracts page (#256).
- The owner has decided two things the gate leaves open: whether to start with few Listings, and whether to offer a bug bounty.
- CI is green on the commit being deployed, the gate included, and `contracts/GATE.md` has been read by the owner.

## 1. The keys

| Key | Where it is kept | What it can do |
| --- | --- | --- |
| The Admin | The owner's hardware wallet, its seed phrase on paper. One address per chain. | Writes the Quote Registry, holds the Guard (cancels a Round Root inside its 24 hours), replaces a server key in two steps, receives the platform's share. |
| The round key | The Worker secret `ROBINHOOD_ROUND_KEY` on `stoker-api`. | Posts a Round Root, bounded by each coin's own pot, the Round Delay and the Guard. |
| The ladder key | The Worker secret `ROBINHOOD_LADDER_KEY`. | Raises one graduated coin's Creator Tier, never lowers one. |
| The Keeper | The Worker secret `ROBINHOOD_KEEPER_KEY`. | Nothing: it pays gas for calls anyone can make. |
| The deployer | A throwaway key in a file, funded with a little ETH. | Nothing once the set is deployed: no contract has an owner. |

Only the owner writes a Worker secret, and the three secrets' names are #254's and #255's to fix; these are the names proposed.
Each of the five is a different address: the deployment's check refuses the Admin as a server key or as the deployer, and one address in two roles.
If the device and the paper are both lost, Listings, price writes, the Guard and key replacement stop for good and the platform's unpaid share is lost; coins keep trading and every other Credit is still paid.

## 2. The settings

Every figure of the deployment is in `contracts/script/config/robinhood.json`, and none is a constant of a script.
The owner writes one value there: `admin`, the hardware wallet's address, read off the device's own screen and compared character by character.
While it is the zero address the deployment refuses to run.
The figures the ADRs fix (the Platform Fee of 100 basis points, the Creator Ladder's 5000, 6000 and 7000, a piece of 50) are also in `contracts/script/config/decided.json`, and the check refuses a deployment that carries another, whatever the chain's file says.
The Round Delay is a setting of the file too (`roundDelay`, in seconds): mainnet's is 24 hours, 86400, as every live chain's is, and the gate refuses a live chain's deployment with any other before anything is sent, whatever the file says; only a testnet's file, which does not say `"live": true`, may carry a shorter one, so a rehearsal does not wait a day (owner, 2026-11-28; ADR 0029).
The Opening Value and the Graduation multiple are not here: they are each Listing's, written by the Admin in step 6.

## 3. The command

```sh
cd contracts
./script/deps.sh && forge build
script/deploy.sh robinhood fork
DEPLOYER_KEY_FILE=~/.config/stoker/robinhood/deployer.key script/deploy.sh robinhood live
```

The first `deploy.sh` deploys the whole set to a fresh fork of the chain and runs every check there; run it on the day.
The second sends eight transactions from the deployer, in the one order that works:

1. `StokerKeys`, with the Admin's address.
2. `QuoteRegistry`, with the keys and the tick spacing.
3. `Distributor`, for the Tax Vault's future address and with the Round Delay.
4. `TaxVault`, for the factory's future address and with the Distributor's.
5. `StokerFactory`, which deploys `StokerHook` at a salt mined so its address carries exactly its permission bits.
6. `BurnDestination`, `LiquidityDestination` and `HoldersDestination`, each with the hook's address.

Forge simulates all eight and runs the checks on the result before it sends any, so a set that would fail a check is never sent.
The deployer's key is read from the file into the one process's environment and is never an argument.
`ROBINHOOD_RPC_URL` must be set; the script never prints it.

## 4. How it is checked afterwards

`script/deploy.sh` runs `script/CheckDeployment.s.sol` against the chain straight after the transactions, and publishes `packages/evm/deployments/4663.json` only when every check passes.
It can be run again at any time, and sends nothing:

```sh
script/deploy.sh robinhood check
script/deploy.sh robinhood check keys
```

| What is asserted | Why |
| --- | --- |
| All nine contracts and the PoolManager have code, on chain 4663. | A record of a deployment that was never sent has been committed before, elsewhere. |
| `distributor.taxVault()` is the Tax Vault; `taxVault.distributor()` and `taxVault.factory()` are the real ones; the hook, the factory and the three Destinations each name the others. | The Distributor is made for an address computed ahead, which no constructor checks; a Destination serves one hook, and earnings sent to another deployment's are stranded. |
| The Admin is the settings file's address, has no code, is not the deployer, and nobody waits to take its place. | A mistyped Admin can never be replaced. |
| The round key, the ladder key and the Keeper are not the Admin, not each other and not the deployer; with `keys`, all three are held. | The contracts refuse the Admin's own raise and post; the check keeps every role apart. |
| Every setting is the chain file's, the Round Delay among them; the Platform Fee, the three shares and `pieceBps` are the decided figures; on a live chain the Round Delay is the decided 24 hours whatever the file says; the Graduation Hold is one hour. | Each is fixed for good at deployment; a piece of 100 would move a price about as much as a round trip costs, and a Round Delay of minutes would leave the Guard no time to cancel a false Round Root. |
| The hook's address carries exactly the eight permission bits it reports, and is the address this build's hook creation code gives at the mined salt. | A CREATE2 address commits to its code. |
| Seven runtimes are byte for byte this build's (keys, registry, Distributor, Tax Vault, the three Destinations). | Each is redeployed inside the check's simulation and compared by code hash. |

What the check cannot assert, and how the owner checks it:

- **The factory's runtime.**
  It cannot be redeployed for comparison (a second factory would make its hook elsewhere), so it rests on the explorer: `script/verify.sh robinhood` verifies all nine sources and asks the explorer for each one's status.
  Robinhood Chain's explorer has refused forge's route before (a Cloudflare page, 2026-09-10), and on 2026-11-28 it answered the status query itself with a challenge page (HTTP 403), so the script can neither submit there nor read the result.
  It says so and stops at once in that case, and the `blockscout-verify` skill's browser route is used instead: it submits each of the nine sources and reads each one's `is_verified` in a browser, and those nine results are the record.
  Where the explorer does answer, as the testnet's does, the script's last lines must say `verified` nine times.
  It goes one contract at a time and by two routes: forge's, then the explorer's own, the one its web form posts to.
  On testnet 46630 (2026-11-28) the explorer dropped six of nine submissions sent together, and forge's route answered "Fail - Unable to verify" twice for the factory, whose input compiles to the deployed creation code byte for byte; the explorer's own route took the same input within a minute.
  Whatever the explorer says, the factory can be held to the build without it: its creation transaction's input must begin with `out/StokerFactory.sol/StokerFactory.json`'s creation code and end with the ten constructor arguments of the record and the settings, which is how the testnet's was read.
- **That the Admin's address is the hardware wallet's.**
  Only the device can say: read `keys.admin()` from the explorer and compare it with the device's screen.
- **The Listings.**
  They are the Admin's writes (step 6); `registry.listingOf(asset)` reads each back.

## 5. The server keys

The Admin proposes each key from the hardware wallet, and the key accepts; nobody holds a role until it has.

```sh
cast send <keys> "proposeKey(uint8,address)" 0 <round key's address> --ledger --rpc-url robinhood
KEYS=<keys> ROLE=round SERVER_KEY=<the round key> forge script script/AcceptKey.s.sol --rpc-url robinhood --broadcast
```

The roles are 0 the round key, 1 the ladder key, 2 the Keeper (`round`, `ladder`, `keeper` for `ROLE`).
`SERVER_KEY` is read from the environment, so the key is set there for the one command and is never an argument.
Then `script/deploy.sh robinhood check keys` must pass, and each key becomes its Worker secret.
The `--ledger` line was not run by an agent: no hardware wallet is within one's reach.

## 6. The Listings

No coin can launch until an asset is listed.
`contracts/script/ListingWrite.s.sol` prepares each write from an Opening Value and a Graduation multiple and prints the target and the calldata; the Admin sends it:

```sh
REGISTRY=<registry> ACTION=list QUOTE=<asset, 0x0 for ETH> OPENING_VALUE=<raw units> MULTIPLE=20 CAP_BPS=100 \
  forge script script/ListingWrite.s.sol --rpc-url robinhood
cast send <registry> <the calldata it printed> --ledger --rpc-url robinhood
```

The launch form offers only this deployment's three Destination addresses, from `packages/evm/deployments/4663.json`, and names none of them as a referrer: a Referrer Fee named to a Destination, and earnings sent to another deployment's, are stranded for good.

## 7. If something goes wrong

- **A false Round Root, or a stolen round key.**
  `keys.revokeKey(0)` stops the key at once, then `distributor.cancelRoots(first, last)` cancels every root still inside its 24 hours in one call; a root not reached in time pays as posted.
- **A stolen ladder key.**
  `keys.revokeKey(1)`.
  Raises already made stand for those coins' lives; the loss is the platform's part of the Platform Fee on them, from half to three tenths.
- **A lost Keeper.**
  Nothing is lost and anyone can make its calls; the Admin appoints another.
- **A wrong Listing.**
  `registry.delist(asset)` stops new Launches on it at once; it comes back only by a scheduled change, 48 hours later.
  Coins already launched keep their terms.
- **A defect in a contract.**
  Nothing can be paused or upgraded.
  The Admin delists every asset, which stops new Launches; coins already launched trade on, and a new deployment serves later ones.

## 8. The go-live checklist for Robinhood Chain mainnet (#257)

Written at the end of the testnet rehearsal of 2026-11-30, whose record is on #257.
Everything here is the owner's: no agent deploys production, sends a mainnet transaction or writes a Worker secret.
Each step is done in this order, and each is checked before the next; the checks are an agent's to run afterwards and to record on #257.

1. **#250 is answered.**
   Robinhood has said whether the site may name the chain beside each Launch, and the answer is recorded on #250.
   Until it is, the site names the chain in plain text only, as it does now (ADR 0028).
2. **Every rehearsal finding that touches custody or a payment is closed** (the list is #257's record): #313 at least, since without it a coin that stops trading after its hour never graduates and what starts at Graduation (its Creator Lock's clock among them) waits on someone's call; and #315, since on a live chain many coins name one Destination, and with two of them the Ledger missed a coin's Creator share.
   The PR of the rehearsal's fixes has landed and the devnet rehearsal has been redeployed from `main` with it.
3. **The Admin's hardware wallet address is in the settings** (#251).
   Read off the device's own screen, compared character by character, and written as `admin` in `contracts/script/config/robinhood.json` by a PR.
   The deployment refuses to run while it is the zero address.
4. **The deployment** (sections 0 to 4 above): `script/deploy.sh robinhood fork` on the day, then `script/deploy.sh robinhood live` with the deployer's key file.
   Check: the script's own checks pass on the chain and it publishes `packages/evm/deployments/4663.json`; a PR adds the file to `packages/evm/src/deployments.ts` (the lint refuses it otherwise).
   Check: `script/verify.sh robinhood` says `verified` nine times, or the `blockscout-verify` skill's browser route reads `is_verified` for all nine; the contracts page then links each one.
   Check: an agent reads `keys.admin()` and compares it with the device's address, and the owner compares it with the device's screen.
5. **The three server keys** (section 5): the Admin proposes the round key, the ladder key and the Keeper from the hardware wallet, and each key accepts.
   Check: `script/deploy.sh robinhood check keys` passes, and no server key is the Admin, the deployer or another's.
6. **The Worker secrets on `stoker-api`**, each a 32-byte hex private key, set by the owner with `wrangler secret put --env production`: `ROBINHOOD_ROUND_KEY`, `ROBINHOOD_LADDER_KEY` and `ROBINHOOD_KEEPER_KEY`.
   The names are the API's own (`apps/api/src/chains/evm/config.ts`: `<CHAIN>_ROUND_KEY`, `<CHAIN>_LADDER_KEY`, `<CHAIN>_KEEPER_KEY`).
   Check: `GET /v1/operator/evm-keys` shows each address as held by the API, and each is the address StokerKeys names.
7. **The RPC for the EVM Indexer** (#279's tier, the owner's choice): `ROBINHOOD_RPC_URL` as a Worker secret on `stoker-api`, since a provider's URL carries its key.
   It must answer for chain 4663: the Indexer refuses an RPC that answers for another chain (#257), and its first run says so in the `indexer` job's error.
   A secret and a plain var never share one name.
   The tier must take `eth_getLogs` over the deployment's `logBlockRange` (10 blocks on Alchemy's free tier, the default) at the chain's pace.
   Or split the endpoints (#320): `ROBINHOOD_LOGS_RPC_URL`, when set, carries every `eth_getLogs` the API makes, and `ROBINHOOD_RPC_URL` every other call, so a keyed provider's tier for the point reads can sit beside a public endpoint that takes wide log reads; `logBlockRange` is then the logs endpoint's, and each run reads no further than the lower of the two endpoints' heads, so a logs endpoint behind holds the Indexer back rather than letting it pass blocks unread; it is measured from the chain's head, so `indexer_behind` names a logs endpoint that stalls.
   The devnet rehearsal runs that way: Alchemy's testnet endpoint as the secret, the testnet's public RPC as the logs var.
   Check: the first `indexer` run succeeds, since it refuses either endpoint answering for another chain by its name.
8. **`ALERT_WEBHOOK_URL` pages someone** (#255).
   It is set on `stoker-api` (2026-10-14), but a chat channel that nobody is woken by protects nothing: a `round_root_mismatch` gives the Guard the Round Delay, 24 hours on mainnet, to call `cancelRoot`.
   Check: the owner sends a test alert to the webhook and is woken by it.
9. **The Listings** (section 6): the first Quote Assets with their Opening Values, Graduation multiples and Referrer Fee caps, each sent by the Admin.
   Check: `registry.listingOf(asset)` reads each one back, and `GET /v1/chains/robinhood/launch-options` on the API lists exactly those.
10. **The Keeper is funded** with ETH above `keeperMinBalance` (0.01 ETH unless the deployment sets it), or the `keeper_low` alert opens and no Volume Rebate is paid.
11. **`EVM_DEPLOYMENTS` on production**: a PR puts `4663.json`'s `evmDeployment` block into `env.production.vars` of `apps/api/wrangler.jsonc`, with the Quote Assets of step 9 in its `quotes`.
    The lint holds the block to the record; the devnet block is the model.
    The API is deployed first (`wrangler deploy --env production`, the owner's), then checked: `GET /v1/chains` lists Robinhood Chain with chain id 4663 and the Indexer's head, `GET /v1/contracts` lists the nine contracts, and the operator view shows no `indexer_behind` alert after ten minutes.
12. **The site**, after the API: the production web is built first with `NEXT_PUBLIC_PREVIEW_CHAINS=robinhood`, so only a browser that opened `?chains=preview` sees the chain, and the owner looks at every EVM page that way.
    Then it is built with `NEXT_PUBLIC_CHAINS=solana,robinhood` and deployed again.
    Check: the disclaimer names Switzerland, every EVM page carries the unaudited statement, and `/contracts` links each verified source.
13. **The first coin on mainnet**: a standard coin launched and traded through the site, and its Creator's share arriving by a Payout Call (#257's acceptance criteria); an agent records each transaction on #257.

What the rehearsal leaves for the owner beside these: a Budget Table version with a share for `rebates` before any Volume Rebate is paid (the main runbook, section 17); the Reward Rounds' version 2 before the first Reward Launch (section 6 there).
