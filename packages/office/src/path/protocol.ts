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
  addEventListener(type: "error", listener: (event: unknown) => void): void;
  terminate(): void;
}

export const isPathAnswer = (data: unknown): data is PathAnswer =>
  typeof data === "object" &&
  data !== null &&
  typeof (data as { id?: unknown }).id === "number" &&
  "path" in data;
