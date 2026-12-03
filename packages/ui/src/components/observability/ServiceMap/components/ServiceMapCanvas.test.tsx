/**
 * @vitest-environment jsdom
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  within,
} from "@testing-library/react";
import type { ServiceMapSnapshot, SnapshotNode } from "../engine/types.js";
import {
  discover,
  fixtureFrames,
  shop,
  splitShop,
} from "../layout/fixtures.js";
import { initialViewport } from "../layout/viewport.js";
import { installReactFlowJsdom } from "../test-utils/react-flow-jsdom.js";
import { fixtureSnapshot } from "../test-utils/fixture-snapshot.js";
import { cardText } from "./card-text.js";
import { detectColorMode } from "./color-mode.js";
import { isRoutedMapEdge } from "./MapEdge.js";
import { ServiceMapView, useMapLayout } from "./ServiceMap.js";
import {
  FILTER_LABEL,
  ServiceMapCanvas,
  allPositions,
  filterCounts,
  filtersFit,
  findBoxWidth,
  fitAllViewport,
  focusSet,
  matchesFilter,
  renderableEdges,
  visibleFilters,
  type MapFilter,
  type ServiceMapCanvasProps,
} from "./ServiceMapCanvas.js";

// A card works out its text once per render: counting the calls counts the
// card renders. The function itself is unchanged.
vi.mock("./card-text.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("./card-text.js")>();
  return { ...real, cardText: vi.fn(real.cardText) };
});

/**
 * A ResizeObserver whose callbacks the test fires: React Flow's own
 * observers and the canvas's, all at once (like a window resize).
 */
class ControlledResizeObserver {
  static all = new Set<ControlledResizeObserver>();
  /** Every element passed to observe(), in order. */
  static observed: Element[] = [];
  private targets: Element[] = [];
  constructor(private readonly cb: ResizeObserverCallback) {
    ControlledResizeObserver.all.add(this);
  }
  observe(target: Element) {
    ControlledResizeObserver.observed.push(target);
    this.targets.push(target);
    this.fire();
  }
  unobserve() {}
  disconnect() {
    ControlledResizeObserver.all.delete(this);
  }
  fire() {
    if (this.targets.length === 0) return;
    const entries = this.targets.map((target) => {
      const el = target as HTMLElement;
      return {
        target,
        contentRect: {
          width: el.offsetWidth,
          height: el.offsetHeight,
        } as DOMRectReadOnly,
        borderBoxSize: [
          { inlineSize: el.offsetWidth, blockSize: el.offsetHeight },
        ],
      } as unknown as ResizeObserverEntry;
    });
    this.cb(entries, this as unknown as ResizeObserver);
  }
  static fireAll() {
    for (const o of [...ControlledResizeObserver.all]) o.fire();
  }
}

let restore: () => void;
let prevRO: unknown;
beforeAll(() => {
  restore = installReactFlowJsdom();
  const g = globalThis as unknown as Record<string, unknown>;
  prevRO = g.ResizeObserver;
  g.ResizeObserver = ControlledResizeObserver;
});
afterAll(() => {
  (globalThis as unknown as Record<string, unknown>).ResizeObserver = prevRO;
  restore();
});
afterEach(() => {
  cleanup();
  document.documentElement.className = "";
});

const wait = (ms: number) =>
  act(async () => new Promise((r) => setTimeout(r, ms)));

function shopFrame1(): ServiceMapSnapshot {
  return fixtureSnapshot(fixtureFrames("shop20")[0]!);
}

/** The split shop (web-ui + the tray service and its targets) with failures. */
function splitSnapshot(): ServiceMapSnapshot {
  return fixtureSnapshot(discover(splitShop()).at(-1)!, {
    latency: { failing: ["payment-service", "ext:api.frankfurter.dev"] },
  });
}

/** The canvas on its own, with the layout the view would give it. */
function Canvas(
  props: Omit<ServiceMapCanvasProps, "layout"> & {
    snapshot: ServiceMapSnapshot;
  }
) {
  const layout = useMapLayout(props.snapshot);
  return <ServiceMapCanvas layout={layout} {...props} />;
}

/** The React Flow viewport transform: "translate(xpx, ypx) scale(z)". */
function viewport(container: HTMLElement) {
  const t = container.querySelector<HTMLElement>(".react-flow__viewport")!.style
    .transform;
  const m = t.match(
    /translate\((-?[\d.]+)px, ?(-?[\d.]+)px\) scale\(([\d.]+)\)/
  );
  if (!m) throw new Error(`no viewport transform in "${t}"`);
  return { x: Number(m[1]), y: Number(m[2]), zoom: Number(m[3]) };
}

function layoutOf(snapshot: ServiceMapSnapshot) {
  return renderHook(() => useMapLayout(snapshot)).result.current;
}

