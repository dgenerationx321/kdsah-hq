import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A temp directory removed by `cleanup()`. Close every database in it first (Windows locks files). */
export const makeTempDir = (): { dir: string; cleanup: () => void } => {
  const dir = mkdtempSync(join(tmpdir(), "kdsah-hq-test-"));
  return {
    dir,
    cleanup: () => {
      // Windows keeps a folder busy for a while after a process using it was killed.
      rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    },
  };
};
