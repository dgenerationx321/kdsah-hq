import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HqError, WAKE_NUDGE, type Agent } from "@kdsah-hq/shared";
import { readTail } from "./log-file.js";
import {
  createTmuxSessionHost,
  shellQuote,
  startArgs,
  tmuxSocketArgs,
  type TmuxResult,
} from "./tmux.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "kdsah-tmux-"));
  dirs.push(dir);
  return dir;
};

describe("tmux arguments", () => {
  it("quotes for the POSIX shell exactly", () => {
    expect(shellQuote("it's $HOME `x`")).toBe(`'it'\\''s $HOME \`x\`'`);
  });

  it("uses HQ's own socket, or a named one when the path is too long", () => {
    expect(tmuxSocketArgs("/home/u/.kdsah-hq/tmux.sock")).toEqual([
      "-S",
      "/home/u/.kdsah-hq/tmux.sock",
    ]);
    const long = `/${"x".repeat(120)}/tmux.sock`;
    const [flag, name] = tmuxSocketArgs(long);
    expect(flag).toBe("-L");
    expect(name).toMatch(/^kdsah-[0-9a-f]{16}$/u);
    expect(tmuxSocketArgs(long)).toEqual([flag, name]); // stable per home
  });

  it("starts the session and attaches the log pipe in one invocation", () => {
    const args = startArgs({
      name: "shop-meera",
      cmd: ["claude", "--flag", "it's"],
      cwd: "/work/meera",
      env: { HQ_URL: "http://127.0.0.1:7420" },
      log: "/logs/meera.log",
    });
    expect(args).toContain("new-session");
    expect(args).toContain("pipe-pane");
    expect(args.indexOf("pipe-pane")).toBeGreaterThan(args.indexOf("new-session"));
    expect(args).toContain(`exec 'claude' '--flag' 'it'\\''s'`);
    expect(args).toContain("HQ_URL=http://127.0.0.1:7420");
    expect(args).toContain("cat >> '/logs/meera.log'");
    expect(args.slice(0, 6)).toEqual([
      "start-server",
      ";",
      "set-option",
      "-g",
      "update-environment",
      "",
    ]);
  });

  it("refuses a value that would end tmux's command early", () => {
    expect(() =>
      startArgs({ name: "n", cmd: ["x"], cwd: "/w", env: { A: "b;" }, log: "/l" }),
    ).toThrow(HqError);
  });
});

describe("tmux session host (fake tmux)", () => {
  const fakeTmux = (alive: () => boolean) => {
    const calls: string[][] = [];
    const run = (args: string[]): Promise<TmuxResult> => {
      calls.push(args);
      const verb = args[2];
      const ok = { code: 0, stdout: "", stderr: "" };
      if (verb === "has-session") return Promise.resolve({ ...ok, code: alive() ? 0 : 1 });
      return Promise.resolve(ok);
    };
    return { calls, run };
  };

  it("refuses to start an agent that already has a session", async () => {
    const dir = tempDir();
    const { run } = fakeTmux(() => true);
    const host = createTmuxSessionHost({
      socketPath: join(dir, "tmux.sock"),
      prefix: "shop",
      logFileOf: (id) => join(dir, `${id}.log`),
      run,
    });
    const error: unknown = await host
      .start({ id: "meera" } as Agent, ["claude"], dir, {})
      .catch((e: unknown) => e);
    expect((error as HqError).code).toBe("CONFLICT");
  });

  it("targets sessions by exact name and passes only the clean environment", async () => {
    const dir = tempDir();
    const { calls, run } = fakeTmux(() => false);
    const host = createTmuxSessionHost({
      socketPath: join(dir, "tmux.sock"),
      prefix: "shop",
      logFileOf: (id) => join(dir, `${id}.log`),
      run,
    });
    process.env.KDSAH_TMUX_SECRET = "leaked";
    try {
      await host.start({ id: "meera" } as Agent, ["claude"], dir, { EXTRA: "1" });
    } finally {
      delete process.env.KDSAH_TMUX_SECRET;
    }
    const start = calls.find((c) => c.includes("new-session"));
    expect(start).toBeDefined();
    expect(start?.slice(0, 2)).toEqual(["-S", join(dir, "tmux.sock")]);
    expect(start).toContain("shop-meera");
    expect(start).toContain("EXTRA=1");
    expect(start?.some((a) => a.includes("KDSAH_TMUX_SECRET"))).toBe(false);
    expect(calls.find((c) => c.includes("has-session"))).toContain("=shop-meera");
    expect(readFileSync(join(dir, "meera.log"), "utf8")).toBe("");
  });

  it("types only the nudge, then Enter", async () => {
    const dir = tempDir();
    const { calls, run } = fakeTmux(() => true);
    const host = createTmuxSessionHost({
      socketPath: join(dir, "tmux.sock"),
      prefix: "shop",
      logFileOf: (id) => join(dir, `${id}.log`),
      run,
    });
    expect(() => {
      host.write("meera", "echo hi");
    }).toThrow(HqError);
    host.write("meera", WAKE_NUDGE);
    await new Promise((resolve) => setTimeout(resolve, 10));
    const send = calls.find((c) => c.includes("send-keys"));
    expect(send).toEqual([
      "-S",
      join(dir, "tmux.sock"),
      "send-keys",
      "-t",
      "=shop-meera:",
      "-l",
      WAKE_NUDGE,
      ";",
      "send-keys",
      "-t",
      "=shop-meera:",
      "Enter",
    ]);
  });
});

describe("readTail", () => {
  it("starts at a line start when the file is cut, and keeps multibyte characters whole", () => {
    const dir = tempDir();
    const file = join(dir, "log");
    const lines = ["first line", "दूसरी पंक्ति", "third"].join("\n");
    writeFileSync(file, lines);
    expect(readTail(file, 1_000)).toBe(lines);
    expect(readTail(file, Buffer.byteLength("दूसरी पंक्ति\nthird") + 3)).toBe("दूसरी पंक्ति\nthird");
    expect(readTail(join(dir, "missing"), 100)).toBe("");
  });
});