function expectedInitial(snapshot: ServiceMapSnapshot, height: number) {
  const layout = layoutOf(snapshot);
  const hub = layout.positions.get(snapshot.hub!) ?? null;
  return initialViewport(layout.bounds, { width: 1200, height }, hub);
}

/** Makes the canvas root measure `width` px wide (jsdom has no layout). */
function setCanvasWidth(width: number): () => void {
  const proto = HTMLElement.prototype;
  const prev = Object.getOwnPropertyDescriptor(proto, "offsetWidth")!;
  Object.defineProperty(proto, "offsetWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return this.classList.contains("sm-canvas")
        ? width
        : (prev.get as () => number).call(this);
    },
  });
  return () => Object.defineProperty(proto, "offsetWidth", prev);
}

const card = (container: HTMLElement, name: string) =>
  within(container).getByTestId(`sm-node-${name}`);

/** Labels of the cards that are out of focus (dimmed by selection or filter). */
function dimmedCards(container: HTMLElement): string[] {
  return [
    ...container.querySelectorAll<HTMLElement>("[data-testid^='sm-node-']"),
  ]
    .filter((c) => c.classList.contains("sm-out-of-focus"))
    .map((c) => c.getAttribute("data-testid")!.replace("sm-node-", ""))
    .sort();
}

const edgePath = (container: HTMLElement, id: string) =>
  container.querySelector<SVGPathElement>(
    `.react-flow__edge[data-id="${id}"] path.react-flow__edge-path`
  )!;

describe("canvas size changes", () => {
  it("re-applies the initial view for the new size while the user has not moved the view", async () => {
    const snapshot = shopFrame1();
    const { container, rerender } = render(
      <Canvas snapshot={snapshot} height={300} />
    );
    await act(async () => {});
    await wait(50);
    const small = expectedInitial(snapshot, 300);
    expect(viewport(container).zoom).toBeCloseTo(small.zoom, 3);

    // The window grows: the canvas is now 900 px tall.
    rerender(<Canvas snapshot={snapshot} height={900} />);
    await act(async () => ControlledResizeObserver.fireAll());
    await wait(50);
    const big = expectedInitial(snapshot, 900);
    expect(big.zoom).not.toBeCloseTo(small.zoom, 3);
    const v = viewport(container);
    expect(v.zoom).toBeCloseTo(big.zoom, 3);
    expect(v.y).toBeCloseTo(big.y, 1);
  });

  it("leaves the view alone after the user zoomed", async () => {
    const snapshot = shopFrame1();
    const { container, rerender, getByRole } = render(
      <Canvas snapshot={snapshot} height={300} />
    );
    await wait(50);
    const initial = viewport(container);
    fireEvent.click(getByRole("button", { name: "Zoom out" }));
    await wait(400);
    const before = viewport(container);
    expect(before.zoom).toBeLessThan(initial.zoom);

    rerender(<Canvas snapshot={snapshot} height={900} />);
    await act(async () => ControlledResizeObserver.fireAll());
    await wait(50);
    expect(viewport(container)).toEqual(before);
  });

  it("follows the new size again after Fit, until the user moves the view", async () => {
    const snapshot = shopFrame1();
    const { container, rerender, getByRole } = render(
      <Canvas snapshot={snapshot} height={300} />
    );
    await wait(50);
    fireEvent.click(getByRole("button", { name: "Zoom out" }));
    await wait(400);
    fireEvent.click(getByRole("button", { name: "Fit" }));
    await wait(400);

    rerender(<Canvas snapshot={snapshot} height={900} />);
    await act(async () => ControlledResizeObserver.fireAll());
    await wait(50);
    const layout = layoutOf(snapshot);
    const iv = expectedInitial(snapshot, 900);
    const fit = fitAllViewport(
      layout.bounds!,
      { width: 1200, height: 900 },
      iv.minZoom
    );
    expect(viewport(container).zoom).toBeCloseTo(fit.zoom, 2);
  });
});

