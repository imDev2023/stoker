import type { EvmGraduationHold, QuoteRef } from "@launchpad/contract";
import { formatUtc, quotePriceShown, quoteTicker } from "@/lib/format";
import { Price } from "./Price";
import styles from "./CurveProgress.module.css";

/** Minutes, as a hold's progress is said: whole minutes, a minute at least once it has started. */
const minutes = (seconds: number) => {
  const m = Math.floor(seconds / 60);
  return `${m.toLocaleString("en-US")} ${m === 1 ? "minute" : "minutes"}`;
};

/**
 * Where a coin on an EVM chain stands toward Graduation (#256, ADR 0024), in `CurveProgress`'s strip under the chart:
 * before the price reaches it, the Graduation Target as a market cap in the Quote Asset and the price now against the
 * target; while the price holds at or above it, how much of the Graduation Hold has been kept and when it completes;
 * once recorded, the date it graduated. An EVM chain has no curve: the bar is the hour held, never an amount raised.
 * A Stock Token's figures are shown through its multiplier in force. Null `hold` (not read just now) says so.
 */
export function EvmGraduation({ hold, quote, graduatedAt = null }: {
  hold: EvmGraduationHold | null;
  quote: QuoteRef;
  /** The coin's own record of Graduation, from the indexed coin: shown while the hold could not be read. */
  graduatedAt?: string | null;
}) {
  const ticker = quoteTicker(quote);
  const done = hold?.graduatedAt ?? graduatedAt;
  const holding = !done && hold !== null && hold.atOrAbove;
  const pct = done ? 100 : holding && hold.holdSeconds > 0 ? Math.min(100, (hold.heldSeconds / hold.holdSeconds) * 100) : 0;
  const shown = (value: number) => quotePriceShown(value, quote);

  return (
    <section className={`card ${styles.card}`} aria-labelledby="progress-title" data-graduation={done ? "graduated" : holding ? "holding" : "below"}>
      <div className={styles.row}>
        <h2 id="progress-title" className={styles.title}>Graduation</h2>
        {done ? (
          <span className="tag tag-up">Graduated</span>
        ) : holding ? (
          <span className={`${styles.pct} ${pct > 0 ? "heat-text" : ""}`}>{minutes(hold.heldSeconds)}</span>
        ) : null}
        <p className={styles.note}>
          {done ? (
            <>
              Graduated <time dateTime={done}>{formatUtc(done)}</time>. It keeps trading in its own pool, as it always has.
            </>
          ) : hold === null ? (
            "Where its price stands against its Graduation Target can't be read just now."
          ) : holding ? (
            <>
              Its price has held its Graduation Target for {minutes(hold.heldSeconds)} of {minutes(hold.holdSeconds)}.
              {hold.graduatesAt && (
                <>
                  {" "}Held without a break, it graduates at <time dateTime={hold.graduatesAt}>{formatUtc(hold.graduatesAt)}</time>.
                </>
              )}
            </>
          ) : (
            <>
              It graduates once its price has held its Graduation Target, <Price value={shown(hold.target.price)} /> {ticker} a coin (a market cap of{" "}
              <Price value={shown(hold.target.marketCap)} /> {ticker}), for {minutes(hold.holdSeconds)} without a break. The price now is{" "}
              <Price value={shown(hold.price)} /> {ticker}.
            </>
          )}
        </p>
      </div>
      <div
        className={styles.track}
        role="progressbar"
        aria-labelledby="progress-title"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        aria-valuetext={done ? "Graduated" : holding ? `${minutes(hold.heldSeconds)} of the ${minutes(hold.holdSeconds)} held` : "The price is under its Graduation Target"}
      >
        {(pct > 0 || done) && <span className={`${styles.fill} ${done ? styles.fillDone : ""}`} style={{ width: `${pct}%` }} />}
      </div>
    </section>
  );
}
