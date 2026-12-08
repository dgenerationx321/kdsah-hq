import { Rectangle, Texture } from "pixi.js";
import {
  AVATAR_H,
  AVATAR_POSES,
  AVATAR_W,
  avatarImage,
  avatarLookOf,
  type AvatarPose,
} from "../sprites/avatar.js";
import type { OfficeAgent } from "./plan.js";

/**
 * Each agent's 40×60 frames (the redesign, R1 art in the office, R3): one small sheet per agent, built
 * when it first appears (its look comes from its id and its role's outfit) and freed when it leaves. A
 * team of 20 needs 20 sheets of 17 frames; each is about 0.65 ms of drawing per frame, once.
 */
export interface AvatarTextures {
  frame(agent: OfficeAgent, pose: AvatarPose): Texture;
  /** Frees the sheets of agents no longer in the office. */
  keep(agents: readonly OfficeAgent[]): void;
  destroy(): void;
}

const GUTTER = 1;
const keyOf = (agent: OfficeAgent): string => `${agent.id}:${agent.role}`;

interface Sheet {
  base: Texture;
  frames: Map<AvatarPose, Texture>;
}

const buildSheet = (agent: OfficeAgent): Sheet => {
  const canvas = document.createElement("canvas");
  canvas.width = AVATAR_POSES.length * (AVATAR_W + GUTTER);
  canvas.height = AVATAR_H;
  const ctx = canvas.getContext("2d");
  if (ctx === null) throw new Error("This browser cannot draw to a canvas");
  const look = avatarLookOf(agent.id, agent.role);
  AVATAR_POSES.forEach((pose, i) => {
    const img = avatarImage(look, pose);
    ctx.putImageData(
      new ImageData(new Uint8ClampedArray(img.data), img.w, img.h),
      i * (AVATAR_W + GUTTER),
      0,
    );
  });
  const base = Texture.from(canvas);
  base.source.scaleMode = "nearest";
  base.source.autoGenerateMipmaps = false;
  const frames = new Map<AvatarPose, Texture>();
  AVATAR_POSES.forEach((pose, i) => {
    frames.set(
      pose,
      new Texture({
        source: base.source,
        frame: new Rectangle(i * (AVATAR_W + GUTTER), 0, AVATAR_W, AVATAR_H),
      }),
    );
  });
  return { base, frames };
};

const free = (sheet: Sheet): void => {
  for (const t of sheet.frames.values()) t.destroy(false);
  sheet.base.destroy(true);
};

export const createAvatarTextures = (): AvatarTextures => {
  const sheets = new Map<string, Sheet>();
  return {
    frame(agent, pose) {
      const key = keyOf(agent);
      let sheet = sheets.get(key);
      if (sheet === undefined) {
        sheet = buildSheet(agent);
        sheets.set(key, sheet);
      }
      const t = sheet.frames.get(pose);
      if (t === undefined) throw new Error(`No avatar frame "${pose}"`);
      return t;
    },
    keep(agents) {
      const wanted = new Set(agents.map(keyOf));
      for (const [key, sheet] of sheets) {
        if (wanted.has(key)) continue;
        free(sheet);
        sheets.delete(key);
      }
    },
    destroy() {
      for (const sheet of sheets.values()) free(sheet);
      sheets.clear();
    },
  };
};
