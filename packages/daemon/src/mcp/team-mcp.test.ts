import { afterEach, describe, expect, it } from "vitest";
import {
  type ActionRow,
  type RegisterProjectResult,
  type SessionHost,
  WAKE_NUDGE,
} from "@kdsah-hq/shared";
import { createAgentSupervisor, type AgentWiring } from "../agents/supervisor.js";
import { mintAgentToken } from "../agents/tokens.js";
import { passStaleQuestions } from "../actions/lead-questions.js";
import { createAgentWorld, fixtureEvent, resultJson, resultText } from "../testing/agent-world.js";
import { passThroughGateRunner } from "../flow/pass-through-gates.js";
import { createHarness } from "../testing/harness.js";
import { TOOL_ACL } from "./acl.js";
import { REGISTERED_TOOLS } from "./tools/index.js";

let h = createHarness();
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
});

/** Every tool §1.8 lists. */
const SPEC_TOOLS = [
  "get_my_task",
  "set_my_status",
  "check_inbox",
  "send_message",
  "write_handoff",
  "open_pr",
  "ask_user",
  "request_access",
  "read_plan",
  "list_workers",
  "create_milestone",
  "create_task",
  "update_task",
  "propose_team",
  "set_priority",
  "submit_gate_report",
  // ADR 0039 (OQ-19)
  "submit_spec",
  // ADR 0040 (OQ-19)
  "submit_milestone_review",
  // ADR 0087 (OQ-38)
  "escalate_question",
];

/** With the lead offline a teammate's question goes straight to the user (ADR 0087). */
const leadAway = (w: Awaited<ReturnType<typeof createAgentWorld>>): void => {
  w.runtime.store.append(
    fixtureEvent("agent.state", {
      agentId: "leela",
      status: "offline",
      reason: "session_lost",
      resetAt: undefined,
    }),
    { actor: "hq" },
  );
};

interface Sent {
  messageId: string;
  threadId: string;
}
interface Inbox {
  messages: { messageId: string; threadId: string; from: string; kind: string; body: string }[];
}

const call =
  (client: Awaited<ReturnType<Awaited<ReturnType<typeof createAgentWorld>>["mcp"]>>) =>
  (name: string, args: Record<string, unknown> = {}) =>
    client.callTool({ name, arguments: args });

describe("ACL table (§1.8, §2.4)", () => {
  it("has a row for every §1.8 tool and nothing else", () => {
    expect(Object.keys(TOOL_ACL).sort()).toEqual([...SPEC_TOOLS].sort());
  });

  it("gives the lead none of the powers §1.8 forbids: no such tool exists at all", () => {
    const forbidden = /merge|grant|budget|hire|stop|create_agent|secret|network/;
    for (const name of [...Object.keys(TOOL_ACL), ...REGISTERED_TOOLS]) {
      expect(name).not.toMatch(forbidden);
    }
  });

  it("keeps planner tools lead-only and gate reports to gate roles", () => {
    for (const tool of ["create_task", "propose_team", "set_priority", "list_workers"] as const) {
      expect(TOOL_ACL[tool]).toEqual(["lead"]);
    }
    expect([...TOOL_ACL.submit_gate_report].sort()).toEqual(
      ["qa", "reviewer", "security-engineer"].sort(),
    );
  });
});

