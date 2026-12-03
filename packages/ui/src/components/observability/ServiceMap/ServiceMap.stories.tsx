import { useMemo } from "react";
import type { Meta, StoryObj } from "@storybook/react";
import type { ServiceMapSnapshot } from "./engine/types.js";
import type { NodeDetails } from "./engine/details.js";
import { summarizeLatency, type LatencySeries } from "./engine/latency.js";
import {
  FIXTURES,
  discover,
  splitShop,
  type Fixture,
  type FixtureNode,
} from "./layout/fixtures.js";
import {
  ServiceMapView,
  type LoadNodeDetails,
} from "./components/ServiceMap.js";
import {
  fixtureSnapshot,
  fixtureSnapshots,
  perfFixture,
} from "./test-utils/fixture-snapshot.js";

const noop = () => {};

/**
 * The Service Map at every fixture size. Each story replays the fixture's
 * discovery frames (frame 1 = aggregate seed … frame 5 = scan done, live);
 * move the "frame" control to watch the map grow. Earlier frames are laid
 * out first, so anchoring and Q19 block shifts match a live session.
 */
interface ReplayProps {
  snapshots: readonly ServiceMapSnapshot[];
  frame: number;
  /** The node whose details panel is open when the story first renders. */
  selectedId?: string | null;
  /** Fetches the selected service's extra numbers (a module-level function: a new one on every render would refetch). */
  loadDetails?: LoadNodeDetails;
  /** Width of the container (px); the details panel overlays the map under 760. */
  width?: number;
}

function Replay({
  snapshots,
  frame,
  selectedId = null,
  loadDetails,
  width,
}: ReplayProps) {
  const i = Math.max(1, Math.min(snapshots.length, Math.round(frame))) - 1;
  const layoutFrames = useMemo(() => snapshots.slice(0, i), [snapshots, i]);
  const view = (
    <ServiceMapView
      snapshot={snapshots[i] ?? null}
      layoutFrames={layoutFrames}
      height="calc(100vh - 190px)"
      onRetry={() => {}}
      initialSelectedId={selectedId}
      loadDetails={loadDetails}
      onServiceClick={noop}
      onServiceErrorsClick={noop}
      onServiceLogsClick={noop}
      onServiceMetricsClick={noop}
    />
  );
  return width === undefined ? view : <div style={{ width }}>{view}</div>;
}

const meta: Meta<typeof Replay> = {
  title: "Observability/ServiceMap",
  component: Replay,
  parameters: { layout: "padded" },
  args: { frame: 5 },
  argTypes: {
    frame: { control: { type: "range", min: 1, max: 5, step: 1 } },
    snapshots: { control: false, table: { disable: true } },
    loadDetails: { control: false, table: { disable: true } },
  },
};
export default meta;
type Story = StoryObj<typeof Replay>;

interface Health {
  slow?: string[];
  failing?: string[];
}

/** Built frames, keyed by the fixture name and every option they depend on. */
const cache = new Map<string, ServiceMapSnapshot[]>();
function frames(
  name: string,
  make: () => Fixture,
  inactive: string[] = [],
  latency: Health = {}
): ServiceMapSnapshot[] {
  const key = JSON.stringify([name, inactive, latency]);
  let s = cache.get(key);
  if (!s) {
    s = fixtureSnapshots(make(), { inactive, latency });
    cache.set(key, s);
  }
  return s;
}

/**
 * A fixture story whose snapshots are built only when it renders. Every
 * active node gets a deterministic latency; `latency` marks slow or failing
 * nodes.
 */
function fixtureStory(
  name: string,
  make: () => Fixture,
  inactive: string[] = [],
  latency: Health = {}
): Story {
  return {
    render: (args) => (
      <Replay {...args} snapshots={frames(name, make, inactive, latency)} />
    ),
  };
}

/**
 * A small shop like the one the demo traffic script produces: a web UI, an
 * inventory and a payment service, RabbitMQ and two HTTP targets. The
 * exchange-rate API has turned slow, so its card shows its average in amber;
 * the path to it stays grey (lines show failures, not slowness).
 */
