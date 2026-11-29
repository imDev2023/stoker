import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { Chain, EvmChain, EvmQuoteAsset } from "@launchpad/contract";
import { getEvmQuoteAsset, getPlatform, getQuoteAsset, listChains, listLaunches, listLaunchQuotes } from "@/lib/api";
import { assetKind, CATEGORY_NOTES, evmAssetKind, evmAssetNote, formatUsd, graduationInWords, marketNote, marketTitle, tokenProgramName } from "@/lib/assets";
import { CHAIN_NAMES, evmChainsOf } from "@/lib/chains";
import { isSol, multiplierWords, quotePriceShown, quoteTicker } from "@/lib/format";
import { breadcrumbList, pageMeta } from "@/lib/meta";
import { siteOrigin } from "@/lib/origin";
import { visitorChains } from "@/lib/visitorChains";
import { Address } from "@/components/Address";
import { CoinTable } from "@/components/CoinTable";
import { CopyButton } from "@/components/CopyButton";
import { EmptyState } from "@/components/EmptyState";
import { JsonLd } from "@/components/JsonLd";
import { MarketChart } from "@/components/MarketChart";
import { Price } from "@/components/Price";
import { QuoteLabelList } from "@/components/QuoteLabels";
import { QuoteLogo } from "@/components/QuoteLogo";
import { RelativeTime } from "@/components/RelativeTime";
import styles from "./page.module.css";

type Props = { params: Promise<{ mint: string }> };

const COINS_SHOWN = 8;

/** An asset on an EVM chain is named by its contract's address, which no Solana mint can be taken for: base58 has no 0. */
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/** The asset at an address on the first EVM chain the visitor is shown that lists it (#256); null where none does. */
async function shownEvmAsset(address: string, chains: readonly Chain[]): Promise<{ chain: EvmChain; quote: EvmQuoteAsset } | null> {
  for (const chain of evmChainsOf(chains)) {
    const quote = await getEvmQuoteAsset(chain, address).catch(() => null);
    if (quote) return { chain, quote };
  }
  return null;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { mint } = await params;
  if (EVM_ADDRESS.test(mint)) {
    const found = await shownEvmAsset(mint, await visitorChains());
    if (!found) return pageMeta({ path: `/assets/${mint}`, title: "Asset not found", index: false });
    const ticker = quoteTicker(found.quote);
    return pageMeta({
      path: `/assets/${found.quote.mint}`,
      title: `${ticker} as a Quote Asset on ${CHAIN_NAMES[found.chain]}`,
      description: `Launch a coin on ${CHAIN_NAMES[found.chain]} priced in ${ticker}: its terms, the coins paired with it, and what its issuer can do with it.`,
    });
  }
  const quote = await getQuoteAsset(mint).catch(() => null);
  if (!quote) return pageMeta({ path: `/assets/${mint}`, title: "Asset not found", index: false });
  const ticker = quoteTicker(quote);
  return pageMeta({
    path: `/assets/${quote.mint}`,
    title: `${ticker} as a Quote Asset`,
    description: `Launch a coin priced in ${ticker}: its price, what a coin raises to graduate, and what is known about it.`,
  });
}

/**
 * One Quote Asset (ADR 0010, reworked in #135): the facts a Creator or trader checks before pairing with it in one
 * definition list, TradingView's chart of the market behind it when one is known (#124), the coins already paired
 * with it as the board lists them, and under "Further information" what its mint and the token list say about it,
 * the one place on the site those facts sit beside its name. "Stoke a coin paired with X" is the page's one action.
 */