describe("messaging", () => {
  it("delivers a message once to the teammate it is for, and threads replies", async () => {
    const w = await createAgentWorld(h);
    const meera = call(await w.mcp(w.tokens.meera));
    const ravi = call(await w.mcp(w.tokens.ravi));

    const sent = resultJson<Sent>(
      await meera("send_message", { to: "ravi", kind: "question", body: "Is the cart API ready?" }),
    );
    const inbox = resultJson<Inbox>(await ravi("check_inbox"));
    expect(inbox.messages).toEqual([
      expect.objectContaining({ from: "meera", kind: "question", threadId: sent.threadId }),
    ]);
    expect(resultJson<Inbox>(await ravi("check_inbox")).messages).toEqual([]);

    const reply = resultJson<Sent>(
      await ravi("send_message", {
        to: "meera",
        kind: "info",
        threadId: sent.threadId,
        body: "Yes, merged this morning.",
      }),
    );
    expect(reply.threadId).toBe(sent.threadId);
    expect(resultJson<Inbox>(await meera("check_inbox")).messages[0]?.body).toBe(
      "Yes, merged this morning.",
    );
  });

  it("refuses messages to yourself, to unknown teammates, and into threads you are not part of", async () => {
    const w = await createAgentWorld(h);
    const meera = call(await w.mcp(w.tokens.meera));
    const lead = call(await w.mcp(w.tokens.lead));
    expect(
      resultText(await meera("send_message", { to: "meera", kind: "info", body: "hi" })),
    ).toMatch(/cannot send a message to yourself/);
    expect(
      resultText(await meera("send_message", { to: "nobody", kind: "info", body: "hi" })),
    ).toMatch(/no teammate called nobody/);
    expect(
      resultText(
        await meera("send_message", {
          to: "ravi",
          kind: "info",
          threadId: "thr_missing1",
          body: "hi",
        }),
      ),
    ).toMatch(/Thread thr_missing1 does not exist/);
    const sent = resultJson<Sent>(
      await meera("send_message", { to: "ravi", kind: "info", body: "hi" }),
    );
    expect(
      resultText(
        await lead("send_message", {
          to: "ravi",
          kind: "info",
          threadId: sent.threadId,
          body: "me too",
        }),
      ),
    ).toMatch(/not part of thread/);
  });

  it("gives messages to 'lead' only to the agent holding the lead role", async () => {
    const w = await createAgentWorld(h);
    const meera = call(await w.mcp(w.tokens.meera));
    const ravi = call(await w.mcp(w.tokens.ravi));
    const lead = call(await w.mcp(w.tokens.lead));
    await meera("send_message", { to: "lead", kind: "blocker", body: "I need the design tokens." });
    expect(resultJson<Inbox>(await ravi("check_inbox")).messages).toEqual([]);
    const inbox = resultJson<Inbox>(await lead("check_inbox"));
    expect(inbox.messages.map((m) => m.body)).toEqual(["I need the design tokens."]);
    expect(resultText(await lead("send_message", { to: "lead", kind: "info", body: "x" }))).toMatch(
      /You are the lead/,
    );
  });

  it("hands queued messages over through the Stop hook instead of going idle", async () => {
    const w = await createAgentWorld(h);
    const meera = call(await w.mcp(w.tokens.meera));
    await w.hook("ravi", "UserPromptSubmit", w.tokens.ravi);
    await meera("send_message", { to: "ravi", kind: "handoff", body: "The cart page is ready." });

    const first = await w.hook("ravi", "Stop", w.tokens.ravi);
    const body = (await first.json()) as { decision?: string; reason?: string };
    expect(body.decision).toBe("block");
    expect(body.reason).toContain("[handoff] from meera");
    expect(body.reason).toContain("The cart page is ready.");
    expect(w.runtime.engine.state("agents").ravi?.status).toBe("working");
    const delivered = [...w.runtime.store.since(0)].filter((e) => e.type === "message.delivered");
    expect(delivered).toEqual([expect.objectContaining({ via: "stop_hook", agentId: "ravi" })]);

    expect(await (await w.hook("ravi", "Stop", w.tokens.ravi)).json()).toEqual({});
    expect(w.runtime.engine.state("agents").ravi?.status).toBe("idle");
  });
});

