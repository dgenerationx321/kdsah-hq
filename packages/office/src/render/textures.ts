import { Rectangle, Texture } from "pixi.js";
import type { Atlas } from "../sprites/atlas.js";

/** The atlas as one GPU texture and a sub-texture per frame (§1.16: one atlas, one upload). */
export interface OfficeTextures {
  frame(name: string): Texture;
  destroy(): void;
}

/**
 * Uploads the atlas once. Pixels stay crisp: nearest-neighbour sampling, no mipmaps (the atlas has a
 * 1 px gutter, enough at whole-pixel positions, ADR 0058).
 */
export const createTextures = (atlas: Atlas): OfficeTextures => {
  const canvas = document.createElement("canvas");
  canvas.width = atlas.w;
  canvas.height = atlas.h;
  const ctx = canvas.getContext("2d");
  if (ctx === null) throw new Error("This browser cannot draw to a canvas");
  ctx.putImageData(new ImageData(new Uint8ClampedArray(atlas.data), atlas.w, atlas.h), 0, 0);
  const base = Texture.from(canvas);
  base.source.scaleMode = "nearest";
  base.source.autoGenerateMipmaps = false;
  const cache = new Map<string, Texture>();
  return {
    frame(name) {
      const hit = cache.get(name);
      if (hit !== undefined) return hit;
      const r = atlas.frames[name];
      if (r === undefined) throw new Error(`The office atlas has no frame "${name}"`);
      const texture = new Texture({
        source: base.source,
        frame: new Rectangle(r.x, r.y, r.w, r.h),
      });
      cache.set(name, texture);
      return texture;
    },
    destroy() {
      for (const t of cache.values()) t.destroy(false);
      cache.clear();
      base.destroy(true);
    },
  };
};