export default async function AssetPage({ params }: Props) {
  const { mint } = await params;
  if (EVM_ADDRESS.test(mint)) return <EvmAssetPage address={mint} />;
  const quote = await getQuoteAsset(mint);
  if (!quote) notFound();
  const chains = await visitorChains();
  const [platform, paired, inUse] = await Promise.all([
    getPlatform(),
    listLaunches({ chains, quote: mint, sort: "market_cap", limit: COINS_SHOWN }),
    listLaunchQuotes(chains),
  ]);
  const ticker = quoteTicker(quote);
  const origin = await siteOrigin();
  const coins = inUse.quotes.find((q) => q.mint === mint)?.launches ?? 0;
  const target = graduationInWords(quote);
  const now = Date.now();
  // The name and the kind under the title, each once: SOL's name is its kind ("Solana"), so it is not said twice.
  const kind = assetKind(quote);
  const name = quote.name && quote.name.toLowerCase() !== quote.symbol?.toLowerCase() ? quote.name : null;
  const subtitle = [name, kind].filter((s, i, all) => s && all.indexOf(s) === i).join(" · ");

  return (
    <article className={`shell ${styles.page}`}>
      <JsonLd data={breadcrumbList(origin, [["Home", "/"], ["Assets", "/assets"], [ticker, `/assets/${quote.mint}`]])} />
      <header className={styles.head}>
        <QuoteLogo quote={quote} size={64} />
        <div className={styles.titles}>
          <h1 className={`t-h1 ${styles.ticker}`}>{ticker}</h1>
          <p className={styles.name}>{subtitle}</p>
          <p className={styles.note}>{CATEGORY_NOTES[quote.category]}</p>
        </div>
        <div className={styles.action}>
          {quote.launchable ? (
            <Link href={`/launch?quote=${quote.mint}`} className="button button-primary">Stoke a coin paired with {ticker}</Link>
          ) : (
            <p className={styles.reason}>{quote.reason}</p>
          )}
        </div>
      </header>

      <dl className={`card ${styles.facts}`} aria-label={`${ticker} facts`}>
        <div>
          <dt>Price</dt>
          <dd>
            {quote.price ? (
              <>
                <span className="mono">{quote.price.usd ? formatUsd(quote.price.usd) : <><Price value={Number(quote.price.sol)} /> SOL</>}</span>
                {quote.price.usd && !isSol(quote) && <span className={styles.aside}><Price value={Number(quote.price.sol)} /> SOL</span>}
                {/* Priced when the registry last read the market; a reading older than an hour is marked, so nobody trusts it unawares. */}
                <span className={styles.aside} data-priced>priced <RelativeTime iso={quote.price.at} now={now} staleAfter={3600} /></span>
              </>
            ) : (
              "No reliable price"
            )}
          </dd>
        </div>
        <div>
          <dt>A coin graduates at</dt>
          <dd>
            {target ? (
              <>
                <span className="mono">{target.amount}</span>
                {/* The target is set in SOL and converted; for SOL itself there is nothing to convert. */}
                {!isSol(quote) && <span className={styles.aside}>worth {target.sol} when set</span>}
              </>
            ) : (
              "No Graduation Target without a price"
            )}
          </dd>
        </div>
        <div>
          <dt>Coins paired with {ticker}</dt>
          <dd>
            <span className="mono">{coins.toLocaleString("en-US")}</span>
            {coins > 0 && <Link href={`/coins?quote=${quote.mint}`} className={styles.factLink}>See them on the board</Link>}
          </dd>
        </div>
        <div>
          <dt>Referral share</dt>
          <dd>
            {quote.referralShare.allowed ? (
              <>Allowed: a referred curve trade pays its referrer a share on-chain, at the rate on the <Link href="/fees">Fees page</Link></>
            ) : (
              "None: this asset's Raydium config allows no share fee"
            )}
          </dd>
        </div>
        <div>
          <dt>Token program</dt>
          <dd>
            {tokenProgramName(quote.tokenProgram)}
            <span className={styles.aside}>{quote.decimals} decimals</span>
          </dd>
        </div>
        {([["Mint", quote.mint], ["Raydium GlobalConfig", quote.globalConfig]] as const).map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>
              <Address value={value} platform={platform} />
              <CopyButton value={value} label={`Copy ${label.toLowerCase()}`} />
            </dd>
          </div>
        ))}
      </dl>

      {quote.market && (
        <section className={`card ${styles.card}`} aria-labelledby="market-title">
          <h2 id="market-title" className={`t-h3 ${styles.cardTitle}`}>{marketTitle(quote.market)}</h2>
          <p className={styles.cardNote}>{marketNote(ticker, quote.category)}</p>
          <MarketChart market={quote.market} />
        </section>
      )}

      <section className={styles.coins} aria-labelledby="paired-coins-title">
        <div className={styles.coinsHead}>
          <h2 id="paired-coins-title" className={`t-h3 ${styles.cardTitle}`}>Coins priced in {ticker}</h2>
          {coins > paired.launches.length && (
            <Link href={`/coins?quote=${quote.mint}`} className={styles.factLink}>All {coins.toLocaleString("en-US")} coins</Link>
          )}
        </div>
        {paired.launches.length === 0 ? (
          <EmptyState
            title={quote.launchable ? `Be the first to pair a coin with ${ticker}` : `Coins paired with ${ticker} appear here`}
            action={quote.launchable ? <Link href={`/launch?quote=${quote.mint}`} className="button button-primary">Stoke a coin paired with {ticker}</Link> : undefined}
          >
            {quote.launchable ? `None yet. The first coin paired with ${ticker} could be yours.` : `None yet: ${ticker} cannot be launched against today.`}
          </EmptyState>
        ) : (
          <CoinTable launches={paired.launches} now={now} platform={platform} label={`Coins paired with ${ticker}`} />
        )}
      </section>

      <section className={`card ${styles.card}`} aria-labelledby="further-title">
        <h2 id="further-title" className={`t-h3 ${styles.cardTitle}`}>Further information</h2>
        <p className={styles.cardNote}>
          What {ticker}&apos;s mint and the token list say about it, read again at every Quote Registry refresh. Each fact informs a Creator or
          trader; none stops a launch or a trade.
        </p>
        <QuoteLabelList quote={quote} />
      </section>

      <Link href="/assets" className={`button button-ghost ${styles.back}`}>All assets</Link>
    </article>
  );
}