describe("ask_user → answer", () => {
  it("opens an Inbox question, and the answer comes back to the agent as a message", async () => {
    const w = await createAgentWorld(h);
    leadAway(w);
    const meera = call(await w.mcp(w.tokens.meera));
    await meera("get_my_task");
    const asked = resultJson<{ actionId: string; threadId: string }>(
      await meera("ask_user", { question: "Should prices include GST?", options: ["Yes", "No"] }),
    );
    const item = w.runtime.engine.state("actions")[asked.actionId];
    expect(item).toMatchObject({
      kind: "question",
      status: "open",
      agentId: "meera",
      taskId: "M1-T01",
    });
    expect(w.runtime.engine.state("agents").meera).toMatchObject({
      status: "needs_input",
      reason: "ask_user",
    });

    const url = `/api/projects/${w.project.id}/actions/${asked.actionId}`;
    // Without the passkey nothing is decided; a deny on a question is refused even with it.
    expect(
      (await h.api(w.daemon, url, { body: { decision: "answer", payload: { text: "Yes" } } }))
        .status,
    ).toBe(403);
    expect((await w.resolve(asked.actionId, { decision: "deny" })).status).toBe(400);
    const answered = await w.resolve(asked.actionId, {
      decision: "answer",
      payload: { text: "Yes, prices include GST." },
    });
    expect(answered.status).toBe(200);
    expect(((await answered.json()) as ActionRow).resolution).toBe("answered");
    expect(w.runtime.engine.state("agents").meera?.status).toBe("idle");

    const inbox = resultJson<Inbox>(await meera("check_inbox"));
    expect(inbox.messages).toEqual([
      expect.objectContaining({
        from: "user",
        kind: "decision",
        threadId: asked.threadId,
        body: "Yes, prices include GST.",
      }),
    ]);
    const again = await h.api(w.daemon, url, {
      body: { decision: "answer", payload: { text: "x" } },
    });
    expect(again.status).toBe(409);
  });

  it("refuses an empty answer and a question about someone else's task", async () => {
    const w = await createAgentWorld(h);
    const ravi = call(await w.mcp(w.tokens.ravi));
    expect(
      resultText(await ravi("ask_user", { question: "Is this my task to do?", taskId: "M1-T01" })),
    ).toMatch(/Task M1-T01 is not the task you are working on/);
    const meera = call(await w.mcp(w.tokens.meera));
    const asked = resultJson<{ actionId: string }>(
      await meera("ask_user", { question: "Which colour scheme?" }),
    );
    const empty = await w.resolve(asked.actionId, { decision: "answer", payload: { text: "  " } });
    expect(empty.status).toBe(400);
  });
});

describe("request_access", () => {
  it("opens an access item once, with the value checked in plain words", async () => {
    const w = await createAgentWorld(h);
    const meera = call(await w.mcp(w.tokens.meera));
    const args = {
      kind: "domain",
      value: "api.razorpay.com",
      reason: "Checkout calls the payment API",
    };
    const { requestId } = resultJson<{ requestId: string }>(await meera("request_access", args));
    const request = w.runtime.engine.state("accessRequests")[requestId];
    expect(request).toMatchObject({ status: "pending", agentId: "meera", taskId: "M1-T01" });
    expect(w.runtime.engine.state("actions")[request?.actionId ?? ""]).toMatchObject({
      kind: "access",
      status: "open",
    });
    expect(resultText(await meera("request_access", args))).toMatch(/already asked for domain/);
    expect(
      resultText(await meera("request_access", { ...args, value: "https://api.razorpay.com" })),
    ).toMatch(/The domain must be a bare lowercase domain/);
    expect(
      resultText(await meera("request_access", { ...args, kind: "secret", value: "sk_live_123" })),
    ).toMatch(/The secret must be a secret name like STRIPE_KEY/);
    // The user decides (P1-10): an approval must say how long it lasts.
    const resolve = await w.resolve(request?.actionId ?? "", { decision: "approve" });
    expect(resolve.status).toBe(400);
    expect(await resolve.text()).toMatch(/how long to allow it/);
  });
});

describe("read_plan and list_workers", () => {
  it("shows milestones with their tasks to everyone, and the team only to the lead", async () => {
    const w = await createAgentWorld(h);
    w.runtime.store.append(fixtureEvent("plan.created"), { actor: "hq" });
    const meera = call(await w.mcp(w.tokens.meera));
    const plan = resultJson<{ milestones: { milestoneId: string; tasks: { taskId: string }[] }[] }>(
      await meera("read_plan"),
    );
    expect(plan.milestones).toEqual([
      expect.objectContaining({
        milestoneId: "M1",
        tasks: [expect.objectContaining({ taskId: "M1-T01" })],
      }),
    ]);
    expect(resultText(await meera("read_plan", { milestoneId: "M9" }))).toMatch(
      /Milestone M9 does not exist/,
    );

    expect(resultText(await meera("list_workers"))).toMatch(/may not call list_workers/);
    const lead = call(await w.mcp(w.tokens.lead));
    const { workers } = resultJson<{ workers: { agentId: string; activeTasks: string[] }[] }>(
      await lead("list_workers"),
    );
    expect(workers.find((x) => x.agentId === "meera")?.activeTasks).toEqual(["M1-T01"]);
    expect(workers.map((x) => x.agentId).sort()).toEqual(["leela", "meera", "ravi"]);
  });
});

