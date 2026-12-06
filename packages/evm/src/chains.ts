import { getAddress, type Address } from "viem";

/**
 * Each EVM chain's profile (PRD #231, "Modules"): the facts the server needs about a chain that are the same for every
 * deployment of our contracts on it. A deployment's own addresses (the factory, the hook, the registry, the keys) are
 * not here: each API is given them (`EvmDeployment`), so the test stack's fork and a real chain use one profile.
 */
export type EvmChainProfile = {
  /** The API's name for the chain, as `Chain` in @launchpad/contract has it. */
  chain: "robinhood";
  /** What the site calls it, in plain text (ADR 0028: Robinhood Chain is named in words only). */
  name: string;
  chainId: number;
  /**
   * How many blocks behind the head the Indexer stops: what it reads is never deeper in the unconfirmed part of the
   * chain than this. Robinhood Chain is an Arbitrum Orbit chain whose sequencer confirms a block as it makes it (0.1 s);
   * it is reorganized only if the sequencer misbehaves before posting to Ethereum, the issuer treats one block's
   * confirmation as a legal transfer, and Solana's Indexer reads `confirmed` too, so trades show as the sequencer
   * confirms them (the knowledge base's `14-transaction-finality.md`), 25 blocks back, about two and a half seconds:
   * behind a load balancer the node that answers a `getLogs` may be behind the one that gave the head, and it answers
   * a range it has only part of with what it has and no error (#279; 5 blocks was half a second).
   * A job that pays (#254) waits for `safe` instead.
   */
  finalityDepth: number;
  /**
   * How many of the blocks it read last each run reads again (#279): a node that was further behind than the finality
   * depth gave a short answer, and the next run, a minute later, finds what it left out. Every write is idempotent.
   */
  rereadBlocks: number;
  /**
   * The widest block range one `eth_getLogs` asks for unless the deployment sets its own: 10, what Alchemy's free tier
   * accepts (it answers -32600 past that). The setting is a ceiling: a run halves the range when a provider refuses
   * one, and it grows back toward the setting after ranges read cleanly.
   */
  logBlockRange: number;
  /**
   * `block.number` on this chain is an estimate of the parent chain's block, so time and the chain's own block numbers
   * are read through the RPC (a block's `timestamp` and `number`), never from the opcode (the knowledge base's
   * `44-uniswap-v4-hooks.md`).
   */
  blockNumberIsL1Estimate: boolean;
  explorer: string;
  /**
   * The chain's public RPC, which carries no key: what a wallet that has never met the chain is given to add it
   * (`wallet_addEthereumChain`, #253). The API itself reads through its own endpoint, a secret.
   */
  walletRpcUrl: string;
  /** What the chain calls one of its tokenized stocks, the only name the site gives it (ADR 0028); null where it has none of its own. */
  stockName: string | null;
  /** Multicall3, at its usual address: one `eth_call` for a quote's reads, so every figure is of one block (#253). */
  multicall3: Address;
  /**
   * The chain's native asset, a Quote Asset at the zero address (#242). `priceTwin` is a Solana mint of the same asset
   * that Solana's price source prices (#254): the asset is valued in SOL through it, as everything in the Budget Table
   * is, and an asset with no twin has no price, counting for nothing until it has one.
   */
  native: { symbol: string; name: string; decimals: number; priceTwin: string | null };
  /**
   * Whether a job that pays out of a wallet of ours decides at the chain's `safe` block (#254): on an Arbitrum Orbit
   * chain the block the sequencer has posted to its parent chain, which a misbehaving sequencer can no longer reorganize
   * (the knowledge base's `14-transaction-finality.md`). The Volume Rebates, paid from the Keeper's balance, are the one
   * such job: their week is settled at `safe`. The Keeper's calls pay out of our contracts, which judge every call on
   * the chain as it stands, so they read the latest block; the ladder counts Active Days from the indexed trades, at the
   * Indexer's finality depth.
   */
  paysAtSafe: boolean;
  /** Uniswap v4 and its periphery on the chain (the knowledge base's `uniswap/DEPLOYMENTS.md`, contracts/README.md). */
  uniswap: {
    poolManager: Address;
    stateView: Address;
    v4Quoter: Address;
    permit2: Address;
    /** The Universal Router the chain's traffic uses (#249), and the one Uniswap's feed lists, which reads the same structs. */
    universalRouter: Address;
    universalRouterV212: Address;
    /**
     * Uniswap's v2 and v3 factories on the chain, where they are deployed (#256): with v4's PoolManager, the venues the
     * Indexer looks in for pools anyone else opened with one of our coins in it, whose trades carry neither the Platform
     * Fee nor the coin's tax (ADR 0025, story 28). Null for a venue the chain does not have.
     */
    v2Factory: Address | null;
    v3Factory: Address | null;
  };
};

