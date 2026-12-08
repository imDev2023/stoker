import type { Metadata } from "next";
import { pageMeta } from "@/lib/meta";
import { listEvmQuoteAssets, listLaunchQuotes, listQuotes } from "@/lib/api";
import { ASSETS_DIRECTORY, assetsQueryFrom } from "@/lib/assets";
import { visitorChains } from "@/lib/visitorChains";
import { evmChainsOf } from "@/lib/chains";
import { AssetDirectory } from "@/components/AssetDirectory";
import { EvmAssetList } from "@/components/EvmAssetList";

export const metadata: Metadata = pageMeta({
  path: ASSETS_DIRECTORY,
  title: "All assets",
  description: "Every asset a coin on Stoker can be priced in, grouped by what it is: stocks, stablecoins, wrapped coins, DeFi tokens, memes and more.",
});

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/**
 * The directory of assets (ADR 0010; one step back from an asset's page since #325): the whole Quote Registry, grouped,
 * searched and filtered, with how many coins each asset has; then, for each EVM chain the visitor is shown (#256), that
 * chain's listed Quote Assets. A chain whose list can't be read just now is left out, never the page.
 */
export default async function AssetDirectoryPage({ searchParams }: Props) {
  const chains = await visitorChains();
  const [query, { quotes }, { quotes: inUse }, evmLists] = await Promise.all([
    searchParams.then(assetsQueryFrom),
    listQuotes(),
    listLaunchQuotes(chains),
    Promise.all(evmChainsOf(chains).map((chain) => listEvmQuoteAssets(chain).catch(() => null))),
  ]);
  return (
    <>
      <AssetDirectory quotes={quotes} inUse={inUse} initialQuery={query} />
      {evmLists.map((list) => list && <EvmAssetList key={list.chain} list={list} inUse={inUse} />)}
    </>
  );
}
