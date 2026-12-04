import { RoleIdSchema, type RoleId } from "@kdsah-hq/shared";
import { AGENT_FRAMES, ROLE_MARKS, type AgentFrame } from "./art.js";
import { paint, type PixelImage } from "./image.js";
import {
  COLORS,
  DEFAULT_HAIR,
  DEFAULT_SKIN,
  HAIRS,
  PANTS,
  ROLE_COLORS,
  SHOES,
  SKINS,
  VARIANTS,
  type Rgba,
} from "./palette.js";

export const ROLES: readonly RoleId[] = RoleIdSchema.options;
export const AGENT_FRAME_NAMES = Object.keys(AGENT_FRAMES) as AgentFrame[];

/** Which skin and hair a role's variant has (the same agent always looks the same). */
export const lookOf = (role: RoleId, variant: number): { skin: Rgba; hair: Rgba } => {
  const r = ROLES.indexOf(role);
  const v = ((variant % VARIANTS) + VARIANTS) % VARIANTS;
  return {
    skin: SKINS[(r + v) % SKINS.length] ?? DEFAULT_SKIN,
    hair: HAIRS[(r * 2 + v) % HAIRS.length] ?? DEFAULT_HAIR,
  };
};

/** The facing whose role marks a frame uses (typing is seen from behind). */
const facingOf = (frame: AgentFrame): "down" | "up" | "side" =>
  frame.startsWith("down") ? "down" : frame.startsWith("side") ? "side" : "up";

/** One agent frame for a role and variant: the base art in its colours, with the role's marks. */
export const agentImage = (role: RoleId, variant: number, frame: AgentFrame): PixelImage => {
  const look = lookOf(role, variant);
  const roleColors = ROLE_COLORS[role];
  const colors: Record<string, Rgba> = {
    ...COLORS,
    h: look.hair,
    s: look.skin,
    c: roleColors.shirt,
    d: roleColors.shade,
    a: roleColors.accessory,
    p: PANTS,
    f: SHOES,
  };
  return paint(agentRows(role, frame), colors);
};

/** A frame's letter rows with the role's marks drawn in (before colours: its shape). */
export const agentRows = (role: RoleId, frame: AgentFrame): string[] => {
  const rows = AGENT_FRAMES[frame].map((r) => r.split(""));
  for (const [x, y, letter] of ROLE_MARKS[role][facingOf(frame)]) {
    const row = rows[y];
    if (row !== undefined) row[x] = letter;
  }
  return rows.map((r) => r.join(""));
};

/** An agent's atlas frame name. */
export const agentFrameName = (role: RoleId, variant: number, frame: AgentFrame): string =>
  `agent:${role}:${String(((variant % VARIANTS) + VARIANTS) % VARIANTS)}:${frame}`;
