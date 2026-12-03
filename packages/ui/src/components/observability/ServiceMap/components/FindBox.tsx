/**
 * Find (R2-9): a combobox over every node on the canvas, tray included.
 * Exact matches come first, then prefix matches, then substring matches
 * (label or id, case-insensitive). Choosing a result calls `onFind` with the
 * node and its position; the canvas centres on it and selects it. ⌘K (Ctrl+K
 * elsewhere) moves the focus into the box from anywhere on the page; with
 * several maps on a page, only the first visible one takes it.
 */
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import type { NodeKind } from "../engine/types.js";
import { COLOR } from "./edge-style.js";
import { SearchIcon } from "./icons.js";

export interface FindItem {
  id: string;
  label: string;
  kind: NodeKind;
  x: number;
  y: number;
  inTray: boolean;
}

export interface FindBoxProps {
  items: readonly FindItem[];
  onFind(item: FindItem): void;
  /** Called when the query is cleared. */
  onClear?(): void;
  maxResults?: number;
  /** Width in px (default 224). */
  width?: number;
}

/** True on Mac, iPhone and iPad, where the shortcut is ⌘K instead of Ctrl+K. */
function isApplePlatform(): boolean {
  const platform =
    typeof navigator === "undefined"
      ? ""
      : (navigator.platform ?? navigator.userAgent ?? "");
  return /Mac|iPhone|iPad/i.test(platform);
}

/** The shortcut as shown in the box: "⌘K" on Apple devices, else "Ctrl K". */
export function findShortcutText(): string {
  return isApplePlatform() ? "⌘K" : "Ctrl K";
}

/** True for ⌘K on Apple devices and Ctrl+K elsewhere, with no other modifier. */
export function isFindShortcut(e: globalThis.KeyboardEvent): boolean {
  if (typeof e.key !== "string" || e.key.toLowerCase() !== "k") return false;
  if (e.altKey || e.shiftKey) return false;
  // On Apple devices Ctrl+K deletes to the end of the line in text fields.
  return isApplePlatform() ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
}

/** True when the element is on the page and not hidden by CSS. */
function isShown(el: HTMLElement): boolean {
  if (!el.isConnected) return false;
  if (typeof el.checkVisibility === "function") {
    return el.checkVisibility({ visibilityProperty: true });
  }
  for (let n: HTMLElement | null = el; n; n = n.parentElement) {
    if (getComputedStyle(n).display === "none") return false;
  }
  return getComputedStyle(el).visibility !== "hidden";
}

/**
 * Every mounted Find box. One page-wide listener serves them all, so the
 * shortcut focuses exactly one box: the first visible one in page order.
 */
const boxes = new Set<HTMLInputElement>();

function onShortcut(e: globalThis.KeyboardEvent) {
  if (e.defaultPrevented || !isFindShortcut(e)) return;
  let first: HTMLInputElement | null = null;
  for (const box of boxes) {
    if (!isShown(box)) continue;
    if (
      !first ||
      first.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_PRECEDING
    ) {
      first = box;
    }
  }
  if (!first) return;
  e.preventDefault();
  first.focus();
  first.select();
}

function addBox(box: HTMLInputElement): () => void {
  if (boxes.size === 0) document.addEventListener("keydown", onShortcut);
  boxes.add(box);
  return () => {
    boxes.delete(box);
    if (boxes.size === 0) document.removeEventListener("keydown", onShortcut);
  };
}

const KIND_LABEL: Record<NodeKind, string> = {
  service: "service",
  database: "database",
  messaging: "queue",
  external: "external",
};

/** Ranked matches: exact, then prefix, then substring; ties by label. */
export function findMatches(
  items: readonly FindItem[],
  query: string,
  max = 8
): FindItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const scored: { item: FindItem; rank: number }[] = [];
  for (const item of items) {
    const label = item.label.toLowerCase();
    const id = item.id.toLowerCase();
    let rank: number;
    if (label === q || id === q) rank = 0;
    else if (label.startsWith(q) || id.startsWith(q)) rank = 1;
    else if (label.includes(q) || id.includes(q)) rank = 2;
    else continue;
    scored.push({ item, rank });
  }
  scored.sort(
    (a, b) =>
      a.rank - b.rank ||
      a.item.label.localeCompare(b.item.label) ||
      a.item.id.localeCompare(b.item.id)
  );
  return scored.slice(0, max).map((s) => s.item);
}

