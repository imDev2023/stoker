"use client";
// A holder's own claim on an EVM Reward Round (#255, ADR 0029): the Keeper pushes every claim after the Round Delay,
// and a holder may always send its own, with the transaction the API published for it. Inside the delay it says when it
// opens; the payment always goes to the holder, whoever sends it.
import { useState } from "react";
import type { EvmRewardClaims } from "@launchpad/contract";
import { useEvmWallet } from "./EvmWalletProvider";

type Claim = EvmRewardClaims["claims"][number];

export function EvmRewardClaim({ claim, opensAt }: { claim: Claim; opensAt: string | null }) {
  const evm = useEvmWallet();
  const [state, setState] = useState<{ sending: boolean; hash: string | null; error: string | null }>({ sending: false, hash: null, error: null });
  const open = claim.payableAt !== null && Date.parse(claim.payableAt) <= Date.now();
  if (claim.status === "paid") return null;
  // The claim landed: said in its place until the Indexer has read it and the row says paid (#257: the line ended in "·").
  if (state.hash) return <span data-claim="sent">claimed</span>;
  if (!open) return <span data-claim="waits">opens {opensAt}</span>;
  if (!evm?.connected) return <span data-claim="connect">connect a wallet to claim it yourself</span>;
  const send = async () => {
    setState({ sending: true, hash: null, error: null });
    try {
      if ((await evm.readChainId()) !== claim.transaction.chainId) throw new Error("Switch your wallet to the coin's chain first.");
      const hash = await evm.sendTransaction(claim.transaction);
      await evm.waitForReceipt(hash);
      setState({ sending: false, hash, error: null });
    } catch (e) {
      setState({ sending: false, hash: null, error: (e as Error).message });
    }
  };
  return (
    <>
      <button type="button" className="button button-ghost" disabled={state.sending} onClick={send}>
        {state.sending ? "Claiming" : "Claim it yourself"}
      </button>
      {state.error && <span role="alert">{state.error}</span>}
    </>
  );
}
