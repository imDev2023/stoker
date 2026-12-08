"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useRef, useState, useTransition, type KeyboardEvent, type MouseEvent } from "react";
import { ASSETS_DIRECTORY, pickerList, type PickerAsset } from "@/lib/assets";
import { quoteTicker } from "@/lib/format";
import { QuoteLogo } from "./QuoteLogo";
import styles from "./AssetPicker.module.css";

const hrefOf = (asset: PickerAsset) => `/assets/${asset.mint}`;

/** Whether an asset is the one whose page is open: by its address as the page's own names it, an EVM chain's in any case. */
const isAt = (asset: PickerAsset, address: string | undefined) =>
  address !== undefined && (asset.mint === address || (address.startsWith("0x") && asset.mint.toLowerCase() === address.toLowerCase()));

/** The name, unless it only repeats the ticker or the heading the row sits under ("Solana" under Solana). */
function distinctName(asset: PickerAsset) {
  const name = asset.name?.toLowerCase();
  return name && name !== asset.symbol?.toLowerCase() && name !== asset.group.toLowerCase() ? asset.name : null;
}

/**
 * The asset picker (#325), the first control of every asset's page: a search box that opens a list of every Quote Asset
 * the visitor is shown, Solana's registry and each EVM chain's listed assets alike, under the directory's own headings.
 * It finds an asset by ticker, name or address (`searchQuotes`, the search the launch form and the directory share) and
 * choosing one opens its page. A combobox over a listbox, as the ARIA practices describe one: the box keeps the focus
 * and names the row in view (`aria-activedescendant`), the arrows move through the rows, Enter opens the one marked
 * (the closest match as soon as something is typed), Escape closes the list and then clears the box. Each row is a
 * link, so it opens in a new tab like any other. The directory is one step back: "Browse all assets" beside the box,
 * and again at the list's foot with how many there are. The assets' layout holds it, so it stays mounted from one
 * asset's page to the next: the box keeps the focus after Enter, and the asset on view is read from the address.
 * `assets` is null when the list could not be read: the box and the way to the directory stay, and the list says so.
 */
