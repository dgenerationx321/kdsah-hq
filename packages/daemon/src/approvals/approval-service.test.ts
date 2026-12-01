import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HqError } from "@kdsah-hq/shared";
import { openGlobalDb, type GlobalDb } from "../storage/global/open-global-db.js";
import { makeTempDir } from "../storage/sqlite/test-helpers.js";
import { createTestAuthenticator, type TestAuthenticator } from "../testing/test-authenticator.js";
import {
  createApprovalService,
  type ApprovalBinding,
  type ApprovalService,
} from "./approval-service.js";
import { payloadHash } from "./binding.js";
import { createPasskeyStore, type PasskeyStore } from "./passkey-store.js";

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
  const store = createPasskeyStore(db);
  const service = createApprovalService({
    store,
    clock: { now: () => new Date() },
    port: () => PORT,
  });
  return { service, store, db, auth: createTestAuthenticator({ origin: ORIGIN }) };
};

const code = (e: unknown) => (e instanceof HqError ? e.code : String(e));
const fails = async (p: Promise<unknown>) => code(await p.catch((e: unknown) => e));
const merge: ApprovalBinding = {
  kind: "action",
  projectId: "shop-7f3a2c",
  actionId: "act_merge1",
  decision: "approve",
  payloadHash: payloadHash(undefined),
  head: "b".repeat(40),
};

const addPasskey = async (
  service: ApprovalService,
  auth: TestAuthenticator,
  name = "My laptop",
) => {
  const { registrationId, options } = await service.registrationOptions({ agentsAlive: false });
  return service.register({
    registrationId,
    response: auth.register(options),
    name,
    agentsAlive: false,
  });
};

const registered = async () => {
  const s = setup();
  await addPasskey(s.service, s.auth);
  return s;
};

const confirm = async (
  service: ApprovalService,
  auth: TestAuthenticator,
  binding: ApprovalBinding,
) => {
  const { challengeId, options } = await service.approvalOptions(binding);
  return { challengeId, response: auth.assert(options) };
};

