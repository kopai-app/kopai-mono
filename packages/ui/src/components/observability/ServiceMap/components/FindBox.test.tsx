/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { fixtureFrames } from "../layout/fixtures.js";
import { updateLayout } from "../layout/layout-d.js";
import {
  FindBox,
  findMatches,
  findShortcutText,
  type FindItem,
} from "./FindBox.js";

/** Find items for shop20 frame 1, exactly as the canvas builds them. */
function shopItems(): { items: FindItem[]; trayIds: Set<string> } {
  const frame = fixtureFrames("shop20")[0]!;
  const layout = updateLayout(null, frame);
  const trayIds = new Set(layout.tray.ids);
  const items = frame.nodes.map((n) => {
    const p = layout.positions.get(n.id) ?? layout.tray.positions.get(n.id);
    if (!p) throw new Error(`no position for ${n.id}`);
    return {
      id: n.id,
      label: n.label ?? n.id,
      kind: n.kind,
      x: p.x,
      y: p.y,
      inTray: trayIds.has(n.id),
    };
  });
  return { items, trayIds };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("FindBox", () => {
  it("ArrowDown with no matches still lets Enter pick a match that appears later", () => {
    const onFind = vi.fn();
    const item: FindItem = {
      id: "cart",
      label: "cart",
      kind: "service",
      x: 0,
      y: 0,
      inTray: false,
    };
    const { rerender } = render(<FindBox items={[]} onFind={onFind} />);
    const input = screen.getByRole("combobox", { name: "Find a service" });
    fireEvent.change(input, { target: { value: "car" } });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    // A snapshot adds the matching service.
    rerender(<FindBox items={[item]} onFind={onFind} />);
    expect(input.getAttribute("aria-activedescendant")).toBeTruthy();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onFind).toHaveBeenCalledWith(item);
  });

  it("lists full names (CSS truncates them) and turns spellcheck off", () => {
    const long = "payments-reconciliation-worker";
    const items: FindItem[] = [
      { id: long, label: long, kind: "service", x: 0, y: 0, inTray: false },
    ];
    render(<FindBox items={items} onFind={() => {}} width={200} />);
    const input = screen.getByRole("combobox", { name: "Find a service" });
    expect(input.getAttribute("spellcheck")).toBe("false");
    fireEvent.change(input, { target: { value: "recon" } });
    const option = screen.getByRole("option");
    expect(option.textContent).toBe(`${long}service`);
    expect((input.closest(".sm-find") as HTMLElement).style.width).toBe(
      "200px"
    );
  });

  it("finds a tray node by substring and centres on its tray position", () => {
    const { items, trayIds } = shopItems();
    expect(trayIds.has("checkout")).toBe(true);
    const onFind = vi.fn();
    render(<FindBox items={items} onFind={onFind} />);
    const input = screen.getByRole("combobox", { name: "Find a service" });
    fireEvent.change(input, { target: { value: "ckou" } });
    const options = screen.getAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual([
      "checkoutservice · not connected",
    ]);
    fireEvent.mouseDown(options[0]!);
    const checkout = items.find((i) => i.id === "checkout")!;
    expect(onFind).toHaveBeenCalledTimes(1);
    expect(onFind).toHaveBeenCalledWith(
      expect.objectContaining({ id: "checkout", x: checkout.x, y: checkout.y })
    );
    expect(checkout.y).toBeGreaterThan(0); // the tray sits below the map
  });

  it("finds a database node by a substring of its label, with Enter", () => {
    const { items } = shopItems();
    const onFind = vi.fn();
    render(<FindBox items={items} onFind={onFind} />);
    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "ORDERS" } });
    expect(screen.getAllByRole("option")).toHaveLength(1);
    fireEvent.keyDown(input, { key: "Enter" });
    const pg = items.find((i) => i.id === "postgres")!;
    expect(pg.kind).toBe("database");
    expect(onFind).toHaveBeenCalledWith(
      expect.objectContaining({ id: "postgres", x: pg.x, y: pg.y })
    );
    expect((input as HTMLInputElement).value).toBe("postgres · orders");
  });

  it("ranks exact, then prefix, then substring matches, and searches ids too", () => {
    const item = (id: string, label = id): FindItem => ({
      id,
      label,
      kind: "service",
      x: 0,
      y: 0,
      inTray: false,
    });
    const items = [
      item("my-cart"),
      item("cart-worker"),
      item("cart"),
      item("db:redis/cart", "redis · sessions"),
      item("users"),
    ];
    expect(findMatches(items, "cart").map((i) => i.id)).toEqual([
      "cart",
      "cart-worker",
      // substring matches, by label: "my-cart" < "redis · sessions"
      "my-cart",
      "db:redis/cart",
    ]);
    expect(findMatches(items, "  ")).toEqual([]);
    expect(findMatches(items, "zzz")).toEqual([]);
    expect(findMatches(items, "r", 2)).toHaveLength(2);
  });

  it("moves through results with the arrow keys and shows 'No match'", () => {
    const { items } = shopItems();
    const onFind = vi.fn();
    const onClear = vi.fn();
    render(<FindBox items={items} onFind={onFind} onClear={onClear} />);
    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "pay" } });
    // "payments" only; then "s" matches many
    fireEvent.change(input, { target: { value: "se" } });
    const labels = screen.getAllByRole("option").map((o) => o.textContent);
    expect(labels.length).toBeGreaterThan(1);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onFind).toHaveBeenCalledTimes(1);
    const chosen = onFind.mock.calls[0]![0] as FindItem;
    expect(findMatches(items, "se")[1]!.id).toBe(chosen.id);

    fireEvent.change(input, { target: { value: "nothing-like-this" } });
    expect(screen.getByText("No match")).toBeTruthy();
    fireEvent.change(input, { target: { value: "" } });
    expect(onClear).toHaveBeenCalled();
  });

  it("is 224 px wide unless told otherwise", () => {
    const { container } = render(<FindBox items={[]} onFind={() => {}} />);
    expect(container.querySelector<HTMLElement>(".sm-find")!.style.width).toBe(
      "224px"
    );
  });

  it("Escape closes the list but keeps the query", () => {
    const { items } = shopItems();
    render(<FindBox items={items} onFind={() => {}} />);
    const input = screen.getByRole("combobox") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "cat" } });
    expect(screen.getByRole("listbox")).toBeTruthy();
    expect(input.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(input.getAttribute("aria-expanded")).toBe("false");
    expect(input.value).toBe("cat");
  });

  describe("shortcut", () => {
    const platform = (value: string) =>
      vi.spyOn(navigator, "platform", "get").mockReturnValue(value);

    it("is shown as ⌘K on Apple devices and Ctrl K elsewhere, while the box is empty", () => {
      platform("MacIntel");
      expect(findShortcutText()).toBe("⌘K");
      platform("Win32");
      expect(findShortcutText()).toBe("Ctrl K");
      platform("Linux x86_64");
      expect(findShortcutText()).toBe("Ctrl K");

      const { container } = render(<FindBox items={[]} onFind={() => {}} />);
      expect(container.querySelector("kbd")!.textContent).toBe("Ctrl K");
      fireEvent.change(screen.getByRole("combobox"), {
        target: { value: "x" },
      });
      expect(container.querySelector("kbd")).toBeNull();
      expect(
        screen.getByRole("combobox").getAttribute("aria-keyshortcuts")
      ).toBe("Meta+K Control+K");
    });

    it("Ctrl+K and ⌘K focus the box from anywhere on the page and select what is in it", () => {
      render(
        <>
          <button type="button">elsewhere</button>
          <FindBox items={[]} onFind={() => {}} />
        </>
      );
      const input = screen.getByRole("combobox") as HTMLInputElement;
      fireEvent.change(input, { target: { value: "cart" } });
      const other = screen.getByRole("button", { name: "elsewhere" });
      other.focus();
      expect(document.activeElement).toBe(other);

      // fireEvent returns false when the handler called preventDefault.
      expect(fireEvent.keyDown(other, { key: "k", ctrlKey: true })).toBe(false);
      expect(document.activeElement).toBe(input);
      expect(input.selectionStart).toBe(0);
      expect(input.selectionEnd).toBe(4);

      other.focus();
      expect(fireEvent.keyDown(other, { key: "K", metaKey: true })).toBe(false);
      expect(document.activeElement).toBe(input);
    });

    it("ignores K without Ctrl or ⌘, and with Alt or Shift added", () => {
      render(<FindBox items={[]} onFind={() => {}} />);
      const input = screen.getByRole("combobox");
      for (const mods of [
        {},
        { shiftKey: true },
        { ctrlKey: true, shiftKey: true },
        { metaKey: true, altKey: true },
      ]) {
        expect(fireEvent.keyDown(document.body, { key: "k", ...mods })).toBe(
          true
        );
        expect(document.activeElement).not.toBe(input);
      }
      // Ctrl with another key does nothing either.
      fireEvent.keyDown(document.body, { key: "j", ctrlKey: true });
      expect(document.activeElement).not.toBe(input);
    });

    it("stops listening when the box goes away", () => {
      const { unmount } = render(<FindBox items={[]} onFind={() => {}} />);
      unmount();
      expect(
        fireEvent.keyDown(document.body, { key: "k", ctrlKey: true })
      ).toBe(true);
    });
  });
});
