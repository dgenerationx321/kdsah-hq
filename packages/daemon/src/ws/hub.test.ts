import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import type { RegisterProjectResult, StoredEvent } from "@kdsah-hq/shared";
import type { RunningDaemon } from "../lifecycle/daemon.js";
import { createHarness } from "../testing/harness.js";
import { rawToText } from "./hub.js";

let h = createHarness();
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
});

interface Client {
  socket: WebSocket;
  received: StoredEvent[];
  messages: number;
  closed: Promise<number>;
  send(message: unknown): void;
  waitFor(count: number): Promise<void>;
}

const connect = (
  daemon: RunningDaemon,
  projectId: string,
  init: { token?: string | null; origin?: string; protocols?: string[] } = {},
): Promise<Client> =>
  new Promise((resolve, reject) => {
    const token = init.token === undefined ? daemon.browserToken : init.token;
    const protocols = init.protocols ?? [
      "kdsah-hq.v1",
      ...(token === null ? [] : [`bearer.${token}`]),
    ];
    const socket = new WebSocket(
      `ws://127.0.0.1:${String(daemon.port)}/ws?project=${projectId}`,
      protocols,
      {
        ...(init.origin === undefined ? {} : { origin: init.origin }),
      },
    );
    const received: StoredEvent[] = [];
    let messages = 0;
    const waiters: { count: number; done: () => void }[] = [];
    const closed = new Promise<number>((done) =>
      socket.on("close", (code) => {
        done(code);
      }),
    );
    socket.on("message", (raw) => {
      const message = JSON.parse(rawToText(raw)) as { t: string; events: StoredEvent[] };
      messages += 1;
      if (message.t === "events") received.push(...message.events);
      for (const waiter of waiters.splice(0)) {
        if (received.length >= waiter.count) waiter.done();
        else waiters.push(waiter);
      }
    });
    socket.on("unexpected-response", (request, response) => {
      // ws leaves the request open on a refused upgrade; abort it so the daemon can close.
      request.destroy();
      reject(new Error(`HTTP ${String(response.statusCode)}`));
    });
    socket.on("error", reject);
    socket.on("open", () => {
      resolve({
        socket,
        received,
        get messages() {
          return messages;
        },
        closed,
        send: (message) => {
          socket.send(JSON.stringify(message));
        },
        waitFor: (count) =>
          received.length >= count
            ? Promise.resolve()
            : new Promise<void>((done, fail) => {
                waiters.push({ count, done });
                setTimeout(() => {
                  fail(new Error(`only ${String(received.length)} of ${String(count)} events`));
                }, 5_000);
              }),
      });
    });
  });

const setup = async (ws?: Parameters<typeof h.daemon>[1]) => {
  const daemon = await h.daemon(h.home(), ws);
  const result = (await (
    await h.api(daemon, "/api/projects", { body: { path: await h.repo("ws") } })
  ).json()) as RegisterProjectResult;
  const runtime = daemon.registry.runtime(result.project.id);
  const append = (n: number) => {
    for (let i = 0; i < n; i += 1)
      runtime.store.append(
        {
          type: i % 2 === 0 ? "project.paused" : "project.resumed",
          ...(i % 2 === 0 ? { reason: "user" as const } : {}),
        } as never,
        { actor: "user" },
      );
  };
  return { daemon, projectId: result.project.id, runtime, append };
};

describe("WebSocket auth", () => {
  it("refuses a missing or wrong token, another site's origin, and an unknown project", async () => {
    const { daemon, projectId } = await setup();
    await expect(connect(daemon, projectId, { token: null })).rejects.toThrow("HTTP 401");
    await expect(connect(daemon, projectId, { token: "wrong" })).rejects.toThrow("HTTP 401");
    await expect(connect(daemon, projectId, { origin: "https://evil.example" })).rejects.toThrow(
      "HTTP 403",
    );
    await expect(connect(daemon, "nope-000000")).rejects.toThrow("HTTP 404");
    const ok = await connect(daemon, projectId, {
      origin: `http://127.0.0.1:${String(daemon.port)}`,
    });
    expect(ok.socket.protocol).toBe("kdsah-hq.v1");
    ok.socket.close();
  });
});

