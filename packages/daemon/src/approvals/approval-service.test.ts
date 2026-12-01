import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HqError } from "@kdsah-hq/shared";
import { openGlobalDb, type GlobalDb } from "../storage/global/open-global-db.js";
import { makeTempDir } from "../storage/sqlite/test-helpers.js";
import { createTestAuthenticator } from "../testing/test-authenticator.js";
import { createApprovalService, type ApprovalBinding } from "./approval-service.js";
import { createPasskeyStore } from "./passkey-store.js";

const temp = makeTempDir();
const dbs: GlobalDb[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
});

const PORT = 7420;
const ORIGIN = `http://localhost:${String(PORT)}`;

const setup = () => {
  const db = openGlobalDb(join(temp.dir, `g-${String(Math.random()).slice(2)}.db`));
  dbs.push(db);
  const service = createApprovalService({
    store: createPasskeyStore(db),
    clock: { now: () => new Date() },
    port: () => PORT,
  });
  return { service, auth: createTestAuthenticator({ origin: ORIGIN }) };
};

const code = (e: unknown) => (e instanceof HqError ? e.code : String(e));
const merge: ApprovalBinding = {
  kind: "action",
  projectId: "shop-7f3a2c",
  actionId: "act_merge1",
  decision: "approve",
};

const registered = async () => {
  const s = setup();
  const options = await s.service.registrationOptions({ agentsRunning: false });
  await s.service.register(s.auth.register(options), "My laptop");
  return s;
};

describe("passkey approvals (ADR 0011)", () => {
  it("registers the first passkey only while no agent runs", async () => {
    const { service } = setup();
    expect(
      code(await service.registrationOptions({ agentsRunning: true }).catch((e: unknown) => e)),
    ).toBe("CONFLICT");
    const { service: s2 } = await registered();
    expect(s2.hasPasskey()).toBe(true);
    expect(s2.list()).toEqual([expect.objectContaining({ name: "My laptop" })]);
  });

  it("accepts a confirmation for exactly the decision it was asked for, once", async () => {
    const { service, auth } = await registered();
    const { challengeId, options } = await service.approvalOptions(merge);
    const response = auth.assert(options);
    await service.verify({ challengeId, response }, merge);
    // Single use: the same confirmation cannot be used again.
    expect(
      code(await service.verify({ challengeId, response }, merge).catch((e: unknown) => e)),
    ).toBe("APPROVAL_REQUIRED");
  });

  it("refuses a confirmation for another decision, without user verification, or from another site", async () => {
    const { service, auth } = await registered();
    const deny: ApprovalBinding = { ...merge, decision: "deny" };
    const a = await service.approvalOptions(merge);
    expect(
      code(
        await service
          .verify({ challengeId: a.challengeId, response: auth.assert(a.options) }, deny)
          .catch((e: unknown) => e),
      ),
    ).toBe("APPROVAL_REQUIRED");
    const b = await service.approvalOptions(merge);
    expect(
      code(
        await service
          .verify(
            {
              challengeId: b.challengeId,
              response: auth.assert(b.options, { userVerified: false }),
            },
            merge,
          )
          .catch((e: unknown) => e),
      ),
    ).toBe("APPROVAL_REQUIRED");
    const c = await service.approvalOptions(merge);
    expect(
      code(
        await service
          .verify(
            {
              challengeId: c.challengeId,
              response: auth.assert(c.options, { origin: "http://evil.localhost:7420" }),
            },
            merge,
          )
          .catch((e: unknown) => e),
      ),
    ).toBe("APPROVAL_REQUIRED");
    expect(code(await service.verify(undefined, merge).catch((e: unknown) => e))).toBe(
      "APPROVAL_REQUIRED",
    );
  });

  it("refuses a passkey nobody registered, and needs an existing passkey to add another", async () => {
    const { service } = await registered();
    const stranger = createTestAuthenticator({ origin: ORIGIN });
    const a = await service.approvalOptions(merge);
    expect(
      code(
        await service
          .verify({ challengeId: a.challengeId, response: stranger.assert(a.options) }, merge)
          .catch((e: unknown) => e),
      ),
    ).toBe("APPROVAL_REQUIRED");
    expect(
      code(await service.registrationOptions({ agentsRunning: false }).catch((e: unknown) => e)),
    ).toBe("APPROVAL_REQUIRED");
  });

  it("adds a second passkey with a confirmation from the first, and reset removes all", async () => {
    const { service, auth } = await registered();
    const { challengeId, options } = await service.approvalOptions({ kind: "add-passkey" });
    const creation = await service.registrationOptions({
      agentsRunning: true,
      approval: { challengeId, response: auth.assert(options) },
    });
    await service.register(createTestAuthenticator({ origin: ORIGIN }).register(creation), "Phone");
    expect(service.list()).toHaveLength(2);
    service.reset();
    expect(service.hasPasskey()).toBe(false);
  });
});
