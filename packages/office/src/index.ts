/**
 * The office engine (§1.15, §1.16; docs/plans/p3-10-office-engine.md): the layout of a project's office,
 * paths on it, and its pixel art in one atlas. The PixiJS renderer is added in part B.
 */
export { generateLayout, type LayoutInput } from "./layout/generate.js";
export { createRng, hashSeed, type Rng } from "./layout/rng.js";
export * from "./layout/types.js";
export { findPath, reachable, type Grid } from "./path/astar.js";
export { createPathfinder, type Pathfinder } from "./path/pathfinder.js";
export { createPathServer } from "./path/serve.js";
export {
  isPathAnswer,
  type PathAnswer,
  type PathRequest,
  type PathWorker,
} from "./path/protocol.js";
export {
  agentFrameName,
  agentImage,
  agentRows,
  lookOf,
  ROLES,
  AGENT_FRAME_NAMES,
} from "./sprites/agents.js";
export { AGENT_FRAMES, PROP_ART, type AgentFrame } from "./sprites/art.js";
export {
  buildOfficeAtlas,
  furnitureFrame,
  officeImages,
  packAtlas,
  type Atlas,
} from "./sprites/atlas.js";
export type { PixelImage } from "./sprites/image.js";
export { VARIANTS } from "./sprites/palette.js";
export * from "./life/director.js";
export {
  ACCESSORIES,
  AVATAR_H,
  AVATAR_HAIRS,
  AVATAR_POSES,
  AVATAR_SKINS,
  AVATAR_W,
  HAIR_STYLES,
  avatarFrameName,
  avatarImage,
  avatarLookOf,
  type Accessory,
  type AvatarLook,
  type AvatarPose,
  type HairStyle,
} from "./sprites/avatar.js";
export {
  CHAIR_H,
  CHAIR_W,
  DESK_H,
  DESK_W,
  PLANT_H,
  PLANT_W,
  SCREEN_STATES,
  chairBackImage,
  deskLaptopImage,
  deskMonitorsImage,
  plantImage,
  type ScreenState,
} from "./sprites/furniture.js";
