import type { QuoteAsset } from "@launchpad/contract";
import { quoteTicker } from "@/lib/format";
import styles from "./QuoteLabels.module.css";

/**
 * A Quote Asset's Quote Risk Labels in full, each with what it means and where it was read from; or that there is nothing
 * to flag, or no check yet. Labels inform and never block, and they are never shown beside an asset's name (owner,
 * 2026-10-10): only here, in the further information of the launch form, a coin's page and the asset's own page. An
 * asset on an EVM chain (#256) carries the issuer's powers over it (blocklist, pause, burn, upgrade) as labels of the same
 * kind, and says what nothing to flag means there (`family`).
 */
export function QuoteLabelList({ quote, family = "solana" }: { quote: Pick<QuoteAsset, "mint" | "symbol" | "labels">; family?: "solana" | "evm" }) {
  const ticker = quoteTicker(quote);
  if (quote.labels === null) return <p className={styles.empty}>{ticker} has not been checked yet; its labels appear with the next Quote Registry refresh.</p>;
  if (quote.labels.length === 0)
    return family === "evm" ? (
      <p className={styles.empty}>Nothing to flag on {ticker}: its issuer cannot block, pause, burn from or rewrite it, and it takes no fee on a transfer.</p>
    ) : (
      <p className={styles.empty}>Nothing to flag on {ticker}: no issuer authority over wallets, no transfer fee, and on the verified list.</p>
    );
  return (
    <ul className={styles.list} aria-label={`${ticker} risk labels`}>
      {quote.labels.map((l) => (
        <li key={l.kind} className={styles.item}>
          <span className={`${styles.chip} ${styles[l.severity]}`}>{l.title}</span>
          <span className={styles.detail}>{l.detail}</span>
          <span className={styles.source}>Source: {l.source}</span>
        </li>
      ))}
    </ul>
  );
}
