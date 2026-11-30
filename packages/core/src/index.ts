export const PACKAGE_NAME = "@kdsah-hq/core";

export { createEventStore, type EventGuard, type EventStoreDeps } from "./events/event-store.js";
export { createSubscriberHub, type SubscriberHub } from "./events/subscribers.js";