describe("findBoxWidth and filtersFit", () => {
  it("Find is 224 px on a wide canvas and narrows so it never reaches the zoom control", () => {
    expect(findBoxWidth(1200)).toBe(224);
    // 424 px is the narrowest canvas that still gives the full 224 px.
    expect(findBoxWidth(424)).toBe(224);
    expect(findBoxWidth(423)).toBe(223);
    expect(findBoxWidth(344)).toBe(144);
    // Never narrower than 120 px.
    expect(findBoxWidth(320)).toBe(120);
    expect(findBoxWidth(100)).toBe(120);
  });

  it("the filters are shown from a canvas 820 px wide", () => {
    expect(filtersFit(1200)).toBe(true);
    expect(filtersFit(820)).toBe(true);
    expect(filtersFit(819)).toBe(false);
    expect(filtersFit(320)).toBe(false);
  });

  it("the width is applied to the Find box from the measured canvas width", async () => {
    const { container } = render(
      <Canvas snapshot={shopFrame1()} height={300} />
    );
    await act(async () => {});
    // jsdom has no layout: the stub reports 1200 px for the canvas itself.
    const find = container.querySelector<HTMLElement>(".sm-find")!;
    expect(find.style.width).toBe("224px");
    expect(find.querySelector("input")!.getAttribute("spellcheck")).toBe(
      "false"
    );
  });

  it("on a narrow canvas Find narrows and the filters are left out", async () => {
    const undo = setCanvasWidth(344);
    try {
      const { container } = render(
        <Canvas snapshot={shopFrame1()} height={300} />
      );
      await act(async () => {});
      expect(
        container.querySelector<HTMLElement>(".sm-find")!.style.width
      ).toBe("144px");
      expect(container.querySelector(".sm-filters")).toBeNull();
      // The zoom control stays.
      expect(container.querySelector(".sm-zoom")).not.toBeNull();
    } finally {
      undo();
    }
  });
});

