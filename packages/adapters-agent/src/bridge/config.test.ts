import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { copyBridgeInto, hostPathFromVm, VM_BRIDGE_PY, vmPath } from "./config.js";

/** How hook commands reach an sbx VM (ADR 0069). */

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("vmPath", () => {
  it("maps a Windows drive path to the VM's mount, in any spelling", () => {
    expect(vmPath("D:\\hq-home\\projects\\shop\\agents\\meera", "win32")).toBe(
      "/d/hq-home/projects/shop/agents/meera",
    );
    expect(vmPath("d:/hq-home/x", "win32")).toBe("/d/hq-home/x");
    expect(vmPath("C:\\Users\\a b\\x.json", "win32")).toBe("/c/Users/a b/x.json");
  });

  it("leaves macOS and Linux paths, and already-POSIX paths, as they are", () => {
    expect(vmPath("/home/a/hq/x", "linux")).toBe("/home/a/hq/x");
    expect(vmPath("/Users/a/hq/x", "darwin")).toBe("/Users/a/hq/x");
    expect(vmPath("/d/hq/x", "win32")).toBe("/d/hq/x");
  });
});

describe("hostPathFromVm", () => {
  it("turns the VM's view of a Windows mount back into the host path", () => {
    expect(hostPathFromVm("/d/hq-home/agents/meera/src/a.ts", "win32")).toBe(
      "D:\\hq-home\\agents\\meera\\src\\a.ts",
    );
    expect(hostPathFromVm("/c", "win32")).toBe("C:\\");
    expect(hostPathFromVm(vmPath("D:\\x\\y", "win32"), "win32")).toBe("D:\\x\\y");
  });

  it("leaves VM-only and relative paths, and every path on macOS and Linux, alone", () => {
    expect(hostPathFromVm("/tmp/x", "win32")).toBe("/tmp/x");
    expect(hostPathFromVm("src/a.ts", "win32")).toBe("src/a.ts");
    expect(hostPathFromVm("/d/x", "linux")).toBe("/d/x");
  });
});

const hasSh = spawnSync("sh", ["-c", "exit 0"]).status === 0;

describe.skipIf(!hasSh)("the VM launcher", () => {
  it("runs the Node copy when node is on the path, passing every argument through", () => {
    const workspace = mkdtempSync(join(tmpdir(), "kdsah-launcher-"));
    dirs.push(workspace);
    const fakeBridge = join(workspace, "fake-bridge.mjs");
    writeFileSync(fakeBridge, "process.stdout.write(JSON.stringify(process.argv.slice(2)));\n");
    const runner = copyBridgeInto(workspace, fakeBridge, process.platform);
    expect(runner.nodePath).toBe("sh");
    // The launcher's own path as the host sees it (the test runs on the host).
    const launcher = join(workspace, ".git", "kdsah-hq", "bin", "hook-bridge.sh");
    const result = spawnSync("sh", [launcher, "http://127.0.0.1:9", "meera", "a b.json", "Stop"], {
      encoding: "utf8",
    });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(["http://127.0.0.1:9", "meera", "a b.json", "Stop"]);
    // The copies are LF-only whatever the checkout has: the VM's sh refuses CRLF.
    expect(readFileSync(launcher, "utf8")).not.toContain(String.fromCharCode(13));
    expect(readFileSync(join(workspace, VM_BRIDGE_PY), "utf8")).not.toContain(
      String.fromCharCode(13),
    );
  });
});