function smallShop(): Fixture {
  const svc = (id: string, spans: number): FixtureNode => ({
    id,
    kind: "service",
    spans,
  });
  const v = (
    id: string,
    kind: FixtureNode["kind"],
    label: string
  ): FixtureNode => ({ id, kind, spans: 0, label });
  const e = (source: string, target: string, calls: number) => ({
    source,
    target,
    calls,
    stage: 1,
  });
  return {
    nodes: [
      svc("web-ui", 40),
      svc("inventory-service", 52),
      svc("payment-service", 30),
      v("mq:rabbitmq", "messaging", "rabbitmq"),
      v("mq:shop.events", "messaging", "shop.events (rabbitmq)"),
      v("ext:localhost", "external", "localhost"),
      v("ext:api.frankfurter.dev", "external", "api.frankfurter.dev"),
    ],
    edges: [
      e("web-ui", "inventory-service", 24),
      e("web-ui", "payment-service", 12),
      e("inventory-service", "ext:localhost", 18),
      e("payment-service", "mq:shop.events", 12),
      e("payment-service", "mq:rabbitmq", 12),
      e("payment-service", "ext:api.frankfurter.dev", 12),
    ],
  };
}

export const SmallShop: Story = fixtureStory("smallShop", smallShop, [], {
  slow: ["ext:api.frankfurter.dev"],
});

export const Empty: Story = {
  render: (args) => (
    <Replay
      {...args}
      snapshots={[fixtureSnapshot({ nodes: [], edges: [], hub: null })]}
    />
  ),
};

export const OneService: Story = fixtureStory("one", FIXTURES.one);
export const OneServiceWithDbs: Story = fixtureStory(
  "oneWithDbs",
  FIXTURES.oneWithDbs
);
export const TwoUnconnected: Story = fixtureStory(
  "twoUnconnected",
  FIXTURES.twoUnconnected
);
export const Chain15: Story = fixtureStory("chain15", FIXTURES.chain15);
/** [calls, average ms, failed calls] of the one 5-minute bucket with traffic. */
const FEW_SPANS: Record<string, [number, number, number]> = {
  "web-ui": [12, 50, 1],
  "payment-service": [2, 75, 1],
  "ext:localhost:8081": [7, 27, 2],
  "mq:rabbitmq": [2, 0.02, 0],
  "mq:shop.events": [2, 0.2, 0],
  "ext:api.frankfurter.dev": [3, 89, 1],
};

/**
 * A quiet local setup a few minutes after start: 13 spans, one bucket of
 * history, a failure or two. Nothing is red (too few failures to call a
 * node failing; the cards give the count instead), there is no sparkline
 * yet, the notice over the top of the map names the services that are not
 * linked, and the tray edges go around the cards between caller and callee.
 */
export const SplitShopFewSpans: Story = {
  args: { frame: 1 },
  render: (args) => {
    const snap = fixtureSnapshot(discover(splitShop()).at(-1)!);
    const nodes = snap.nodes.map((n) => {
      const [calls, avg, errors] = FEW_SPANS[n.id] ?? [0, 0, 0];
      const series: LatencySeries = Array.from({ length: 13 }, (_, i) =>
        i === 12
          ? { calls, durMs: avg * calls, errors }
          : { calls: 0, durMs: 0, errors: 0 }
      );
      series.basis = n.kind === "service" ? "requests" : "calls";
      return { ...n, latency: summarizeLatency(series) };
    });
    return (
      <Replay {...args} snapshots={[{ ...snap, nodes, spansInWindow: 13 }]} />
    );
  },
};

export const Shop20: Story = fixtureStory(
  "shop20",
  FIXTURES.shop20,
  ["report-cron", "recommendations"],
  { slow: ["postgres", "inventory"], failing: ["sendgrid"] }
);
export const Star150: Story = fixtureStory("star150", FIXTURES.star150);
export const Generated120: Story = fixtureStory("gen120", FIXTURES.gen120);
export const Generated400: Story = fixtureStory("gen400", FIXTURES.gen400);
export const LongNames: Story = fixtureStory("longNames", FIXTURES.longNames);

