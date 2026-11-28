"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { EvmCreatorLockStatus, EvmGraduationHold, EvmLaunchOptions, LaunchSummary, LaunchTrust, PlatformInfo, Trade, TradeSide } from "@launchpad/contract";
import { getEvmCreatorLock, getEvmGraduation, getLaunch, getTrust, listTrades } from "@/lib/api";
import { quotePriceShown, quoteTicker, type ExplorerTarget } from "@/lib/format";
import { Change } from "./Change";
import { CoinChart, idle } from "./CoinChart";
import { Title, type CoinLink } from "./CoinMarket";
import { EmptyState } from "./EmptyState";
import { EvmCoinFacts } from "./EvmCoinFacts";
import { EvmCreatorLockCard } from "./EvmCreatorLockCard";
import { EvmGraduation } from "./EvmGraduation";
import { EvmTradePanel } from "./EvmTradePanel";
import { EvmTrustCard, EvmTrustMarks } from "./EvmTrust";
import { Price } from "./Price";
import { TradeHistory } from "./TradeHistory";
import styles from "./CoinMarket.module.css";

const REFRESH_MS = 4_000;
/** The trust figures, the Creator Lock and Graduation (outside a running hold) are read less often, and right after the visitor trades. */
const SLOW_REFRESH_MS = 12_000;

/**
 * The live part of a coin's page for a coin on an EVM chain (#253, #256), a sibling of `CoinMarket` on the same grid:
 * the title row with the trust marks (which open the "Before you buy" card), the price and the day's change; the
 * Creator's claim of their Creator Lock, shown to the Creator's wallet alone; the chart with its marks and the
 * Graduation strip under it, the trades, and beside them the trade panel with the coin's facts under it, all kept up to
 * date from the indexed trades and the chain. While a Graduation Hold runs, Graduation is read with every refresh.
 * Holders are not counted on an EVM chain yet, so there is no holders tab. A Stock Token's prices are shown through its
 * multiplier in force.
 */
