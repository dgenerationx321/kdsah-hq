import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Windows only: the live processes started (directly or indirectly) by this test process, to explain
 * a folder that cannot be deleted. Limited to our own descendants so no unrelated command line (which
 * could carry a token) lands in test output. Test diagnostics; never used by the product.
 */
const ourProcesses = (): string => {
  if (process.platform !== "win32") return "";
  const self = String(process.pid);
  const script = [
    "$all = Get-CimInstance Win32_Process",
    `$ids = New-Object System.Collections.Generic.HashSet[int]; [void]$ids.Add(${self})`,
    "do { $n = $ids.Count; foreach ($p in $all) { if ($ids.Contains([int]$p.ParentProcessId)) { [void]$ids.Add([int]$p.ProcessId) } } } while ($ids.Count -ne $n)",
    `$all | Where-Object { $ids.Contains([int]$_.ProcessId) -and $_.ProcessId -ne ${self} -and $_.Name -ne 'powershell.exe' -and $_.Name -ne 'conhost.exe' } | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.Name) $($_.CommandLine)" }`,
  ].join("; ");
  const result = spawnSync("powershell", ["-NoProfile", "-Command", script], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 20_000,
  });
  return `\nProcesses this test started that are still running (pid ppid name command):\n${result.stdout || "(none)"}`;
};

const BUSY = new Set(["EBUSY", "EPERM", "ENOTEMPTY"]);

/** A temp directory removed by `cleanup()`. Close every database in it first (Windows locks files). */
export const makeTempDir = (): { dir: string; cleanup: () => void } => {
  const dir = mkdtempSync(join(tmpdir(), "kdsah-hq-test-"));
  return {
    dir,
    cleanup: () => {
      try {
        // Windows keeps a folder busy for a while after a process using it exits — longer under a full
        // parallel run (antivirus, indexer): ~21 s of retries (the delay grows by 100 ms each time),
        // inside the 30 s hook timeout.
        rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === undefined || !BUSY.has(code)) throw error;
        throw new Error(`${(error as Error).message}${ourProcesses()}`, { cause: error });
      }
    },
  };
};
