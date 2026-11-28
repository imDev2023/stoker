import Link from "next/link";
import { EVM_NATIVE, type EvmChainContracts, type EvmOutsideTrading, type LaunchSummary, type OutsideVenue } from "@launchpad/contract";
import { explorerUrl, formatShare, formatUnits, quoteTicker, type ExplorerTarget } from "@/lib/format";
import { Address } from "./Address";
import { CopyButton } from "./CopyButton";
import { UnauditedStatement } from "./UnauditedStatement";
import styles from "./EvmCoinCards.module.css";

const VENUES: Record<OutsideVenue, string> = { v2: "Uniswap v2", v3: "Uniswap v3", v4: "Uniswap v4" };

/** The two sentences of ADR 0025 in words: where the fee and the tax are taken, and where they are not. */
export const OWN_POOL_SENTENCES =
  "A wallet-to-wallet transfer is never taxed, and only trades in the coin's own pool carry the Platform Fee and the tax.";

/**
 * What share of a coin's trading on an EVM chain happens outside its Stoker pool (#256, ADR 0025, story 28), from the
 * trades the chain's Indexer wrote: the last 24 hours and since launch, measured in coins traded, and the other pools
 * when there are any. A share of the trading, never a fee rate.
 */
export function EvmOutsideTradingCard({ outside, launch, explorer, coinDecimals, nativeSymbol }: {
  outside: EvmOutsideTrading;
  launch: LaunchSummary;
  explorer: ExplorerTarget;
  coinDecimals: number;
  /** The chain's native asset, which a pool names by the zero address; null when the chain could not be read. */
  nativeSymbol: string | null;
}) {
  const { day, life, pools } = outside;
  const nothingElsewhere = BigInt(life.outside) === 0n;
  const pairedWith = (address: string) => {
    if (address.toLowerCase() === EVM_NATIVE) return <>{nativeSymbol ?? "The chain's native asset"}</>;
    if (address.toLowerCase() === launch.quote.mint.toLowerCase()) return <>{quoteTicker(launch.quote)}</>;
    return <Address value={address} platform={explorer} />;
  };

  return (
    <section className={`card ${styles.card}`} aria-labelledby="outside-title">
      <h2 id="outside-title" className={`t-h3 ${styles.title}`}>Trading elsewhere</h2>
      {life.outsideShare === null ? (
        <p className={styles.words}>Nothing has traded yet, in its Stoker pool or anywhere else.</p>
      ) : nothingElsewhere ? (
        <p className={styles.words}>Nothing has traded outside its Stoker pool: every {launch.symbol} traded so far traded there.</p>
      ) : (
        <p className={styles.words} data-outside-share={day.outsideShare ?? ""}>
          {day.outsideShare === null
            ? `Nothing traded in the last 24 hours. `
            : <>Of the coins traded in the last 24 hours, <span className={styles.figure}>{formatShare(day.outsideShare)}</span> traded outside its Stoker pool, where neither the Platform Fee nor its tax is taken. </>}
          Since launch, <span className={styles.figure}>{formatShare(life.outsideShare)}</span> {day.outsideShare === null ? "traded outside its Stoker pool, where neither the Platform Fee nor its tax is taken." : "did."}
        </p>
      )}
      <p className={styles.words}>{OWN_POOL_SENTENCES}</p>
      {pools.length > 0 && (
        <ul className={styles.list} aria-label="Other pools">
          {pools.map((p) => (
            <li key={`${p.venue}-${p.pool}`}>
              <span className={styles.name}>{VENUES[p.venue]}</span>
              <span className={styles.role}>
                Paired with {pairedWith(p.pairedWith)}: <span className="mono">{formatUnits(p.coinsTraded, coinDecimals, 0)}</span> {launch.symbol} traded in{" "}
                {p.trades.toLocaleString("en-US")} {p.trades === 1 ? "trade" : "trades"}
              </span>
              <span className={styles.where}>
                {/* A v4 pool's id is no address, so the explorer has no page for it: it is written to copy. */}
                {p.venue === "v4" ? <Address value={p.pool} /> : <Address value={p.pool} platform={explorer} />}
                <CopyButton value={p.pool} label={`Copy the ${VENUES[p.venue]} pool`} />
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className={styles.note}>
        {outside.indexedThrough ? (
          <>
            Counted from the trades the Indexer has read, through block <span className="mono">{outside.indexedThrough.block.toLocaleString("en-US")}</span>
            {`, in every ${outside.venues.map((v) => VENUES[v]).join(", ")} pool anyone opened with ${launch.symbol} in it.`}
          </>
        ) : (
          `The Indexer has not looked for ${launch.symbol}'s other pools yet.`
        )}
      </p>
    </section>
  );
}

/** The contracts a coin's own card names of its chain's: the factory, the hook and the Tax Vault; the rest are on /contracts. */
const COIN_CARD_CONTRACTS = ["StokerFactory", "StokerHook", "TaxVault"];

/**
 * A coin's contracts on an EVM chain (#256, story 44): the coin's own, its pool's id, and ours that it trades through,
 * each with a link to its verified source on the chain's explorer, then the unaudited statement (ADR 0030). The whole
 * list, with the ABIs, is the contracts page.
 */
export function EvmContractsCard({ launch, contracts, lock, explorer }: {
  launch: LaunchSummary;
  contracts: EvmChainContracts;
  /** The coin's Creator Lock contract, when it has one and it was read. */
  lock: string | null;
  explorer: ExplorerTarget;
}) {
  const ours = contracts.contracts.filter((c) => COIN_CARD_CONTRACTS.includes(c.name));
  const rows: { name: string; role: string; address: string; source: string | null }[] = [
    { name: launch.symbol, role: "The coin itself: a plain coin with no owner.", address: launch.mint, source: explorerUrl("address", launch.mint, explorer) },
    { name: "Pool", role: `The coin's own Uniswap v4 pool, by its id: no address, so nothing to open.`, address: launch.pool, source: null },
    ...ours.map((c) => ({ name: c.name, role: c.role, address: c.address, source: c.source })),
    ...(lock ? [{ name: "Creator Lock", role: "Holds the coins locked for the Creator and releases them on schedule.", address: lock, source: explorerUrl("address", lock, explorer) }] : []),
  ];

  return (
    <section className={`card ${styles.card}`} aria-labelledby="contracts-title">
      <h2 id="contracts-title" className={`t-h3 ${styles.title}`}>Contracts</h2>
      <ul className={styles.list} aria-label={`${launch.symbol}'s contracts on ${contracts.name}`}>
        {rows.map((r) => (
          <li key={r.name}>
            <span className={styles.name}>{r.name}</span>
            <span className={styles.role}>{r.role}</span>
            <span className={styles.where}>
              <Address value={r.address} />
              <CopyButton value={r.address} label={`Copy ${r.name}'s address`} />
              {r.source && <a href={r.source} target="_blank" rel="noreferrer">Verified source</a>}
            </span>
          </li>
        ))}
      </ul>
      <UnauditedStatement chain={contracts.name} source={contracts.source} />
      <p className={styles.note}>
        Every contract of ours on {contracts.name}, with its ABI, is on the <Link href="/contracts">contracts page</Link>.
      </p>
    </section>
  );
}