/** Scan error on the shop map: the graph is kept and Retry is offered. */
export const ScanError: Story = {
  render: (args) => {
    const shop = frames(
      "shop20",
      FIXTURES.shop20,
      ["report-cron", "recommendations"],
      { slow: ["postgres", "inventory"], failing: ["sendgrid"] }
    );
    const last = shop[2] as ServiceMapSnapshot;
    const snap: ServiceMapSnapshot = {
      ...last,
      scan: { ...last.scan, state: "error" },
      error: "HTTP 503 Service Unavailable",
      diagnostics: {
        ...last.diagnostics,
        lateUnpaired: 312,
        dupes: 18,
        nodeCapHit: true,
      },
    };
    return <Replay {...args} frame={1} snapshots={[snap]} />;
  },
};

let perf: ServiceMapSnapshot[] | null = null;
/**
 * React Flow perf check: about 500 nodes and 900 edges in one frame, with
 * 10 % of the services dimmed. Pan and zoom should stay smooth thanks to
 * `onlyRenderVisibleElements`.
 */
export const Perf500x900: Story = {
  args: { frame: 1 },
  render: (args) => {
    if (!perf) {
      const f = perfFixture(500, 900);
      const last = discover(f).at(-1)!;
      const inactive = f.nodes.filter((_, i) => i % 10 === 7).map((n) => n.id);
      perf = [fixtureSnapshot(last, { inactive })];
    }
    return <Replay {...args} snapshots={perf} />;
  },
};

const SHOP_HEALTH: Health = {
  slow: ["postgres", "inventory"],
  failing: ["payments"],
};
const SHOP_INACTIVE = ["report-cron", "recommendations"];
const shopFrames = () =>
  frames("shop20", FIXTURES.shop20, SHOP_INACTIVE, SHOP_HEALTH);

/** What the panel shows once the selected service's extra numbers arrive. */
const LOADED_DETAILS: NodeDetails = {
  p95Ms: 840,
  operations: [
    { name: "POST /charge", calls: 1900, errors: 212 },
    { name: "POST /refund", calls: 310, errors: 41 },
    { name: "GET /payment-methods", calls: 2400, errors: 3 },
  ],
};
const loadFixedDetails: LoadNodeDetails = async () => LOADED_DETAILS;
/** Never answers: the panel stays in its loading state. */
const loadNever: LoadNodeDetails = () => new Promise<NodeDetails>(() => {});

/**
 * A healthy service selected: the details panel opens beside the map with
 * its numbers, error rate, neighbours and Traces / Logs / Metrics buttons.
 */
export const ServiceSelected: Story = {
  render: (args) => (
    <Replay
      {...args}
      snapshots={shopFrames()}
      selectedId="checkout"
      loadDetails={loadFixedDetails}
    />
  ),
};

/**
 * A failing service selected: the status line is red, the error rate sits
 * above the 5 % line, the first button is "Failing traces" and the failing
 * operations are listed.
 */
export const FailingServiceSelected: Story = {
  render: (args) => (
    <Replay
      {...args}
      snapshots={shopFrames()}
      selectedId="payments"
      loadDetails={loadFixedDetails}
    />
  ),
};

/** The selected service's 95th percentile and operations are still being fetched. */
export const DetailsLoading: Story = {
  render: (args) => (
    <Replay
      {...args}
      snapshots={shopFrames()}
      selectedId="payments"
      loadDetails={loadNever}
    />
  ),
};

/**
 * A database selected: no 95th percentile or operations apply, and the
 * only way on is through its neighbours.
 */
export const DatabaseSelected: Story = {
  render: (args) => (
    <Replay
      {...args}
      snapshots={shopFrames()}
      selectedId="postgres"
      loadDetails={loadFixedDetails}
    />
  ),
};

/**
 * A container under 760 px wide: the details panel lies over the map
 * instead of squeezing it.
 */
export const NarrowWithDetails: Story = {
  render: (args) => (
    <Replay
      {...args}
      snapshots={shopFrames()}
      selectedId="payments"
      loadDetails={loadFixedDetails}
      width={640}
    />
  ),
};
