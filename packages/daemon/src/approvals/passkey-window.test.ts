import { describe, expect, it } from "vitest";
import type { PasskeyWindow } from "@kdsah-hq/shared";
import type { ApprovalBinding, ApprovalService } from "./approval-service.js";
import { withPasskeyWindow } from "./passkey-window.js";

const proof = { challengeId: "apr_1", response: {} } as unknown as Parameters<
  ApprovalService["verify"]
>[0];
const action: ApprovalBinding = {
  kind: "action",
  projectId: "shop",
  actionId: "act_1",
  decision: "approve",
  payloadHash: "h",
};

/** A fake passkey service: a proof always verifies, no proof never does. */
const setup = (window: PasskeyWindow, opts: { tampered?: boolean } = {}) => {
  let now = Date.parse("2026-12-09T10:00:00Z");
  const saved: PasskeyWindow[] = [];
  let challenges = 0;
  const inner = {
    hasPasskey: () => true,
    tampered: () => opts.tampered === true,
    list: () => [],
    registrationOptions: () => Promise.reject(new Error("unused")),
    register: () => Promise.reject(new Error("unused")),
    reset: () => undefined,
    approvalOptions: () => {
      challenges += 1;
      return Promise.resolve({ challengeId: "apr_1", options: {} });
    },
    verify: (p: unknown) =>
      p === undefined
        ? Promise.reject(new Error("passkey required"))
        : Promise.resolve({ passkeyId: "pk_1" }),
  } as unknown as ApprovalService;
  const approvals = withPasskeyWindow(inner, {
    initial: window,
    persist: (w) => {
      saved.push(w);
    },
    clock: { now: () => new Date(now) },
  });
  return {
    approvals,
    advance: (ms: number) => {
      now += ms;
    },
    saved,
    challenges: () => challenges,
  };
};

describe("passkey window (OQ-36, ADR 0082)", () => {
  it("asks every time by default", async () => {
    const { approvals } = setup("always");
    await approvals.verify(proof, action);
    expect(await approvals.approvalOptions(action)).not.toHaveProperty("skip");
    await expect(approvals.verify(undefined, action)).rejects.toThrow("passkey required");
  });

  it("skips the passkey inside the window after one confirmation, and asks again after it", async () => {
    const t = setup("15m");
    await expect(t.approvals.verify(undefined, action)).rejects.toThrow();
    await t.approvals.verify(proof, action);
    expect(await t.approvals.approvalOptions(action)).toEqual({ skip: true });
    expect(await t.approvals.verify(undefined, action)).toEqual({ passkeyId: "window:pk_1" });
    expect(t.approvals.windowState().openUntil).toBe("2026-12-09T10:15:00.000Z");
    t.advance(15 * 60_000);
    expect(await t.approvals.approvalOptions(action)).not.toHaveProperty("skip");
    await expect(t.approvals.verify(undefined, action)).rejects.toThrow();
  });

  it("never asks with never, and the audit says so", async () => {
    const { approvals } = setup("never");
    expect(await approvals.approvalOptions(action)).toEqual({ skip: true });
    expect(await approvals.verify(undefined, action)).toEqual({ passkeyId: "policy:never" });
  });

  it("always asks to add a passkey or change the setting", async () => {
    const t = setup("never");
    expect(await t.approvals.approvalOptions({ kind: "add-passkey" })).not.toHaveProperty("skip");
    await expect(
      t.approvals.verify(undefined, { kind: "approval-policy", window: "always" }),
    ).rejects.toThrow();
  });

  it("skips nothing while the passkey list looks tampered with", async () => {
    const { approvals } = setup("never", { tampered: true });
    expect(await approvals.approvalOptions(action)).not.toHaveProperty("skip");
    await expect(approvals.verify(undefined, action)).rejects.toThrow();
  });

  it("closes an open window when the setting changes, and saves the new one", async () => {
    const t = setup("8h");
    await t.approvals.verify(proof, action);
    t.approvals.setWindow("1h");
    expect(t.saved).toEqual(["1h"]);
    expect(t.approvals.windowState()).toEqual({ window: "1h" });
    await expect(t.approvals.verify(undefined, action)).rejects.toThrow();
  });

  it("holds a stricter setting in this run even when the file cannot be written", async () => {
    let now = 0;
    const approvals = withPasskeyWindow(
      {
        hasPasskey: () => true,
        tampered: () => false,
        verify: (p: unknown) =>
          p === undefined
            ? Promise.reject(new Error("passkey required"))
            : Promise.resolve({ passkeyId: "pk_1" }),
      } as unknown as ApprovalService,
      {
        initial: "never",
        persist: () => {
          throw new Error("settings.json is broken");
        },
        clock: { now: () => new Date((now += 1)) },
      },
    );
    expect(approvals.setWindow("always")).toBe(false);
    expect(approvals.windowState()).toEqual({ window: "always" });
    await expect(approvals.verify(undefined, action)).rejects.toThrow();
  });

  it("goes back to every time when every passkey is reset", async () => {
    const t = setup("never");
    t.approvals.reset();
    expect(t.saved).toEqual(["always"]);
    await expect(t.approvals.verify(undefined, action)).rejects.toThrow();
  });
});
