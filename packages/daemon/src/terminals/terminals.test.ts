import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import type {
  ProjectSnapshot,
  RegisterProjectResult,
  SessionHost,
  WsServerMessage,
} from "@kdsah-hq/shared";
import type { AgentWiring } from "../agents/supervisor.js";
import type { RunningDaemon } from "../lifecycle/daemon.js";
import { fixtureEvent } from "../testing/agent-world.js";
import { createHarness } from "../testing/harness.js";
import { rawToText } from "../ws/hub.js";
import { createTerminalMirrors } from "./mirrors.js";

let h = createHarness();
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
});

/** An in-memory session host: output is whatever the test emits. */
const memoryHost = (survivesRestart = false) => {
  const listeners = new Map<string, Set<(chunk: string) => void>>();
  const logs = new Map<string, string>();
  const alive = new Set<string>();
  const killed: string[] = [];
  const host: SessionHost = {
    kind: survivesRestart ? "tmux" : "pty",
    survivesRestart,
    start: (agent) => {
      alive.add(agent.id);
      return Promise.resolve();
    },
    write: () => undefined,
    onOutput: (agentId, fn) => {
      const set = listeners.get(agentId) ?? new Set();
      listeners.set(agentId, set);
      set.add(fn);
      return () => {
        set.delete(fn);
      };
    },
    recentOutput: (agentId) => Promise.resolve(logs.get(agentId) ?? ""),
    isAlive: (agentId) => Promise.resolve(alive.has(agentId)),
    kill: (agentId) => {
      alive.delete(agentId);
      killed.push(agentId);
      return Promise.resolve();
    },
  };
  return {
    host,
    alive,
    killed,
    /** Output that happened before anyone was listening (e.g. before a daemon restart). */
    log: (agentId: string, text: string) => {
      logs.set(agentId, (logs.get(agentId) ?? "") + text);
    },
    emit: (agentId: string, chunk: string) => {
      logs.set(agentId, (logs.get(agentId) ?? "") + chunk);
      for (const fn of listeners.get(agentId) ?? []) fn(chunk);
    },
    listening: (agentId: string) => (listeners.get(agentId)?.size ?? 0) > 0,
  };
};

