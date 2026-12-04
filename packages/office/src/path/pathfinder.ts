import type { Point } from "../layout/types.js";
import { findPath, type Grid } from "./astar.js";
import { isPathAnswer, type PathWorker } from "./protocol.js";

export interface Pathfinder {
  /** The shortest walk, or null when there is none. */
  find(from: Point, to: Point): Promise<Point[] | null>;
  /**
   * Stops the worker. Questions still waiting answer null (the office is going away: nobody walks);
   * later questions are answered on this thread.
   */
  dispose(): void;
}

/**
 * Paths on the office grid (§1.16: A\* off the render path). With a worker the search runs there and
 * answers come back by id; without one — or once the worker fails — it runs on this thread, so a path is
 * always answered.
 */
export const createPathfinder = (grid: Grid, createWorker?: () => PathWorker): Pathfinder => {
  let worker: PathWorker | undefined;
  let next = 0;
  const waiting = new Map<
    number,
    { from: Point; to: Point; resolve: (p: Point[] | null) => void }
  >();
  const fallBack = (): void => {
    worker?.terminate();
    worker = undefined;
    for (const [id, job] of waiting) {
      waiting.delete(id);
      job.resolve(findPath(grid, job.from, job.to));
    }
  };
  if (createWorker !== undefined) {
    try {
      worker = createWorker();
      worker.addEventListener("message", (event) => {
        if (!isPathAnswer(event.data)) return;
        const job = waiting.get(event.data.id);
        if (job === undefined) return;
        waiting.delete(event.data.id);
        job.resolve(event.data.path);
      });
      worker.addEventListener("error", fallBack);
      worker.addEventListener("messageerror", fallBack);
      worker.postMessage({
        type: "grid",
        cols: grid.cols,
        rows: grid.rows,
        walkable: grid.walkable,
      });
    } catch {
      worker = undefined;
    }
  }
  return {
    find(from, to) {
      if (worker === undefined) return Promise.resolve(findPath(grid, from, to));
      const id = (next += 1);
      const target = worker;
      return new Promise((resolve) => {
        waiting.set(id, { from, to, resolve });
        target.postMessage({ type: "find", id, from, to });
      });
    },
    dispose() {
      worker?.terminate();
      worker = undefined;
      for (const job of waiting.values()) job.resolve(null);
      waiting.clear();
    },
  };
};
