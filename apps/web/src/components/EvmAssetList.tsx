import Link from "next/link";
import type { EvmQuoteAsset, EvmQuoteAssetList, LaunchQuote } from "@launchpad/contract";
import { evmAssetKind, formatCompactUsd } from "@/lib/assets";
import { quotePriceShown, quoteTicker } from "@/lib/format";
import { Price } from "./Price";
import { QuoteLogo } from "./QuoteLogo";
import styles from "./AssetDirectory.module.css";

const COLUMNS = [
  { name: "Asset" },
  { name: "Kind" },
  { name: "Start price", numeric: true },
  { name: "Graduation", numeric: true },
  { name: "Coins · 24h volume", numeric: true },
  { name: "A coin graduates at", numeric: true },
] as const;

/** The name, unless it only repeats the ticker. */
const distinctName = (q: EvmQuoteAsset) => (q.name && q.name.toLowerCase() !== q.symbol?.toLowerCase() ? q.name : null);

/**
 * One EVM chain's listed Quote Assets on the assets page (#256, ADR 0028), in the directory's own rows: each asset's
 * kind ("Stock Token" for a Stock Token, never anything else), its Listing's start price and Graduation multiple, how
 * many coins are paired with it, and the price a coin graduates at, each price through a Stock Token's multiplier in
 * force. Every row opens the asset's page. What an issuer can do with an asset is on that page, as labels.
 */
export function EvmAssetList({ list, inUse }: { list: EvmQuoteAssetList; inUse: LaunchQuote[] }) {
  const titleId = `assets-${list.chain}-title`;
  return (
    <section className={`shell ${styles.section}`} aria-labelledby={titleId} data-chain={list.chain}>
      <div className={styles.head}>
        <h2 id={titleId} className={`t-h2 ${styles.title}`}>On {list.name}</h2>
        <span className={styles.count}>{list.quotes.length.toLocaleString("en-US")} {list.quotes.length === 1 ? "asset" : "assets"}</span>
      </div>
      <p className={styles.lead}>Every asset a coin on {list.name} can be paired with, as {list.name}&apos;s Quote Registry lists it, each with the terms a new coin on it takes.</p>
      <div className={`card ${styles.table}`}>
        <div className={styles.columns} aria-hidden>
          {COLUMNS.map((c) => (
            <span key={c.name} className={"numeric" in c ? styles.numeric : undefined}>{c.name}</span>
          ))}
        </div>
        <ul className={styles.rows} aria-label={`Assets on ${list.name}`}>
          {list.quotes.map((q) => {
            const used = inUse.find((u) => u.chain === list.chain && u.mint.toLowerCase() === q.mint.toLowerCase());
            const n = used?.launches ?? 0;
            const volume = used?.volume24h.usd ?? 0;
            const ticker = quoteTicker(q);
            return (
              <li key={q.mint}>
                <Link href={`/assets/${q.mint}`} className={styles.row}>
                  <span className={styles.asset}>
                    <QuoteLogo quote={q} size={22} />
                    <span className={styles.ticker}>{ticker}</span>
                    {distinctName(q) && <span className={styles.name}>{distinctName(q)}</span>}
                  </span>
                  <span className={styles.kind}>{evmAssetKind(q)}</span>
                  <span className={`${styles.num} ${styles.price}`} data-label="Start price">
                    <Price value={quotePriceShown(q.listing.startPrice, q)} /> {ticker}
                  </span>
                  <span className={`${styles.num} ${styles.liquidity}`} data-label="Graduation">{q.listing.graduationMultiple.toLocaleString("en-US")} times</span>
                  <span className={`${styles.num} ${styles.coins}`} data-label="Coins">
                    {n.toLocaleString("en-US")}
                    {volume > 0 && <span className={styles.volume}> · {formatCompactUsd(volume)}</span>}
                  </span>
                  <span className={`${styles.num} ${styles.target}`} data-label="Graduates at">
                    <Price value={quotePriceShown(q.listing.startPrice * q.listing.graduationMultiple, q)} /> {ticker}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
