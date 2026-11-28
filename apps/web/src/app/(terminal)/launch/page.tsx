import type { Metadata } from "next";
import { pageMeta } from "@/lib/meta";
import { getEvmLaunchOptions, getPlatform, listQuotes } from "@/lib/api";
import type { EvmChain } from "@launchpad/contract";
import { evmChainsOf } from "@/lib/chains";
import { visitorChains } from "@/lib/visitorChains";
import { LaunchChains } from "@/components/LaunchChains";
import { LaunchForm } from "@/components/LaunchForm";

export const metadata: Metadata = pageMeta({ path: "/launch", title: "Stoke a coin", description: "Launch a coin on Solana priced in SOL, a stablecoin, a tokenized stock or any asset Raydium quotes: its name and picture, its pair, the launch type and a first buy, in one transaction your wallet signs." });

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/** An asset's page links here with `?quote=<mint>`, so the form opens on that asset; anything else is ignored. */
function quoteFrom(params: Record<string, string | string[] | undefined>) {
  const quote = params.quote;
  return typeof quote === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(quote) ? quote : null;
}

/** An EVM asset's page links here with `?chain=<chain>&quote=<address>` (#256): the form opens on that chain and asset. */
function evmQuoteFrom(params: Record<string, string | string[] | undefined>, evm: readonly EvmChain[]) {
  const chain = evm.find((c) => c === params.chain) ?? null;
  const quote = params.quote;
  return chain && typeof quote === "string" && /^0x[0-9a-fA-F]{40}$/.test(quote) ? { chain, quote } : null;
}

/** The landing's pair picker (#133, candidate F) carries a name and a ticker too, within the form's own limits; anything else is dropped. */
function textFrom(params: Record<string, string | string[] | undefined>, key: "name" | "symbol") {
  const value = params[key];
  if (typeof value !== "string") return "";
  return key === "name" ? value.trim().slice(0, 32) : value.toUpperCase().replace(/[^A-Z0-9$]/g, "").slice(0, 10);
}

export default async function LaunchPage({ searchParams }: Props) {
  const [platform, { quotes }, params, chains] = await Promise.all([getPlatform(), listQuotes(), searchParams, visitorChains()]);
  const evm = evmChainsOf(chains);
  // Solana alone, as on every deployment until an EVM chain is shown: the form as it has always been, and no other read.
  if (evm.length === 0)
    return <LaunchForm platform={platform} quotes={quotes} initialQuote={quoteFrom(params)} initialName={textFrom(params, "name")} initialSymbol={textFrom(params, "symbol")} />;
  // The form starts with the chain (#253): each EVM chain's options are read from its contracts by the API, and a chain
  // that cannot be read just now is listed without being offered, never a failed page.
  const options = await Promise.all(evm.map((chain) => getEvmLaunchOptions(chain).catch(() => null)));
  const evmQuote = evmQuoteFrom(params, evm);
  return (
    <LaunchChains
      platform={platform} quotes={quotes} chains={chains} evmOptions={Object.fromEntries(evm.map((chain, i) => [chain, options[i] ?? null]))}
      initialQuote={evmQuote?.quote ?? quoteFrom(params)} initialChain={evmQuote?.chain ?? null} initialName={textFrom(params, "name")} initialSymbol={textFrom(params, "symbol")}
    />
  );
}
