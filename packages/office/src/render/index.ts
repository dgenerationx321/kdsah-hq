/**
 * The office renderer (PixiJS, browser only; docs/plans/p3-10-office-engine.md part B). The UI loads it
 * lazily, after the dashboard paints (§1.16).
 */
export { createOffice, type OfficeHandle, type OfficeOptions, type OfficeStats } from "./office.js";
export { assignDesks, fitZoom, variantOf, walkAt, type OfficeAgent } from "./plan.js";
export type { Cue, LifeInput, Scene } from "../life/director.js";
