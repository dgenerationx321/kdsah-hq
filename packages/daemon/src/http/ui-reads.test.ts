import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import type {
  EventsPage,
  LimitsView,
  MessagesPage,
  ProjectListItem,
  ProjectSnapshot,
  ClientEvent,
} from "@kdsah-hq/shared";
import type { PasskeySummary } from "../approvals/approval-service.js";
import { createAgentWorld, fixtureEvent, type AgentWorld } from "../testing/agent-world.js";
import { createHarness } from "../testing/harness.js";
import { rawToText } from "../ws/hub.js";

/** The reads the UI needs (ADR 0045): full snapshot, redaction, paging, Lobby, limits, audit. */

let h = createHarness();
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
});

const json = async <T>(w: AgentWorld, path: string): Promise<T> =>
  (await (await h.api(w.daemon, path)).json()) as T;

describe("snapshot", () => {
  it("carries every projection the UI reads and never a token hash", async () => {
    const w = await createAgentWorld(h);
    const snapshot = await json<ProjectSnapshot>(w, `/api/projects/${w.project.id}/snapshot`);
    for (const key of [
      "milestones",
      "milestoneReviews",
      "spec",
      "teamProposals",
      "approvedTeam",
      "draftMilestones",
      "draftTasks",
      "planChanges",
      "priorities",
      "gateRuns",
      "costs",
      "signins",
      "watchdog",
      "settings",
    ]) {
      expect(snapshot).toHaveProperty(key);
    }
    expect(snapshot.settings?.settings.mode).toBe("copilot");
    expect(snapshot.spec).toBeNull();
    expect(JSON.stringify(snapshot)).not.toContain("tokenHash");
  });
});

describe("WebSocket", () => {
  it("sends machine usage first and events without token hashes", async () => {
    const w = await createAgentWorld(h);
    const messages: { t: string; events?: ClientEvent[]; machine?: LimitsView["machine"] }[] = [];
    const socket = new WebSocket(
      `ws://127.0.0.1:${String(w.daemon.port)}/ws?project=${w.project.id}`,
      ["kdsah-hq.v1", `bearer.${w.daemon.browserToken}`],
    );
    h.defer(() => {
      socket.close();
    });
    socket.on("message", (raw) => messages.push(JSON.parse(rawToText(raw)) as never));
    await new Promise((done) => socket.on("open", done));
    socket.send(JSON.stringify({ t: "resume-from", eventId: 0 }));
    const deadline = Date.now() + 5_000;
    while (!messages.some((m) => m.t === "events") && Date.now() < deadline) {
      await new Promise((done) => setTimeout(done, 25));
    }
    expect(messages[0]?.t).toBe("limits");
    expect(messages[0]?.machine?.maxAgents).toBeGreaterThan(0);
    const events = messages.flatMap((m) => m.events ?? []);
    expect(events.some((e) => e.type === "agent.hired")).toBe(true);
    expect(JSON.stringify(events)).not.toContain("tokenHash");
  });
});

describe("WebSocket limits", () => {
  it("are sent again only when the machine's usage changes", async () => {
    const w = await createAgentWorld(h, { ws: { limitsMs: 30 } });
    const limits: LimitsView[] = [];
    const socket = new WebSocket(
      `ws://127.0.0.1:${String(w.daemon.port)}/ws?project=${w.project.id}`,
      ["kdsah-hq.v1", `bearer.${w.daemon.browserToken}`],
    );
    h.defer(() => {
      socket.close();
    });
    socket.on("message", (raw) => {
      const message = JSON.parse(rawToText(raw)) as { t: string } & LimitsView;
      if (message.t === "limits")
        limits.push({ machine: message.machine, accounts: message.accounts });
    });
    await new Promise((done) => socket.on("open", done));
    const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
    await wait(200);
    expect(limits.map((l) => l.machine.runningAgents)).toEqual([3]);
    w.runtime.store.append(fixtureEvent("agent.state", { agentId: "ravi", status: "idle" }), {
      actor: "hq",
    });
    await wait(200);
    expect(limits.map((l) => l.machine.runningAgents)).toEqual([3, 2]);
  });
});

