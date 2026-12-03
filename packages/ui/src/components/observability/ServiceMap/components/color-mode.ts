/**
 * The theme the map sits in, read from the page: a `.dark` / `.light` class
 * on an ancestor (the shadcn convention the Kopai app uses), else dark, to
 * match the package's dark-only default tokens.
 */
import { useLayoutEffect, useState, type RefObject } from "react";
import type { MapColorMode } from "./edge-style.js";

export function detectColorMode(el: Element | null): MapColorMode {
  const themed = el?.closest(".dark, .light");
  if (themed) return themed.classList.contains("dark") ? "dark" : "light";
  return "dark";
}

/**
 * The colour mode of `ref`'s element: dark until measured (the Kopai app is
 * dark), then the host's theme, followed when the themed ancestor's (or the
 * root's) class changes.
 */
export function useColorMode(ref: RefObject<HTMLElement | null>): MapColorMode {
  const [mode, setMode] = useState<MapColorMode>("dark");
  useLayoutEffect(() => {
    const el = ref.current;
    const update = () => setMode(detectColorMode(el));
    update();
    if (!el || typeof MutationObserver !== "function") return;
    const mo = new MutationObserver(update);
    const watched = new Set<Element>([document.documentElement]);
    const themed = el.closest(".dark, .light");
    if (themed) watched.add(themed);
    for (const t of watched) {
      mo.observe(t, { attributes: true, attributeFilter: ["class"] });
    }
    return () => mo.disconnect();
  }, [ref]);
  return mode;
}