describe("identity: a token never acts as anyone else (§1.6, §1.13)", () => {
  it("ignores names in headers, URLs and arguments", async () => {
    const w = await createAgentWorld(h);
    // Hooks: the URL's agent id must match the token's agent.
    expect((await w.hook("leela", "Stop", w.tokens.meera)).status).toBe(403);
    // MCP: an X-HQ-Agent header and a "from" argument change nothing.
    const response = await fetch(`${w.daemon.url}/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${w.tokens.meera}`,
        "x-hq-agent": "leela",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "list_workers", arguments: {} },
      }),
    });
    expect(JSON.stringify(await response.json())).toMatch(/may not call list_workers/);
    const meera = call(await w.mcp(w.tokens.meera));
    await meera("send_message", { to: "ravi", kind: "info", body: "hello", from: "leela" });
    const sent = [...w.runtime.store.since(0)].find((e) => e.type === "message.sent");
    expect(sent).toMatchObject({ fromId: "meera" });
    expect(resultJson<Inbox>(await meera("check_inbox")).messages).toEqual([]);
  });

  it("refuses stopped agents and keeps projects apart", async () => {
    const w = await createAgentWorld(h);
    w.runtime.store.append(
      fixtureEvent("agent.state", {
        agentId: "ravi",
        status: "stopped",
        reason: undefined,
        resetAt: undefined,
      }),
      { actor: "hq" },
    );
    await expect(w.mcp(w.tokens.ravi)).rejects.toThrow();

    const { project: other } = (await (
      await h.api(w.daemon, "/api/projects", { body: { path: await h.repo("other") } })
    ).json()) as RegisterProjectResult;
    const { token, tokenHash } = mintAgentToken();
    w.daemon.registry
      .runtime(other.id)
      .store.append(fixtureEvent("agent.hired", { agentId: "zara", name: "zara", tokenHash }), {
        actor: "hq",
      });
    const zara = call(await w.mcp(token));
    expect(
      resultText(await zara("send_message", { to: "meera", kind: "info", body: "hi" })),
    ).toMatch(/no teammate called meera/);
  });
});

describe("wake nudge (§1.6)", () => {
  it("types only the fixed nudge, only into an idle agent's live session", async () => {
    const w = await createAgentWorld(h);
    const written: [string, string][] = [];
    let alive = true;
    const sessionHost = {
      isAlive: () => Promise.resolve(alive),
      write: (agentId: string, text: string) => {
        written.push([agentId, text]);
      },
    } as unknown as SessionHost;
    const wiring = {
      forProject: () => ({ sessionHost, gateRunner: passThroughGateRunner }),
    } as unknown as AgentWiring;
    const supervisor = createAgentSupervisor({
      home: h.home(),
      registry: w.daemon.registry,
      wiring,
      logger: w.daemon.logger.port,
    });
    const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

    supervisor.wake(w.project.id, "ravi"); // provisioning: not idle
    await settle();
    expect(written).toEqual([]);

    await w.hook("ravi", "SessionStart", w.tokens.ravi, { session_id: "s-1" });
    supervisor.wake(w.project.id, "ravi");
    await settle();
    expect(written).toEqual([["ravi", WAKE_NUDGE]]);

    alive = false;
    supervisor.wake(w.project.id, "ravi");
    await settle();
    expect(written).toHaveLength(1);
    await supervisor.stop();
  });
});

