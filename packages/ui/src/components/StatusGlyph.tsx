import type { MessageKey } from "../i18n/en.js";
import { useT } from "../app/prefs.js";

/** Every state the UI shows; each has its own shape, colour and label (never colour alone). */
export type Status =
  "passed" | "failed" | "waiting" | "working" | "needsYou" | "paused" | "stopped";

const COLOUR: Record<Status, string> = {
  passed: "text-ok",
  failed: "text-danger",
  waiting: "text-text-muted",
  working: "text-info",
  needsYou: "text-accent",
  paused: "text-text-muted",
  stopped: "text-text-muted",
};

const LABEL: Record<Status, MessageKey> = {
  passed: "status.passed",
  failed: "status.failed",
  waiting: "status.waiting",
  working: "status.working",
  needsYou: "status.needsYou",
  paused: "status.paused",
  stopped: "status.stopped",
};

/** Pixel shapes on an 8×8 grid, drawn as SVG rectangles so they stay crisp at any zoom. */
const SHAPES: Record<Status, readonly (readonly [number, number, number, number])[]> = {
  // Filled square.
  passed: [[1, 1, 6, 6]],
  // A cross.
  failed: [
    [1, 1, 2, 2],
    [5, 1, 2, 2],
    [3, 3, 2, 2],
    [1, 5, 2, 2],
    [5, 5, 2, 2],
  ],
  // A hollow ring.
  waiting: [
    [2, 1, 4, 1],
    [2, 6, 4, 1],
    [1, 2, 1, 4],
    [6, 2, 1, 4],
  ],
  // Three bars of a busy monitor.
  working: [
    [1, 2, 6, 1],
    [1, 4, 4, 1],
    [1, 6, 5, 1],
  ],
  // An exclamation mark.
  needsYou: [
    [3, 0, 2, 5],
    [3, 6, 2, 2],
  ],
  // Two pause bars.
  paused: [
    [1, 1, 2, 6],
    [5, 1, 2, 6],
  ],
  // A dash.
  stopped: [[1, 3, 6, 2]],
};

/**
 * The status shape alone; decorative when a label sits next to it. `inherit` takes the surrounding text
 * colour (on a filled badge, where the status colour would vanish into the fill).
 */
export const StatusGlyph = ({
  status,
  size = 12,
  inherit = false,
}: {
  status: Status;
  size?: number;
  inherit?: boolean;
}) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 8 8"
    shapeRendering="crispEdges"
    aria-hidden="true"
    className={`${inherit ? "" : COLOUR[status]} shrink-0 fill-current`}
  >
    {SHAPES[status].map(([x, y, w, h]) => (
      <rect key={`${String(x)}-${String(y)}`} x={x} y={y} width={w} height={h} />
    ))}
  </svg>
);

/** A status badge: shape and label together (the status's own name unless a label is given). */
export const StatusBadge = ({ status, label }: { status: Status; label?: string }) => {
  const t = useT();
  return (
    <span className="inline-flex items-center gap-1.5 rounded-sm border border-border px-2 py-0.5 text-xs">
      <StatusGlyph status={status} />
      <span>{label ?? t(LABEL[status])}</span>
    </span>
  );
};