export function FindBox({
  items,
  onFind,
  onClear,
  maxResults = 8,
  width,
}: FindBoxProps) {
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const matches = useMemo(
    () => findMatches(items, query, maxResults),
    [items, query, maxResults]
  );
  const expanded = open && query.trim().length > 0;
  const current = Math.max(0, Math.min(active, matches.length - 1));

  // ⌘K / Ctrl+K from anywhere on the page.
  useEffect(() => {
    const input = inputRef.current;
    return input ? addBox(input) : undefined;
  }, []);

  const choose = (item: FindItem) => {
    setQuery(item.label);
    setOpen(false);
    onFind(item);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setOpen(true);
      setActive((a) => Math.max(0, Math.min(matches.length - 1, a + 1)));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(0, a - 1));
    } else if (e.key === "Enter") {
      const item = matches[current];
      if (item) {
        e.preventDefault();
        choose(item);
      }
    } else if (e.key === "Escape" && expanded) {
      // The key closed the list: nothing else in the map acts on it.
      e.preventDefault();
      setOpen(false);
    }
  };

  return (
    <div
      className="sm-find relative max-w-full shrink"
      style={{ width: width ?? 224 }}
    >
      <label
        className="flex h-[30px] w-full cursor-text items-center gap-2 rounded-md px-2.5 focus-within:ring-1 focus-within:ring-sky-400"
        style={{
          background: COLOR.surface,
          boxShadow: `inset 0 0 0 1px ${COLOR.border}`,
        }}
      >
        <SearchIcon size={14} color={COLOR.dim} />
        <input
          ref={inputRef}
          type="search"
          name="service-map-find"
          role="combobox"
          aria-label="Find a service"
          aria-expanded={expanded}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={
            expanded && matches[current] ? `${listId}-${current}` : undefined
          }
          aria-keyshortcuts={isApplePlatform() ? "Meta+K" : "Control+K"}
          placeholder="Find a service"
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
            setOpen(true);
            if (!e.target.value.trim()) onClear?.();
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={onKeyDown}
          className="sm-find-input min-w-0 flex-1 appearance-none bg-transparent text-[12.5px] leading-[15px] outline-none placeholder:text-[color:var(--sm-dim,#75747C)] [&::-webkit-search-cancel-button]:hidden"
          style={{ color: COLOR.text }}
        />
        {!query && (
          <kbd
            className="shrink-0 font-sans text-[11px] leading-[13px]"
            style={{ color: COLOR.dim }}
            aria-hidden="true"
          >
            {findShortcutText()}
          </kbd>
        )}
      </label>
      {expanded && (
        <ul
          id={listId}
          role="listbox"
          aria-label="Matching services"
          className="absolute top-full left-0 z-20 mt-1 max-h-72 w-full min-w-56 overflow-auto rounded-md py-1 text-[12.5px] shadow-lg"
          style={{
            background: COLOR.surface,
            boxShadow: `0 0 0 1px ${COLOR.border}, 0 12px 32px rgb(0 0 0 / 0.4)`,
            color: COLOR.text,
          }}
        >
          {matches.length === 0 ? (
            <li className="px-2.5 py-1" style={{ color: COLOR.dim }}>
              No match
            </li>
          ) : (
            matches.map((m, i) => (
              <li
                key={m.id}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === current}
                title={m.label}
                onMouseDown={(e) => {
                  e.preventDefault();
                  choose(m);
                }}
                onMouseEnter={() => setActive(i)}
                className="flex cursor-pointer items-center justify-between gap-2 px-2.5 py-1.5"
                style={i === current ? { background: COLOR.border } : undefined}
              >
                <span className="min-w-0 truncate">{m.label}</span>
                <span
                  className="shrink-0 text-[11px]"
                  style={{ color: COLOR.dim }}
                >
                  {KIND_LABEL[m.kind]}
                  {m.inTray ? " · not connected" : ""}
                </span>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}
