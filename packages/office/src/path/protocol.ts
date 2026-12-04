import type { Point } from "../layout/types.js";

/** Messages between the pathfinder and its worker (A\* off the render path, §1.16). */
export type PathRequest =
  | { type: "grid"; cols: number; rows: number; walkable: Uint8Array }
  | { type: "find"; id: number; from: Point; to: Point };

export interface PathAnswer {
  id: number;
  path: Point[] | null;
}

/** The part of a Worker the pathfinder uses (a fake in tests). */
export interface PathWorker {
  postMessage(message: PathRequest): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  addEventListener(type: "error" | "messageerror", listener: (event: unknown) => void): void;
  terminate(): void;
}

const isPoint = (p: unknown): boolean =>
  typeof p === "object" &&
  p !== null &&
  Number.isInteger((p as { x?: unknown }).x) &&
  Number.isInteger((p as { y?: unknown }).y);

/** An answer from the worker: an id and a path of whole-number points, or null. */
export const isPathAnswer = (data: unknown): data is PathAnswer => {
  if (typeof data !== "object" || data === null) return false;
  const { id, path } = data as { id?: unknown; path?: unknown };
  return typeof id === "number" && (path === null || (Array.isArray(path) && path.every(isPoint)));
};
