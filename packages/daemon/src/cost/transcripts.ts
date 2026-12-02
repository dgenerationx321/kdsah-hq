import { realpathSync, statSync } from "node:fs";

/** A transcript bigger than this is not read (a crafted file must not stall the daemon). */
const MAX_TRANSCRIPT_BYTES = 1024 * 1024 * 1024;
import { homedir } from "node:os";
import { isAbsolute, join, relative } from "node:path";

/**
 * The folders the agent CLIs write their transcripts to for this user (ADR 0032 §2): Claude Code's
 * `$CLAUDE_CONFIG_DIR/projects` (else `~/.claude/projects`) and Codex's `$CODEX_HOME/sessions` (else
 * `~/.codex/sessions`).
 */
export const transcriptRoots = (
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string[] => [
  join(
    env.CLAUDE_CONFIG_DIR !== undefined && env.CLAUDE_CONFIG_DIR !== ""
      ? env.CLAUDE_CONFIG_DIR
      : join(home, ".claude"),
    "projects",
  ),
  join(
    env.CODEX_HOME !== undefined && env.CODEX_HOME !== "" ? env.CODEX_HOME : join(home, ".codex"),
    "sessions",
  ),
];

/**
 * The transcript path a Stop hook names, if HQ may read it: an existing `.jsonl` file whose real path is
 * inside one of the CLIs' transcript folders. The hook payload comes from the agent, so anything else —
 * another file, a link out of the folder — is refused (undefined).
 */
export const allowedTranscript = (
  path: string,
  roots: readonly string[] = transcriptRoots(),
): string | undefined => {
  if (!isAbsolute(path) || !path.toLowerCase().endsWith(".jsonl")) return undefined;
  let real: string;
  try {
    real = realpathSync.native(path);
    const stat = statSync(real);
    if (!stat.isFile() || stat.size > MAX_TRANSCRIPT_BYTES) return undefined;
  } catch {
    return undefined;
  }
  // One spelling per file: on Windows the same file reads the same whatever case the hook used.
  if (process.platform === "win32") real = real.toLowerCase();
  for (const root of roots) {
    let realRoot: string;
    try {
      realRoot = realpathSync.native(root);
      if (process.platform === "win32") realRoot = realRoot.toLowerCase();
    } catch {
      continue;
    }
    const rel = relative(realRoot, real);
    if (rel !== "" && !rel.startsWith("..") && !isAbsolute(rel)) return real;
  }
  return undefined;
};
