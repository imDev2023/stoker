import type { ReactNode } from "react";
import type { CreatorLockTerms, EvmCreatorLockStatus, LaunchTrust } from "@launchpad/contract";
import { firstBuyShare } from "@/lib/coinTax";
import { lockSentence, lockShare, lockStage } from "@/lib/creatorLock";
import { formatShare as percent, formatUtc } from "@/lib/format";
import styles from "./TrustCard.module.css";

/*
 * The trust figures of a coin on an EVM chain (#256), a sibling of `TrustCard` with what is true there: the Creator's
 * record and First Buy, Bundle Radar's snipers in the Snipe Window (the seconds the Opening Fee runs, never slots), and
 * the Creator Lock's stage read from its own contract. Holders are not counted on an EVM chain yet, so what the Creator
 * and the largest wallets hold now is left out rather than shown wrong. The card wears `TrustCard`'s styles.
 */

type Tone = "ok" | "caution" | "down" | "none";

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
const when = (iso: string) => <time dateTime={iso}>{formatUtc(iso)}</time>;

/** A coin's Creator Lock for the marks: its terms from the coin, and its state from its contract once read (null until then). */
export type EvmLockFigures = { terms: CreatorLockTerms; status: EvmCreatorLockStatus | null };

type Figures = { trust: LaunchTrust | null; lock?: EvmLockFigures | null };

/** The share of the supply still in the lock, rounded down so the mark never says more is locked than is. */
function stillLockedBps(status: EvmCreatorLockStatus) {
  const amount = BigInt(status.terms.amount);
  if (amount === 0n) return 0;
  return Math.floor(Number((BigInt(status.stillLocked) * BigInt(status.terms.bps) * 100n) / amount)) / 100;
}

/**
 * The Creator Lock's mark and its row in the card, at each stage: before Graduation (nothing is released), during the
 * cliff, while it is released, and once all of it has been released.
 */
function lockFigure({ terms, status }: EvmLockFigures): { tone: Tone; short: string; text: ReactNode; detail?: ReactNode } {
  const size = lockShare(terms.bps);
  if (status === null) return { tone: "none", short: `${size} locked`, text: `${size} of the supply is locked for the Creator.`, detail: "Its schedule is not read from the chain yet." };
  const stage = lockStage(status);
  if (stage === "selling")
    return { tone: "ok", short: `${size} locked`, text: lockSentence(terms), detail: "The clock starts at Graduation, so nothing is released before it." };
  if (stage === "cliff")
    return {
      tone: "ok",
      short: `${size} locked`,
      text: <>{size} of the supply is locked for the Creator until {when(status.unlockStartsAt!)}.</>,
      detail: terms.unlockSeconds === 0 ? "Then all of it is released at once." : <>Then it is released evenly until {when(status.unlockEndsAt!)}.</>,
    };
  if (stage === "unlocking") {
    const left = lockShare(stillLockedBps(status));
    return {
      tone: "caution",
      short: `${left} locked`,
      text: <>{left} of the supply is still locked for the Creator, released evenly until {when(status.unlockEndsAt!)}.</>,
      detail: `The Creator's ${size} started to be released after Graduation; what has been released they may claim and sell.`,
    };
  }
  return { tone: "none", short: "Lock ended", text: <>The Creator&apos;s {size} has all been released, since {when(status.unlockEndsAt!)}.</> };
}

/** The marks, each with its tone and the few words that fit a title row. */
function marksOf({ trust, lock = null }: Figures): { term: string; tone: Tone; short: string }[] {
  const creator = trust === null
    ? { tone: "none" as const, short: "Creator" }
    : { tone: "none" as const, short: trust.creator.launches === 1 ? "Creator's first coin" : `Creator: ${count(trust.creator.launches, "coin")}` };
  const snipers = trust === null
    ? { tone: "none" as const, short: "Snipers" }
    : trust.snipers.wallets.length === 0
      ? { tone: "ok" as const, short: "No snipers" }
      : { tone: "caution" as const, short: count(trust.snipers.wallets.length, "sniper") };
  const marks: { term: string; tone: Tone; short: string }[] = [{ term: "Creator", ...creator }, { term: "Snipers", ...snipers }];
  if (lock) {
    const { tone, short } = lockFigure(lock);
    marks.push({ term: "Creator Lock", tone, short });
  }
  return marks;
}

