import { z } from "zod";
import { hqErrorFromZod, HqError } from "../errors.js";
import { ActorSchema, type Actor, type AgentId, type TaskId } from "../ids.js";
import { accessEvents } from "./access.js";
import { opsEvents } from "./ops.js";
import { planEvents } from "./plan.js";
import { prEvents } from "./pr.js";
import { projectEvents } from "./project.js";
import { taskEvents } from "./task.js";
import { teamEvents } from "./team.js";

export * from "./access.js";
export * from "./common.js";
export * from "./ops.js";
export * from "./plan.js";
export * from "./pr.js";
export * from "./project.js";
export * from "./task.js";
export * from "./team.js";

/** Every event HQ records: one member per type in §1.5, plus the ADR 0002, 0007 and 0025 ones. */
export const HqEventSchema = z.discriminatedUnion("type", [
  ...projectEvents,
  ...planEvents,
  ...teamEvents,
  ...taskEvents,
  ...prEvents,
  ...opsEvents,
  ...accessEvents,
]);
export type HqEvent = z.infer<typeof HqEventSchema>;
export type HqEventType = HqEvent["type"];
export type HqEventOf<T extends HqEventType> = Extract<HqEvent, { type: T }>;

export const EVENT_TYPES: readonly HqEventType[] = HqEventSchema.options.map(
  (member) => member.shape.type.value,
);

/** Metadata the event store adds on append (§1.5 `events` columns). */
export interface EventMeta {
  id: number;
  at: string;
  actor: Actor;
}

/** An event as read back from the store: the typed event plus its metadata, flat. */
export type StoredEvent = HqEvent & EventMeta;

/** One `events` row before insert. `payload` is the event without `type`, as JSON (§1.5). */
export interface NewEventRow {
  at: string;
  actor: Actor;
  agentId: AgentId | null;
  taskId: TaskId | null;
  type: HqEventType;
  payload: string;
}

/** One `events` row as stored. */
export interface EventRow extends NewEventRow {
  id: number;
}

/** Validates unknown input as an event; throws `HqError('EVENT_INVALID')` with plain reasons. */
export const parseEvent = (input: unknown): HqEvent => {
  const result = HqEventSchema.safeParse(input);
  if (!result.success) throw hqErrorFromZod("EVENT_INVALID", "Event is not valid", result.error);
  return result.data;
};

const parseActor = (actor: unknown): Actor => {
  const result = ActorSchema.safeParse(actor);
  if (!result.success)
    throw hqErrorFromZod("EVENT_INVALID", "Event actor is not valid", result.error);
  return result.data;
};

const liftedId = (event: HqEvent, key: "agentId" | "taskId"): string | null => {
  const value: unknown = (event as Record<string, unknown>)[key];
  return typeof value === "string" ? value : null;
};

/** Splits a validated event into an `events` row; `agentId`/`taskId` feed the §1.5 indexes. */
export const toEventRow = (event: HqEvent, meta: { at: string; actor: Actor }): NewEventRow => {
  const { type, ...payload } = parseEvent(event);
  return {
    at: meta.at,
    actor: parseActor(meta.actor),
    agentId: liftedId(event, "agentId") as AgentId | null,
    taskId: liftedId(event, "taskId") as TaskId | null,
    type,
    payload: JSON.stringify(payload),
  };
};

/** Rebuilds a typed, validated event from a stored row. */
export const fromEventRow = (row: EventRow): StoredEvent => {
  let payload: unknown;
  try {
    payload = JSON.parse(row.payload);
  } catch (cause) {
    throw new HqError("EVENT_INVALID", `Event ${String(row.id)} has a payload that is not JSON`, {
      cause,
    });
  }
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    throw new HqError("EVENT_INVALID", `Event ${String(row.id)} payload must be a JSON object`);
  }
  const event = parseEvent({ ...payload, type: row.type });
  return { ...event, id: row.id, at: row.at, actor: parseActor(row.actor) };
};
