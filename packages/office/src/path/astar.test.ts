import { describe, expect, it } from "vitest";
import { findPath, type Grid } from "./astar.js";
import { createPathfinder } from "./pathfinder.js";
import { createPathServer } from "./serve.js";
import { isPathAnswer, type PathRequest, type PathWorker } from "./protocol.js";

/** A* on the office grid and the pathfinder around it (§1.16). */

/** A grid from rows of "." (walkable) and "#" (blocked). */
const grid = (rows: string[]): Grid => ({
  cols: rows[0]?.length ?? 0,
  rows: rows.length,
  walkable: Uint8Array.from(rows.join("").split(""), (c) => (c === "." ? 1 : 0)),
});

const MAZE = grid([".....#....", ".###.#.##.", ".#...#..#.", ".#.#.#.#..", "...#.....#"]);

describe("findPath", () => {
  it("finds a shortest walk around walls, step by step", () => {
    const path = findPath(MAZE, { x: 0, y: 0 }, { x: 9, y: 0 });
    expect(path).not.toBeNull();
    if (path === null) return;
    expect(path[0]).toEqual({ x: 0, y: 0 });
    expect(path.at(-1)).toEqual({ x: 9, y: 0 });
    for (let i = 1; i < path.length; i += 1) {
      const a = path[i - 1];
      const b = path[i];
      if (a === undefined || b === undefined) continue;
      expect(Math.abs(a.x - b.x) + Math.abs(a.y - b.y)).toBe(1);
      expect(MAZE.walkable[b.y * MAZE.cols + b.x]).toBe(1);
    }
    expect(path.length).toBe(shortest(MAZE, { x: 0, y: 0 }, { x: 9, y: 0 }));
  });

  it("is the same path every time", () => {
    expect(findPath(MAZE, { x: 0, y: 4 }, { x: 8, y: 4 })).toEqual(
      findPath(MAZE, { x: 0, y: 4 }, { x: 8, y: 4 }),
    );
  });

  it("answers null when blocked, outside or walled in, and one step for the same tile", () => {
    expect(findPath(MAZE, { x: 0, y: 0 }, { x: 1, y: 1 })).toBeNull();
    expect(findPath(MAZE, { x: -1, y: 0 }, { x: 0, y: 0 })).toBeNull();
    expect(findPath(grid(["..#.."]), { x: 0, y: 0 }, { x: 4, y: 0 })).toBeNull();
    expect(findPath(MAZE, { x: 2, y: 2 }, { x: 2, y: 2 })).toEqual([{ x: 2, y: 2 }]);
  });
});

/** The length (tiles, both ends included) of the shortest walk, by breadth-first search. */
const shortest = (
  g: Grid,
  from: { x: number; y: number },
  to: { x: number; y: number },
): number => {
  const dist = new Map<number, number>([[from.y * g.cols + from.x, 1]]);
  const queue = [from.y * g.cols + from.x];
  // The queue grows while it is walked: for-of reads its length on every step.
  for (const n of queue) {
    const x = n % g.cols;
    const y = Math.floor(n / g.cols);
    for (const [dx, dy] of [
      [0, 1],
      [1, 0],
      [0, -1],
      [-1, 0],
    ] as const) {
      const nx = x + dx;
      const ny = y + dy;
      const next = ny * g.cols + nx;
      if (nx < 0 || ny < 0 || nx >= g.cols || ny >= g.rows) continue;
      if (g.walkable[next] !== 1 || dist.has(next)) continue;
      dist.set(next, (dist.get(n) ?? 0) + 1);
      queue.push(next);
    }
  }
  return dist.get(to.y * g.cols + to.x) ?? -1;
};

/** A worker that runs the real server in a microtask (or fails on demand). */
const fakeWorker = (fail = false) => {
  const listeners: Record<
    "message" | "error" | "messageerror",
    ((e: { data: unknown }) => void)[]
  > = {
    message: [],
    error: [],
    messageerror: [],
  };
  const serve = createPathServer();
  let terminated = false;
  let posts = 0;
  const worker: PathWorker = {
    postMessage(message: PathRequest) {
      posts += 1;
      queueMicrotask(() => {
        if (terminated) return;
        if (fail && message.type === "find") {
          for (const l of listeners.error) l({ data: new Error("worker crashed") });
          return;
        }
        const answer = serve(message);
        if (answer !== undefined) for (const l of listeners.message) l({ data: answer });
      });
    },
    addEventListener(
      type: "message" | "error" | "messageerror",
      listener: (e: { data: unknown }) => void,
    ) {
      listeners[type].push(listener);
    },
    terminate() {
      terminated = true;
    },
  };
  return { worker, posts: () => posts };
};

describe("createPathfinder", () => {
  it("asks the worker and matches answers to questions", async () => {
    const fake = fakeWorker();
    const finder = createPathfinder(MAZE, () => fake.worker);
    const [a, b] = await Promise.all([
      finder.find({ x: 0, y: 0 }, { x: 9, y: 0 }),
      finder.find({ x: 0, y: 4 }, { x: 2, y: 4 }),
    ]);
    expect(a?.at(-1)).toEqual({ x: 9, y: 0 });
    expect(b).toEqual([
      { x: 0, y: 4 },
      { x: 1, y: 4 },
      { x: 2, y: 4 },
    ]);
    expect(fake.posts()).toBe(3);
    finder.dispose();
  });

  it("falls back to this thread when the worker fails, or when there is none", async () => {
    const want = shortest(MAZE, { x: 0, y: 0 }, { x: 9, y: 0 });
    const finder = createPathfinder(MAZE, () => fakeWorker(true).worker);
    expect((await finder.find({ x: 0, y: 0 }, { x: 9, y: 0 }))?.length).toBe(want);
    expect((await createPathfinder(MAZE).find({ x: 0, y: 0 }, { x: 9, y: 0 }))?.length).toBe(want);
    const broken = createPathfinder(MAZE, () => {
      throw new Error("no workers here");
    });
    expect((await broken.find({ x: 0, y: 0 }, { x: 9, y: 0 }))?.length).toBe(want);
  });
});

describe("worker messages", () => {
  it("the server ignores a grid whose mask does not match its size", () => {
    const serve = createPathServer();
    serve({ type: "grid", cols: 3, rows: 3, walkable: new Uint8Array(4).fill(1) });
    expect(serve({ type: "find", id: 1, from: { x: 0, y: 0 }, to: { x: 1, y: 0 } })).toEqual({
      id: 1,
      path: null,
    });
  });

  it("only well-formed answers are taken", () => {
    expect(isPathAnswer({ id: 1, path: null })).toBe(true);
    expect(isPathAnswer({ id: 1, path: [{ x: 0, y: 1 }] })).toBe(true);
    expect(isPathAnswer({ id: 1, path: [{ x: "0", y: 1 }] })).toBe(false);
    expect(isPathAnswer({ id: "1", path: null })).toBe(false);
    expect(isPathAnswer({ id: 1 })).toBe(false);
    expect(isPathAnswer(null)).toBe(false);
  });
});
