import { afterEach, describe, expect, it } from "vitest";
import { createAgentWorld, resultJson } from "../testing/agent-world.js";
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
