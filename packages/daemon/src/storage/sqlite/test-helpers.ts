import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Windows only: the live processes started (directly or indirectly) by this test process, to explain
 * a folder that cannot be deleted. Limited to our own descendants so no unrelated command line (which
 * could carry a token) lands in test output. Test diagnostics; never used by the product.
 */
const ourProcesses = (dir?: string): string => {
  if (process.platform !== "win32") return "";
  const self = String(process.pid);
  const script = [
    "$all = Get-CimInstance Win32_Process",
    `$ids = New-Object System.Collections.Generic.HashSet[int]; [void]$ids.Add(${self})`,
    "do { $n = $ids.Count; foreach ($p in $all) { if ($ids.Contains([int]$p.ParentProcessId)) { [void]$ids.Add([int]$p.ProcessId) } } } while ($ids.Count -ne $n)",
    `$all | Where-Object { ($ids.Contains([int]$_.ProcessId)${dir === undefined ? "" : ` -or ($_.CommandLine -and $_.CommandLine.Contains('${dir.replaceAll("'", "''")}'))`}) -and $_.ProcessId -ne ${self} -and $_.Name -ne 'powershell.exe' -and $_.Name -ne 'conhost.exe' } | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.Name) $($_.CommandLine)" }`,
  ].join("; ");
  const result = spawnSync("powershell", ["-NoProfile", "-Command", script], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 20_000,
  });
  return `\nProcesses this test started that are still running (pid ppid name command):\n${result.stdout || "(none)"}`;
};

const BUSY = new Set(["EBUSY", "EPERM", "ENOTEMPTY"]);

/**
 * Windows only: ends the processes whose command line names this test's own temp folder (with either
 * slash), which only this test could have started. Test cleanup; never used by the product.
 */
const stopStrays = (dir: string): void => {
  if (process.platform !== "win32") return;
  const quote = (s: string): string => `'${s.replaceAll("'", "''")}'`;
  const script = [
    `$a = ${quote(dir.toLowerCase())}; $b = ${quote(dir.toLowerCase().replaceAll("\\", "/"))}`,
    `Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne ${String(process.pid)} -and $_.CommandLine -and ($_.CommandLine.ToLower().Contains($a) -or $_.CommandLine.ToLower().Contains($b)) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
  ].join("; ");
  spawnSync("powershell", ["-NoProfile", "-Command", script], {
    windowsHide: true,
    timeout: 20_000,
  });
};

/** A temp directory removed by `cleanup()`. Close every database in it first (Windows locks files). */
export const makeTempDir = (): { dir: string; cleanup: () => void } => {
  const dir = mkdtempSync(join(tmpdir(), "kdsah-hq-test-"));
  return {
    dir,
    cleanup: () => {
      try {
        try {
          rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        } catch (first) {
          const code = (first as NodeJS.ErrnoException).code;
          if (code === undefined || !BUSY.has(code)) throw first;
          // A git child left behind holds the folder: a local clone or fetch from a bare remote here
          // starts git-upload-pack, which outlives a git killed mid-transfer and never shows up among
          // our descendants (its parent is gone). End this folder's strays, then try again.
          stopStrays(dir);
          // Windows keeps a folder busy for a while after a process using it exits — longer under a
          // full parallel run (antivirus, indexer): ~21 s of retries, inside the 30 s hook timeout.
          rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
        }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === undefined || !BUSY.has(code)) throw error;
        throw new Error(`${(error as Error).message}${ourProcesses(dir)}`, { cause: error });
      }
    },
  };
};
