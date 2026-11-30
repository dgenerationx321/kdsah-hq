import { isAbsolute, relative } from "node:path";

const MAX = 120;

/** `key=value` style secrets, auth headers and long token-like strings in a command line. */
const SECRET_PATTERNS: readonly RegExp[] = [
  // Credentials inside URLs: https://user:pass@host → https://[REDACTED]@host
  /(:\/\/)[^/\s:@]+:[^@\s]+(?=@)/gi,
  // Auth headers first, so the generic rule below cannot hide only the word "Bearer".
  /(authorization:\s*(?:bearer|basic|token)\s+)\S+/gi,
  // Space-separated secret flags: --token abc, --with-token abc, --password hunter2
  /(--?[\w-]*(?:token|key|secret|password|passwd|pass)\s+)(?!\[REDACTED\])(?!-)\S+/gi,
  // Glued password flags such as mysql -pSecret (but not "-p" followed by a space)
  /(\s-p)(?!\s)\S+/g,
  // Names ending in token/key/secret/password (api_key=, GITHUB_TOKEN=, --api-key=), or exactly "auth".
  /(\b\w*(?:token|key|secret|password|passwd|pwd)\s*[=:]\s*|\bauth\s*[=:]\s*)(?!\[REDACTED\])\S+/gi,
  /\b[A-Za-z0-9_\-+/]{32,}={0,2}\b/g,
];

const redactCommand = (command: string): string => {
  let out = command.replace(/\s+/g, " ").trim();
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, (match: string, prefix?: string) =>
      typeof prefix === "string" && prefix !== match ? `${prefix}[REDACTED]` : "[REDACTED]",
    );
  }
  return out;
};

const pathFrom = (input: Record<string, unknown>): string | undefined => {
  for (const key of ["file_path", "path", "notebook_path"]) {
    const value = input[key];
    if (typeof value === "string" && value !== "") return value;
  }
  return undefined;
};

/**
 * What a tool call touched, safe to store in `tool.used.target` (§1.5): a file path relative to the
 * agent's workspace, or a short command with secrets removed. Never full input or output.
 */
export const toolTarget = (toolInput: unknown, cwd: string | undefined): string | undefined => {
  if (typeof toolInput !== "object" || toolInput === null) return undefined;
  const input = toolInput as Record<string, unknown>;
  const path = pathFrom(input);
  if (path !== undefined) {
    // Inside the workspace: the relative path. Anywhere else (including another Windows drive, where
    // relative() returns an absolute path): only the last segments, never the host's full path.
    const inside = cwd !== undefined && isAbsolute(path) ? relative(cwd, path) : undefined;
    const shown =
      inside !== undefined && inside !== "" && !inside.startsWith("..") && !isAbsolute(inside)
        ? inside.replaceAll("\\", "/")
        : path.replaceAll("\\", "/").split("/").slice(-3).join("/");
    return shown.slice(0, MAX) || undefined;
  }
  const command = input.command;
  if (typeof command === "string" && command.trim() !== "")
    return redactCommand(command).slice(0, MAX);
  return undefined;
};
