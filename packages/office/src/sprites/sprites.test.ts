import { describe, expect, it } from "vitest";
import type { Rect } from "../layout/types.js";
import { generateLayout } from "../layout/generate.js";
import {
  AGENT_FRAME_NAMES,
  agentFrameName,
  agentImage,
  agentRows,
  lookOf,
  ROLES,
} from "./agents.js";
import { AGENT_FRAMES, PROP_ART } from "./art.js";
import { buildOfficeAtlas, furnitureFrame, officeImages, packAtlas } from "./atlas.js";
import { BUBBLE_H, BUBBLE_KINDS, BUBBLE_W } from "./bubbles.js";
import { blank, paint } from "./image.js";
import { VARIANTS } from "./palette.js";

/** The office's procedural pixel art and its atlas (§1.15, §1.16). */

describe("pixel art", () => {
  it("every frame is 16 x 16 and paints with known colours", () => {
    for (const rows of [...Object.values(AGENT_FRAMES), ...Object.values(PROP_ART)]) {
      expect(rows).toHaveLength(16);
      for (const r of rows) expect(r).toHaveLength(16);
    }
    for (const rows of Object.values(PROP_ART)) expect(() => paint(rows)).not.toThrow();
  });

  it("each role and variant draws every frame, and roles differ", () => {
    const fronts = new Set<string>();
    for (const role of ROLES) {
      for (let v = 0; v < VARIANTS; v += 1) {
        for (const frame of AGENT_FRAME_NAMES) {
          const img = agentImage(role, v, frame);
          expect([img.w, img.h]).toEqual([16, 16]);
          expect(img.data.some((value, i) => i % 4 === 3 && value > 0)).toBe(true);
        }
      }
      fronts.add(Buffer.from(agentImage(role, 0, "down-stand").data).toString("base64"));
    }
    expect(fronts.size).toBe(ROLES.length);
    // The same agent always looks the same; a variant changes skin or hair.
    expect(lookOf("qa", 1)).toEqual(lookOf("qa", 4));
    expect(lookOf("qa", 1)).not.toEqual(lookOf("qa", 2));
    expect(agentFrameName("qa", 4, "down-a")).toBe("agent:qa:1:down-a");
  });
});

/**
 * A frame's shape with colour taken away: each letter becomes the order it first appears in. Two roles
 * with the same pattern differ only by colour (§1.15: never by colour alone).
 */
const shape = (rows: readonly string[]): string => {
  const seen = new Map<string, string>();
  return rows
    .join("|")
    .split("")
    .map((c) => {
      if (c === "." || c === "|") return c;
      if (!seen.has(c)) seen.set(c, String.fromCharCode(65 + seen.size));
      return seen.get(c) ?? c;
    })
    .join("");
};

describe("roles by shape", () => {
  it.each(AGENT_FRAME_NAMES)("every role has its own shape in frame %s, colours aside", (frame) => {
    const shapes = new Set(ROLES.map((role) => shape(agentRows(role, frame))));
    expect(shapes.size).toBe(ROLES.length);
  });
});

const overlaps = (a: Rect, b: Rect): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

describe("atlas", () => {
  it("packs every frame once, without overlaps, into a power-of-two image", () => {
    const atlas = buildOfficeAtlas();
    const rects = Object.values(atlas.frames);
    expect(rects.length).toBe(Object.keys(officeImages()).length);
    expect(rects.length).toBeGreaterThan(ROLES.length * VARIANTS * AGENT_FRAME_NAMES.length);
    expect(atlas.w).toBe(512);
    expect(Math.log2(atlas.h) % 1).toBe(0);
    expect(atlas.data).toHaveLength(atlas.w * atlas.h * 4);
    for (let i = 0; i < rects.length; i += 1) {
      const a = rects[i];
      if (a === undefined) continue;
      expect(a.x + a.w).toBeLessThanOrEqual(atlas.w);
      expect(a.y + a.h).toBeLessThanOrEqual(atlas.h);
      for (let j = i + 1; j < rects.length; j += 1) {
        const b = rects[j];
        if (b !== undefined) expect(overlaps(a, b)).toBe(false);
      }
    }
  });

  it("has a frame for every piece of furniture any office uses", () => {
    const frames = buildOfficeAtlas().frames;
    for (const n of [1, 9, 21]) {
      for (const seed of ["a", "proj_x", "proj_y", "proj_z"]) {
        for (const f of generateLayout({ seed, desks: n }).furniture) {
          expect(frames[furnitureFrame(f)], `${f.kind} ${String(f.variant)}`).toBeDefined();
        }
      }
    }
  });

  it("copies each image to its place, and is the same every time", () => {
    const red = blank(2, 1);
    red.data.set([255, 0, 0, 255, 255, 0, 0, 255]);
    const packed = packAtlas({ red });
    const r = packed.frames.red;
    expect(r).toBeDefined();
    if (r === undefined) return;
    const i = (r.y * packed.w + r.x) * 4;
    expect([...packed.data.subarray(i, i + 8)]).toEqual([255, 0, 0, 255, 255, 0, 0, 255]);
    expect(buildOfficeAtlas().frames).toEqual(buildOfficeAtlas().frames);
  });

  it("draws every office v2 bubble at its size (ADR 0088)", () => {
    const images = officeImages();
    for (const kind of BUBBLE_KINDS) {
      expect(images[`bubble2:${kind}`], kind).toMatchObject({ w: BUBBLE_W, h: BUBBLE_H });
    }
  });
});
