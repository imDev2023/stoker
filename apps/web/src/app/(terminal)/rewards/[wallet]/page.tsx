import type { Metadata } from "next";
import { pageMeta } from "@/lib/meta";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getEvmRewardClaims, getPlatform, getWalletRewards } from "@/lib/api";
import { CHAIN_NAMES, isEvm } from "@/lib/chains";
import { visitorChains } from "@/lib/visitorChains";
import { EvmRewardClaim } from "@/components/EvmRewardClaim";
import { explorerUrl, formatSmallAmount, formatUtc, shortAddress } from "@/lib/format";
import { countedMore, payoutWeightBps, weightMultiple } from "@/lib/holding";
import styles from "../page.module.css";
import { Address } from "@/components/Address";
import { EmptyState } from "@/components/EmptyState";

type Props = { params: Promise<{ wallet: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { wallet } = await params;
  return pageMeta({
    path: `/rewards/${wallet}`,
    title: `Rewards of ${shortAddress(wallet)}`,
    description: `Everything paid to ${shortAddress(wallet)} as a holder, from Reward Tax and from Creators' earnings, and what a round still paying out owes it.`,
  });
}

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const NATIVE = "0x0000000000000000000000000000000000000000";

/**
 * Where a holder's claim stands, in words. A round stays in the API's `delay` until the Keeper pays it, so a round whose
 * Round Delay has ended is said to be paying, with the holder's own claim beside it, never "in its Round Delay" (#257).
 */
function claimWords(c: { status: string; roundStatus: string; payableAt: string | null }) {
  if (c.status === "paid") return "paid";
  if (c.roundStatus === "cancelled") return "cancelled";
  const open = c.payableAt !== null && Date.parse(c.payableAt) <= Date.now();
  return (c.roundStatus === "delay" || c.roundStatus === "posting") && !open ? "in its Round Delay" : "paying";
}

export default async function WalletRewardsPage({ params }: Props) {
  const { wallet } = await params;
  if (EVM_ADDRESS.test(wallet)) return <EvmWalletRewards wallet={wallet} />;
  const [rewards, platform] = await Promise.all([getWalletRewards(wallet), getPlatform()]);
  if (!rewards) notFound();
  return (
    <div className={`shell ${styles.page}`}>
      <h1 className={`t-h1 ${styles.title}`}>Rewards of <Address value={rewards.wallet} /></h1>
      <p className={styles.lead}>
        Everything this wallet was paid as a holder, or is owed by a round still paying out: the Reward Tax of Reward Launches, and the
        earnings a Creator pointed at their coin&apos;s holders.{" "}
        <a href={explorerUrl("address", rewards.wallet, platform)} target="_blank" rel="noreferrer">See the wallet on the explorer</a>.
      </p>
      <section className={`card ${styles.card}`} aria-labelledby="rewards-list-title">
        <h2 id="rewards-list-title" className={`t-h3 ${styles.cardTitle}`}>Rewards</h2>
        {rewards.rewards.length === 0 ? (
          <EmptyState bare title="Rewards are paid at a round's snapshot">
            No rewards for this wallet yet. A wallet is paid when it holds at least the minimum of a coin that pays its holders at a round&apos;s snapshot.
          </EmptyState>
        ) : (
          <ul className={styles.list}>
            {rewards.rewards.map((r) => (
              <li key={`${r.round}-${r.mint}`} className={r.status === "paid" ? "" : styles.pending}>
                <span>
                  {/* A round of the Creator's earnings says so (ADR 0011); a Reward Tax round reads as it always has. */}
                  <Link href={`/coin/${r.mint}`}>{r.symbol}</Link> ·{" "}
                  <Link href={`/rewards/rounds/${r.round}`}>
                    {r.source === "earnings" ? "Creator's earnings, round of " : "round of "}
                    <time dateTime={r.roundStartedAt}>{formatUtc(r.roundStartedAt)}</time>
                  </Link>
                  {/* Diamond Hands (ADR 0022): said only where the wallet's coins counted for more than once in the round. */}
                  {countedMore(r) && <> · your coins counted <span data-weight>{weightMultiple(payoutWeightBps(r))}</span></>}
                  {r.status === "paid" && r.signature ? (
                    <>
                      {" "}·{" "}
                      <a href={explorerUrl("tx", r.signature, platform)} target="_blank" rel="noreferrer">paid</a>
                    </>
                  ) : r.status === "returned" ? (
                    " · returned to the pot"
                  ) : (
                    " · paying"
                  )}
                </span>
                <span className={`mono ${styles.amount}`}>{formatSmallAmount(r.amount, r.payout.decimals, Math.min(r.payout.decimals, 4))} {r.payout.symbol}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <Link href="/rewards" className={`button button-ghost ${styles.back}`}>Rules and lookup</Link>
    </div>
  );
}

/**
 * An EVM wallet's rewards (#255, ADR 0029), on every EVM chain this visitor is shown: each claim with its round's
 * place, the time a round in its Round Delay opens, and the claim the holder can send for itself once it has.
 */
async function EvmWalletRewards({ wallet }: { wallet: string }) {
  const chains = (await visitorChains()).filter(isEvm);
  if (chains.length === 0) notFound();
  const found = (await Promise.all(chains.map(async (chain) => ({ chain, claims: await getEvmRewardClaims(chain, wallet) })))).filter((x) => x.claims !== null);
  if (found.length === 0) notFound();
  const claims = found.flatMap((x) => x.claims!.claims);
  return (
    <div className={`shell ${styles.page}`}>
      <h1 className={`t-h1 ${styles.title}`}>Rewards of <Address value={wallet} /></h1>
      <p className={styles.lead}>
        What this wallet is owed and was paid as a holder on {found.map((x) => CHAIN_NAMES[x.chain]).join(" and ")}. A round pays nothing for its Round Delay after it is
        posted, then every holder is paid without claiming; a holder may always claim for itself.
      </p>
      <section className={`card ${styles.card}`} aria-labelledby="evm-rewards-title">
        <h2 id="evm-rewards-title" className={`t-h3 ${styles.cardTitle}`}>Rewards</h2>
        {claims.length === 0 ? (
          <EmptyState bare title="Rewards are paid at a round's snapshot">
            No rewards for this wallet yet. A wallet is paid when it holds at least the minimum of a coin that pays its holders at a round&apos;s snapshot.
          </EmptyState>
        ) : (
          <ul className={styles.list}>
            {claims.map((c) => (
              <li key={`${c.chain}-${c.round}`} className={c.status === "paid" ? "" : styles.pending} data-round={c.round}>
                <span>
                  <Link href={`/coin/${c.coin}`}>{c.symbol}</Link> · {c.source === "earnings" ? "Creator's earnings, round " : "round "}
                  {c.round} · {claimWords(c)}
                  {c.status !== "paid" && c.roundStatus !== "cancelled" && (
                    <>
                      {" "}·{" "}
                      <EvmRewardClaim claim={c} opensAt={c.payableAt ? formatUtc(c.payableAt) : null} />
                    </>
                  )}
                </span>
                <span className={`mono ${styles.amount}`}>
                  {formatSmallAmount(c.amount, c.asset.decimals, Math.min(c.asset.decimals, 4))} {c.asset.address === NATIVE ? "ETH" : shortAddress(c.asset.address)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <Link href="/rewards" className={`button button-ghost ${styles.back}`}>Rules and lookup</Link>
    </div>
  );
}
