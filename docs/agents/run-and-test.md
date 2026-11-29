# Run and test

How to run the stack, the jobs, the suites and the devnet rehearsal, in full.
Moved out of `CLAUDE.md` on 2026-11-12 so it is read on demand; `CLAUDE.md` keeps the index.
The text is the original's, one sentence a line.

## The dev stack

- Dev: `docker compose up -d` (Postgres on 5442), `pnpm localnet` (chain on 8899, writes `tools/localnet/.ledger/state.json`; quotes mainnet's whole set of Quote Assets from the snapshot in `tools/localnet/fixtures/mainnet` (605 on 2026-10-10; `pnpm --filter @launchpad/localnet snapshot` with a mainnet `RPC_URL` and `JUPITER_API_KEY` retakes it, `LOCALNET_QUOTES=cases` gives the tests' six instead), and migrates sold-out curves within seconds like Raydium's crank, `CRANK=off` to leave them graduating), `pnpm stand-ins` (the Turbo and gateway stand-in on 8797, where the dev API's `TURBO_*_URL` and `ARWEAVE_GATEWAY_URL` point, without which every prepare still works but no upload lands; and the Jupiter stand-in on 8798, `JUPITER_API_URL`, which prices, tags and gives logos to the snapshot's assets as Jupiter did on the day, without which nothing is launchable), `apps/api`: `pnpm exec wrangler dev --port 8791 --test-scheduled --var PLATFORM_CONFIG:<from state.json> --var PLATFORM_LOOKUP_TABLE:<lookupTable from state.json>` with `MINT_KEY_SECRET` (32+ random characters) in `apps/api/.dev.vars`, `apps/web`: `pnpm dev` (3100).
  Migrate the dev DB with `runMigrations` from `@launchpad/db/migrate`.
- Scheduled jobs: `wrangler dev --test-scheduled` runs them on `GET /__scheduled?cron=<cron>`: `*+*+*+*+*` is the graduation watch, `*/5+*+*+*+*` the Quote Registry refresh, `15+*+*+*+*` the Fee Collector, then the Creator Forward, then the volume rebates, `*/10+*+*+*+*` the Reward Engine, `45+*+*+*+*` the Burn, and a bare `GET /__scheduled` runs all five.
  The Fee Collector sweeps only with `TREASURY_WALLET` set (required on mainnet).
  The dev API also needs `PLATFORM_ADMIN` (the admin from `state.json`; `PLATFORM_CONFIG` must be its PDA).

## The suites

