import { redirect } from "next/navigation";
import { getQuoteAsset, listQuotes } from "@/lib/api";
import { ASSETS_DIRECTORY, DEFAULT_ASSET, DIRECTORY_PARAMS } from "@/lib/assets";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/** The asset the section opens on: the default while the registry quotes it, else the registry's first, else none. */
async function openingAsset(): Promise<string | null> {
  if (await getQuoteAsset(DEFAULT_ASSET)) return DEFAULT_ASSET;
  return (await listQuotes()).quotes[0]?.mint ?? null;
}

/**
 * Assets opens on a chart (#325, owner 2026-12-08): `/assets` is no page of its own but the way to the default asset's
 * page, so every asset has one address and one layout. A link that carries one of the directory's own queries (a kind,
 * a search, a page) was a link to the directory and goes on to it, at its new path; anything else in the query (the
 * preview chains' switch, a theme) rides along. Before the registry's first refresh there is no asset to open, and the
 * directory says so in its own words.
 */
export default async function AssetsPage({ searchParams }: Props) {
  const params = await searchParams;
  const carried = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) for (const v of [value].flat()) if (v !== undefined) carried.append(key, v);
  const query = carried.size > 0 ? `?${carried}` : "";
  if (DIRECTORY_PARAMS.some((key) => params[key] !== undefined)) redirect(`${ASSETS_DIRECTORY}${query}`);
  const mint = await openingAsset();
  redirect(mint ? `/assets/${mint}${query}` : `${ASSETS_DIRECTORY}${query}`);
}