const until = async (check: () => boolean, what: string, ms = 5_000) => {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

describe("terminal mirrors (ADR 0012)", () => {
  it("seeds from recent output, keeps order, and streams later chunks to subscribers", async () => {
    const m = memoryHost(true);
    m.log("meera", "before the restart\r\n");
    const mirrors = createTerminalMirrors();
    mirrors.attach("shop", "meera", m.host);
    m.emit("meera", "after attach\r\n");
    const chunks: string[] = [];
    const sub = await mirrors.subscribe("shop", "meera", m.host, (c) => chunks.push(c));
    expect(sub.history).toContain("before the restart");
    expect(sub.history).toContain("after attach");
    expect(sub.history.indexOf("before")).toBeLessThan(sub.history.indexOf("after attach"));
    m.emit("meera", "live\r\n");
    await until(() => chunks.length === 1, "the live chunk");
    expect(chunks).toEqual(["live\r\n"]);
    sub.unsubscribe();
    m.emit("meera", "unheard\r\n");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(chunks).toEqual(["live\r\n"]);
    mirrors.closeAll();
    expect(m.listening("meera")).toBe(false);
  });

  it("loses nothing that arrives while the history is being loaded", async () => {
    const m = memoryHost(true);
    m.log("meera", "x".repeat(200_000));
    const mirrors = createTerminalMirrors();
    mirrors.attach("shop", "meera", m.host);
    m.emit("meera", "\r\nqueued-before-seed\r\n");
    const chunks: string[] = [];
    const pending = mirrors.subscribe("shop", "meera", m.host, (c) => chunks.push(c));
    m.emit("meera", "during-parse\r\n");
    const sub = await pending;
    m.emit("meera", "after\r\n");
    await until(() => chunks.join("").includes("after"), "the later chunk");
    const seen = sub.history + chunks.join("");
    for (const text of ["queued-before-seed", "during-parse", "after"]) {
      expect(seen.split(text).length - 1).toBe(1); // exactly once: no gap, no overlap
    }
    mirrors.closeAll();
  });

  it("drops the mirror of an ended session once nobody watches it", async () => {
    const m = memoryHost(true);
    const mirrors = createTerminalMirrors();
    const sub = await mirrors.subscribe("shop", "meera", m.host, () => undefined);
    expect(m.listening("meera")).toBe(true);
    sub.unsubscribe(); // the session is not alive in the memory host
    await until(() => !m.listening("meera"), "the mirror to be dropped");
    mirrors.closeAll();
  });

  it("keeps only the scrollback, not unbounded history", async () => {
    const m = memoryHost(true);
    const mirrors = createTerminalMirrors();
    mirrors.attach("shop", "meera", m.host);
    for (let i = 0; i < 3_000; i += 1) m.emit("meera", `line ${String(i)}\r\n`);
    const sub = await mirrors.subscribe("shop", "meera", m.host, () => undefined);
    expect(sub.history).toContain("line 2999");
    expect(sub.history).not.toContain("line 10\r");
    mirrors.closeAll();
  });
});

interface TermClient {
  terms: { agentId: string; data: string }[];
  send(message: unknown): void;
  closed: Promise<number>;
  close(): void;
}

const connect = (daemon: RunningDaemon, projectId: string): Promise<TermClient> =>
  new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${String(daemon.port)}/ws?project=${projectId}`, [
      "kdsah-hq.v1",
      `bearer.${daemon.browserToken}`,
    ]);
    const terms: { agentId: string; data: string }[] = [];
    const closed = new Promise<number>((done) => socket.on("close", done));
    socket.on("message", (raw) => {
      const message = JSON.parse(rawToText(raw)) as WsServerMessage;
      if (message.t === "term") terms.push({ agentId: message.agentId, data: message.data });
    });
    socket.on("error", reject);
    socket.on("open", () => {
      resolve({
        terms,
        closed,
        send: (message) => {
          socket.send(JSON.stringify(message));
        },
        close: () => {
          socket.close();
        },
      });
    });
  });

const wiredDaemon = async (survivesRestart = false) => {
  const m = memoryHost(survivesRestart);
  const wiring = {
    pollMs: 600_000,
    forProject: () => ({
      sessionHost: m.host,
      provider: { listPullRequests: () => Promise.resolve([]) },
    }),
  } as unknown as AgentWiring;
  const daemon = await h.daemon(h.home(), { agents: wiring, ws: { batchMs: 10 } });
  const { project } = (await (
    await h.api(daemon, "/api/projects", { body: { path: await h.repo("app") } })
  ).json()) as RegisterProjectResult;
  daemon.registry
    .runtime(project.id)
    .store.append(fixtureEvent("agent.hired", { agentId: "meera", name: "meera" }), {
      actor: "hq",
    });
  return { m, daemon, projectId: project.id };
};

describe("terminal streams over the WebSocket (§2.3)", () => {
  it("sends the history on sub-term, then live output, until unsub-term", async () => {
    const { m, daemon, projectId } = await wiredDaemon();
    m.log("meera", "earlier output\r\n");
    const client = await connect(daemon, projectId);
    client.send({ t: "sub-term", agentId: "meera" });
    await until(() => client.terms.length === 1, "the history");
    expect(client.terms[0]?.data).toContain("earlier output");
    m.emit("meera", "a");
    m.emit("meera", "b");
    await until(() => client.terms.length === 2, "live output");
    expect(client.terms[1]).toEqual({ agentId: "meera", data: "ab" }); // coalesced
    client.send({ t: "unsub-term", agentId: "meera" });
    await new Promise((resolve) => setTimeout(resolve, 100));
    m.emit("meera", "after");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(client.terms).toHaveLength(2);
    client.close();
  });

  it("a quick unsub and sub again yields one stream, not two", async () => {
    const { m, daemon, projectId } = await wiredDaemon();
    const client = await connect(daemon, projectId);
    client.send({ t: "sub-term", agentId: "meera" });
    client.send({ t: "unsub-term", agentId: "meera" });
    client.send({ t: "sub-term", agentId: "meera" });
    await until(() => client.terms.length >= 1, "the history");
    await new Promise((resolve) => setTimeout(resolve, 100));
    m.emit("meera", "Z");
    await until(() => client.terms.some((t) => t.data.includes("Z")), "live output");
    await new Promise((resolve) => setTimeout(resolve, 100));
    const all = client.terms.map((t) => t.data).join("");
    expect(all.split("Z").length - 1).toBe(1);
    client.send({ t: "sub-term", agentId: "constructor" }); // not an agent
    client.close();
  });

  it("ignores agents of other projects and closes a socket that follows too many", async () => {
    const { daemon, projectId } = await wiredDaemon();
    const client = await connect(daemon, projectId);
    client.send({ t: "sub-term", agentId: "ravi" }); // not hired in this project
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(client.terms).toHaveLength(0);
    const runtime = daemon.registry.runtime(projectId);
    for (let i = 0; i < 17; i += 1) {
      const agentId = `dev${String(i)}`;
      runtime.store.append(fixtureEvent("agent.hired", { agentId, name: agentId }), {
        actor: "hq",
      });
      client.send({ t: "sub-term", agentId });
    }
    expect(await client.closed).toBe(1008);
  });

  it("the snapshot says whether agents survive a daemon restart", async () => {
    const { daemon, projectId } = await wiredDaemon(false);
    const snapshot = (await (
      await h.api(daemon, `/api/projects/${projectId}/snapshot`)
    ).json()) as ProjectSnapshot;
    expect(snapshot.sessions).toEqual({ kind: "pty", survivesRestart: false });
  });

  it("ends in-process sessions when the daemon stops (§1.6)", async () => {
    const { m, daemon } = await wiredDaemon(false);
    m.alive.add("meera");
    await daemon.stop();
    expect(m.killed).toEqual(["meera"]);
  });

  it("leaves surviving sessions running when the daemon stops", async () => {
    const { m, daemon } = await wiredDaemon(true);
    m.alive.add("meera");
    await daemon.stop();
    expect(m.killed).toEqual([]);
  });
});
