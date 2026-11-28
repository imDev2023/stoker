import type { Metadata } from "next";
import { cookies } from "next/headers";
import { pageMeta } from "@/lib/meta";
import { getPlatform, listLaunchQuotes, listLaunches } from "@/lib/api";
import { BOARD_VIEW_COOKIE, boardQueryFrom, boardViewFrom } from "@/lib/board";
import { CHAINS_COOKIE, chainsShown } from "@/lib/chains";
import { Board } from "@/components/Board";

export const metadata: Metadata = pageMeta({
  path: "/coins",
  title: "Coins",
  description: "Every coin launched on Stoker, searched, sorted and filtered by what it is paired with.",
});

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/** The board: every coin, in the terminal look; the home page is the landing. */
export default async function CoinsPage({ searchParams }: Props) {
  const params = await searchParams;
  // The address's view, else the visitor's own (#161), so the server draws the shape the visitor sees from the first paint.
  const jar = await cookies();
  const view = boardViewFrom(params.view, jar.get(BOARD_VIEW_COOKIE)?.value);
  // Only the chains this visitor is shown (src/lib/chains.ts); the board's own refresh names the same ones.
  const chains = chainsShown(jar.get(CHAINS_COOKIE)?.value);
  // `?chain=` narrows the board to one of them, where there is more than one to choose from (#256).
  const query = boardQueryFrom(params, chains);
  const [board, quotes, platform] = await Promise.all([
    listLaunches({ ...query, chains, fields: view === "cards" ? ["sparkline"] : [] }),
    listLaunchQuotes(chains, query.chain),
    getPlatform(),
  ]);
  return (
    <Board
      initial={board.launches}
      initialMore={board.nextOffset !== null}
      initialQuery={query}
      initialView={view}
      platform={{ cluster: platform.cluster, rpcUrl: platform.rpcUrl }}
      quotes={quotes.quotes}
      renderedAt={Date.now()}
    />
  );
}
