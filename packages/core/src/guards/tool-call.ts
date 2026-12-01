/**
 * One shape for a tool call, whichever CLI made it (§1.8). Claude Code and Codex name their tools
 * differently; the guard rules only see what the call does: write files, read files, run a shell
 * command, fetch from the web, or something else (MCP tools, search, todo lists…).
 */
export type ToolCall =
  | { kind: "write"; tool: string; paths: string[] }
  | { kind: "read"; tool: string; paths: string[] }
  | { kind: "shell"; tool: string; command: string }
  | { kind: "web"; tool: string; url?: string }
  | { kind: "other"; tool: string };

const str = (input: Record<string, unknown>, key: string): string | undefined => {
  const v = input[key];
  return typeof v === "string" && v !== "" ? v : undefined;
};

/** Every file an `apply_patch` patch adds, updates, deletes or moves to (Codex). */
export const patchPaths = (patch: string): string[] => {
  const paths: string[] = [];
  for (const line of patch.split(/\r?\n/)) {
    const m = /^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/.exec(line.trim());
    if (m?.[1] !== undefined) paths.push(m[1].trim());
  }
  return paths;
};

/** Shell-quotes an argv array (Codex may send `["bash", "-lc", "…"]`) so it can be re-read. */
const joinArgv = (argv: unknown[]): string | undefined => {
  const strings = argv.filter((a): a is string => typeof a === "string");
  if (strings.length !== argv.length) return undefined;
  return strings.map((a) => `'${a.replace(/'/g, "'\\''")}'`).join(" ");
};

const WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit"]);
const SHELL_TOOLS = new Set(["Bash", "shell", "local_shell", "exec_command", "container.exec"]);

/** Normalises a hook's `tool_name` + `tool_input`; unknown inputs fall back to safe kinds. */
export const normaliseToolCall = (tool: string, rawInput: unknown): ToolCall => {
  const input =
    typeof rawInput === "object" && rawInput !== null ? (rawInput as Record<string, unknown>) : {};
  if (WRITE_TOOLS.has(tool)) {
    const p = str(input, "file_path");
    return { kind: "write", tool, paths: p === undefined ? [] : [p] };
  }
  if (tool === "NotebookEdit") {
    const p = str(input, "notebook_path");
    return { kind: "write", tool, paths: p === undefined ? [] : [p] };
  }
  if (tool === "apply_patch") {
    const patch = str(input, "command") ?? str(input, "input") ?? str(input, "patch") ?? "";
    return { kind: "write", tool, paths: patchPaths(patch) };
  }
  if (tool === "Read" || tool === "Grep" || tool === "Glob" || tool === "LS") {
    const p = str(input, "file_path") ?? str(input, "path");
    return { kind: "read", tool, paths: p === undefined ? [] : [p] };
  }
  if (SHELL_TOOLS.has(tool)) {
    const command = input.command;
    if (typeof command === "string") return { kind: "shell", tool, command };
    if (Array.isArray(command)) {
      const joined = joinArgv(command);
      if (joined !== undefined) return { kind: "shell", tool, command: joined };
    }
    return { kind: "shell", tool, command: "" };
  }
  if (tool === "WebFetch") {
    const url = str(input, "url");
    return url === undefined ? { kind: "web", tool } : { kind: "web", tool, url };
  }
  return { kind: "other", tool };
};
