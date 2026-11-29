"use client";

import Link from "next/link";
import { useState } from "react";
import type { LedgerEntry, LedgerKind, LedgerPage, PlatformInfo } from "@launchpad/contract";
import { listLedger } from "@/lib/api";
import { explorerUrl, formatUnits, formatUtc, quoteTicker } from "@/lib/format";
import styles from "./LedgerList.module.css";
import { Address } from "./Address";

const KIND: Record<LedgerKind, string> = {
  platform_fee: "Platform Fee from curves",
  pool_fee: "Platform Fee from a pool",
  fee_key: "Fee Key LP fees",
  sweep: "Swept to treasury",
  creator_forward: "Forwarded to a Creator",
  burn: "Platform Token burn",
  flywheel: "Flywheel burn",
  arweave_top_up: "Arweave credits bought",
  metadata_upload: "Permanent metadata",
  reward_sale: "Reward Tax sold for holders",
  graduation_fee: "Graduation Fee, kept from a Creator's share",
  holder_dividend: "Creator Earnings paid to holders",
  creator_burn: "Creator Earnings bought back and burned",
  creator_liquidity: "Creator Earnings added as liquidity",
  rebate: "Volume Rebate paid to a trader",
  burn_liquidity: "Burn added as locked liquidity",
  flywheel_liquidity: "Flywheel added as locked liquidity",
  reward_burn: "Reward Tax burned",
  // A Reward Launch's Reward Liquidity (#214) and a Liquidity Launch's whole tax (#215) share the kind, and an entry
  // does not say which coin it is, so the row names neither type: a coin's own tax, added to its pool.
  reward_liquidity: "Coin tax added as locked liquidity",
  // On an EVM chain (#254): Credits the hook recorded in each trade, paid out by a Payout Call, and what the Tax Vault
  // and the Creator Earnings Destinations did with a coin's tax and earnings.
  creator_credit: "Creator share paid from Credits",
  referrer_fee: "Referrer Fee paid from Credits",
  support_liquidity: "Coin tax added as Support Liquidity",
  earnings_applied: "Creator Earnings handed to their destination",
  burn_funded: "Given to a coin's burn",
  support_funded: "Given to a coin's Support Liquidity",
  funded_burn: "Given Quote Asset bought back and burned",
  funded_liquidity: "Given Quote Asset added as Support Liquidity",
  burn_carry: "Burn budget carried to Solana",
  reward_claim: "Holder Reward paid to a holder",
  dividend_claim: "Holder Dividend paid to a holder",
};

/** Entries that move revenue out of the operations wallet rather than into it. */
const OUT = new Set<LedgerKind>(["sweep", "creator_forward", "holder_dividend", "arweave_top_up", "metadata_upload", "rebate", "creator_credit", "referrer_fee"]);

/** An EVM chain's entries that were never platform revenue (#254): a coin's own tax and earnings, at work for that coin. */
const NEITHER = new Set<LedgerKind>(["support_liquidity", "earnings_applied", "burn_funded", "support_funded", "funded_burn", "funded_liquidity", "burn_carry", "reward_claim", "dividend_claim"]);

/**
 * A buyback that names its coin on both entries: a Creator's (ADR 0011), which burns what it buys or adds it to the
 * pool, and the Burn's or the Flywheel's addition to a pool (#184). Two entries of one transaction.
 */
const BUYBACK = new Set<LedgerKind>(["creator_burn", "creator_liquidity", "burn_liquidity", "flywheel_liquidity"]);

/** An entry in the coin it names rather than in a Quote Asset: the coins a Reward Sale sold, or a buyback burned or added. */
const inItsCoin = (e: LedgerEntry) => e.launch?.mint === e.asset.mint;

/**
 * A buyback's second entry: the coins it burned or added to the pool. They were bought and gone in the one
 * transaction, so they are a count beside the money spent, neither revenue in nor revenue out. So is a Reward Burn
 * (#183): the holders' tax a coin burns instead of paying out, which was never revenue.
 */
