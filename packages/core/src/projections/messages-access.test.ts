import { describe, expect, it } from "vitest";
import {
  accessRequestsProjection,
  grantsProjection,
  type AccessRequestsState,
  type GrantsState,
} from "./access.js";
import { messagesProjection, type MessagesState } from "./messages.js";
import { milestonesProjection } from "./milestones.js";
import { stored } from "./test-helpers.js";

const sent = (overrides: Record<string, unknown> = {}): MessagesState =>
  messagesProjection.apply({}, stored("message.sent", overrides));

describe("messages projection", () => {
  it("queues a message and delivers it once to the agent it is for", () => {
    let s = sent({ toId: "meera" });
    const id = Object.keys(s)[0] ?? "";
    expect(s[id]?.deliveredAt).toBeUndefined();
    s = messagesProjection.apply(
      s,
      stored("message.delivered", { messageId: id, agentId: "meera", via: "stop_hook" }),
    );
    expect(s[id]).toMatchObject({ deliveredTo: "meera", deliveredVia: "stop_hook" });
    expect(() =>
      messagesProjection.apply(s, stored("message.delivered", { messageId: id, agentId: "meera" })),
    ).toThrow(/already delivered/);
  });

  it("refuses delivery to an agent the message is not for, and to user/hq messages", () => {
    const toMeera = sent({ toId: "meera" });
    const id = Object.keys(toMeera)[0] ?? "";
    expect(() =>
      messagesProjection.apply(
        toMeera,
        stored("message.delivered", { messageId: id, agentId: "ravi" }),
      ),
    ).toThrow(/is for meera, not ravi/);
    const toUser = sent({ toId: "user" });
    const userId = Object.keys(toUser)[0] ?? "";
    expect(() =>
      messagesProjection.apply(
        toUser,
        stored("message.delivered", { messageId: userId, agentId: "meera" }),
      ),
    ).toThrow(/is for user, not for an agent/);
  });

  it("delivers a message to the lead to whichever agent holds the role", () => {
    const s = sent({ toId: "lead" });
    const id = Object.keys(s)[0] ?? "";
    const next = messagesProjection.apply(
      s,
      stored("message.delivered", { messageId: id, agentId: "arjun" }),
    );
    expect(next[id]?.deliveredTo).toBe("arjun");
  });

  it("refuses a duplicate message id and delivery of an unknown message", () => {
    const s = sent();
    expect(() => messagesProjection.apply(s, stored("message.sent"))).toThrow(/already exists/);
    expect(() =>
      messagesProjection.apply({}, stored("message.delivered", { messageId: "msg_nothere" })),
    ).toThrow(/does not exist/);
  });
});

const requested = (): AccessRequestsState =>
  accessRequestsProjection.apply({}, stored("access.requested"));

