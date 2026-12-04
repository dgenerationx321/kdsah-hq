import { afterEach, describe, expect, it } from "vitest";
import { createHarness } from "@kdsah-hq/daemon/testing";
import type { CliIo } from "./io.js";
import { runCli } from "./main.js";

/** `kdsah-hq passkeys add` (P1-18): opens HQ's passkey page with this session's browser token. */

let h = createHarness();
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
});

const io = () => {
  const out: string[] = [];
  const err: string[] = [];
  const value: CliIo = {
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    interactive: false,
    ask: () => Promise.resolve(""),
  };
  return { value, out, err };
};

describe("passkeys add", () => {
  it("opens the passkey page of the running daemon, never printing the link when the browser opened", async () => {
    const home = h.home();
    const daemon = await h.daemon(home);
    const opened: string[] = [];
    const t = io();
    const code = await runCli(["passkeys", "add"], {
      io: t.value,
      home,
      cwd: home.root,
      cliVersion: "0.1.0",
      openUrl: (url) => {
        opened.push(url);
        return Promise.resolve(true);
      },
    });
    expect(code).toBe(0);
    expect(opened).toEqual([
      `http://localhost:${String(daemon.port)}/passkeys#t=${daemon.browserToken}`,
    ]);
    expect(t.out.join("\n")).toMatch(/Opened HQ's passkey page/u);
    expect(t.out.join("\n")).not.toContain(daemon.browserToken);
  });

  it("prints the link for the user to open when no browser could be opened", async () => {
    const home = h.home();
    const daemon = await h.daemon(home);
    const t = io();
    const code = await runCli(["passkeys", "add"], {
      io: t.value,
      home,
      cwd: home.root,
      cliVersion: "0.1.0",
      openUrl: () => Promise.resolve(false),
    });
    expect(code).toBe(0);
    expect(t.out.join("\n")).toMatch(/keep it private/u);
    expect(t.out.at(-1)).toBe(
      `http://localhost:${String(daemon.port)}/passkeys#t=${daemon.browserToken}`,
    );
  });
});