describe("questions go to the lead first (OQ-38, ADR 0087)", () => {
  it("the lead answers a teammate's question in its thread, and the teammate goes on", async () => {
    const w = await createAgentWorld(h);
    const meera = call(await w.mcp(w.tokens.meera));
    const leela = call(await w.mcp(w.tokens.lead));
    await meera("get_my_task");
    const asked = resultJson<{ threadId: string; actionId?: string }>(
      await meera("ask_user", { question: "Should prices include GST?", options: ["Yes", "No"] }),
    );
    // No Inbox item: the lead has it.
    expect(asked.actionId).toBeUndefined();
    expect(
      Object.values(w.runtime.engine.state("actions")).filter((a) => a.kind === "question"),
    ).toEqual([]);
    // Waiting on the lead, not on the user.
    expect(w.runtime.engine.state("agents").meera).toMatchObject({
      status: "needs_input",
      reason: "ask_lead",
    });
    const lead = resultJson<Inbox>(await leela("check_inbox"));
    expect(lead.messages).toEqual([
      expect.objectContaining({ from: "meera", kind: "question", threadId: asked.threadId }),
    ]);
    expect(lead.messages[0]?.body).toContain("[M1-T01] Should prices include GST?");
    await leela("send_message", {
      to: "meera",
      kind: "decision",
      body: "Yes: the spec says prices include GST.",
      threadId: asked.threadId,
    });
    expect(w.runtime.engine.state("agents").meera?.status).toBe("idle");
    const inbox = resultJson<Inbox>(await meera("check_inbox"));
    expect(inbox.messages).toEqual([
      expect.objectContaining({ from: "leela", kind: "decision", threadId: asked.threadId }),
    ]);
  });

  it("the lead passes a product decision to the user, whose answer goes to the teammate", async () => {
    const w = await createAgentWorld(h);
    const meera = call(await w.mcp(w.tokens.meera));
    const leela = call(await w.mcp(w.tokens.lead));
    await meera("get_my_task");
    const asked = resultJson<{ threadId: string }>(
      await meera("ask_user", {
        question: "Should guests be able to check out without an account?",
      }),
    );
    const passed = resultJson<{ actionId: string }>(
      await leela("escalate_question", {
        threadId: asked.threadId,
        note: "The spec is silent; I suggest yes, with an email.",
      }),
    );
    const item = w.runtime.engine.state("actions")[passed.actionId];
    expect(item).toMatchObject({ kind: "question", status: "open", agentId: "meera" });
    // Now it waits on the user, and shows so.
    expect(w.runtime.engine.state("agents").meera).toMatchObject({
      status: "needs_input",
      reason: "ask_user",
    });
    expect(item?.body).toContain(
      "From the lead: The spec is silent; I suggest yes, with an email.",
    );
    // Passing it twice is refused.
    expect(resultText(await leela("escalate_question", { threadId: asked.threadId }))).toContain(
      "already in the user's Inbox",
    );
    const answered = await w.resolve(passed.actionId, {
      decision: "answer",
      payload: { text: "Yes, guests may check out." },
    });
    expect(answered.status).toBe(200);
    expect(w.runtime.engine.state("agents").meera?.status).toBe("idle");
    const inbox = resultJson<Inbox>(await meera("check_inbox"));
    expect(inbox.messages.map((m) => [m.from, m.kind])).toEqual(
      expect.arrayContaining([
        ["user", "decision"],
        ["leela", "info"],
      ]),
    );
  });

  it("only the lead may pass a question on, and only a teammate's question to it", async () => {
    const w = await createAgentWorld(h);
    const meera = call(await w.mcp(w.tokens.meera));
    const leela = call(await w.mcp(w.tokens.lead));
    const asked = resultJson<{ threadId: string }>(
      await meera("ask_user", { question: "Which colour is the primary button?" }),
    );
    expect(resultText(await meera("escalate_question", { threadId: asked.threadId }))).toMatch(
      /may not call/u,
    );
    expect(resultText(await leela("escalate_question", { threadId: "thr_nothere1" }))).toContain(
      "has no teammate's question for you",
    );
  });

  it("only an answer in the asker's newest question thread ends its wait", async () => {
    const w = await createAgentWorld(h);
    const meera = call(await w.mcp(w.tokens.meera));
    const leela = call(await w.mcp(w.tokens.lead));
    const first = resultJson<{ threadId: string }>(
      await meera("ask_user", { question: "Is the cart shared between tabs?" }),
    );
    await leela("send_message", {
      to: "meera",
      kind: "decision",
      body: "Yes.",
      threadId: first.threadId,
    });
    const second = resultJson<{ threadId: string }>(
      await meera("ask_user", { question: "Should the cart expire after a day?" }),
    );
    // A follow-up answer in the old thread, or a "checking" note in the new one, keeps it waiting.
    await leela("send_message", {
      to: "meera",
      kind: "decision",
      body: "Also: keep it per tab.",
      threadId: first.threadId,
    });
    await leela("send_message", {
      to: "meera",
      kind: "info",
      body: "Checking the spec.",
      threadId: second.threadId,
    });
    expect(w.runtime.engine.state("agents").meera?.reason).toBe("ask_lead");
    await leela("send_message", {
      to: "meera",
      kind: "decision",
      body: "No expiry.",
      threadId: second.threadId,
    });
    expect(w.runtime.engine.state("agents").meera?.status).toBe("idle");
  });

  it("goes straight to the user while the lead is paused (it could not answer)", async () => {
    const w = await createAgentWorld(h);
    w.runtime.store.append(
      fixtureEvent("agent.state", {
        agentId: "leela",
        status: "paused",
        reason: "user",
        resetAt: undefined,
      }),
      { actor: "hq" },
    );
    const meera = call(await w.mcp(w.tokens.meera));
    const asked = resultJson<{ actionId?: string }>(
      await meera("ask_user", { question: "Which payment provider should we use?" }),
    );
    expect(asked.actionId).toBeDefined();
    expect(w.runtime.engine.state("agents").meera?.reason).toBe("ask_user");
  });

  it("the lead can pass on a question sent to its own id, never one between teammates", async () => {
    const w = await createAgentWorld(h);
    const meera = call(await w.mcp(w.tokens.meera));
    const leela = call(await w.mcp(w.tokens.lead));
    const direct = resultJson<Sent>(
      await meera("send_message", {
        to: "leela",
        kind: "question",
        body: "Do we support refunds?",
      }),
    );
    expect(
      resultJson<{ actionId: string }>(
        await leela("escalate_question", { threadId: direct.threadId }),
      ).actionId,
    ).toBeDefined();
    const peer = resultJson<Sent>(
      await meera("send_message", {
        to: "ravi",
        kind: "question",
        body: "Which port does the API use?",
      }),
    );
    expect(resultText(await leela("escalate_question", { threadId: peer.threadId }))).toContain(
      "has no teammate's question for you",
    );
  });

  it("HQ passes on a question the lead let wait over ten minutes, once, and says so", async () => {
    const w = await createAgentWorld(h);
    const meera = call(await w.mcp(w.tokens.meera));
    const leela = call(await w.mcp(w.tokens.lead));
    await meera("get_my_task");
    await meera("ask_user", { question: "Should the list be sorted by date?" });
    await leela("check_inbox"); // read, then forgotten
    const later = new Date(Date.now() + 11 * 60_000);
    expect(passStaleQuestions(w.runtime, new Date(), (b) => b)).toEqual([]);
    expect(passStaleQuestions(w.runtime, later, (b) => b)).toEqual(["meera"]);
    expect(passStaleQuestions(w.runtime, later, (b) => b)).toEqual([]);
    const items = Object.values(w.runtime.engine.state("actions")).filter(
      (a) => a.kind === "question",
    );
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ agentId: "meera", taskId: "M1-T01" });
    expect(items[0]?.body).toContain("The lead did not answer within 10 minutes");
    expect(w.runtime.engine.state("agents").meera?.reason).toBe("ask_user");
  });

  it("HQ leaves a question alone once the lead answered it (the asker went on)", async () => {
    const w = await createAgentWorld(h);
    const meera = call(await w.mcp(w.tokens.meera));
    const leela = call(await w.mcp(w.tokens.lead));
    const asked = resultJson<{ threadId: string }>(
      await meera("ask_user", { question: "Should the list be sorted by date?" }),
    );
    await leela("send_message", {
      to: "meera",
      kind: "decision",
      body: "Yes.",
      threadId: asked.threadId,
    });
    expect(w.runtime.engine.state("agents").meera?.status).toBe("idle");
    expect(passStaleQuestions(w.runtime, new Date(Date.now() + 11 * 60_000), (b) => b)).toEqual([]);
  });

  it("the lead's own questions still go to the user", async () => {
    const w = await createAgentWorld(h);
    const leela = call(await w.mcp(w.tokens.lead));
    const asked = resultJson<{ actionId: string }>(
      await leela("ask_user", { question: "May the team use a paid map API?" }),
    );
    expect(w.runtime.engine.state("actions")[asked.actionId]).toMatchObject({ kind: "question" });
  });
});

