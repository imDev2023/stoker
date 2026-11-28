"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { CreatorTierNumber, EvmChain, EvmCreatorEarnings as Earnings } from "@launchpad/contract";
import { getEvmCreatorEarnings } from "@/lib/api";
import { CHAIN_NAMES } from "@/lib/chains";
import { DESTINATION_NAMES } from "@/lib/earnings";
import { quoteAmountShown, quoteTicker } from "@/lib/format";
import { TIER_NAMES } from "@/lib/ladder";
import { CoinImage } from "./CoinImage";
import { EmptyState } from "./EmptyState";
import { useEvmWallet } from "./EvmWalletProvider";
import { QuoteLogo } from "./QuoteLogo";
import { Skeleton } from "./Skeleton";
import { WalletButton } from "./WalletButton";
import styles from "./CreatorDashboard.module.css";

const REFRESH_MS = 10_000;

/** A Creator Tier in the ladder's words where it has them. */
const tierName = (tier: number) => TIER_NAMES[tier as CreatorTierNumber] ?? `Tier ${tier}`;

/**
 * The connected EVM wallet's coins on one EVM chain, on `/creator` (#256, story 19): each coin with where its Creator
 * Earnings go, what its trades have recorded to that Destination since launch and its Creator Tier, read from the hook's
 * own book; and the Credits owed to the wallet now per Quote Asset, which the next Payout Call pays with nothing to
 * claim. A Stock Token's amounts are shown through its multiplier in force. Without an EVM wallet, its connect button.
 */
export function EvmCreatorEarnings({ chain }: { chain: EvmChain }) {
  const evm = useEvmWallet();
  const wallet = evm?.connected?.address ?? null;
  const [loaded, setLoaded] = useState<{ wallet: string; earnings: Earnings } | null>(null);
  const [failed, setFailed] = useState(false);
  const name = CHAIN_NAMES[chain];

  useEffect(() => {
    if (!wallet) return;
    const abort = new AbortController();
    const refresh = async () => {
      try {
        const earnings = await getEvmCreatorEarnings(chain, wallet, abort.signal);
        if (!abort.signal.aborted) {
          setLoaded({ wallet, earnings });
          setFailed(false);
        }
      } catch {
        // keep showing the last good data; the next tick retries
        if (!abort.signal.aborted) setFailed(true);
      }
    };
    void refresh();
    const id = setInterval(refresh, REFRESH_MS);
    return () => {
      abort.abort();
      clearInterval(id);
    };
  }, [chain, wallet]);

  // What was loaded for another wallet is not this one's.
  const own = loaded?.wallet === wallet ? loaded.earnings : null;
  const owed = own?.owed.filter((o) => o.amount !== "0") ?? [];

  return (
    <section className={styles.section} aria-labelledby={`evm-earnings-${chain}`} data-chain={chain}>
      <h2 id={`evm-earnings-${chain}`} className={`t-h2 ${styles.cardTitle}`}>On {name}</h2>
      {!wallet ? (
        <div className={`card ${styles.connect}`}>
          <p>Connect the wallet you launched with on {name} to see what your coins there have earned.</p>
          <WalletButton variant="inline" family="evm" />
        </div>
      ) : !own ? (
        failed ? (
          <EmptyState title={`${name} can't be read just now`} className={styles.lone}>What your coins there have earned did not load. It is asked again in a moment.</EmptyState>
        ) : (
          <div className={styles.lone} aria-busy="true">
            <span className="visually-hidden">Opening your earnings on {name}…</span>
            <Skeleton lines={2} height={72} />
          </div>
        )
      ) : own.coins.length === 0 ? (
        <EmptyState title={`No coin on ${name} yet`} className={styles.lone} action={<Link href="/launch" className="button button-primary">Stoke a coin</Link>}>
          This wallet hasn&apos;t launched a coin on {name}. A coin you launch there earns you a share of the Platform Fee on every trade in its own pool.
        </EmptyState>
      ) : (
        <div className={styles.layout}>
          <div className={styles.main}>
            <section className={`card ${styles.card}`} aria-labelledby={`evm-coins-${chain}`}>
              <h3 id={`evm-coins-${chain}`} className={`t-h3 ${styles.cardTitle}`}>Coins on {name}</h3>
              <ul className={styles.coins}>
                {own.coins.map((c) => (
                  <li key={c.coin}>
                    <Link href={`/coin/${c.coin}`} className={styles.coin}>
                      <CoinImage src={c.image} symbol={c.symbol} size={44} />
                      <span className={styles.coinNames}>
                        <span className={styles.coinSymbol}>{c.symbol}</span>
                        <span className={styles.coinName}>{c.name}</span>
                        <span className={styles.coinTier} data-creator-tier={c.tier}>{tierName(c.tier)}</span>
                      </span>
                      <span className={styles.coinEarned}>
                        <span>
                          <span className="mono">{quoteAmountShown(c.earned, c.quote, 6)}</span> {quoteTicker(c.quote)}
                        </span>
                        <span className={styles.earning} data-earnings={c.destination}>{DESTINATION_NAMES[c.destination]}</span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          </div>
          <aside className={styles.side}>
            <section className={`card ${styles.rule}`} aria-labelledby={`evm-owed-${chain}`}>
              <h3 id={`evm-owed-${chain}`} className={`t-h3 ${styles.cardTitle}`}>Owed to you now</h3>
              {owed.length === 0 ? (
                <p>Nothing is owed to this wallet right now.</p>
              ) : (
                <ul className={styles.coins} aria-label={`Owed to you on ${name}`}>
                  {owed.map((o) => (
                    <li key={o.quote.mint} className={styles.assetSymbol}>
                      <QuoteLogo quote={o.quote} size={20} />
                      <span className="mono">{quoteAmountShown(o.amount, o.quote, o.quote.decimals)}</span> {quoteTicker(o.quote)}
                    </li>
                  ))}
                </ul>
              )}
              <p>
                Each share is recorded as yours in the trade&apos;s own block, and paid by the next Payout Call, with nothing to claim. Every
                rate is on the <Link href="/fees">Fees page</Link>.
              </p>
            </section>
          </aside>
        </div>
      )}
    </section>
  );
}
