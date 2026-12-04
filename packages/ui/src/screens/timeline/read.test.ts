import { describe, expect, it } from "vitest";
import type { ClientEvent } from "@kdsah-hq/shared";
import { en, type MessageKey } from "../../i18n/en.js";
import { hi } from "../../i18n/hi.js";
import { labelVars } from "./labels.js";
import { readNewest } from "./model.js";

/** Reading the newest events without gaps, and ids turned into words (P3-08 part B review). */

const ev = (id: number, over: object = {}): ClientEvent =>
  ({ id, at: "2026-12-05T10:00:00Z", actor: "hq", type: "task.created", ...over }) as ClientEvent;

/** The daemon's paging over ids 1..n: newest first, `limit` per page. */
const log =
  (n: number, calls: (number | undefined)[]) => (before: number | undefined, limit: number) => {
    calls.push(before);
    const top = (before ?? n + 1) - 1;
    const events: ClientEvent[] = [];
    for (let id = top; id >= 1 && events.length < limit; id -= 1) events.push(ev(id));
    const last = events.at(-1)?.id;
    return Promise.resolve({ events, nextBefore: last !== undefined && last > 1 ? last : null });
  };

describe("readNewest", () => {
  it("reads one page when the list is empty", async () => {
    const calls: (number | undefined)[] = [];
    const got = await readNewest(log(1000, calls), 0, 200);
    expect(got.events).toHaveLength(200);
    expect(got.nextBefore).toBe(801);
    expect(got.complete).toBe(true);
    expect(calls).toEqual([undefined]);
  });

  it("pages back after a burst until it meets what the list has: no gap", async () => {
    const calls: (number | undefined)[] = [];
    // The list had up to #300; 450 new events arrived.
    const got = await readNewest(log(750, calls), 300, 200);
    const ids = got.events.map((e) => e.id);
    expect(ids[0]).toBe(750);
    expect(ids).toContain(301);
    expect(got.complete).toBe(true);
    expect(calls).toEqual([undefined, 551, 351]);
  });

  it("says when it stopped before meeting the list", async () => {
    const got = await readNewest(log(5000, []), 100, 200, 3);
    expect(got.complete).toBe(false);
  });
});

describe("labelVars", () => {
  const tFor =
    (dict: Record<string, string>) =>
    (key: MessageKey): string =>
      dict[key] ?? key;

  it("turns id values into words, in English and Hindi", () => {
    const gate = ev(1, { type: "gate.failed", gate: "security" });
    const vars: Record<string, string | number> = { gate: "security" };
    labelVars(gate, vars, tFor(en));
    expect(vars.gate).toBe(en["gate.security"]);
    const access = ev(2, { type: "access.granted", kind: "domain", scope: "hour" });
    const hiVars: Record<string, string | number> = { kind: "domain", scope: "hour" };
    labelVars(access, hiVars, tFor(hi));
    expect(hiVars).toEqual({ kind: hi["inbox.access.domain"], scope: hi["inbox.access.hour"] });
    const unknown: Record<string, string | number> = { gate: "future" };
    labelVars(gate, unknown, tFor(en));
    expect(unknown.gate).toBe("future");
  });
});