describe("WebSocket event stream", () => {
  it("replays from resume-from, then streams live events in batches, each exactly once", async () => {
    const { daemon, projectId, runtime, append } = await setup();
    const client = await connect(daemon, projectId);
    append(2); // before resume-from: buffered, not sent
    client.send({ t: "resume-from", eventId: 0 });
    await client.waitFor(3);
    append(5); // live, within one batch window
    await client.waitFor(8);
    const ids = client.received.map((e) => e.id);
    expect(ids).toEqual([...runtime.store.since(0)].map((e) => e.id));
    expect(new Set(ids).size).toBe(ids.length);
    expect(client.messages).toBeLessThanOrEqual(3);
    client.socket.close();
  });

  it("a quiet stream's event is sent at once; one right after it waits for the batch window", async () => {
    const { daemon, projectId, append } = await setup({ ws: { batchMs: 1_000 } });
    const client = await connect(daemon, projectId);
    client.send({ t: "resume-from", eventId: 0 });
    await client.waitFor(1);
    // Quiet for longer than the window: the next event goes out on the next tick.
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    const before = client.received.length;
    let started = Date.now();
    append(1);
    await client.waitFor(before + 1);
    expect(Date.now() - started).toBeLessThan(500);
    // Right after: it waits for the window that the last message opened (~1 s).
    started = Date.now();
    append(1);
    await client.waitFor(before + 2);
    expect(Date.now() - started).toBeGreaterThanOrEqual(700);
    client.socket.close();
  });

  it("after a reconnect, delivers exactly the events that were missed", async () => {
    const { daemon, projectId, append } = await setup();
    const first = await connect(daemon, projectId);
    first.send({ t: "resume-from", eventId: 0 });
    await first.waitFor(1);
    const seen = first.received.at(-1)?.id ?? 0;
    first.socket.close();
    await first.closed;
    append(3);
    const second = await connect(daemon, projectId);
    second.send({ t: "resume-from", eventId: seen });
    await second.waitFor(3);
    expect(second.received.map((e) => e.id)).toEqual([seen + 1, seen + 2, seen + 3]);
    second.socket.close();
  });

  it("never sends an event twice, even when resume-from is repeated (review of PR #8)", async () => {
    const { daemon, projectId, runtime, append } = await setup();
    append(4);
    const client = await connect(daemon, projectId);
    client.send({ t: "resume-from", eventId: 0 });
    await client.waitFor(5);
    client.send({ t: "resume-from", eventId: 0 });
    append(1);
    await client.waitFor(6);
    await new Promise((resolve) => setTimeout(resolve, 150));
    const ids = client.received.map((e) => e.id);
    expect(ids).toEqual([...runtime.store.since(0)].map((e) => e.id));
    client.socket.close();
  });

  it("replays a long history in pages without losing live events that arrive meanwhile", async () => {
    const { daemon, projectId, runtime, append } = await setup({ ws: { pageSize: 10 } });
    append(95);
    const client = await connect(daemon, projectId);
    client.send({ t: "resume-from", eventId: 0 });
    append(5);
    await client.waitFor(101);
    expect(client.received.map((e) => e.id)).toEqual([...runtime.store.since(0)].map((e) => e.id));
    client.socket.close();
  });

  it("closes with 1008 on a message it does not understand", async () => {
    const { daemon, projectId } = await setup();
    const client = await connect(daemon, projectId);
    client.send({ t: "exec", cmd: "rm -rf /" });
    expect(await client.closed).toBe(1008);
  });

  it("closes with 1013 when a client falls too far behind", async () => {
    const { daemon, projectId } = await setup({ ws: { maxBufferedBytes: -1 } });
    const client = await connect(daemon, projectId);
    client.send({ t: "resume-from", eventId: 0 });
    expect(await client.closed).toBe(1013);
  });

  it("closes with 1013 when a client never sends resume-from while events pile up", async () => {
    const { daemon, projectId, append } = await setup({ ws: { maxPendingEvents: 2 } });
    const client = await connect(daemon, projectId);
    append(3);
    expect(await client.closed).toBe(1013);
  });
});
