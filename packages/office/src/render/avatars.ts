import { Rectangle, Texture } from "pixi.js";
import {
  AVATAR_H,
  AVATAR_POSES,
  AVATAR_W,
  avatarImage,
  avatarLookOf,
  type AvatarPose,
} from "../sprites/avatar.js";
import type { PixelImage } from "../sprites/image.js";
import type { OfficeAgent } from "./plan.js";

/**
 * Every agent's 40×60 frames in ONE texture (the redesign, R3): a row of 17 frames per agent. One
 * texture keeps the people in one batch with the room's atlas (a software GPU pays for every texture a
 * batch samples, §1.16). An agent's frames are drawn once, when it first appears (about 0.65 ms each);
 * a change of team only re-packs the drawn frames into a new texture.
 */
export interface AvatarTextures {
  /**
   * Makes sure these agents' frames are in the texture (and only theirs). True when the texture was
   * re-packed: every sprite must then take its frame again.
   */
  ensure(agents: readonly OfficeAgent[]): boolean;
  frame(agent: OfficeAgent, pose: AvatarPose): Texture;
  destroy(): void;
}

const GUTTER = 1;
const keyOf = (agent: OfficeAgent): string => `${agent.id}:${agent.role}`;

export const createAvatarTextures = (): AvatarTextures => {
  /** Drawn frames, kept while their agent is in the office (drawing is the costly part). */
  const drawn = new Map<string, PixelImage[]>();
  let rows: string[] = [];
  let base: Texture | undefined;
  let frames = new Map<string, Texture>();

  const pack = (): void => {
    for (const t of frames.values()) t.destroy(false);
    frames = new Map();
    base?.destroy(true);
    base = undefined;
    if (rows.length === 0) return;
    const canvas = document.createElement("canvas");
    canvas.width = AVATAR_POSES.length * (AVATAR_W + GUTTER);
    canvas.height = rows.length * (AVATAR_H + GUTTER);
    const ctx = canvas.getContext("2d");
    if (ctx === null) throw new Error("This browser cannot draw to a canvas");
    rows.forEach((key, r) => {
      drawn.get(key)?.forEach((img, i) => {
        ctx.putImageData(
          new ImageData(new Uint8ClampedArray(img.data), img.w, img.h),
          i * (AVATAR_W + GUTTER),
          r * (AVATAR_H + GUTTER),
        );
      });
    });
    const texture = Texture.from(canvas);
    texture.source.scaleMode = "nearest";
    texture.source.autoGenerateMipmaps = false;
    base = texture;
    rows.forEach((key, r) => {
      AVATAR_POSES.forEach((pose, i) => {
        frames.set(
          `${key}:${pose}`,
          new Texture({
            source: texture.source,
            frame: new Rectangle(
              i * (AVATAR_W + GUTTER),
              r * (AVATAR_H + GUTTER),
              AVATAR_W,
              AVATAR_H,
            ),
          }),
        );
      });
    });
  };

  return {
    ensure(agents) {
      const wanted = [...new Set(agents.map(keyOf))];
      const same = wanted.length === rows.length && wanted.every((k, i) => rows[i] === k);
      if (same) return false;
      for (const agent of agents) {
        const key = keyOf(agent);
        if (drawn.has(key)) continue;
        const look = avatarLookOf(agent.id, agent.role);
        drawn.set(
          key,
          AVATAR_POSES.map((pose) => avatarImage(look, pose)),
        );
      }
      for (const key of [...drawn.keys()]) if (!wanted.includes(key)) drawn.delete(key);
      rows = wanted;
      pack();
      return true;
    },
    frame(agent, pose) {
      const t = frames.get(`${keyOf(agent)}:${pose}`);
      if (t === undefined) throw new Error(`No avatar frame for ${agent.id} (${pose})`);
      return t;
    },
    destroy() {
      for (const t of frames.values()) t.destroy(false);
      frames.clear();
      base?.destroy(true);
      base = undefined;
      drawn.clear();
    },
  };
};