describe("events and messages paging", () => {
  it("pages back through the log, newest first, without token hashes", async () => {
    const w = await createAgentWorld(h);
    const base = `/api/projects/${w.project.id}/events`;
    const all: ClientEvent[] = [];
    let before: number | null = null;
    do {
      const page: EventsPage = await json<EventsPage>(
        w,
        `${base}?limit=2${before === null ? "" : `&before=${String(before)}`}`,
      );
      expect(page.events.length).toBeLessThanOrEqual(2);
      all.push(...page.events);
      before = page.nextBefore;
    } while (before !== null);
    expect(all.map((e) => e.id)).toEqual([...w.runtime.store.since(0)].map((e) => e.id).reverse());
    expect(JSON.stringify(all)).not.toContain("tokenHash");
    expect((await h.api(w.daemon, `${base}?limit=0`)).status).toBe(400);
    expect((await h.api(w.daemon, `${base}?limit=501`)).status).toBe(400);
    expect((await h.api(w.daemon, `${base}?other=1`)).status).toBe(400);
  });

  it("reads the message history by agent and thread, delivered messages included", async () => {
    const w = await createAgentWorld(h);
    w.runtime.store.appendMany(
      [
        fixtureEvent("message.sent", { messageId: "msg_000001", threadId: "thr_000001" }),
        fixtureEvent("message.delivered", { messageId: "msg_000001" }),
        fixtureEvent("message.sent", {
          messageId: "msg_000002",
          threadId: "thr_000002",
          fromId: "ravi",
          toId: "meera",
        }),
        fixtureEvent("message.sent", {
          messageId: "msg_000003",
          threadId: "thr_000003",
          fromId: "ravi",
          toId: "lead",
        }),
      ],
      { actor: "hq" },
    );
    const base = `/api/projects/${w.project.id}/messages`;
    const meera = await json<MessagesPage>(w, `${base}?agent=meera`);
    expect(meera.messages.map((m) => m.id)).toEqual(["msg_000002", "msg_000001"]);
    expect(meera.messages[1]?.deliveredAt).toBeDefined();
    const thread = await json<MessagesPage>(w, `${base}?thread=thr_000003`);
    expect(thread.messages.map((m) => m.id)).toEqual(["msg_000003"]);
    const first = await json<MessagesPage>(w, `${base}?limit=2`);
    expect(first.messages.map((m) => m.id)).toEqual(["msg_000003", "msg_000002"]);
    expect(first.nextBefore).not.toBeNull();
    const rest = await json<MessagesPage>(w, `${base}?limit=2&before=${String(first.nextBefore)}`);
    expect(rest).toEqual({
      messages: [expect.objectContaining({ id: "msg_000001" })],
      nextBefore: null,
    });
  });
});

describe("Lobby and limits", () => {
  it("lists each project with its Lobby line, and the machine's usage", async () => {
    const w = await createAgentWorld(h);
    w.runtime.store.append(
      fixtureEvent("action.created", {
        actionId: "act_q00001",
        kind: "question",
        title: "Translate?",
        agentId: "meera",
        taskId: undefined,
        prNumber: undefined,
      }),
      { actor: "hq" },
    );
    const [item] = await json<ProjectListItem[]>(w, "/api/projects");
    expect(item?.lobby).toEqual({
      // Hired agents still provisioning count as running (§1.4), like the scheduler counts them.
      agentsWorking: 3,
      agentsTotal: 3,
      needsYou: 1,
      costTodayUsd: 0,
      milestones: { completed: 0, total: 0 },
    });
    const limits = await json<LimitsView>(w, "/api/limits");
    expect(limits.machine.maxAgents).toBeGreaterThan(0);
    expect(limits.accounts).toEqual([]);
  });
});

