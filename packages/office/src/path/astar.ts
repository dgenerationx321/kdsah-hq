import type { Point } from "../layout/types.js";

/** A grid to walk on: 1 where an agent may stand. */
export interface Grid {
  cols: number;
  rows: number;
  walkable: Uint8Array;
}

/** A min-heap of node indexes by score; ties go to the node pushed first (deterministic paths). */
class Heap {
  private readonly items: number[] = [];
  private readonly scores: number[] = [];
  private readonly order: number[] = [];
  private counter = 0;

  get size(): number {
    return this.items.length;
  }

  push(item: number, score: number): void {
    this.items.push(item);
    this.scores.push(score);
    this.order.push((this.counter += 1));
    this.up(this.items.length - 1);
  }

  pop(): number | undefined {
    const top = this.items[0];
    const last = this.items.length - 1;
    if (last < 0) return undefined;
    this.swap(0, last);
    this.items.pop();
    this.scores.pop();
    this.order.pop();
    this.down(0);
    return top;
  }

  private less(a: number, b: number): boolean {
    const sa = this.scores[a] ?? 0;
    const sb = this.scores[b] ?? 0;
    return sa < sb || (sa === sb && (this.order[a] ?? 0) < (this.order[b] ?? 0));
  }

  private swap(a: number, b: number): void {
    for (const list of [this.items, this.scores, this.order]) {
      const t = list[a] ?? 0;
      list[a] = list[b] ?? 0;
      list[b] = t;
    }
  }

  private up(i: number): void {
    let n = i;
    while (n > 0) {
      const parent = (n - 1) >> 1;
      if (!this.less(n, parent)) return;
      this.swap(n, parent);
      n = parent;
    }
  }

  private down(i: number): void {
    let n = i;
    for (;;) {
      const l = 2 * n + 1;
      const r = l + 1;
      let best = n;
      if (l < this.items.length && this.less(l, best)) best = l;
      if (r < this.items.length && this.less(r, best)) best = r;
      if (best === n) return;
      this.swap(n, best);
      n = best;
    }
  }
}

const NEIGHBOURS = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
] as const;

/**
 * The shortest walk from `from` to `to` (both included) with 4-neighbour steps, or null when there is
 * none or either end is not walkable. A\* with the Manhattan distance; deterministic for a given grid.
 */
export const findPath = (grid: Grid, from: Point, to: Point): Point[] | null => {
  const { cols, rows, walkable } = grid;
  const inside = (p: Point): boolean => p.x >= 0 && p.y >= 0 && p.x < cols && p.y < rows;
  if (!inside(from) || !inside(to)) return null;
  const start = from.y * cols + from.x;
  const goal = to.y * cols + to.x;
  if (walkable[start] !== 1 || walkable[goal] !== 1) return null;
  if (start === goal) return [{ x: from.x, y: from.y }];
  const cost = new Float64Array(cols * rows).fill(Infinity);
  const came = new Int32Array(cols * rows).fill(-1);
  const closed = new Uint8Array(cols * rows);
  const h = (i: number): number =>
    Math.abs((i % cols) - to.x) + Math.abs(Math.floor(i / cols) - to.y);
  const open = new Heap();
  cost[start] = 0;
  open.push(start, h(start));
  while (open.size > 0) {
    const current = open.pop();
    if (current === undefined) break;
    if (current === goal) {
      const path: Point[] = [];
      for (let n = goal; n !== -1; n = came[n] ?? -1) {
        path.push({ x: n % cols, y: Math.floor(n / cols) });
        if (n === start) break;
      }
      return path.reverse();
    }
    if (closed[current] === 1) continue;
    closed[current] = 1;
    const cx = current % cols;
    const cy = Math.floor(current / cols);
    for (const [dx, dy] of NEIGHBOURS) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
      const next = ny * cols + nx;
      if (walkable[next] !== 1 || closed[next] === 1) continue;
      const tentative = (cost[current] ?? Infinity) + 1;
      if (tentative < (cost[next] ?? Infinity)) {
        cost[next] = tentative;
        came[next] = current;
        open.push(next, tentative + h(next));
      }
    }
  }
  return null;
};

/** Every tile reachable from `from` (breadth first), as a 0/1 mask. */
export const reachable = (grid: Grid, from: Point): Uint8Array => {
  const { cols, rows, walkable } = grid;
  const seen = new Uint8Array(cols * rows);
  const start = from.y * cols + from.x;
  if (walkable[start] !== 1) return seen;
  const queue = [start];
  seen[start] = 1;
  // The queue grows while it is walked: for-of reads its length on every step.
  for (const n of queue) {
    const x = n % cols;
    const y = Math.floor(n / cols);
    for (const [dx, dy] of NEIGHBOURS) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
      const next = ny * cols + nx;
      if (walkable[next] === 1 && seen[next] === 0) {
        seen[next] = 1;
        queue.push(next);
      }
    }
  }
  return seen;
};
