import {
  ALLOW,
  checkGlob,
  checkRead,
  checkRecursiveRoot,
  checkWrite,
  deny,
  firstDeny,
  type GuardContext,
  type GuardDecision,
} from "./checks.js";
import { checkShell } from "./shell-rules.js";
import { checkUrl } from "./url-check.js";
import type { ToolCall } from "./tool-call.js";

export type { GuardContext, GuardDecision, GuardRule } from "./checks.js";

/**
 * Decides a `PreToolUse` call (§1.8, ADR 0009): the first rule that refuses wins and its reason goes
 * back to the agent. Everything is decided from the call and `ctx`; nothing here touches the disk.
 */
export const evaluatePreToolUse = (ctx: GuardContext, call: ToolCall): GuardDecision => {
  switch (call.kind) {
    case "write":
      if (call.paths.length === 0) {
        return deny("unparsed-command", `HQ could not tell which file ${call.tool} changes`);
      }
      return firstDeny(call.paths.map((p) => checkWrite(p, ctx.cwd, ctx, false)));
    case "read": {
      const reads = firstDeny(call.paths.map((p) => checkRead(p, ctx.cwd, ctx, true)));
      if (reads.decision === "deny") return reads;
      if (call.recursive === true) {
        const roots = call.paths.length === 0 ? ["."] : call.paths;
        const r = firstDeny(roots.map((p) => checkRecursiveRoot(p, ctx.cwd, ctx)));
        if (r.decision === "deny") return r;
      }
      return firstDeny((call.globs ?? []).map((g) => checkGlob(g, ctx.cwd, ctx)));
    }
    case "shell":
      return checkShell(call.command, ctx);
    case "web":
      return call.url === undefined ? ALLOW : checkUrl(call.url, ctx.cwd, ctx);
    case "other":
      return ALLOW;
  }
};