export function AssetPicker({ assets }: { assets: PickerAsset[] | null }) {
  const id = useId();
  const router = useRouter();
  const root = useRef<HTMLDivElement>(null);
  const { mint: current } = useParams<{ mint?: string }>();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  // The row the arrows stand on; null until one is pressed, when the first row of a search is the one Enter opens.
  const [cursor, setCursor] = useState<number | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const searching = query.trim() !== "";
  const { groups, matched } = useMemo(() => pickerList(assets ?? [], query), [assets, query]);
  const rows = useMemo(() => groups.flatMap((g) => g.assets), [groups]);
  // Each group with the place of its first row among all the rows, which is what the arrows count in.
  const sections = useMemo(() => groups.map((g, i) => ({ ...g, start: groups.slice(0, i).reduce((n, before) => n + before.assets.length, 0) })), [groups]);
  const active = cursor !== null && cursor < rows.length ? cursor : searching && rows.length > 0 ? 0 : null;
  const optionId = (i: number) => `${id}-option-${i}`;

  // The row the arrows reach stays in view inside the list, which scrolls on its own.
  useEffect(() => {
    if (!open || cursor === null) return;
    document.getElementById(`${id}-option-${cursor}`)?.scrollIntoView({ block: "nearest" });
  }, [open, cursor, id]);

  function close() {
    setOpen(false);
    setCursor(null);
  }

  // A press anywhere outside closes the list, where a browser leaves the focus in the box (a tap on plain text on a phone).
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (e.target instanceof Node && root.current?.contains(e.target)) return;
      setOpen(false);
      setCursor(null);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  /** Opens an asset's page, and says which while the page is on its way. */
  function go(asset: PickerAsset) {
    setOpening(quoteTicker(asset));
    setQuery("");
    close();
    startTransition(() => router.push(hrefOf(asset)));
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setOpen(true);
      const n = rows.length;
      if (n === 0) return;
      const step = e.key === "ArrowDown" ? 1 : -1;
      // A closed list opens on the row already marked; an open one moves from it, and wraps at either end.
      if (!open && active !== null) setCursor(active);
      else if (active === null) setCursor(step === 1 ? 0 : n - 1);
      else setCursor((active + step + n) % n);
    } else if (e.key === "Enter") {
      const chosen = open && active !== null ? rows[active] : undefined;
      if (!chosen) return;
      e.preventDefault();
      go(chosen);
    } else if (e.key === "Escape") {
      if (open) {
        e.preventDefault();
        close();
      } else if (query) {
        e.preventDefault();
        setQuery("");
      }
    }
  }

  /** A plain click opens the page from here, so the box clears and says where it is going; any other click is the link's own. */
  function onRowClick(e: MouseEvent<HTMLAnchorElement>, asset: PickerAsset) {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    go(asset);
  }

  return (
    <div ref={root} className={styles.picker}>
      <div className={styles.box}>
        <label className={`input ${styles.field}`}>
          <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
            <circle cx="8.5" cy="8.5" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.8" />
            <path d="m13 13 4.5 4.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
          <input
            type="text"
            role="combobox"
            aria-label="Find an asset"
            aria-expanded={open}
            aria-controls={open ? `${id}-list` : undefined}
            aria-autocomplete="list"
            aria-activedescendant={open && active !== null ? optionId(active) : undefined}
            aria-busy={pending || undefined}
            placeholder={pending && opening ? `Opening ${opening}` : "Search ticker, name or address"}
            value={query}
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="go"
            onChange={(e) => {
              setQuery(e.target.value);
              setCursor(null);
              setOpen(true);
            }}
            onClick={() => setOpen(true)}
            onKeyDown={onKeyDown}
            onBlur={close}
          />
        </label>
        {open && (
          // A press inside the list must not take the focus from the box, or the list would close under the pointer.
          <div className={styles.popup} onMouseDown={(e) => e.preventDefault()}>
            <div id={`${id}-list`} role="listbox" aria-label="Assets" className={styles.list} data-scrolls>
              {sections.map((g, gi) => (
                <div key={g.label} role="group" aria-labelledby={`${id}-group-${gi}`} className={styles.group}>
                  <div id={`${id}-group-${gi}`} className={styles.heading}>
                    {g.label} <span className={styles.count}>{g.count.toLocaleString("en-US")}</span>
                  </div>
                  {g.assets.map((asset, i) => {
                    const index = g.start + i;
                    const here = isAt(asset, current);
                    const name = distinctName(asset);
                    return (
                      <Link
                        key={`${g.label}:${asset.mint}`}
                        id={optionId(index)}
                        role="option"
                        aria-selected={index === active}
                        aria-current={here ? "page" : undefined}
                        href={hrefOf(asset)}
                        prefetch={false}
                        tabIndex={-1}
                        className={styles.row}
                        onClick={(e) => onRowClick(e, asset)}
                      >
                        <QuoteLogo quote={asset} size={22} />
                        <span className={styles.ticker}>{quoteTicker(asset)}</span>
                        {name && <span className={styles.name}>{name}</span>}
                        {here ? <span className={`tag ${styles.kind}`}>On this page</span> : asset.kind && <span className={styles.kind}>{asset.kind}</span>}
                      </Link>
                    );
                  })}
                </div>
              ))}
            </div>
            {assets === null ? (
              <p className={styles.none}>The assets can&apos;t be read just now.</p>
            ) : (
              rows.length === 0 && <p className={styles.none}>No asset matches &ldquo;{query.trim()}&rdquo;.</p>
            )}
            {searching && matched > rows.length && (
              <p className={styles.more}>
                The closest {rows.length.toLocaleString("en-US")} of {matched.toLocaleString("en-US")} matches.
              </p>
            )}
            <Link href={ASSETS_DIRECTORY} className={styles.all} tabIndex={-1}>
              {assets === null ? "Browse all assets" : `Browse all ${assets.length.toLocaleString("en-US")} assets`} <span aria-hidden>→</span>
            </Link>
          </div>
        )}
      </div>
      <Link href={ASSETS_DIRECTORY} className={styles.browse}>Browse all assets</Link>
      <span className="visually-hidden" role="status">
        {pending && opening ? `Opening ${opening}` : !open ? "" : assets === null ? "The assets can't be read just now" : `${matched.toLocaleString("en-US")} ${matched === 1 ? "asset" : "assets"}`}
      </span>
    </div>
  );
}