describe("passkey approvals (ADR 0011)", () => {
  it("registers the first passkey only while no agent runs", async () => {
    const { service } = setup();
    expect(await fails(service.registrationOptions({ agentsAlive: true }))).toBe("CONFLICT");
    const { service: s2 } = await registered();
    expect(s2.hasPasskey()).toBe(true);
    expect(s2.list()).toEqual([expect.objectContaining({ name: "My laptop" })]);
  });

  it("checks the rule again when the passkey is saved", async () => {
    const { service, auth } = setup();
    // Options asked while nothing ran; an agent started before the passkey was saved.
    const a = await service.registrationOptions({ agentsAlive: false });
    expect(
      await fails(
        service.register({
          registrationId: a.registrationId,
          response: auth.register(a.options),
          name: "x",
          agentsAlive: true,
        }),
      ),
    ).toBe("CONFLICT");
    // Two first-passkey slots: once one is saved, the other no longer counts as "the first".
    const first = await service.registrationOptions({ agentsAlive: false });
    const second = await service.registrationOptions({ agentsAlive: false });
    await service.register({
      registrationId: first.registrationId,
      response: auth.register(first.options),
      name: "Mine",
      agentsAlive: false,
    });
    const other = createTestAuthenticator({ origin: ORIGIN });
    expect(
      await fails(
        service.register({
          registrationId: second.registrationId,
          response: other.register(second.options),
          name: "Theirs",
          agentsAlive: false,
        }),
      ),
    ).toBe("CONFLICT");
    expect(service.list()).toHaveLength(1);
  });

  it("accepts a confirmation for exactly the decision it was asked for, once", async () => {
    const { service, auth } = await registered();
    const proof = await confirm(service, auth, merge);
    await service.verify(proof, merge);
    expect(await fails(service.verify(proof, merge))).toBe("APPROVAL_REQUIRED");
  });

  it("binds the payload and the merge head, not just the item", async () => {
    const { service, auth } = await registered();
    const otherHead: ApprovalBinding = { ...merge, head: "c".repeat(40) };
    expect(await fails(service.verify(await confirm(service, auth, merge), otherHead))).toBe(
      "APPROVAL_REQUIRED",
    );
    const answer = (text: string): ApprovalBinding => ({
      ...merge,
      decision: "answer",
      payloadHash: payloadHash({ text }),
    });
    expect(
      await fails(
        service.verify(await confirm(service, auth, answer("yes")), answer("delete it all")),
      ),
    ).toBe("APPROVAL_REQUIRED");
    // Key order does not matter: the payload is hashed in canonical form.
    expect(payloadHash({ a: 1, b: [2, { c: 3, d: 4 }] })).toBe(
      payloadHash({ b: [2, { d: 4, c: 3 }], a: 1 }),
    );
  });

  it("keeps one open challenge per decision", async () => {
    const { service, auth } = await registered();
    const old = await confirm(service, auth, merge);
    const fresh = await confirm(service, auth, merge);
    expect(await fails(service.verify(old, merge))).toBe("APPROVAL_REQUIRED");
    await service.verify(fresh, merge);
  });

  it("refuses a confirmation for another decision, without user verification, or from another site", async () => {
    const { service, auth } = await registered();
    const deny: ApprovalBinding = { ...merge, decision: "deny" };
    expect(await fails(service.verify(await confirm(service, auth, merge), deny))).toBe(
      "APPROVAL_REQUIRED",
    );
    const b = await service.approvalOptions(merge);
    expect(
      await fails(
        service.verify(
          { challengeId: b.challengeId, response: auth.assert(b.options, { userVerified: false }) },
          merge,
        ),
      ),
    ).toBe("APPROVAL_REQUIRED");
    const c = await service.approvalOptions(merge);
    expect(
      await fails(
        service.verify(
          {
            challengeId: c.challengeId,
            response: auth.assert(c.options, { origin: "http://evil.localhost:7420" }),
          },
          merge,
        ),
      ),
    ).toBe("APPROVAL_REQUIRED");
    expect(await fails(service.verify(undefined, merge))).toBe("APPROVAL_REQUIRED");
  });

  it("refuses a passkey nobody registered, and needs an existing passkey to add another", async () => {
    const { service } = await registered();
    const stranger = createTestAuthenticator({ origin: ORIGIN });
    expect(await fails(service.verify(await confirm(service, stranger, merge), merge))).toBe(
      "APPROVAL_REQUIRED",
    );
    expect(await fails(service.registrationOptions({ agentsAlive: false }))).toBe(
      "APPROVAL_REQUIRED",
    );
  });

  it("adds a second passkey with a confirmation from the first; reset removes all and allows a new first", async () => {
    const { service, auth } = await registered();
    const { registrationId, options } = await service.registrationOptions({
      agentsAlive: true,
      approval: await confirm(service, auth, { kind: "add-passkey" }),
    });
    await service.register({
      registrationId,
      response: createTestAuthenticator({ origin: ORIGIN }).register(options),
      name: "Phone",
      agentsAlive: true,
    });
    expect(service.list()).toHaveLength(2);
    service.reset();
    expect(service.hasPasskey()).toBe(false);
    const next = createTestAuthenticator({ origin: ORIGIN });
    await addPasskey(service, next, "New laptop");
    await service.verify(await confirm(service, next, merge), merge);
  });

  it("freezes every approval when the passkey list changes outside HQ", async () => {
    const { service, auth, store } = await registered();
    const forged = createTestAuthenticator({ origin: ORIGIN });
    // An agent writes its own passkey straight into global.db.
    insertForeign(store, forged);
    expect(service.tampered()).toBe(true);
    expect(await fails(service.approvalOptions(merge))).toBe("FORBIDDEN");
    expect(await fails(service.verify(undefined, merge))).toBe("FORBIDDEN");
    expect(await fails(service.registrationOptions({ agentsAlive: false }))).toBe("FORBIDDEN");
    expect(service.list()).toEqual([expect.objectContaining({ name: "My laptop" })]);
    // Recovery: reset clears the alarm and the forged row.
    service.reset();
    expect(service.tampered()).toBe(false);
    await addPasskey(service, auth);
    await service.verify(await confirm(service, auth, merge), merge);
  });

  it("a counter touch is not tampering; an outside removal is", async () => {
    const { service, auth, store } = await registered();
    await service.verify(await confirm(service, auth, merge), merge); // touch: allowed
    expect(service.tampered()).toBe(false);
    store.clear();
    expect(service.tampered()).toBe(true);
  });

  it("raises the alarm when a known row's public key is swapped, even with the same id", async () => {
    const { service, db } = await registered();
    db.sqlite.prepare("UPDATE passkeys SET public_key = 'AAAA'").run();
    expect(service.tampered()).toBe(true);
  });

  it("verifies against the pinned key, and ignores a corrupt transports column", async () => {
    const { service, auth, db } = await registered();
    db.sqlite.prepare("UPDATE passkeys SET transports = 'not json'").run();
    // transports is outside the fingerprint: no alarm, and no crash either.
    await service.verify(await confirm(service, auth, merge), merge);
  });

  it("refuses an approval challenge while no passkey exists", async () => {
    const { service } = setup();
    expect(await fails(service.approvalOptions(merge))).toBe("APPROVAL_REQUIRED");
  });

  it("keeps a bounded number of open registrations", async () => {
    const { service, auth } = setup();
    const first = await service.registrationOptions({ agentsAlive: false });
    for (let i = 0; i < 40; i++) await service.registrationOptions({ agentsAlive: false });
    // The oldest slot was evicted.
    expect(
      await fails(
        service.register({
          registrationId: first.registrationId,
          response: auth.register(first.options),
          name: "x",
          agentsAlive: false,
        }),
      ),
    ).toBe("APPROVAL_REQUIRED");
  });
});

/** Inserts a passkey row the way an agent with file access could, bypassing the service. */
const insertForeign = (store: PasskeyStore, auth: TestAuthenticator): void => {
  store.add({
    id: "pk_forged",
    credentialId: auth.credentialId,
    publicKey: "AAAA",
    counter: 0,
    transports: null,
    name: "Forged",
    createdAt: new Date().toISOString(),
    lastUsedAt: null,
  });
};