describe("states HQ set are respected (P1-03 review)", () => {
  const pause = (w: Awaited<ReturnType<typeof createAgentWorld>>, agentId: string) => {
    w.runtime.store.append(
      fixtureEvent("agent.state", {
        agentId,
        status: "paused",
        reason: "user",
        resetAt: undefined,
      }),
      { actor: "hq" },
    );
  };

  it("never tells a paused agent to keep working through its Stop hook", async () => {
    const w = await createAgentWorld(h);
    pause(w, "ravi");
    const meera = call(await w.mcp(w.tokens.meera));
    await meera("send_message", { to: "ravi", kind: "info", body: "When you are back: hi." });
    expect(await (await w.hook("ravi", "Stop", w.tokens.ravi)).json()).toEqual({});
    expect([...w.runtime.store.since(0)].some((e) => e.type === "message.delivered")).toBe(false);
    expect(w.runtime.engine.state("agents").ravi?.status).toBe("paused");
  });

  it("keeps a paused agent paused when it asks the user, and after the answer", async () => {
    const w = await createAgentWorld(h);
    leadAway(w);
    pause(w, "meera");
    const meera = call(await w.mcp(w.tokens.meera));
    const asked = resultJson<{ actionId: string }>(
      await meera("ask_user", { question: "May I continue after the pause?" }),
    );
    expect(w.runtime.engine.state("agents").meera?.status).toBe("paused");
    const answered = await w.resolve(asked.actionId, {
      decision: "answer",
      payload: { text: "Yes, later." },
    });
    expect(answered.status).toBe(200);
    expect(w.runtime.engine.state("agents").meera?.status).toBe("paused");
  });
});