const isCoinCount = (e: LedgerEntry) => (BUYBACK.has(e.kind) && inItsCoin(e)) || e.kind === "reward_burn" || e.kind === "reward_liquidity" || NEITHER.has(e.kind);

/**
 * A Reward Sale is two entries: the coins that left the wallet, and the Quote Asset that came in (the holders' pot, not
 * revenue). A buyback is two as well: the Quote Asset that left the wallet, and the coins it burned or added.
 */
const isOut = (e: LedgerEntry) => OUT.has(e.kind) || (e.kind === "reward_sale" && inItsCoin(e)) || (BUYBACK.has(e.kind) && !inItsCoin(e));

/** Where an entry's money came from, in words: every curve pools its Platform Fee in one vault per Quote Asset. */
function origin(e: LedgerEntry, platform: PlatformInfo) {
  if (e.kind === "sweep") return "From the operations wallet";
  // A Creator's page is their own; the wallet a forward reached is public on the explorer. So is the trader's a Volume
  // Rebate was paid to (ADR 0021): one entry per wallet a payment paid.
  if (e.kind === "creator_forward" || e.kind === "rebate")
    return <>To <Address value={e.destination} platform={platform} /></>;
  if (e.kind === "arweave_top_up") return "SOL to ArDrive Turbo";
  if (e.kind === "metadata_upload")
    return e.launch ? <>Uploaded for <Link href={`/coin/${e.launch.mint}`}>{e.launch.symbol}</Link>, in credits</> : "Uploaded, in credits";
  if (e.kind === "reward_sale") return e.launch ? <>For the holders of <Link href={`/coin/${e.launch.mint}`}>{e.launch.symbol}</Link></> : "For holders";
  // Nothing moved: the Creator's share of what was already collected becomes the platform's, against the graduation.
  if (e.kind === "graduation_fee") return e.launch ? <>Out of the Creator&apos;s earnings on <Link href={`/coin/${e.launch.mint}`}>{e.launch.symbol}</Link></> : "Out of a Creator's earnings";
  // A Creator's share that went where they pointed it at launch instead of their wallet (ADR 0011).
  if (e.kind === "holder_dividend") return e.launch ? <>To the holders of <Link href={`/coin/${e.launch.mint}`}>{e.launch.symbol}</Link></> : "To a coin's holders";
  if (e.kind === "creator_burn") {
    if (!e.launch) return "Bought back and burned";
    return inItsCoin(e)
      ? <>Burned, every coin of <Link href={`/coin/${e.launch.mint}`}>{e.launch.symbol}</Link> it bought</>
      : <>Spent buying <Link href={`/coin/${e.launch.mint}`}>{e.launch.symbol}</Link> in its own market</>;
  }
  if (e.kind === "creator_liquidity") {
    if (!e.launch) return "Added to a pool, locked";
    return inItsCoin(e)
      ? <>Added to the pool of <Link href={`/coin/${e.launch.mint}`}>{e.launch.symbol}</Link>, locked for good</>
      : <>Spent buying <Link href={`/coin/${e.launch.mint}`}>{e.launch.symbol}</Link> and pairing it, into its pool</>;
  }
  // The platform's own budgets pointed at protocol-owned liquidity (#184): the SOL out, then the coins into the position.
  if (e.kind === "burn_liquidity" || e.kind === "flywheel_liquidity") {
    if (!e.launch) return "Added to a pool, locked";
    return inItsCoin(e)
      ? <>Added to the pool of <Link href={`/coin/${e.launch.mint}`}>{e.launch.symbol}</Link>, locked for good</>
      : <>Spent buying <Link href={`/coin/${e.launch.mint}`}>{e.launch.symbol}</Link> and pairing it, into its pool</>;
  }
  if (e.kind === "reward_burn")
    return e.launch ? <>Burned from the holders&apos; tax of <Link href={`/coin/${e.launch.mint}`}>{e.launch.symbol}</Link>, not paid out</> : "Burned from a coin's Reward Tax";
  // The Reward Liquidity (#214): the tax a coin keeps for its pool, part sold for the Quote Asset half and the pair
  // added to the pool, locked. A Reward Launch's share of its holders' tax or a Liquidity Launch's whole tax (#215):
  // the entry does not say which, so the words fit both. Never revenue, so every entry is a count.
  if (e.kind === "reward_liquidity") {
    if (!e.launch) return "Added to a pool from a coin's own tax, locked";
    const coin = <Link href={`/coin/${e.launch.mint}`}>{e.launch.symbol}</Link>;
    if (!inItsCoin(e)) return <>Paired from the tax of {coin}, into its pool, locked for good</>;
    // The first entry is the sale; the second and third went into the locked position.
    return e.index === 0
      ? <>Sold from the tax of {coin} for the other half of the pair</>
      : <>Added from the tax of {coin} to its pool, locked for good</>;
  }
  if (e.kind === "burn" || e.kind === "flywheel")
    return e.launch ? <>Bought and burned <Link href={`/coin/${e.launch.mint}`}>{e.launch.symbol}</Link></> : "Bought and burned";
  if (e.launch) return <>From <Link href={`/coin/${e.launch.mint}`}>{e.launch.symbol}</Link></>;
  return "From every curve";
}