describe("audit", () => {
  it("records which passkey confirmed a decision", async () => {
    const w = await createAgentWorld(h);
    w.runtime.store.append(
      fixtureEvent("action.created", {
        actionId: "act_q00001",
        kind: "question",
        title: "Translate?",
        agentId: "meera",
        taskId: undefined,
        prNumber: undefined,
        ref: "thread:thr_000001",
      }),
      { actor: "hq" },
    );
    const res = await w.resolve("act_q00001", { decision: "answer", payload: { text: "Yes" } });
    expect(res.status).toBe(200);
    const [passkey] = await json<PasskeySummary[]>(w, "/api/passkeys");
    const confirmed = [...w.runtime.store.since(0)].filter((e) => e.type === "approval.confirmed");
    expect(confirmed).toEqual([
      expect.objectContaining({
        scope: "action",
        actionId: "act_q00001",
        decision: "answer",
        passkeyId: passkey?.id,
        actor: "user",
      }),
    ]);
  });
});

describe("Inbox items that only inform (ADR 0051)", () => {
  for (const kind of ["budget", "auth"] as const) {
    it(`a ${kind} item is marked done with the passkey, and takes nothing else`, async () => {
      const w = await createAgentWorld(h);
      w.runtime.store.append(
        fixtureEvent("action.created", {
          actionId: "act_n00001",
          kind,
          title: kind === "budget" ? "80 % of today's budget is spent" : "Meera must sign in again",
          agentId: undefined,
          taskId: undefined,
          prNumber: undefined,
          ref: undefined,
        }),
        { actor: "hq" },
      );
      expect((await w.resolve("act_n00001", { decision: "deny" })).status).toBe(400);
      expect(
        (await w.resolve("act_n00001", { decision: "approve", payload: { x: 1 } })).status,
      ).toBe(400);
      const done = await w.resolve("act_n00001", { decision: "approve" });
      expect(done.status).toBe(200);
      expect(await done.json()).toMatchObject({ status: "resolved", resolution: "approved" });
      // Without the passkey it is refused like every decision (§2.3).
      w.runtime.store.append(
        fixtureEvent("action.created", {
          actionId: "act_n00002",
          kind,
          title: "Again",
          agentId: undefined,
          taskId: undefined,
          prNumber: undefined,
          ref: undefined,
        }),
        { actor: "hq" },
      );
      const bare = await h.api(w.daemon, `/api/projects/${w.project.id}/actions/act_n00002`, {
        body: { decision: "approve" },
      });
      expect(bare.status).toBe(403);
    });
  }

  it("a watchdog escalation (a stuck agent) is marked done the same way", async () => {
    const w = await createAgentWorld(h);
    w.runtime.store.append(
      fixtureEvent("action.created", {
        actionId: "act_w00001",
        kind: "escalation",
        title: "meera is stuck",
        agentId: "meera",
        taskId: undefined,
        prNumber: undefined,
        ref: "watchdog:meera:-",
      }),
      { actor: "hq" },
    );
    expect(
      (await w.resolve("act_w00001", { decision: "answer", payload: { choice: "abandon" } }))
        .status,
    ).toBe(400);
    const done = await w.resolve("act_w00001", { decision: "approve" });
    expect(done.status).toBe(200);
    expect(await done.json()).toMatchObject({ status: "resolved", resolution: "approved" });
  });
});

describe("PR diff", () => {
  it("is refused plainly when no git provider is connected for the project", async () => {
    const w = await createAgentWorld(h);
    const res = await h.api(w.daemon, `/api/projects/${w.project.id}/prs/1/diff`);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "CONFLICT" });
  });
});

describe("task handoff (ADR 0053)", () => {
  it("returns the task's latest handoff, 404 before one, 400 for a bad id", async () => {
    const w = await createAgentWorld(h);
    const path = `/api/projects/${w.project.id}/tasks/M1-T01/handoff`;
    expect((await h.api(w.daemon, path)).status).toBe(404);
    w.runtime.store.appendMany(
      [
        fixtureEvent("handoff.written", { summary: "First try at the greeting file" }),
        fixtureEvent("handoff.written", { summary: "Greeting file with the README line" }),
        fixtureEvent("handoff.written", { taskId: "M1-T02", summary: "Another task's handoff" }),
      ],
      { actor: "hq" },
    );
    const res = await h.api(w.daemon, path);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      taskId: "M1-T01",
      summary: "Greeting file with the README line",
    });
    expect((await h.api(w.daemon, `/api/projects/${w.project.id}/tasks/nope/handoff`)).status).toBe(
      400,
    );
  });
});