describe("wake wiring (P1-03 review)", () => {
  it("send_message and an answer both wake the idle recipient through the daemon", async () => {
    const written: [string, string][] = [];
    const sessionHost = {
      isAlive: () => Promise.resolve(true), // alive: recovery leaves the agents alone
      write: (agentId: string, text: string) => {
        written.push([agentId, text]);
      },
    };
    const wiring = {
      pollMs: 600_000,
      forProject: () => ({
        sessionHost,
        gateRunner: passThroughGateRunner,
        provider: { listPullRequests: () => Promise.resolve([]) },
      }),
    } as unknown as AgentWiring;
    const w = await createAgentWorld(h, { agents: wiring });
    await w.hook("ravi", "SessionStart", w.tokens.ravi, { session_id: "s-r" });
    await w.hook("meera", "SessionStart", w.tokens.meera, { session_id: "s-m" });
    const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

    const meera = call(await w.mcp(w.tokens.meera));
    await meera("send_message", { to: "ravi", kind: "info", body: "Ping" });
    await settle();
    expect(written).toEqual([["ravi", WAKE_NUDGE]]);

    leadAway(w);
    const asked = resultJson<{ actionId: string }>(
      await meera("ask_user", { question: "Ship it today?" }),
    );
    await w.resolve(asked.actionId, { decision: "answer", payload: { text: "Yes." } });
    await settle();
    expect(written).toEqual([
      ["ravi", WAKE_NUDGE],
      ["meera", WAKE_NUDGE],
    ]);
  });
});