const WSOL_MINT = "So11111111111111111111111111111111111111112";

/**
 * Newest transaction first, as the Ledger lists them; within one transaction, SOL first and then by ticker. A pool pays
 * out its two tokens in the order of their mint addresses, which says nothing to a reader.
 */
function inReadingOrder(entries: LedgerEntry[]) {
  const position = new Map<string, number>();
  entries.forEach((e) => position.set(e.signature, position.get(e.signature) ?? position.size));
  const rank = (e: LedgerEntry) => (e.asset.mint === WSOL_MINT ? "" : quoteTicker(e.asset));
  return [...entries].sort((a, b) => position.get(a.signature)! - position.get(b.signature)! || rank(a).localeCompare(rank(b), "en"));
}

/** The Ledger, newest first, a page at a time: every movement of platform revenue with its transaction. */
export function LedgerList({ initial, platform }: { initial: LedgerPage; platform: PlatformInfo }) {
  const [entries, setEntries] = useState(initial.entries);
  const [next, setNext] = useState(initial.next);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function older() {
    setLoading(true);
    setError(null);
    try {
      const page = await listLedger(next);
      setEntries((shown) => [...shown, ...page.entries]);
      setNext(page.next);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <section className={`card ${styles.card}`} aria-labelledby="ledger-title">
      <h2 id="ledger-title" className={`t-h3 ${styles.title}`}>Ledger</h2>
      <ol className={styles.entries}>
        {inReadingOrder(entries).map((e) => (
          <li key={`${e.signature}.${e.index}`} className={isOut(e) || isCoinCount(e) ? styles.out : undefined}>
            <span className={styles.kind}>{KIND[e.kind]}</span>
            <span className={styles.amount}>
              {isCoinCount(e) ? "" : isOut(e) ? "−" : "+"}
              <span className="mono">{formatUnits(e.amount, e.asset.decimals, e.asset.decimals)}</span> {quoteTicker(e.asset)}
            </span>
            <span className={styles.origin}>{origin(e, platform)}</span>
            <a className={styles.tx} href={explorerUrl("tx", e.signature, platform)} target="_blank" rel="noreferrer" title="View transaction">
              <time dateTime={e.time}>{formatUtc(e.time)}</time>
            </a>
          </li>
        ))}
      </ol>
      {error && <p className={styles.error} role="alert">{error}</p>}
      {next && (
        <button type="button" className={`button button-ghost ${styles.more}`} onClick={() => void older()} disabled={loading} aria-busy={loading}>
          {loading ? "Loading…" : "Show older entries"}
        </button>
      )}
    </section>
  );
}