export const ROBINHOOD_CHAIN: EvmChainProfile = {
  chain: "robinhood",
  name: "Robinhood Chain",
  chainId: 4663,
  finalityDepth: 25,
  rereadBlocks: 25,
  logBlockRange: 10,
  blockNumberIsL1Estimate: true,
  explorer: "https://robinhoodchain.blockscout.com",
  walletRpcUrl: "https://rpc.mainnet.chain.robinhood.com",
  stockName: "Stock Token",
  multicall3: "0xcA11bde05977b3631167028862bE2a173976CA11",
  // Ether (Portal), Wormhole's ETH on Solana, which Jupiter prices.
  native: { symbol: "ETH", name: "Ether", decimals: 18, priceTwin: "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs" },
  paysAtSafe: true,
  uniswap: {
    poolManager: "0x8366a39CC670B4001A1121B8F6A443A643e40951",
    stateView: "0xF3334192D15450CdD385c8B70e03f9A6bD9E673b",
    v4Quoter: "0x8Dc178eFB8111BB0973Dd9d722ebeFF267c98F94",
    permit2: "0x000000000022D473030F116dDEE9F6B43aC78BA3",
    universalRouter: "0x8876789976dEcBfCbBbe364623C63652db8C0904",
    universalRouterV212: "0x204FAca1764B154221e35c0d20aBb3c525710498",
    // The knowledge base's uniswap/DEPLOYMENTS.md, Robinhood Chain's section (Uniswap's own deployments feed).
    v2Factory: "0x8bcEaA40B9AcdfAedF85AdF4FF01F5Ad6517937f",
    v3Factory: "0x1f7d7550B1b028f7571E69A784071F0205FD2EfA",
  },
};

/**
 * Robinhood Chain's testnet, 46630, where the rehearsal runs (#251, #257). The API and the site call it `robinhood`, as
 * the devnet rehearsal calls Solana's devnet `solana`: a deployment names this profile by its network
 * (`"chain": "robinhood-testnet"` in `EVM_DEPLOYMENTS`, as `deployments/46630.json` has it), and everything else about
 * the chain is the same. Uniswap v4's core, the V4 Quoter, StateView, Permit2 and Universal Router v2.1.1 are at their
 * mainnet addresses there; v2.1.2 and Uniswap's v2 and v3 factories are not deployed (the knowledge base's
 * `57-quote-assets-protocol-fee-router-testnet.md`, section 5). Its ETH has no price of its own, so it is valued as
 * Ether, as devnet SOL is valued as SOL.
 */
export const ROBINHOOD_TESTNET: EvmChainProfile = {
  ...ROBINHOOD_CHAIN,
  name: "Robinhood Chain Testnet",
  chainId: 46630,
  explorer: "https://explorer.testnet.chain.robinhood.com",
  walletRpcUrl: "https://rpc.testnet.chain.robinhood.com",
  uniswap: { ...ROBINHOOD_CHAIN.uniswap, v2Factory: null, v3Factory: null },
};

export const EVM_CHAINS = { robinhood: ROBINHOOD_CHAIN } as const;
export type EvmChain = keyof typeof EVM_CHAINS;
export const isEvmChain = (chain: string): chain is EvmChain => Object.hasOwn(EVM_CHAINS, chain);

/**
 * Every network a deployment may name (#257): each chain's own, under the chain's name, and its testnets. The API stores
 * and answers the profile's `chain`; the network only picks the facts (the chain id, the explorer, the wallet's RPC).
 */
export const EVM_NETWORKS = { robinhood: ROBINHOOD_CHAIN, "robinhood-testnet": ROBINHOOD_TESTNET } as const satisfies Record<string, EvmChainProfile>;
export type EvmNetwork = keyof typeof EVM_NETWORKS;
export const isEvmNetwork = (network: string): network is EvmNetwork => Object.hasOwn(EVM_NETWORKS, network);

