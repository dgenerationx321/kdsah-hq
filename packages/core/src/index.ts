export const PACKAGE_NAME = "@kdsah-hq/core";

export {
  createEventStore,
  type AppendParticipant,
  type EventStoreDeps,
} from "./events/event-store.js";
export { readEvents } from "./events/read.js";
export { createSubscriberHub, type SubscriberHub } from "./events/subscribers.js";
export * from "./projections/index.js";
