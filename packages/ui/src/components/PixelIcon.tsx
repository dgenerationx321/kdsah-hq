/** Small pixel icons for the HUD (8×8 grid, crisp at any zoom); decorative, a label always sits beside. */
export type PixelIconName =
  "agent" | "coin" | "flag" | "inbox" | "machine" | "back" | "key" | "down" | "bell";

const SHAPES: Record<PixelIconName, readonly (readonly [number, number, number, number])[]> = {
  // A chevron pointing down (a menu opens).
  down: [
    [0, 2, 2, 1],
    [6, 2, 2, 1],
    [1, 3, 2, 1],
    [5, 3, 2, 1],
    [2, 4, 4, 1],
    [3, 5, 2, 1],
  ],
  // A bell: dome, rim and clapper.
  bell: [
    [3, 0, 2, 1],
    [2, 1, 4, 1],
    [1, 2, 6, 3],
    [0, 5, 8, 1],
    [3, 7, 2, 1],
  ],
  // A head over shoulders.
  agent: [
    [3, 0, 2, 2],
    [2, 1, 1, 1],
    [5, 1, 1, 1],
    [3, 2, 2, 1],
    [1, 4, 6, 1],
    [1, 5, 6, 3],
  ],
  // A coin with a slot.
  coin: [
    [2, 0, 4, 1],
    [1, 1, 6, 1],
    [0, 2, 3, 4],
    [5, 2, 3, 4],
    [1, 6, 6, 1],
    [2, 7, 4, 1],
  ],
  // A flag on a pole.
  flag: [
    [1, 0, 1, 8],
    [2, 0, 5, 1],
    [2, 1, 4, 1],
    [2, 2, 5, 1],
    [2, 3, 4, 1],
  ],
  // An inbox tray.
  inbox: [
    [0, 3, 1, 5],
    [7, 3, 1, 5],
    [0, 7, 8, 1],
    [1, 4, 2, 1],
    [5, 4, 2, 1],
    [3, 5, 2, 1],
    [2, 0, 4, 1],
    [3, 1, 2, 2],
  ],
  // A machine: a box with two lights.
  machine: [
    [0, 1, 8, 1],
    [0, 6, 8, 1],
    [0, 2, 1, 4],
    [7, 2, 1, 4],
    [2, 3, 1, 1],
    [4, 3, 1, 1],
    [2, 7, 4, 1],
  ],
  // A key: a ring and a toothed shaft.
  key: [
    [0, 1, 3, 1],
    [0, 2, 1, 2],
    [2, 2, 1, 2],
    [0, 4, 3, 1],
    [3, 2, 5, 1],
    [5, 3, 1, 2],
    [7, 3, 1, 1],
  ],
  // A step back.
  back: [
    [1, 3, 1, 2],
    [2, 2, 1, 4],
    [3, 1, 1, 6],
    [4, 3, 3, 2],
  ],
};

export const PixelIcon = ({ name, size = 12 }: { name: PixelIconName; size?: number }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 8 8"
    shapeRendering="crispEdges"
    aria-hidden="true"
    className="shrink-0 fill-current"
  >
    {SHAPES[name].map(([x, y, w, h]) => (
      <rect key={`${String(x)}-${String(y)}`} x={x} y={y} width={w} height={h} />
    ))}
  </svg>
);