/** One deployment of our contracts on an EVM chain, as an API is configured with it. */
export type EvmDeployment = {
  chain: EvmChain;
  /**
   * The network the deployment is on, when it is not the chain's own: a testnet (#257). `EVM_DEPLOYMENTS` names it as
   * the deployment's `chain` (`robinhood-testnet`), and the API reads the chain from its profile.
   */
  network?: EvmNetwork;
  factory: Address;
  hook: Address;
  registry: Address;
  keys: Address;
  /** The Tax Vault (#245): its buys are its own, never the wallet's that sent the transaction. */
  taxVault: Address;
  /** The Distributor (#247), which holds each coin's collected tax and pays Round Roots; its rounds are read by #255. */
  distributor: Address;
  /** The block the factory was deployed in: the Indexer starts there. */
  fromBlock: number;
  /**
   * Assets the launch form asks the Quote Registry about, beside the native asset and every asset a coin is already
   * paired with (#253): the registry has no list to read, only `listingOf`, so the form offers those of these that it
   * lists at that moment. Naming one here lists nothing: the registry alone gates a Launch.
   */
  quotes?: Address[];
  /** The widest `eth_getLogs` block range the provider takes, which a run never asks past; the chain's profile's when unset. */
  logBlockRange?: number;
  /**
   * A run's budget, after which it saves how far it got and leaves the rest for the next run: the seconds it spends
   * (40), the RPC requests it makes (2,000, a fifth of what one invocation of the Worker may make), and, when set, the
   * block ranges it reads. It is checked between blocks, so a run always finishes the block it is in.
   */
  maxRunSeconds?: number;
  maxRequestsPerRun?: number;
  maxRangesPerRun?: number;
  /**
   * How many runs fail on one transaction before it is set aside (#279): 3 when the node or the decoder says it can
   * never be written (a revert, an event we cannot read, data Postgres refuses), and 60, an hour of runs, when the
   * failure may be the provider's own (an internal error, a timeout).
   */
  retryRuns?: number;
  retryRunsUnclear?: number;
  /**
   * How many coins' Tax Vault books one Keeper run reads at most (#302): those that traded, the latest to trade first;
   * 200 unless set. A test sets it low to see the order and the filter decide who is in it.
   */
  maxVaultCoins?: number;
  /**
   * The deployment's Creator Earnings Destinations (#248): the contracts a Launch may name as the owner of its
   * Creator's Credits, whose earnings the Keeper applies (#254). A Launch that names none of them pays a wallet.
   */
  destinations: { holders: Address; burn: Address; liquidity: Address };
  /**
   * How far behind its chain's head, in seconds, the Indexer may end a run before the chain's `indexer_behind` alert is
   * raised (#254): ten minutes unless set. A run that ends within it resolves the alert.
   */
  behindAlertSeconds?: number;
  /**
   * The Keeper's native balance below which the chain's `keeper_low` alert is raised and no Volume Rebate is paid
   * (#254), in raw units of the native asset: 0.01 of it unless set. Gas is paid whatever the balance.
   */
  keeperMinBalance?: bigint;
  /**
   * The base fee, in wei, above which the Keeper sends nothing (ADR 0029: it waits while gas is above a ceiling, the
   * review of PR #293): 2 gwei unless set. Every transaction it sends offers at most this.
   */
  gasCeiling?: bigint;
  /**
   * The least worth of anything the Keeper pays out or spends in one call, in lamports at the latest prices (#254): a
   * Credit, a Destination's waiting earnings, a coin's waiting tax; the API's `CREATOR_FORWARD_MIN_LAMPORTS` unless
   * set. An asset with no price is always worth it, as an unpriced asset is on Solana.
   */
  keeperMinLamports?: bigint;
};

/**
 * The gas a Creator's First Buy adds to a launch (#253): an allowance for an estimate made before the buy can be
 * tried out (the factory may not take the asset yet, or there are only a form's choices to go by), added to the
 * estimate of the same launch without its First Buy. The prepared launch's own estimate replaces it as soon as the
 * launch can be tried.
 *
 * What the First Buy adds depends on the type of launch, on the pool's currency order (which the coin's address
 * decides) and on the state of the storage it writes, each slot costing 17,100 more when it was zero before. So it is
 * measured in the coldest state there is (#311): a Creator who has never signed a permit for the asset and holds no
 * Credit in it, the hook's books of the asset paid out (its claims, its total and the Admin's Credit), the Tax Vault's
 * claims of it empty, and for an ERC-20 the PoolManager holding none of it, as on a newly listed asset. On the fork of
 * Robinhood Chain at block 120,800,000 on 2026-12-06, across a standard coin, a Reward Launch (5% tax, half of it
 * burned and added to the pool), a Stoke Launch and a coin with a Creator Lock, in both currency orders and in four
 * Quote Assets (CRWD, AAPL and NVDA, Stock Tokens, and USDG):
 *
 * - in an ERC-20 by its permit, the permit's own call included: 299,522 to 299,618 untaxed, 387,566 for a Reward
 *   Launch and 400,399 for a Stoke Launch at the most, each with the Quote Asset as currency0 (the other order is
 *   11,000 to 28,000 less); by an approval made beforehand it is about 45,000 less;
 * - in the native asset: 249,005 untaxed, 282,195 for a Stoke Launch and 299,295 for a Reward Launch.
 *
 * Each allowance is the largest of its asset's figures and a tenth more, so the cost shown is under for none of them.
 * The tenth is for what the measurement could not reach: a Quote Asset whose own transfer or permit costs more than
 * these four do, and a contract change; it leaves the figure shown for a launch with no tax or by an approval up to
 * about a sixth over. `evm-launch.test.ts` holds each of its launches to it, so a change that outgrows it fails there.
 */
export const FIRST_BUY_GAS = { native: 330_000n, erc20: 440_000n } as const;

/** The native asset's address as a Quote Asset: the zero address, native ETH in the pool key (#242). */
export const NATIVE: Address = "0x0000000000000000000000000000000000000000";

/** The allowance for a First Buy in `quote`: the native asset's, or an ERC-20's, which covers its permit. */
export const firstBuyGas = (quote: Address) => (quote === NATIVE ? FIRST_BUY_GAS.native : FIRST_BUY_GAS.erc20);

/** An EVM address in its checksummed form, which is how the API stores and answers every one. */
export const checksum = (address: string): Address => getAddress(address);
