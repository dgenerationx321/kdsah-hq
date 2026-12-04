import { findPath, type Grid } from "./astar.js";
import type { PathAnswer, PathRequest } from "./protocol.js";

/** The worker's side: keeps the grid it was sent and answers each `find` with its path. */
export const createPathServer = (): ((request: PathRequest) => PathAnswer | undefined) => {
  let grid: Grid | undefined;
  return (request) => {
    if (request.type === "grid") {
      // A grid whose mask does not match its size is not used: every find then answers null.
      const ok =
        Number.isInteger(request.cols) &&
        Number.isInteger(request.rows) &&
        request.walkable.length === request.cols * request.rows;
      grid = ok
        ? { cols: request.cols, rows: request.rows, walkable: request.walkable }
        : undefined;
      return undefined;
    }
    return {
      id: request.id,
      path: grid === undefined ? null : findPath(grid, request.from, request.to),
    };
  };
};
