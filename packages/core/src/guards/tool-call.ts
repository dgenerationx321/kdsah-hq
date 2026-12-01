/**
 * One shape for a tool call, whichever CLI made it (§1.8). Claude Code and Codex name their tools
 * differently; the guard rules only see what the call does: write files, read files (recursively for
 * search tools), run a shell command, fetch from the web, or something else (MCP tools, todos…).
 */
export type ToolCall =
  | { kind: "write"; tool: string; paths: string[] }
  | { kind: "read"; tool: string; paths: string[]; recursive?: boolean; globs?: string[] }
  | { kind: "shell"; tool: string; command: string; cwd?: string }
  | { kind: "web"; tool: string; url?: string }
  | { kind: "other"; tool: string };

type Input = Record<string, unknown>;

const str = (input: Input, key: string): string | undefined => {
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

/** A command given as a string or an argv array; undefined when it is neither. */
const commandOf = (value: unknown): string | undefined => {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return joinArgv(value);
  return undefined;
};

const WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit"]);
const SHELL_TOOLS = new Set(["Bash", "shell", "local_shell", "exec_command", "container.exec"]);
/** Tools that type into a running shell session (Codex): the text is checked as a command. */
const STDIN_TOOLS = new Set(["write_stdin"]);

/** Normalises a hook's `tool_name` + `tool_input`; unknown inputs fall back to safe kinds. */
export const normaliseToolCall = (tool: string, rawInput: unknown): ToolCall => {
  const input: Input = typeof rawInput === "object" && rawInput !== null ? (rawInput as Input) : {};
  if (WRITE_TOOLS.has(tool)) {
    const p = str(input, "file_path");
    return { kind: "write", tool, paths: p === undefined ? [] : [p] };
  }
  if (tool === "NotebookEdit") {
    const p = str(input, "notebook_path");
    return { kind: "write", tool, paths: p === undefined ? [] : [p] };
  }
  if (tool === "apply_patch") {
    // Codex has sent the patch under different keys across versions: read every one.
    const paths = ["command", "input", "patch"].flatMap((k) => patchPaths(str(input, k) ?? ""));
    return { kind: "write", tool, paths };
  }
  if (tool === "Read" || tool === "LS") {
    const p = str(input, "file_path") ?? str(input, "path");
    return { kind: "read", tool, paths: p === undefined ? [] : [p] };
  }
  if (tool === "Grep" || tool === "Glob") {
    // Search tools walk a folder (the workspace when no path is given).
    const p = str(input, "path");
    const pattern = tool === "Glob" ? str(input, "pattern") : str(input, "glob");
    const base = p === undefined ? "" : `${p.replace(/[\\/]+$/, "")}/`;
    return {
      kind: "read",
      tool,
      paths: p === undefined ? [] : [p],
      recursive: true,
      globs: pattern === undefined ? [] : [`${base}${pattern}`],
    };
  }
  if (SHELL_TOOLS.has(tool)) {
    const action =
      typeof input.action === "object" && input.action !== null ? (input.action as Input) : {};
    const command = commandOf(input.command) ?? commandOf(input.cmd) ?? commandOf(action.command);
    const cwd = str(input, "workdir") ?? str(action, "workdir") ?? str(input, "cwd");
    return cwd === undefined
      ? { kind: "shell", tool, command: command ?? "" }
      : { kind: "shell", tool, command: command ?? "", cwd };
  }
  if (STDIN_TOOLS.has(tool)) {
    return { kind: "shell", tool, command: str(input, "chars") ?? str(input, "input") ?? "" };
  }
  if (tool === "WebFetch") {
    const url = str(input, "url");
    return url === undefined ? { kind: "web", tool } : { kind: "web", tool, url };
  }
  return { kind: "other", tool };
};