export function EvmCoinMarket({
  initial, platform, chain, options, links, initialTrades, renderedAt, referrer = null, initialTrust = null, initialLock = null, initialGraduation = null,
}: {
  initial: LaunchSummary;
  platform: PlatformInfo;
  /** The coin's chain: its name in full, and its block explorer, where every address and transaction links. */
  chain: { name: string; explorer: string };
  /** What the chain offers, read by the API from its contracts; null when it could not be read just now, and the page then shows the coin without a way to trade it. */
  options: EvmLaunchOptions | null;
  links: CoinLink[];
  initialTrades: Trade[];
  /** The server's clock at render, so relative trade times hydrate to the same text. */
  renderedAt: number;
  /** From the page's `?ref=` link: the address credited the Referrer Fee on the visitor's trades. */
  referrer?: string | null;
  /** Null when the API couldn't answer at render; the marks retry. */
  initialTrust?: LaunchTrust | null;
  /** The coin's Creator Lock as its contract had it at render; null for a coin without one, or when it couldn't be read. */
  initialLock?: EvmCreatorLockStatus | null;
  /** Where the price stands against the Graduation Target at render; null when it couldn't be read. */
  initialGraduation?: EvmGraduationHold | null;
}) {
  const [launch, setLaunch] = useState(initial);
  const [trades, setTrades] = useState(initialTrades);
  const [now, setNow] = useState(renderedAt);
  const [trust, setTrust] = useState(initialTrust);
  const [lockStatus, setLockStatus] = useState(initialLock);
  const [graduation, setGraduation] = useState(initialGraduation);
  const [trustOpen, setTrustOpen] = useState(false);
  const [sideRequest, setSideRequest] = useState<{ side: TradeSide; seq: number } | null>(null);
  const chartPoll = useRef<() => Promise<void>>(idle);
  const trustBox = useRef<HTMLDivElement>(null);
  const tradeBox = useRef<HTMLDivElement>(null);
  const quote = quoteTicker(launch.quote);
  // A Stock Token's price is shown as a wallet shows its amounts: through its multiplier in force.
  const price = launch.market.price === null ? null : quotePriceShown(launch.market.price, launch.quote);
  // A hold is running: Graduation is read with every refresh, so the hour held moves on the page as it does on the chain.
  const holding = graduation !== null && graduation.atOrAbove && graduation.graduatedAt === null;
  const explorer: ExplorerTarget = { cluster: platform.cluster, rpcUrl: platform.rpcUrl, explorer: chain.explorer };
  // Every coin of an EVM chain's Launch Shape has 18 decimals; the chain's own figure is used whenever it was read.
  const coinDecimals = options?.decimals ?? 18;

  const refresh = useCallback(async () => {
    try {
      const [l, t, g] = await Promise.all([
        getLaunch(launch.mint), listTrades(launch.mint), holding ? getEvmGraduation(launch.mint).catch(() => undefined) : undefined, chartPoll.current(),
      ]);
      if (l) setLaunch(l);
      setTrades(t.trades);
      if (g) setGraduation(g);
    } catch {
      // keep showing the last good data; the next tick retries
    }
    setNow(Date.now());
  }, [launch.mint, holding]);

  const locked = launch.creatorLock !== null;
  const refreshSlow = useCallback(async () => {
    const [t, l, g] = await Promise.allSettled([
      getTrust(launch.mint),
      locked ? getEvmCreatorLock(launch.mint) : Promise.resolve(null),
      getEvmGraduation(launch.mint),
    ]);
    // Keep showing the last good figures; the next tick retries whichever failed.
    if (t.status === "fulfilled") setTrust(t.value);
    if (l.status === "fulfilled" && l.value) setLockStatus(l.value);
    if (g.status === "fulfilled" && g.value) setGraduation(g.value);
  }, [launch.mint, locked]);
  // The Creator Lock's mark: its terms from the coin, its stage from its contract once read.
  const lock = launch.creatorLock ? { terms: launch.creatorLock, status: lockStatus ?? null } : null;

  useEffect(() => {
    const id = setInterval(refresh, REFRESH_MS);
    return () => clearInterval(id);
  }, [refresh]);

  useEffect(() => {
    const id = setInterval(refreshSlow, SLOW_REFRESH_MS);
    return () => clearInterval(id);
  }, [refreshSlow]);

  // The trust card closes as a menu does: on Escape, or a press anywhere outside it and its marks.
  useEffect(() => {
    if (!trustOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setTrustOpen(false);
    const onPress = (e: PointerEvent) => {
      if (!trustBox.current?.contains(e.target as Node)) setTrustOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPress);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPress);
    };
  }, [trustOpen]);

  /** The phone's bar: the panel takes the side and scrolls into view under the header. */
  function goTrade(side: TradeSide) {
    setSideRequest({ side, seq: Date.now() });
    tradeBox.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  return (
    <>
      <header className={styles.head}>
        <Title launch={launch} quote={quote} links={links} />
        <div className={styles.trust} ref={trustBox}>
          <button type="button" className={styles.marks} aria-expanded={trustOpen} aria-controls="trust-panel" onClick={() => setTrustOpen((o) => !o)}>
            <span className="visually-hidden">Before you buy: </span>
            <EvmTrustMarks trust={trust} lock={lock}>
              <svg viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={styles.chevron}>
                <path d="m2.5 4.5 3.5 3.5 3.5-3.5" />
              </svg>
            </EvmTrustMarks>
          </button>
          {trustOpen && (
            <div id="trust-panel" className={styles.trustPanel}>
              <EvmTrustCard trust={trust} lock={lock} chainName={chain.name} />
            </div>
          )}
        </div>
        <p className={styles.price}>
          {price === null ? (
            <span className={styles.noPrice}>No price yet</span>
          ) : (
            <>
              <Price value={price} /> <span className={styles.unit}>{quote}</span>
            </>
          )}
          <Change value={launch.market.change24h} className={styles.change} />
        </p>
      </header>

      {/* The Creator's claim, shown to the Creator's own wallet alone; the card draws nothing for anyone else. */}
      {lockStatus && (
        <EvmCreatorLockCard
          lock={lockStatus} symbol={launch.symbol} coinDecimals={coinDecimals} options={options} explorer={explorer}
          onClaimed={async () => {
            await refreshSlow();
          }}
        />
      )}

      <div className={`grid ${styles.market}`}>
        <div className={`col-8 ${styles.main}`}>
          <div className={styles.chart}>
            <CoinChart launch={launch} quote={quote} poll={chartPoll} hasTrades={trades.length > 0} coinDecimals={coinDecimals} />
          </div>
          <div className={styles.progress}>
            <EvmGraduation hold={graduation} quote={launch.quote} graduatedAt={launch.graduation?.graduatedAt ?? null} />
          </div>
          {/* The tab is the panel's title, as on every coin's page: the panel keeps its heading for its region's name, unseen. */}
          <div className={`card ${styles.tabs}`}>
            <div className={styles.tabBar} role="tablist" aria-label="Activity">
              <button type="button" role="tab" aria-selected>Trades</button>
            </div>
            <div className={styles.tabPanel} role="tabpanel">
              <TradeHistory
                trades={trades} symbol={launch.symbol} quote={launch.quote} platform={explorer} now={now} graduation={null} headingHidden
                coinDecimals={coinDecimals}
              />
            </div>
          </div>
        </div>
        <div className={`col-4 ${styles.side}`}>
          <div className={styles.trade} ref={tradeBox}>
            {options ? (
              <EvmTradePanel launch={launch} options={options} platform={platform} referrer={referrer} sideRequest={sideRequest} onTraded={() => void Promise.all([refresh(), refreshSlow()])} />
            ) : (
              <EmptyState title="Trading can't be read just now">This coin&apos;s chain did not answer, so the trade panel is away for the moment. Reload the page to try again.</EmptyState>
            )}
          </div>
          <div className={styles.facts}>
            <EvmCoinFacts launch={launch} chainName={chain.name} explorer={explorer} renderedAt={renderedAt} />
          </div>
        </div>
      </div>

      {/* The phone's Buy / Sell bar, above the site's tab bar: each button brings the trade panel up on its side. */}
      {options && (
        <div className={styles.tradeBar} data-trade-bar>
          <button type="button" className={`button button-primary ${styles.barBuy}`} onClick={() => goTrade("buy")}>Buy</button>
          <button type="button" className="button button-ghost" onClick={() => goTrade("sell")}>Sell</button>
        </div>
      )}
    </>
  );
}