/** The marks as the title row shows them, as `TrustMarks` draws Solana's; `children` (the chevron) rides inside the last. */
export function EvmTrustMarks({ trust, lock = null, children }: Figures & { children?: ReactNode }) {
  const marks = marksOf({ trust, lock });
  return (
    <>
      {marks.map((m, i) => (
        <span key={m.term} className={styles.mark}>
          <span className={`${styles.dot} ${styles[m.tone]}`} aria-hidden />
          {m.short}
          {i === marks.length - 1 && children}
        </span>
      ))}
    </>
  );
}

export function EvmTrustCard({ trust, lock = null, chainName }: Figures & {
  /** The coin's chain, in full, for the sentence that says what is not counted there yet. */
  chainName: string;
}) {
  const rows: { term: string; tone: Tone; text: ReactNode; detail?: ReactNode }[] = [];

  // The Creator: their record here and their First Buy at launch. On an EVM chain a tax is taken in the Quote Asset in
  // the coin's own pool, never on a transfer, so the First Buy is what reached the Creator's wallet as it is.
  if (trust === null) rows.push({ term: "Creator", tone: "none", text: "Not checked yet." });
  else {
    const record = trust.creator.launches === 1 ? "Their first coin here." : `${count(trust.creator.launches, "coin")} here, ${trust.creator.graduated} graduated.`;
    const firstBuy = firstBuyShare(trust, 0);
    rows.push({ term: "Creator", tone: "none", text: record, detail: firstBuy ? `First Buy at launch: ${firstBuy}.` : "No First Buy at launch." });
  }

  // Bundle Radar: whoever bought in the Snipe Window, the seconds the Launch's Opening Fee ran.
  if (trust === null) rows.push({ term: "Snipers", tone: "none", text: "Not checked yet." });
  else {
    const s = trust.snipers;
    const window = `its first ${count(s.windowSeconds ?? 0, "second")}`;
    if (s.wallets.length === 0) rows.push({ term: "Snipers", tone: "ok", text: "None.", detail: `Nobody but the Creator bought in ${window}.` });
    else {
      const bundle = [
        s.sameAmount > 0 ? `${s.sameAmount} paid the same amount, as one bundle's wallets do.` : null,
        s.inLaunchSlot > 0 ? `${count(s.inLaunchSlot, "landed in the launch's own block", "landed in the launch's own block")}.` : null,
        "Each paid the Opening Fee, which goes into the coin's own liquidity.",
      ].filter(Boolean).join(" ");
      rows.push({
        term: "Snipers",
        tone: "caution",
        text: `${count(s.wallets.length, "wallet")} bought ${percent(s.boughtShare)} in ${window} and ${s.wallets.length === 1 ? "holds" : "hold"} ${percent(s.heldShare)} now, by ${s.wallets.length === 1 ? "its" : "their"} trades here.`,
        detail: bundle,
      });
    }
  }

  // The Creator Lock: the coins its own contract holds for the Creator, and its schedule by the chain's clock.
  if (lock) rows.push({ term: "Creator Lock", ...lockFigure(lock) });

  return (
    <section className={`card card-overlay ${styles.card}`} aria-labelledby="trust-title">
      <h2 id="trust-title" className={`t-h3 ${styles.title}`}>Before you buy</h2>
      <dl className={styles.rows}>
        {rows.map((r) => (
          <div key={r.term} className={styles.row}>
            <dt><span className={`${styles.dot} ${styles[r.tone]}`} aria-hidden /> {r.term}</dt>
            <dd>
              <span>{r.text}</span>
              {r.detail && <span className={styles.detail}>{r.detail}</span>}
            </dd>
          </div>
        ))}
      </dl>
      <p className={styles.note}>
        From the indexed trades and the chain, so anyone can check them. A label informs; none stops a trade. Holders are not counted on {chainName} yet, so
        what the Creator and the largest wallets hold now is not shown.
      </p>
    </section>
  );
}