/**
 * One Quote Asset on an EVM chain (#256, ADR 0028), in the Solana page's shape: its name, its kind ("Stock Token" for a
 * Stock Token and nothing else) and its chain in plain text; its Listing (the start price and the Graduation multiple),
 * a Stock Token's multiplier in force, through which every amount is shown, and its contract on the chain's explorer;
 * the coins paired with it; and under "Further information" its Quote Risk Labels, the issuer's powers among them.
 * An asset no EVM chain the visitor is shown lists is a 404.
 */
async function EvmAssetPage({ address }: { address: string }) {
  const chains = await visitorChains();
  const found = await shownEvmAsset(address, chains);
  if (!found) notFound();
  const { chain, quote } = found;
  const [platform, paired, inUse, chainList] = await Promise.all([
    getPlatform(),
    listLaunches({ chains, chain, quote: quote.mint, sort: "market_cap", limit: COINS_SHOWN }),
    listLaunchQuotes(chains, chain),
    listChains().catch(() => null),
  ]);
  const chainName = chainList?.chains.find((c) => c.chain === chain)?.name ?? CHAIN_NAMES[chain];
  const explorer = chainList?.chains.find((c) => c.chain === chain)?.explorer ?? null;
  const ticker = quoteTicker(quote);
  const origin = await siteOrigin();
  const coins = inUse.quotes.find((q) => q.chain === chain && q.mint.toLowerCase() === quote.mint.toLowerCase())?.launches ?? 0;
  const now = Date.now();
  const kind = evmAssetKind(quote);
  const name = quote.name && quote.name.toLowerCase() !== quote.symbol?.toLowerCase() ? quote.name : null;
  const subtitle = [name, kind, chainName].filter((s, i, all) => s && all.indexOf(s) === i).join(" · ");
  const multiplier = multiplierWords(quote);
  const launchHref = `/launch?chain=${chain}&quote=${quote.mint}`;
  const boardHref = `/coins?chain=${chain}&quote=${quote.mint}`;

  return (
    <article className={`shell ${styles.page}`}>
      <JsonLd data={breadcrumbList(origin, [["Home", "/"], ["Assets", "/assets"], [ticker, `/assets/${quote.mint}`]])} />
      <header className={styles.head}>
        <QuoteLogo quote={quote} size={64} />
        <div className={styles.titles}>
          <h1 className={`t-h1 ${styles.ticker}`}>{ticker}</h1>
          <p className={styles.name}>{subtitle}</p>
          <p className={styles.note}>{evmAssetNote(quote, chainName)}</p>
        </div>
        <div className={styles.action}>
          <Link href={launchHref} className="button button-primary">Stoke a coin paired with {ticker}</Link>
        </div>
      </header>

      <dl className={`card ${styles.facts}`} aria-label={`${ticker} facts`}>
        <div>
          <dt>Chain</dt>
          <dd>{chainName}</dd>
        </div>
        <div>
          <dt>A coin starts at</dt>
          <dd>
            <span className="mono"><Price value={quotePriceShown(quote.listing.startPrice, quote)} /> {ticker}</span>
            <span className={styles.aside}>a coin, the Listing&apos;s start price</span>
          </dd>
        </div>
        <div>
          <dt>A coin graduates at</dt>
          <dd>
            <span className="mono"><Price value={quotePriceShown(quote.listing.startPrice * quote.listing.graduationMultiple, quote)} /> {ticker}</span>
            <span className={styles.aside}>{quote.listing.graduationMultiple.toLocaleString("en-US")} times the start price, held for one hour</span>
          </dd>
        </div>
        {multiplier !== null && (
          <div data-multiplier={quote.multiplier}>
            <dt>Multiplier in force</dt>
            <dd>
              <span className="mono">{multiplier}</span>
              <span className={styles.aside}>Amounts are shown through its multiplier in force, {multiplier}, as a wallet shows them.</span>
            </dd>
          </div>
        )}
        <div>
          <dt>Coins paired with {ticker}</dt>
          <dd>
            <span className="mono">{coins.toLocaleString("en-US")}</span>
            {coins > 0 && <Link href={boardHref} className={styles.factLink}>See them on the board</Link>}
          </dd>
        </div>
        <div>
          <dt>Decimals</dt>
          <dd>{quote.decimals}</dd>
        </div>
        {!quote.native && (
          <div>
            <dt>Contract</dt>
            <dd>
              {quote.explorer ? (
                <a className="mono" href={quote.explorer} target="_blank" rel="noreferrer" title={quote.mint}>{`${quote.mint.slice(0, 4)}…${quote.mint.slice(-4)}`}</a>
              ) : explorer ? (
                <Address value={quote.mint} platform={{ cluster: platform.cluster, rpcUrl: platform.rpcUrl, explorer }} />
              ) : (
                <Address value={quote.mint} />
              )}
              <CopyButton value={quote.mint} label="Copy contract" />
            </dd>
          </div>
        )}
      </dl>

      <section className={styles.coins} aria-labelledby="paired-coins-title">
        <div className={styles.coinsHead}>
          <h2 id="paired-coins-title" className={`t-h3 ${styles.cardTitle}`}>Coins priced in {ticker}</h2>
          {coins > paired.launches.length && <Link href={boardHref} className={styles.factLink}>All {coins.toLocaleString("en-US")} coins</Link>}
        </div>
        {paired.launches.length === 0 ? (
          <EmptyState title={`Be the first to pair a coin with ${ticker}`} action={<Link href={launchHref} className="button button-primary">Stoke a coin paired with {ticker}</Link>}>
            None yet. The first coin paired with {ticker} on {chainName} could be yours.
          </EmptyState>
        ) : (
          <CoinTable launches={paired.launches} now={now} platform={platform} label={`Coins paired with ${ticker}`} />
        )}
      </section>

      <section className={`card ${styles.card}`} aria-labelledby="further-title">
        <h2 id="further-title" className={`t-h3 ${styles.cardTitle}`}>Further information</h2>
        <p className={styles.cardNote}>
          What {chainName}&apos;s Quote Registry and {ticker}&apos;s contract say about it, the issuer&apos;s powers among them. Each label informs a
          Creator or trader; none stops a launch or a trade.
        </p>
        <QuoteLabelList quote={quote} family="evm" />
      </section>

      <Link href="/assets" className={`button button-ghost ${styles.back}`}>All assets</Link>
    </article>
  );
}
