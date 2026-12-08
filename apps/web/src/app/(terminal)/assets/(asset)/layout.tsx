import type { ReactNode } from "react";
import type { Chain } from "@launchpad/contract";
import { listEvmQuoteAssets, listQuotes } from "@/lib/api";
import { pickerAssets } from "@/lib/assets";
import { evmChainsOf } from "@/lib/chains";
import { visitorChains } from "@/lib/visitorChains";
import { AssetPicker } from "@/components/AssetPicker";
import styles from "./layout.module.css";

/**
 * Every asset the picker offers this visitor (#325): Solana's registry and each EVM chain they are shown. A chain
 * whose list can't be read just now is left out, as the directory leaves it out. The registry itself is guarded too:
 * an asset's page needs none of this to be drawn (an EVM asset's reads nothing of Solana's registry at all), so a
 * read that fails here never takes the page with it. Null then, and the picker says the assets can't be read.
 */
async function pickerFor(chains: readonly Chain[]) {
  const [registry, evmLists] = await Promise.all([
    listQuotes().catch(() => null),
    Promise.all(evmChainsOf(chains).map((chain) => listEvmQuoteAssets(chain).catch(() => null))),
  ]);
  return registry && pickerAssets(registry.quotes, evmLists.filter((list) => list !== null));
}

/**
 * What every asset's page starts with (#325): the asset picker, the page's first control. It sits in this layout, over
 * the page, so it stays mounted from one asset to the next: the list of every asset is read once for the visit, never
 * again for each asset opened, and the box keeps the focus, ready for the next asset to be typed. The directory
 * (`/assets/all`) is outside this group and has its own search.
 */
export default async function AssetLayout({ children }: { children: ReactNode }) {
  const assets = await pickerFor(await visitorChains());
  return (
    <>
      <div className={`shell ${styles.bar}`}>
        <AssetPicker assets={assets} />
      </div>
      {children}
    </>
  );
}
