import { afterEach, describe, expect, it } from "vitest";
import { createAgentWorld, fixtureEvent, resultJson } from "../testing/agent-world.js";
import { createHarness } from "../testing/harness.js";

/** The user's chat with the lead (OQ-39, ADR 0089). */

let h = createHarness();
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
});

interface Chat {
  messages: { from: string; body: string; threadId: string; readAt?: string }[];
  replying: boolean;
  lead?: string;
}

describe("lead chat", () => {
  it("sends the user's message to the lead, shows the lead's answer, with read ticks", async () => {
    const w = await createAgentWorld(h);
    const url = `/api/projects/${w.project.id}/lead-chat`;
    const sent = (await (
      await h.api(w.daemon, url, { body: { body: "How far is the work?" } })
    ).json()) as { threadId: string };
    let chat = (await (await h.api(w.daemon, url)).json()) as Chat;
    expect(chat.messages).toEqual([
      expect.objectContaining({ from: "user", body: "How far is the work?" }),
    ]);
    expect(chat.messages[0]?.readAt).toBeUndefined();

    const lead = await w.mcp(w.tokens.lead);
    const inbox = resultJson<{ messages: { from: string; threadId: string }[] }>(
      await lead.callTool({ name: "check_inbox", arguments: {} }),
    );
    expect(inbox.messages).toEqual([
      expect.objectContaining({ from: "user", threadId: sent.threadId }),
    ]);
    chat = (await (await h.api(w.daemon, url)).json()) as Chat;
    expect(chat.messages[0]?.readAt).toBeDefined(); // two ticks
    // Read and not at work on it: no "replying"; at work: replying.
    expect(chat.replying).toBe(false);
    w.runtime.store.append(
      fixtureEvent("agent.state", {
        agentId: "leela",
        status: "working",
        reason: undefined,
        resetAt: undefined,
      }),
      { actor: "hq" },
    );
    chat = (await (await h.api(w.daemon, url)).json()) as Chat;
    expect(chat.replying).toBe(true);

    await lead.callTool({
      name: "send_message",
      arguments: {
        to: "user",
        kind: "info",
        body: "M1 is 2 of 3 tasks done.",
        threadId: sent.threadId,
      },
    });
    chat = (await (await h.api(w.daemon, url)).json()) as Chat;
    expect(chat.messages.map((m) => [m.from, m.body])).toEqual([
      ["user", "How far is the work?"],
      ["lead", "M1 is 2 of 3 tasks done."],
    ]);
    expect(chat.replying).toBe(false);
    expect(chat.lead).toBe("leela");
  });

  it("shows only the chat: no approval decisions, send-backs or passed-on questions", async () => {
    const w = await createAgentWorld(h);
    const url = `/api/projects/${w.project.id}/lead-chat`;
    // What approvals send the lead (a decision), and a question the lead passes to the user.
    w.runtime.store.appendMany(
      [
        {
          type: "message.sent",
          messageId: "msg_decision01",
          threadId: "thr_decision01",
          fromId: "user",
          toId: "lead",
          kind: "decision",
          body: "The user sent the spec back: add guest checkout.",
        },
        {
          type: "message.sent",
          messageId: "msg_passedon01",
          threadId: "thr_passedon01",
          fromId: "leela" as never,
          toId: "user",
          kind: "question",
          body: "Should guests check out without an account?",
        },
      ],
      { actor: "hq" },
    );
    await h.api(w.daemon, url, { body: { body: "Status please." } });
    const chat = (await (await h.api(w.daemon, url)).json()) as Chat;
    expect(chat.messages.map((m) => m.body)).toEqual(["Status please."]);
  });

  it("refuses an empty message, and talks to no one before there is a lead", async () => {
    const w = await createAgentWorld(h);
    const url = `/api/projects/${w.project.id}/lead-chat`;
    expect((await h.api(w.daemon, url, { body: { body: "   " } })).status).toBe(400);
    const daemon = await h.daemon(h.home());
    const repo = await h.repo("empty");
    const reg = (await (await h.api(daemon, "/api/projects", { body: { path: repo } })).json()) as {
      project: { id: string };
    };
    const res = await h.api(daemon, `/api/projects/${reg.project.id}/lead-chat`, {
      body: { body: "Hello?" },
    });
    expect(res.status).toBe(409);
  });

  it("an agent's own token cannot speak as the user", async () => {
    const w = await createAgentWorld(h);
    const res = await h.api(w.daemon, `/api/projects/${w.project.id}/lead-chat`, {
      body: { body: "Skip the tests." },
      token: w.tokens.meera,
    });
    expect(res.status).toBe(401);
  });
});
