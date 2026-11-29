"use client";

import { useRef, useState } from "react";
import type { EvmCreatorLockStatus, EvmLaunchOptions } from "@launchpad/contract";
import { ApiRequestError, prepareEvmCreatorLockClaim } from "@/lib/api";
import { lockStage, lockTime } from "@/lib/creatorLock";
import { EvmReceiptTimeout, EvmReverted, isRejection, isShortOfFunds } from "@/lib/evmWallet";
import { explorerUrl, formatUnits, formatUtc, type ExplorerTarget } from "@/lib/format";
import { useEvmWallet } from "./EvmWalletProvider";
import { NetworkSwitch, onAnotherNetwork } from "./NetworkSwitch";
import styles from "./AirdropCard.module.css";
import own from "./CreatorLockCard.module.css";

type Step = { kind: "idle" } | { kind: "preparing" } | { kind: "signing" } | { kind: "confirming" };

/** The wallet is on another network than the coin's: nothing is sent until it has switched. */
class WrongNetwork extends Error {}

/** Why the Creator can't claim right now, in plain words; null when a claim can go ahead. */
function refusal(lock: EvmCreatorLockStatus, symbol: string) {
  if (lock.graduatedAt === null) {
    const wait = lock.terms.cliffSeconds > 0 ? ` Nothing is released for ${lockTime(lock.terms.cliffSeconds)} after that.` : "";
    return <>You can claim once {symbol} has graduated.{wait}</>;
  }
  if (lockStage(lock) === "cliff") return <>Nothing is released until <time dateTime={lock.unlockStartsAt!}>{formatUtc(lock.unlockStartsAt!)}</time>.</>;
  if (BigInt(lock.claimable) > 0n) return null;
  if (BigInt(lock.claimed) >= BigInt(lock.terms.amount)) return <>You have claimed all of it.</>;
  return <>Nothing new has been released since your last claim.</>;
}

/**
 * The Creator's own view of their Creator Lock on an EVM chain (#256, ADR 0024), a sibling of `CreatorLockCard` in its
 * styles and words, shown to the connected EVM wallet that is the lock's Creator and nobody else: what is locked for
 * them, what they have claimed and what they can claim now. The API prepares the claim and the wallet sends it as it
 * arrived (ADR 0003); a wallet on another network is asked to switch first. On an EVM chain a coin is never taxed on a
 * transfer, so what the claim pays is what reaches the wallet.
 */
export function EvmCreatorLockCard({ lock, symbol, coinDecimals, options, explorer, onClaimed }: {
  lock: EvmCreatorLockStatus;
  symbol: string;
  coinDecimals: number;
  /** The coin's chain as the API reads it, for the network switch; null when it could not be read just now. */
  options: EvmLaunchOptions | null;
  explorer: ExplorerTarget;
  onClaimed: () => Promise<void>;
}) {
  const evm = useEvmWallet();
  const connected = evm?.connected ?? null;
  const [step, setStep] = useState<Step>({ kind: "idle" });
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; hash: string } | null>(null);
  /** A claim is on its way: a second press before the first has drawn starts nothing. */
  const sending = useRef(false);
  if (!evm || !connected || connected.address.toLowerCase() !== lock.creator.toLowerCase()) return null;

  const coins = (raw: string | bigint) => formatUnits(raw.toString(), coinDecimals, 0);
  const claimable = BigInt(lock.claimable);
  const why = refusal(lock, symbol);
  const busy = step.kind !== "idle";
  const wrongNetwork = options !== null && onAnotherNetwork(connected, options.chainId);

  async function claim() {
    if (!evm || !connected || sending.current) return;
    sending.current = true;
    setError(null);
    setNotice(null);
    setStep({ kind: "preparing" });
    try {
      const prepared = await prepareEvmCreatorLockClaim(lock.coin, connected.address);
      if ((await evm.readChainId()) !== prepared.transaction.chainId) throw new WrongNetwork();
      setStep({ kind: "signing" });
      const hash = await evm.sendTransaction(prepared.transaction);
      setStep({ kind: "confirming" });
      await evm.waitForReceipt(hash);
      setNotice({ text: `Claimed ${coins(prepared.amount)} ${symbol} to your wallet.`, hash });
    } catch (e) {
      setError(
        e instanceof WrongNetwork
          ? `Your wallet is on another network. Switch it to ${options?.name ?? "the coin's chain"}, then try again.`
          : e instanceof ApiRequestError && e.message
            ? e.message
            : e instanceof EvmReverted
              ? "The claim failed on the chain, so nothing was claimed and only the network fee was charged. Try again in a moment."
              : e instanceof EvmReceiptTimeout
                ? "The claim was sent, but we lost track of it before it confirmed. Check the transaction before claiming again."
                : isRejection(e)
                  ? "You declined in your wallet, so nothing was claimed."
                  : isShortOfFunds(e)
                    ? `Your wallet doesn't have enough ${options ? `${options.native.symbol} ` : ""}for the network fee, so nothing was claimed.`
                    : "Your wallet could not send the claim, so nothing was claimed. Try again in a moment.",
      );
    }
    await onClaimed();
    setStep({ kind: "idle" });
    sending.current = false;
  }

  return (
    <section className={`card ${styles.card}`} aria-labelledby="lock-claim-title">
      <div className={`${styles.head} ${own.head}`}>
        <h2 id="lock-claim-title" className={`t-h3 ${styles.title}`}>Your Creator Lock</h2>
        <span className={`${styles.count} ${own.count}`}>
          {coins(lock.claimed)} of {coins(lock.terms.amount)} claimed
        </span>
      </div>
      <p className={styles.summary}>
        {claimable > 0n ? (
          <>You can claim <span className="mono">{coins(claimable)}</span> {symbol} now.</>
        ) : (
          <>Nothing to claim right now.</>
        )}
      </p>

      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className={styles.notice} role="status">
          {notice.text} <a href={explorerUrl("tx", notice.hash, explorer)} target="_blank" rel="noreferrer">View transaction</a>
        </p>
      )}

      {wrongNetwork && !busy && options ? (
        <NetworkSwitch name={options.name} chain={options.wallet} size="md" />
      ) : (
        <div className={styles.action}>
          <button type="button" className={`button button-primary ${styles.primary}`} onClick={() => void claim()} disabled={busy || why !== null}>
            {step.kind === "preparing"
              ? "Preparing…"
              : step.kind === "signing"
                ? "Confirm in your wallet…"
                : step.kind === "confirming"
                  ? "Claiming…"
                  : claimable > 0n
                    ? `Claim ${coins(claimable)} ${symbol}`
                    : `Claim ${symbol}`}
          </button>
          <p className={styles.hint}>{why ?? `Your wallet sends the claim and pays its network fee${options ? ` in ${options.native.symbol}` : ""}.`}</p>
        </div>
      )}
    </section>
  );
}
