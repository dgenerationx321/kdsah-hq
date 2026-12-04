import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_NOTIFICATIONS, type MachineSettingsView } from "@kdsah-hq/shared";
import { createHarness } from "../testing/harness.js";

/** This machine's settings in the UI (ADR 0056): sandbox mode (OQ-24) and notifications. */

let h = createHarness();
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
});

const start = async () => {
  const home = h.home();
  const daemon = await h.daemon(home);
  const get = async (): Promise<MachineSettingsView> =>
    (await (await h.api(daemon, "/api/settings")).json()) as MachineSettingsView;
  const put = (body: unknown) => h.api(daemon, "/api/settings", { method: "PUT", body });
  return { home, daemon, get, put };
};

describe("machine settings", () => {
  it("start unset: no sandbox mode, every notification on", async () => {
    const { get } = await start();
    expect(await get()).toEqual({ sandboxMode: null, notifications: DEFAULT_NOTIFICATIONS });
  });

  it("change the sandbox mode without a passkey and keep the rest of the file", async () => {
    const { home, get, put } = await start();
    const quiet = {
      ...DEFAULT_NOTIFICATIONS,
      events: { ...DEFAULT_NOTIFICATIONS.events, milestoneDone: false },
      quietHours: { from: "22:30", to: "07:00" },
    };
    expect((await put({ notifications: quiet })).status).toBe(200);
    const res = await put({ sandboxMode: "lite" });
    expect(res.status).toBe(200);
    expect(await get()).toEqual({ sandboxMode: "lite", notifications: quiet });
    const file = JSON.parse(readFileSync(join(home.root, "settings.json"), "utf8")) as unknown;
    expect(file).toEqual({ version: 1, sandboxMode: "lite", notifications: quiet });
  });

  it("refuse bad values, and never overwrite a file that cannot be read", async () => {
    const { home, get, put } = await start();
    expect((await put({})).status).toBe(400);
    expect((await put({ sandboxMode: "docker" })).status).toBe(400);
    const sameTime = { ...DEFAULT_NOTIFICATIONS, quietHours: { from: "07:00", to: "07:00" } };
    expect((await put({ notifications: sameTime })).status).toBe(400);
    expect(
      (
        await put({
          notifications: { ...DEFAULT_NOTIFICATIONS, quietHours: { from: "7", to: "8" } },
        })
      ).status,
    ).toBe(400);
    const path = join(home.root, "settings.json");
    writeFileSync(path, "{ not json");
    expect((await get()).error).toBeDefined();
    const res = await put({ sandboxMode: "sbx" });
    expect(res.status).toBe(409);
    expect(readFileSync(path, "utf8")).toBe("{ not json");
  });

  it("need the token", async () => {
    const { daemon } = await start();
    expect((await h.api(daemon, "/api/settings", { token: "nope" })).status).toBe(401);
  });
});