describe("access requests projection", () => {
  it("is pending until a grant names it, then granted once", () => {
    let s = requested();
    expect(s.req_domain1?.status).toBe("pending");
    s = accessRequestsProjection.apply(s, stored("access.granted"));
    expect(s.req_domain1).toMatchObject({ status: "granted", grantId: "grant_dom1" });
    expect(() =>
      accessRequestsProjection.apply(s, stored("access.granted", { grantId: "grant_dom2" })),
    ).toThrow(/already granted/);
  });

  it("is denied when its Inbox item is resolved as denied", () => {
    const s = accessRequestsProjection.apply(
      requested(),
      stored("action.resolved", { actionId: "act_access1", resolution: "denied" }),
    );
    expect(s.req_domain1?.status).toBe("denied");
    expect(() => accessRequestsProjection.apply(s, stored("access.granted"))).toThrow(
      /already denied/,
    );
  });

  it("ignores Inbox decisions for other items and approvals (the grant carries those)", () => {
    const s = requested();
    expect(
      accessRequestsProjection.apply(
        s,
        stored("action.resolved", { actionId: "act_access1", resolution: "approved" }),
      ),
    ).toBe(s);
    expect(
      accessRequestsProjection.apply(
        s,
        stored("action.resolved", { actionId: "act_other1", resolution: "denied" }),
      ),
    ).toBe(s);
  });

  it("refuses a grant for something other than what was asked, or for another agent", () => {
    expect(() =>
      accessRequestsProjection.apply(
        requested(),
        stored("access.granted", { value: "evil.example.com" }),
      ),
    ).toThrow(/asked for domain api.razorpay.com/);
    expect(() =>
      accessRequestsProjection.apply(requested(), stored("access.granted", { agentId: "ravi" })),
    ).toThrow(/names ravi, but meera asked/);
  });

  it("refuses a second request on the same Inbox item, so a denial reaches exactly one", () => {
    expect(() =>
      accessRequestsProjection.apply(
        requested(),
        stored("access.requested", { requestId: "req_domain2" }),
      ),
    ).toThrow(/Inbox item act_access1 already belongs to another access request/);
  });

  it("accepts a project-wide grant for a request (no agent named)", () => {
    const s = accessRequestsProjection.apply(
      requested(),
      stored("access.granted", { scope: "project", agentId: undefined, expiresAt: undefined }),
    );
    expect(s.req_domain1?.status).toBe("granted");
  });
});

describe("grants projection", () => {
  const granted = (): GrantsState => grantsProjection.apply({}, stored("access.granted"));

  it("is active until revoked, revoked once, with the reason", () => {
    let s = granted();
    expect(s.grant_dom1).toMatchObject({ status: "active", expiresAt: "2026-11-30T13:00:00.000Z" });
    s = grantsProjection.apply(s, stored("access.revoked", {}, "2026-11-30T13:00:00.000Z"));
    expect(s.grant_dom1).toMatchObject({ status: "revoked", revokedReason: "expired" });
    expect(() =>
      grantsProjection.apply(s, stored("access.revoked", {}, "2026-11-30T14:00:00.000Z")),
    ).toThrow(/already revoked/);
  });

  it("refuses an expiry before the grant's expiry time, or for a grant that never expires", () => {
    expect(() =>
      grantsProjection.apply(granted(), stored("access.revoked", {}, "2026-11-30T12:59:59.000Z")),
    ).toThrow(/expires at 2026-11-30T13:00:00.000Z, not before/);
    const permanent = grantsProjection.apply(
      {},
      stored("access.granted", { scope: "agent", expiresAt: undefined }),
    );
    expect(() => grantsProjection.apply(permanent, stored("access.revoked"))).toThrow(
      /has no expiry, so it cannot expire/,
    );
    expect(
      grantsProjection.apply(permanent, stored("access.revoked", { reason: "user" })).grant_dom1
        ?.status,
    ).toBe("revoked");
  });

  it("refuses a duplicate grant and revoking an unknown one", () => {
    expect(() => grantsProjection.apply(granted(), stored("access.granted"))).toThrow(
      /already exists/,
    );
    expect(() =>
      grantsProjection.apply({}, stored("access.revoked", { grantId: "grant_none1" })),
    ).toThrow(/does not exist/);
  });
});

describe("milestones projection", () => {
  it("adds the plan's milestones, completes each once, and refuses duplicates", () => {
    let s = milestonesProjection.apply({}, stored("plan.created"));
    expect(s.M1).toMatchObject({
      status: "open",
      title: "Walking skeleton",
      acceptance: ["App boots"],
    });
    expect(() => milestonesProjection.apply(s, stored("plan.created"))).toThrow(/already exists/);
    s = milestonesProjection.apply(s, stored("milestone.completed"));
    expect(s.M1?.status).toBe("completed");
    expect(() => milestonesProjection.apply(s, stored("milestone.completed"))).toThrow(
      /already completed/,
    );
    expect(() =>
      milestonesProjection.apply({}, stored("milestone.completed", { milestoneId: "M7" })),
    ).toThrow(/does not exist/);
  });
});