- Tests: `pnpm test:backend` and `pnpm test:ui`, each on its own throwaway stack; the chain takes a free block of ports, so checkouts and agents can run suites side by side (`TEST_RPC_PORT` pins it).
  `pnpm lint`, `pnpm typecheck`; CI runs both plus the backend suite.
  The lint also runs four checks of its own: the web's type scale and contrast (`apps/web/scripts`), `CLAUDE.md`'s size, and Row-Level Security on every table of the latest migration snapshot (`scripts/row-security.mjs`, #201).
  Without docker, `STACK_DATABASE_URL=postgres://user:pass@host:port/postgres` makes the stack create a throwaway database on that server instead (the user a superuser, since the stack gives each database to a plain owner role, `launchpad_stack`, that the migrations and the API use, #201; the Hyperdrive binding refuses a URL without a password); `STACK_LOG_DIR` keeps each process's log.
  The backend suite takes about eight minutes on Surfpool.
  `UNITS_REPORT=<file> pnpm test:backend` also writes, as the suite ends, what every kind of transaction used of its compute-unit limit (`tests/backend/src/units.ts`, #282): run it after Raydium upgrades a program or a builder gains an instruction, and read `docs/agents/traps/chain.md` before sizing a limit from it.
  The UI suite needs TradingView's library (ADR 0017): its stack fetches it with `GITHUB_TOKEN`, `GH_TOKEN` or the signed-in `gh`, so a session without access to the private `tradingview/charting_library` can run lint, typecheck and the backend suite but not the UI suite or a web build.
- Never edit `apps/api`, `packages/*` or `tools/*` sources while a backend run is in progress: `wrangler dev` hot-reloads the API mid-run and the results are meaningless.
  Tests, web and docs are safe to edit meanwhile.
  During a UI run `apps/web` is not safe either: `next dev` hot-reloads it, and one web edit that named a contract field not yet in `packages/contract` broke every page for the rest of the run (2026-10-07).
  Finish the whole change, typecheck, then run.
- UI baselines live in `tests/ui/screenshots/<platform>/`, and only `darwin` exists, so cloud (Linux) sessions can't run the visual projects and a Mac session re-baselines their PRs; after an intended UI change, run `pnpm test:ui --update-snapshots=changed` (`all` rewrites matching baselines with byte-different PNGs) and look at every changed image before committing.
  To review a hundred of them, diff each against `git show HEAD:<path>` with the rows below the header band and above the footer band aligned separately, and eyeball only the rows between: a plain top-aligned diff marks every row below a height change (156 images reviewed that way for #85).
- Port 8787 and 3000 belong to other projects on this machine; ours are 3100, 8791, 8796 (the dev fork of Robinhood Chain, below), 8797, 8798, 8899, 5442.

## A page with data

- To see a page with data on a running dev or worktree stack (the owner's database is empty), a short `.mts` script inside `tests/ui` that copies the fixtures' thin helpers (airdrop, `POST /v1/launches/prepare` with `tests/ui/fixtures/coin.png`, `POST /v1/trades/prepare`, sign, send, `POST /v1/transactions/:signature`) against that stack's URLs, run with `pnpm exec tsx` from `tests/ui` and deleted after: a file in the scratchpad cannot resolve the packages, `.ts` is transformed as CJS and refuses top-level await, and a sell must stay under what the trader holds (2026-10-10).

## The EVM side of the stack (#252)

- With `ROBINHOOD_RPC_URL` in the environment (an archive endpoint, Alchemy's free tier in the owner's global env), every stack also forks Robinhood Chain under anvil at L2 block 120,800,000 on a free port, with our contracts deployed, and the API indexes it; without it, or with `STACK_EVM=off`, the stack is Solana's alone and the EVM tests skip by name.
  From a worktree: `direnv exec "/Volumes/Farhan/Work Folder/Dev/AI/stoker" sh -c 'cd tests/backend && caffeinate -i pnpm exec vitest run'` (or `pnpm test:backend` inside the same `sh -c`).
  The URL carries a key: the stack takes it out of every log it keeps, and the API and the tests are given only the fork's local URL.
  The block is pinned, so Foundry caches what the fork reads under `~/.foundry/cache/rpc/`; a later start reads the remote only for state it has not seen, which keeps the free tier, shared with the contract lanes, nearly untouched.
- `tests/backend/src/evm-rewards.test.ts` starts a stack of its own, since it moves its fork's clock past the Round Delay; run it alone with `vitest run src/evm-rewards.test.ts` inside the same `direnv exec ... sh -c`.
- A dev fork: `direnv exec "/Volumes/Farhan/Work Folder/Dev/AI/stoker" pnpm --filter @launchpad/stack evm-fork` starts it on port 8796 with our contracts deployed and prints `EVM_DEPLOYMENTS` and `ROBINHOOD_RPC_URL` to pass the dev API as `--var`s; its Indexer runs on the every-minute cron (`GET /__scheduled`) or `POST /v1/operator/jobs/indexer`.
- The EVM jobs (#254) run only where `EVM_DEPLOYMENTS` is set, each after Solana's on its cron and by hand at `POST /v1/operator/jobs/<job>`: `evm-quotes` on the Quote Registry's (each chain's native asset priced in SOL through its twin on Solana), `keeper` on the ten-minute one (the Destinations' `applyEarnings`, the Payout Calls, the Tax Vault's `addSupport` and `burn`), and `evm-ladder` and `evm-rebates` on the Fee Collector's.
  `evm-rewards` (#255) follows `keeper` on the ten-minute cron: the Holding Checks from the indexed balances, then each round's Round Root posted by the round key; the Keeper pays it after the Distributor's Round Delay (read from the chain), and the Indexer checks every posted root.
  The stack's fork appoints anvil's accounts 1 to 3 as the round key, the ladder key and the Keeper, deploys the three Creator Earnings Destinations, and gives the API `ROBINHOOD_KEEPER_KEY`, `ROBINHOOD_LADDER_KEY` and, since #255, `ROBINHOOD_ROUND_KEY`; a deployment without them runs its jobs as far as they go without a key and says so in each run's summary.
  On the stack ETH's twin is priced at $3,000 against SOL's $150, so an ETH is worth 20 SOL; Stock Tokens have no twin and no price yet.
- The site on an EVM chain in dev (#253): give the dev API the fork's two variables, then start the web with `NEXT_PUBLIC_PREVIEW_CHAINS=robinhood` and open any page once with `?chains=preview` (a cookie; `?chains=live` clears it), or with `NEXT_PUBLIC_CHAINS=solana,robinhood` to show the chain to every browser.
  Unset, the site is Solana's alone, which is how every deployment runs until #257.
  The test stacks start the web with the fork's chain as a preview chain, so every existing flow and baseline sees Solana alone and only `evmChain.spec.ts` sets the cookie.
  The fork makes a block only when a transaction is sent, so in dev mine past the finality depth after a launch or a trade (25 blocks on Robinhood Chain: `cast rpc anvil_mine 0x19 --rpc-url http://127.0.0.1:8796`) or the report of the transaction stays `pending`.
- The EVM Indexer (#279) reads to the chain's finality depth (25 blocks on Robinhood Chain, about two and a half seconds) and reads the last 25 blocks of its previous run again, since a node behind the head answers a short range without an error.
  It asks `eth_getLogs` for the deployment's `logBlockRange` (the profile's 10 when unset, Alchemy's free-tier limit), which is a ceiling: a refused range halves it, twenty ranges read cleanly double it again up to the setting, and a changed setting forgets what `chain_cursors` remembered.
  A rate limit (HTTP 429 after the client's two retries) ends the run where it is and never narrows the range.
  A run's budget is `maxRunSeconds` (40) and `maxRequestsPerRun` (2,000 RPC requests, a fifth of the 10,000 subrequests one invocation of the Worker may make), checked between ranges and between blocks, so the cursor is saved inside a range and the next minute's run goes on from that block.
  The stack's deployment sets 2,000 for anvil; a test that wants a block read mines the finality depth first (`runIndexer` in `tests/backend/src/evm.ts`).
- A transaction the Indexer cannot write stops the run, which fails and reads it again on its next runs; it is set aside after `retryRuns` (3) when it can never be written (the node says revert with code 3 or revert data, the decoder refuses it, Postgres refuses the data) and after `retryRunsUnclear` (60) when the failure may be the provider's (`-32603`, a timeout), never on the first.
  The rows are `indexer_failures`; the chain has one `indexer_skipped` alert with the count; `GET /v1/operator/indexer/failures?chain=` lists them, and `POST /v1/operator/indexer/replay` with `{"chain", "transaction"}` or `{"chain", "fromBlock", "toBlock"}` writes them again and resolves the alert when none is left.
  A transaction that failed while its block was read again is behind the cursor, so the next runs read it by its hash before they scan.
  A replay holds the Indexer's lease and answers 409 while a run has it: ask again when the run has ended.
- The stand-in RPC (`startRpcStandIn` in `tools/stack/src/rpc.ts`) sits in front of a fork and answers as a provider on a bad day: `behaviour.maxLogRange` refuses wider `eth_getLogs` as Alchemy's free tier does (HTTP 400, `-32600`, its wording), `behaviour.lagBlocks` answers logs as a node that many blocks behind, `behaviour.delayMs` adds latency, and `fail({ method, data, to, times, fault })` answers a JSON-RPC error (`-32603`) or an HTTP status (429, 503) to the calls it matches; `logRanges` and `calls` record what was asked.
  A test starts it in its own process with a second API on the suite's database (`evm-provider.test.ts`); over HTTP it takes `POST /stand-in/behaviour` and `/stand-in/reset` and answers `GET /stand-in/state`.
- After each run the Indexer also looks for other pools holding our coins (#256, `apps/api/src/evm/outside.ts`): one more `eth_getLogs` a range for every pool created on the chain's Uniswap v2, v3 and v4 venues, and one or two for their swaps once any is found, behind the Indexer's own cursor.
  On the free tier that is about twice the Indexer's `eth_getLogs` while it catches up; the owner's choice of an RPC tier (#279) should count it.
- `evm-site.test.ts` (#256) moves the fork's clock forward (an hour for a Graduation Hold, then a Creator Lock's cliff and half its release, about two and a half weeks): files run one after another, and no later file reads a time from before it; a test that needs a coin's clock fresh launches its own coin.
- The ABIs and the bytecode in `packages/evm/src/generated/` come from the contracts' build: after a contract change, `forge build` in `contracts/` (a clean build of everything takes about five minutes), then `node packages/evm/scripts/artifacts.mjs`, and commit the result; CI's `contracts` job runs it with `--check`.
  A contract slice that changes an event changes what the Indexer reads: rerun the backend suite with the fork after regenerating.

## The EVM contracts

- `contracts/` is a Foundry workspace of its own (#241): `./script/deps.sh`, then `forge test --no-match-path 'test/fork/**'` with no RPC, and `forge test --match-path 'test/fork/**'` with `ROBINHOOD_RPC_URL`, an archive endpoint (from a worktree, through `direnv exec "/Volumes/Farhan/Work Folder/Dev/AI/stoker" sh -c '...'`).
  It touches no stack, no port and no suite of the site, so it runs beside anything; its gotchas are at the end of `contracts/README.md`.
  CI's `contracts` job runs the fork tests only where the repository has the `ROBINHOOD_RPC_URL` secret, which only the owner can set.

## The devnet rehearsal

- Devnet rehearsal (`env.devnet` in both `wrangler.jsonc` files): `pnpm exec wrangler deploy --env devnet` in `apps/api`; in `apps/web`, `NEXT_PUBLIC_API_URL=https://api-devnet.stoker.markets pnpm exec opennextjs-cloudflare build` (its `pnpm run build` fetches TradingView's library first with the `gh` token, ADR 0017; an API from before #126 ignores the candles' `before` and `limit`, and the datafeed then shows its latest 500 candles alone), then `... deploy --env devnet` (plus `NEXT_PUBLIC_JUPITER_REFERRAL=<the owner's referral account>` once it exists, runbook section 13, so the landing's swap widget takes its fee; it swaps on mainnet whatever cluster the API is on).
  Since 2026-10-14 the rehearsal answers on `devnet.stoker.markets` and `api-devnet.stoker.markets` (the Helius devnet webhook `782124df-...` points at the latter) and mainnet's `stoker-api` holds `api.stoker.markets`; since 2026-10-15 the devnet web Worker also holds `stoker.markets` (#104, with the `ClusterNotice` banner), so item 10 starts by removing the apex from `env.devnet` and redeploying devnet, or wrangler asks to move the domain.
  A resolver asked for a hostname before its custom domain existed caches the miss for a while: check with `dig @1.1.1.1` or `curl --resolve`.
  The web is a pure client, so the API goes first, and the devnet database before it when a migration is pending (Supabase `stoker-devnet`, ref `yxwffqnoggspghpzrntl`, London, the owner's password: hand them one `!` command through the session pooler); `main`'s contract rejected the 2026-10-04 API on every page, which is why a web-only upload, on Cloudflare or anywhere else, cannot work (Vercel and Netlify were asked about and declined for that reason).
  `CI=1` keeps wrangler from prompting about the custom domain; the Cloudflare token lists deployments and secrets but cannot `hyperdrive get`, so find a database with `supabase projects list`.
  Mainnet is `env.production` in both files.
  `--var NAME:value` on the API deploy overrides one setting for a temporary deploy (a 0.5 SOL `GRADUATION_TARGET_LAMPORTS` to rehearse a Graduation; run the Quote Registry job after any change to it, since the curve rules carry the target).
  The keypairs, the database password and the operator token are files under `~/.config/stoker/devnet/` on the owner's Mac, never in the repo; under `~/.config/stoker/mainnet/` only the database password, the operator token, the webhook id and secret, `mint-key-secret` remain (the three wallet keypairs were deleted after the Worker secrets were set and live on paper and in a Phantom wallet; `platform-token.json` was stored on the mainnet API and deleted on 2026-10-24, so the production database holds the STOKER mint key's only copy; `OPERATIONS_KEY` can never be re-put from a file, so never delete the `stoker-api` Worker).
  The owner's shared API keys are in `~/.config/env/global.env`, loaded by direnv through the project's `.envrc`; an agent's shell has not run direnv, so read one in a subshell (`set -a; source ~/.config/env/global.env; set +a`) and never print a value.
  That token reads the zone's settings (`always_use_https` was off on 2026-10-08, a #23 item) but not its DNS.