describe("colour mode", () => {
  it("follows a .dark / .light ancestor, else dark (the package's default tokens)", () => {
    const outer = document.createElement("div");
    const inner = document.createElement("span");
    outer.appendChild(inner);
    outer.className = "dark";
    expect(detectColorMode(inner)).toBe("dark");
    outer.className = "light";
    expect(detectColorMode(inner)).toBe("light");
    outer.className = "";
    expect(detectColorMode(inner)).toBe("dark");
    expect(detectColorMode(null)).toBe("dark");
  });

  it("follows a later theme change on the root", async () => {
    document.documentElement.className = "light";
    const { container } = render(
      <ServiceMapView snapshot={shopFrame1()} height={300} />
    );
    await act(async () => {});
    const flow = container.querySelector(".react-flow")!;
    expect(flow.classList.contains("light")).toBe(true);
    await act(async () => {
      document.documentElement.className = "dark";
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(flow.classList.contains("dark")).toBe(true);
  });

  it("renders the canvas light inside a light host and dark inside the dark app", async () => {
    const light = render(
      <div className="light">
        <ServiceMapView snapshot={shopFrame1()} height={300} />
      </div>
    );
    await act(async () => {});
    expect(
      light.container.querySelector(".react-flow")!.classList.contains("light")
    ).toBe(true);
    cleanup();

    document.documentElement.className = "dark";
    const dark = render(
      <ServiceMapView snapshot={shopFrame1()} height={300} />
    );
    await act(async () => {});
    expect(
      dark.container.querySelector(".react-flow")!.classList.contains("dark")
    ).toBe(true);
  });
});

describe('height="fill"', () => {
  it("re-measures when something above the map changes height, not only on window resize", async () => {
    let top = 100;
    const proto = HTMLElement.prototype;
    const prev = proto.getBoundingClientRect;
    proto.getBoundingClientRect = function (this: HTMLElement) {
      const t = this.classList.contains("sm-root") ? top : 0;
      return {
        top: t,
        left: 0,
        right: 0,
        bottom: t,
        width: 0,
        height: 0,
      } as DOMRect;
    };
    try {
      const { container } = render(
        <ServiceMapView snapshot={null} height="fill" />
      );
      await act(async () => {});
      const root = container.querySelector<HTMLElement>(".sm-root")!;
      expect(root.style.height).toBe(`${window.innerHeight - 100}px`);

      // A banner above the map grows by 50 px: the map moves down.
      top = 150;
      await act(async () => ControlledResizeObserver.fireAll());
      expect(root.style.height).toBe(`${window.innerHeight - 150}px`);
    } finally {
      proto.getBoundingClientRect = prev;
    }
  });
});

describe("service nodes", () => {
  it("are not re-measured (hidden until measured) when the snapshot changes", async () => {
    const snapshot = shopFrame1();
    const { container, rerender } = render(
      <ServiceMapView snapshot={snapshot} height={300} />
    );
    await wait(50);
    const edgeCount = () =>
      container.querySelectorAll(".react-flow__edge").length;
    const before = edgeCount();
    expect(before).toBeGreaterThan(0);
    const nodeObserves = () =>
      ControlledResizeObserver.observed.filter((el) =>
        el.classList.contains("react-flow__node")
      ).length;
    const observes = nodeObserves();
    // A new snapshot object with the same graph: every node object is rebuilt.
    for (let k = 1; k <= 3; k++) {
      rerender(
        <ServiceMapView
          snapshot={{ ...snapshot, seq: snapshot.seq + k }}
          height={300}
        />
      );
      await act(async () => {});
    }
    // React Flow re-observes a node only after it lost its size (and hid it).
    expect(nodeObserves()).toBe(observes);
    const hidden = [
      ...container.querySelectorAll<HTMLElement>(".react-flow__node"),
    ].filter((n) => n.style.visibility === "hidden");
    expect(hidden).toHaveLength(0);
    expect(edgeCount()).toBe(before);
  });

  it("are buttons: Enter or Space selects (and again deselects), and Find comes first in tab order", async () => {
    const onSelect = vi.fn();
    const { container, getByTestId, rerender } = render(
      <Canvas snapshot={shopFrame1()} height={640} onSelect={onSelect} />
    );
    await wait(50);
    const node = getByTestId("sm-node-api-gateway");
    expect(node.getAttribute("role")).toBe("button");
    expect(node.tabIndex).toBe(0);
    expect(node.getAttribute("aria-pressed")).toBe("false");
    fireEvent.keyDown(node, { key: "Enter" });
    fireEvent.keyDown(node, { key: " " });
    expect(onSelect.mock.calls).toEqual([["api-gateway"], ["api-gateway"]]);
    // Other keys do nothing.
    fireEvent.keyDown(node, { key: "a" });
    expect(onSelect).toHaveBeenCalledTimes(2);

    // Once selected, the same keys deselect it.
    onSelect.mockClear();
    rerender(
      <Canvas
        snapshot={shopFrame1()}
        height={640}
        selectedId="api-gateway"
        onSelect={onSelect}
      />
    );
    expect(
      getByTestId("sm-node-api-gateway").getAttribute("aria-pressed")
    ).toBe("true");
    fireEvent.keyDown(getByTestId("sm-node-api-gateway"), { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith(null);

    // React Flow's own node wrappers are not tab stops.
    for (const w of container.querySelectorAll(".react-flow__node")) {
      expect(w.getAttribute("tabindex")).toBeNull();
    }
    const tabbable = [
      ...container.querySelectorAll<HTMLElement>(
        ".sm-canvas input, .sm-canvas button, .sm-canvas [tabindex='0']"
      ),
    ];
    const find = container.querySelector(".sm-find input")!;
    expect(tabbable.indexOf(find as HTMLElement)).toBe(0);
    expect(
      tabbable.indexOf(getByTestId("sm-node-api-gateway"))
    ).toBeGreaterThan(tabbable.findIndex((el) => el.textContent === "Fit"));
  });

  it("are buttons whether or not anything listens (selecting needs no handler)", async () => {
    const { container, getByTestId } = render(
      <Canvas snapshot={shopFrame1()} height={640} />
    );
    await wait(50);
    const node = getByTestId("sm-node-api-gateway");
    expect(node.getAttribute("role")).toBe("button");
    expect(node.tabIndex).toBe(0);
    fireEvent.keyDown(node, { key: "Enter" });
    const cards = container.querySelectorAll<HTMLElement>(
      "[data-testid^='sm-node-']"
    );
    expect(cards.length).toBeGreaterThan(1);
    for (const c of cards) {
      expect(c.getAttribute("role")).toBe("button");
      expect(c.tabIndex).toBe(0);
    }
  });
});

describe("filters (pure)", () => {
  /** splitShop frame with payment-service and the frankfurter API failing. */
  const split = splitSnapshot();
  const withDb = fixtureSnapshot(discover(shop()).at(-1)!, {
    latency: { failing: ["payments", "postgres"] },
  });

  it("matchesFilter: all keeps everything, failing keeps failing nodes, a kind keeps that kind", () => {
    const byId = (id: string): SnapshotNode =>
      split.nodes.find((n) => n.id === id)!;
    for (const n of split.nodes) expect(matchesFilter(n, "all")).toBe(true);
    expect(matchesFilter(byId("payment-service"), "failing")).toBe(true);
    expect(matchesFilter(byId("ext:api.frankfurter.dev"), "failing")).toBe(
      true
    );
    expect(matchesFilter(byId("web-ui"), "failing")).toBe(false);
    expect(matchesFilter(byId("web-ui"), "service")).toBe(true);
    expect(matchesFilter(byId("web-ui"), "external")).toBe(false);
    expect(matchesFilter(byId("mq:rabbitmq"), "messaging")).toBe(true);
    expect(matchesFilter(byId("ext:localhost:8081"), "external")).toBe(true);
    expect(matchesFilter(byId("mq:rabbitmq"), "database")).toBe(false);
  });

  it("a node with errors but under 3 failed calls is not 'failing' for the filter", () => {
    const base = split.nodes.find((n) => n.id === "web-ui")!;
    const warn: SnapshotNode = {
      ...base,
      latency: {
        ...base.latency!,
        health: "ok",
        currentErrorRate: 0.1,
        currentErrors: 1,
      },
    };
    expect(matchesFilter(warn, "failing")).toBe(false);
  });

  it("a node without timing yet is not failing", () => {
    const n: SnapshotNode = { ...split.nodes[0]!, latency: null };
    expect(matchesFilter(n, "failing")).toBe(false);
  });

  it("filterCounts counts every node once per kind, and the failing ones", () => {
    expect(filterCounts(split)).toEqual({
      all: 6,
      failing: 2,
      service: 2,
      database: 0,
      messaging: 2,
      external: 2,
    });
    const c = filterCounts(withDb);
    expect(c.all).toBe(withDb.nodes.length);
    expect(c.failing).toBe(2);
    expect(c.service + c.database + c.messaging + c.external).toBe(c.all);
    expect(c.database).toBe(3);
    expect(c.messaging).toBe(1);
    expect(c.external).toBe(2);
    expect(c.service).toBe(14);
  });

  it("visibleFilters lists databases only when there are some, in toolbar order", () => {
    expect(visibleFilters(filterCounts(split))).toEqual([
      "all",
      "failing",
      "service",
      "messaging",
      "external",
    ]);
    expect(visibleFilters(filterCounts(withDb))).toEqual([
      "all",
      "failing",
      "service",
      "database",
      "messaging",
      "external",
    ]);
  });

  it("every filter has a label", () => {
    expect(FILTER_LABEL).toEqual({
      all: "All",
      failing: "Failing",
      service: "Services",
      database: "Databases",
      messaging: "Queues",
      external: "External",
    });
  });

  it("focusSet: null when nothing is selected or filtered", () => {
    expect(focusSet(split, null, "all")).toBeNull();
  });

  it("focusSet: the selected node and everything it calls or is called by", () => {
    // payment-service calls rabbitmq, shop.events and the frankfurter API.
    expect(focusSet(split, "payment-service", "all")).toEqual(
      new Set([
        "payment-service",
        "mq:rabbitmq",
        "mq:shop.events",
        "ext:api.frankfurter.dev",
      ])
    );
    // A callee: itself and its caller only.
    expect(focusSet(split, "mq:rabbitmq", "all")).toEqual(
      new Set(["mq:rabbitmq", "payment-service"])
    );
    // A node nobody is connected to: just itself.
    const lone: ServiceMapSnapshot = { ...split, edges: [] };
    expect(focusSet(lone, "web-ui", "all")).toEqual(new Set(["web-ui"]));
  });

  it("focusSet: a selection wins over a filter", () => {
    expect(focusSet(split, "web-ui", "failing")).toEqual(
      new Set(["web-ui", "ext:localhost:8081"])
    );
  });

  it("focusSet: under a filter, the nodes that match it", () => {
    expect(focusSet(split, null, "failing")).toEqual(
      new Set(["payment-service", "ext:api.frankfurter.dev"])
    );
    expect(focusSet(split, null, "messaging")).toEqual(
      new Set(["mq:rabbitmq", "mq:shop.events"])
    );
    // A filter with no match dims everything.
    expect(focusSet(split, null, "database")).toEqual(new Set());
  });

  it("focusSet: a selected id that is not on the map is ignored", () => {
    expect(focusSet(split, "ghost", "all")).toBeNull();
    expect(focusSet(split, "ghost", "failing")).toEqual(
      new Set(["payment-service", "ext:api.frankfurter.dev"])
    );
  });
});

describe("toolbar", () => {
  it("has Find, the filters with their counts, and the zoom control, Find first", async () => {
    const { container } = render(<Canvas snapshot={splitSnapshot()} />);
    await act(async () => {});
    const toolbar = container.querySelector(".sm-toolbar")!;
    expect(toolbar).not.toBeNull();
    expect(toolbar.querySelector(".sm-find")).not.toBeNull();
    const filters = toolbar.querySelector(".sm-filters")!;
    const chips = [...filters.querySelectorAll<HTMLButtonElement>("button")];
    expect(chips.map((c) => c.getAttribute("data-filter"))).toEqual([
      "all",
      "failing",
      "service",
      "messaging",
      "external",
    ]);
    // Label, then its count.
    expect(chips.map((c) => c.textContent)).toEqual([
      "All6",
      "Failing2",
      "Services2",
      "Queues2",
      "External2",
    ]);
    expect(chips.map((c) => c.getAttribute("aria-pressed"))).toEqual([
      "true",
      "false",
      "false",
      "false",
      "false",
    ]);
    expect(toolbar.querySelector(".sm-zoom")).not.toBeNull();
    // The toolbar is before the canvas in the DOM: first in tab order.
    expect(
      toolbar.compareDocumentPosition(container.querySelector(".react-flow")!) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it("a chip dims the cards and edges that do not match it, and ends the dimming on All", async () => {
    const snapshot = splitSnapshot();
    const { container } = render(<Canvas snapshot={snapshot} />);
    await act(async () => {});
    const chip = (f: MapFilter) =>
      container.querySelector<HTMLButtonElement>(
        `.sm-filters [data-filter="${f}"]`
      )!;
    expect(dimmedCards(container)).toEqual([]);

    fireEvent.click(chip("failing"));
    expect(chip("failing").getAttribute("aria-pressed")).toBe("true");
    expect(chip("all").getAttribute("aria-pressed")).toBe("false");
    expect(dimmedCards(container)).toEqual([
      "localhost:8081",
      "rabbitmq",
      "shop.events (rabbitmq)",
      "web-ui",
    ]);
    expect(card(container, "web-ui").style.opacity).toBe("0.4");
    expect(card(container, "payment-service").style.opacity).toBe("1");
    // An edge between two failing nodes stays; one with no matching end fades.
    expect(
      edgePath(container, "payment-service->ext:api.frankfurter.dev").style
        .opacity
    ).not.toBe("0.25");
    expect(
      edgePath(container, "web-ui->ext:localhost:8081").style.opacity
    ).toBe("0.25");
    // An edge with one matching end is still in focus.
    expect(
      edgePath(container, "payment-service->mq:rabbitmq").style.opacity
    ).not.toBe("0.25");

    fireEvent.click(chip("external"));
    expect(dimmedCards(container)).toEqual([
      "payment-service",
      "rabbitmq",
      "shop.events (rabbitmq)",
      "web-ui",
    ]);

    fireEvent.click(chip("all"));
    expect(dimmedCards(container)).toEqual([]);
    expect(
      edgePath(container, "web-ui->ext:localhost:8081").style.opacity
    ).not.toBe("0.25");
  });

  it("a filter whose chip is gone falls back to All", async () => {
    const withDb = fixtureSnapshot(discover(shop()).at(-1)!);
    const { container, rerender } = render(<Canvas snapshot={withDb} />);
    await act(async () => {});
    const chip = (f: MapFilter) =>
      container.querySelector<HTMLButtonElement>(
        `.sm-filters [data-filter="${f}"]`
      );
    fireEvent.click(chip("database")!);
    expect(chip("database")!.getAttribute("aria-pressed")).toBe("true");
    expect(dimmedCards(container).length).toBeGreaterThan(0);

    rerender(<Canvas snapshot={splitSnapshot()} />);
    await act(async () => {});
    expect(chip("database")).toBeNull();
    expect(chip("all")!.getAttribute("aria-pressed")).toBe("true");
    expect(dimmedCards(container)).toEqual([]);
  });
});

describe("selection", () => {
  const snapshot = shopFrame1();
  /** Ids connected to api-gateway by an edge, read straight off the snapshot. */
  const neighbours = new Set(
    snapshot.edges.flatMap((e) =>
      e.source === "api-gateway"
        ? [e.target]
        : e.target === "api-gateway"
          ? [e.source]
          : []
    )
  );

  it("marks the selected card and dims every card not connected to it", async () => {
    const { container } = render(
      <Canvas snapshot={snapshot} selectedId="api-gateway" />
    );
    await wait(50);
    const sel = card(container, "api-gateway");
    expect(sel.getAttribute("data-selected")).toBe("true");
    expect(sel.getAttribute("aria-pressed")).toBe("true");
    expect(sel.classList.contains("sm-selected")).toBe(true);
    expect(neighbours.size).toBeGreaterThan(2);

    const rendered = [
      ...container.querySelectorAll<HTMLElement>("[data-testid^='sm-node-']"),
    ];
    expect(rendered.length).toBeGreaterThan(neighbours.size + 1);
    for (const c of rendered) {
      const id = c.getAttribute("data-testid")!.replace("sm-node-", "");
      const inFocus = id === "api-gateway" || neighbours.has(id);
      expect(c.classList.contains("sm-out-of-focus")).toBe(!inFocus);
      // An active node is full strength, a dimmed one at 0.4.
      if (c.getAttribute("data-active") === "true") {
        expect(c.style.opacity).toBe(inFocus ? "1" : "0.4");
      }
      expect(c.getAttribute("data-selected")).toBe(
        id === "api-gateway" ? "true" : "false"
      );
    }
  });

  it("dims the edges that do not touch the selected node", async () => {
    const { container } = render(
      <Canvas snapshot={snapshot} selectedId="api-gateway" />
    );
    await wait(50);
    for (const e of snapshot.edges) {
      const path = container.querySelector<SVGPathElement>(
        `.react-flow__edge[data-id="${e.id}"] path.react-flow__edge-path`
      );
      if (!path) continue;
      const touches = e.source === "api-gateway" || e.target === "api-gateway";
      const group = path.closest(".react-flow__edge")!;
      expect(group.classList.contains("sm-edge-out-of-focus")).toBe(!touches);
      if (!touches) expect(path.style.opacity).toBe("0.25");
      else expect(path.style.opacity).not.toBe("0.25");
    }
    expect(
      container.querySelectorAll(".sm-edge-out-of-focus").length
    ).toBeGreaterThan(0);
  });

  it("nothing is dimmed without a selection, and hovering a card changes nothing", async () => {
    const { container } = render(<Canvas snapshot={snapshot} />);
    await wait(50);
    expect(dimmedCards(container)).toEqual([]);
    expect(container.querySelectorAll(".sm-edge-out-of-focus")).toHaveLength(0);
    const before = edgePath(container, "web-frontend->api-gateway").style
      .cssText;

    const wrapper = container.querySelector(
      '.react-flow__node[data-id="api-gateway"]'
    )!;
    fireEvent.mouseEnter(wrapper);
    fireEvent.mouseOver(card(container, "api-gateway"));
    expect(dimmedCards(container)).toEqual([]);
    expect(container.querySelectorAll(".sm-edge-out-of-focus")).toHaveLength(0);
    expect(edgePath(container, "web-frontend->api-gateway").style.cssText).toBe(
      before
    );
    // No tooltip on the card itself (its numbers explain themselves).
    expect(card(container, "api-gateway").getAttribute("title")).toBeNull();
  });

  it("edges are not animated", async () => {
    const { container } = render(<Canvas snapshot={snapshot} />);
    await wait(50);
    expect(
      container.querySelectorAll(".react-flow__edge.animated")
    ).toHaveLength(0);
    expect(container.querySelector("animate, animateMotion")).toBeNull();
  });

  it("a click on a card selects it, a click on the selected card or on the empty canvas deselects", async () => {
    const onSelect = vi.fn();
    const { container, rerender } = render(
      <Canvas snapshot={snapshot} onSelect={onSelect} />
    );
    await wait(50);
    fireEvent.click(card(container, "catalog"));
    expect(onSelect).toHaveBeenLastCalledWith("catalog");

    rerender(
      <Canvas snapshot={snapshot} selectedId="catalog" onSelect={onSelect} />
    );
    fireEvent.click(card(container, "catalog"));
    expect(onSelect).toHaveBeenLastCalledWith(null);

    onSelect.mockClear();
    fireEvent.click(card(container, "cart"));
    expect(onSelect).toHaveBeenLastCalledWith("cart");

    onSelect.mockClear();
    fireEvent.click(container.querySelector(".react-flow__pane")!);
    expect(onSelect).toHaveBeenCalledWith(null);
  });

  it("a click on the empty canvas does nothing when nothing is selected", async () => {
    const onSelect = vi.fn();
    const { container } = render(
      <Canvas snapshot={snapshot} onSelect={onSelect} />
    );
    await wait(50);
    fireEvent.click(container.querySelector(".react-flow__pane")!);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("an unknown selected id selects and dims nothing", async () => {
    const { container } = render(
      <Canvas snapshot={snapshot} selectedId="ghost" />
    );
    await wait(50);
    expect(dimmedCards(container)).toEqual([]);
    expect(container.querySelectorAll("[data-selected='true']")).toHaveLength(
      0
    );
  });

  it("choosing a result in Find selects that node", async () => {
    const onSelect = vi.fn();
    const { container } = render(
      <Canvas snapshot={snapshot} onSelect={onSelect} />
    );
    await wait(50);
    const input = container.querySelector<HTMLInputElement>(".sm-find input")!;
    fireEvent.change(input, { target: { value: "cart" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith("cart");
  });
});

describe("re-rendering", () => {
  const cardRenders = () => vi.mocked(cardText).mock.calls.length;
  /** A snapshot as the worker sends it: a copy, no object the same. */
  const copyOf = (s: ServiceMapSnapshot): ServiceMapSnapshot => ({
    ...structuredClone(s),
    seq: s.seq + 1,
  });
  const timed = () =>
    fixtureSnapshot(fixtureFrames("shop20")[0]!, { latency: {} });

  it("a new snapshot that says the same renders no card again", async () => {
    const snapshot = timed();
    const { container, rerender } = render(<Canvas snapshot={snapshot} />);
    await wait(50);
    const cards = container.querySelectorAll("[data-testid^='sm-node-']");
    expect(cards.length).toBeGreaterThan(5);
    const before = cardRenders();

    rerender(<Canvas snapshot={copyOf(snapshot)} />);
    await wait(50);
    expect(cardRenders()).toBe(before);
  });

  it("a new snapshot renders only the card whose numbers changed", async () => {
    const snapshot = timed();
    const { container, rerender } = render(<Canvas snapshot={snapshot} />);
    await wait(50);
    const before = cardRenders();

    const next = copyOf(snapshot);
    const cart = next.nodes.find((n) => n.id === "cart")!;
    cart.latency = {
      ...cart.latency!,
      currentMs: cart.latency!.currentMs! + 5,
    };
    rerender(<Canvas snapshot={next} />);
    await wait(50);
    expect(cardRenders()).toBe(before + 1);
    expect(card(container, "cart")).toBeTruthy();
  });

  it("moving the selection renders only the cards whose look changed", async () => {
    const snapshot = timed();
    const onSelect = vi.fn();
    const { container, rerender } = render(
      <Canvas snapshot={snapshot} selectedId="catalog" onSelect={onSelect} />
    );
    await wait(50);
    const look = () =>
      new Map(
        [
          ...container.querySelectorAll<HTMLElement>(
            "[data-testid^='sm-node-']"
          ),
        ].map((c) => [
          c.getAttribute("data-testid")!,
          `${c.getAttribute("data-selected")} ${c.classList.contains("sm-out-of-focus")}`,
        ])
      );
    const was = look();
    const before = cardRenders();

    rerender(
      <Canvas snapshot={snapshot} selectedId="cart" onSelect={onSelect} />
    );
    await wait(50);
    const now = look();
    const changed = [...now].filter(([id, v]) => was.get(id) !== v).length;
    expect(changed).toBeGreaterThan(1);
    expect(changed).toBeLessThan(now.size);
    expect(cardRenders()).toBe(before + changed);

    // The click still acts on the selection as it is now.
    fireEvent.click(card(container, "cart"));
    expect(onSelect).toHaveBeenLastCalledWith(null);
  });
});

describe("zoom control", () => {
  it("shows the zoom level, and − / + / Fit move it", async () => {
    const snapshot = shopFrame1();
    const { container, getByRole } = render(
      <Canvas snapshot={snapshot} height={300} />
    );
    await wait(50);
    const level = () => container.querySelector<HTMLElement>(".sm-zoom-level")!;
    expect(container.querySelector(".sm-zoom")!.contains(level())).toBe(true);
    const v0 = viewport(container);
    expect(level().textContent).toBe(`${Math.round(v0.zoom * 100)}%`);
    expect(level().getAttribute("aria-label")).toBe(
      `Zoom ${Math.round(v0.zoom * 100)}%`
    );

    fireEvent.click(getByRole("button", { name: "Zoom in" }));
    await wait(400);
    const v1 = viewport(container);
    expect(v1.zoom).toBeGreaterThan(v0.zoom);
    expect(level().textContent).toBe(`${Math.round(v1.zoom * 100)}%`);

    fireEvent.click(getByRole("button", { name: "Zoom out" }));
    fireEvent.click(getByRole("button", { name: "Zoom out" }));
    await wait(400);
    const v2 = viewport(container);
    expect(v2.zoom).toBeLessThan(v1.zoom);
    expect(level().textContent).toBe(`${Math.round(v2.zoom * 100)}%`);

    // Fit shows the whole map, never past 100 %.
    fireEvent.click(getByRole("button", { name: "Fit" }));
    await wait(400);
    const layout = layoutOf(snapshot);
    const iv = expectedInitial(snapshot, 300);
    const fit = fitAllViewport(
      layout.bounds!,
      { width: 1200, height: 300 },
      iv.minZoom
    );
    expect(fit.zoom).toBeLessThanOrEqual(1);
    const v3 = viewport(container);
    expect(v3.zoom).toBeCloseTo(fit.zoom, 2);
    expect(v3.x).toBeCloseTo(fit.x, 0);
    expect(v3.y).toBeCloseTo(fit.y, 0);
  });
});

describe("edges", () => {
  // jsdom measures no handles, so the drawn geometry is checked in
  // MapEdge.test.ts; here, that every map edge takes the routing edge type
  // and keeps the look and label of the others.
  it("every map edge picks its own route, drawn and labelled like the others", async () => {
    const snapshot = fixtureSnapshot(fixtureFrames("cycles").at(-1)!);
    const { container } = render(<Canvas snapshot={snapshot} />);
    await wait(50);
    const pos = allPositions(layoutOf(snapshot));
    const shown = renderableEdges(snapshot, pos);
    const routed = shown.filter((e) =>
      isRoutedMapEdge(pos.get(e.source)!, pos.get(e.target)!)
    );
    expect(routed.length).toBeGreaterThan(0);
    expect(routed.length).toBeLessThan(shown.length);
    const roles = new Set<string | null>();
    for (const e of shown) {
      const g = container.querySelector(
        `.react-flow__edge[data-id="${e.id}"]`
      )!;
      const path = edgePath(container, e.id);
      expect(g.classList.contains("react-flow__edge-map")).toBe(true);
      expect(g.classList.contains("sm-edge")).toBe(true);
      expect(path.style.strokeLinecap).toBe("round");
      expect(Number(path.style.strokeWidth)).toBeGreaterThan(0);
      expect(path.getAttribute("marker-end")).toMatch(/^url\(.*-arrow-/);
      expect(
        g.getAttribute("aria-label")!.startsWith(`${e.source} to ${e.target}: `)
      ).toBe(true);
      roles.add(g.getAttribute("role"));
    }
    expect(roles.size).toBe(1);
  });
});
