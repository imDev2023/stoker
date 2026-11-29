/**
 * Where the site points outside itself: the socials and the contact address. The header and the footer read from
 * here, so a link is changed in one place. Nothing on the site links to the repository (owner, 2026-10-30: the footer's
 * GitHub link was removed from the live site; the API reference was already a page of the site, 2026-10-25).
 *
 * PLACEHOLDERS (owner, 2026-10-07): the X and Telegram addresses are the handles the owner intends and may not exist
 * yet; replace them before the site opens.
 */
export const SITE_LINKS = {
  x: { label: "X", href: "https://x.com/stokermarkets", handle: "@stokermarkets" },
  telegram: { label: "Telegram", href: "https://t.me/stokermarkets" },
  email: "info@stoker.markets",
} as const;

/** Launching is the header's one button, not a link among the others; every launch button says this (owner, 2026-10-09). */
export const LAUNCH_LINK = { href: "/launch", label: "Stoke a coin" } as const;

export type NavLink = { href: string; label: string; also?: string };

/**
 * The header's sections in the order a trader reaches for them (owner, 2026-10-30, H9's order: the board's link reads
 * "Explore", owner 2026-10-25; "Swap" is Jupiter's swap as a section of its own, owner 2026-10-30, after it was built
 * as a hero candidate; Burns and Revenue sit under "Stats", owner 2026-10-25, renamed from Ledger the same night, the
 * Ledger staying the glossary's word for the public record, current on either page; "Curated" last, the platform's
 * own approved launches open to STOKER stakers, #118, tagged "soon" in the header until one exists).
 */
export const NAV_LINKS = [
  { href: "/coins", label: "Explore" },
  { href: "/swap", label: "Swap" },
  { href: "/assets", label: "Assets" },
  { href: "/rewards", label: "Rewards" },
  { href: "/revenue", label: "Stats", also: "/burns" },
  { href: "/curated", label: "Curated" },
] as const satisfies readonly NavLink[];

/** The sections by name, so a list that picks a few never counts on the order above. */
export const [EXPLORE_LINK, SWAP_LINK, ASSETS_LINK, REWARDS_LINK, STATS_LINK, CURATED_LINK] = NAV_LINKS;

/**
 * The API's reference is a page of the site (owner, 2026-10-25: everything on the page, no link out to the repository),
 * set last in the pill and the menu as "Developers" (owner, 2026-10-25), and in the footer as "API".
 */
export const API_LINK = { href: "/api", label: "Developers" } as const satisfies NavLink;

/** The Fees page (owner, 2026-10-30): the one place on the site that shows a fee figure, linked from both footers' Legal group. */
export const FEES_LINK = { href: "/fees", label: "Fees" } as const satisfies NavLink;

/** The legal pages (#131): drafts the owner approves before the site opens, linked from both footers, with the Fees page beside them. */
export const LEGAL_LINKS = [
  { href: "/terms", label: "Terms" },
  { href: "/privacy", label: "Privacy" },
  { href: "/risk", label: "Risk disclosure" },
  FEES_LINK,
] as const satisfies readonly NavLink[];

/**
 * The landing's footer, grouped by audience (#131, after the research's footers): what a trader opens, what a creator
 * opens, the platform's own records, and the legal pages with the contact. A Creator's earnings page is their own
 * (owner, 2026-10-08): nothing links to it but the account menu, once the connected wallet has launched a coin.
 */
export const FOOTER_GROUPS = [
  { title: "Trade", links: [EXPLORE_LINK, SWAP_LINK, ASSETS_LINK, REWARDS_LINK] },
  { title: "Create", links: [LAUNCH_LINK, CURATED_LINK] },
  {
    title: "Platform",
    links: [
      { href: "/revenue", label: "Revenue" },
      { href: "/burns", label: "Burns" },
      { href: "/announcements", label: "Announcements" },
      { href: API_LINK.href, label: "API" },
    ],
  },
  { title: "Legal", links: [...LEGAL_LINKS, { href: `mailto:${SITE_LINKS.email}`, label: "Contact" }] },
] as const;

/** The site's own pages, as the sitemap names them (#83): every internal link of the landing's footer, once each. */
export const SITE_PAGES: readonly NavLink[] = FOOTER_GROUPS.flatMap((g): NavLink[] => [...g.links]).filter(
  (l, i, all) => l.href.startsWith("/") && all.findIndex((o) => o.href === l.href) === i,
);

/**
 * The contracts page (#256): each EVM chain's addresses, verified source and ABIs. It exists only where the site shows an
 * EVM chain, so both footers add it after the API link there and nowhere else; a Solana-only footer does not change.
 */
export const CONTRACTS_LINK = { href: "/contracts", label: "Contracts" } as const satisfies NavLink;

/** The one-row footer of every terminal page: the developers' page and the legal pages, so the page ends with its data. */
export const COMPACT_FOOTER_LINKS = [{ href: API_LINK.href, label: "API" }, ...LEGAL_LINKS] as const satisfies readonly NavLink[];
