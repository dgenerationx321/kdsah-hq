#!/usr/bin/env node
import { existsSync, readFileSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * The hook bridge (§1.8, ADR 0015): `node hook-bridge.js <hqUrl> <agentId> <token file> <Hook>`.
 * Reads the CLI's hook JSON on stdin, sends it to HQ with the agent's own token, and prints HQ's
 * decision for the CLI.
 *
 * - HQ's address and the agent id are arguments (from the CLI's settings, read once at startup), so an
 *   agent cannot redirect its own guard by editing a file; the token file can only cause refusals.
 * - HQ unreachable or refusing: `PreToolUse` is denied (fail closed); other hooks pass silently. If this
 *   process itself fails, the hook command turns that into exit 2 for PreToolUse (see bridgeCommand).
 * - `SessionStart`: HQ's role file and a resume prompt (`HQ_RESUME_PROMPT`) are added as context, so the
 *   role survives resume, `/clear` and compaction.
 *
 * Deliberately dependency-free: it runs twice per tool call.
 */

const ROLE_FILE = ".kdsah-hq-role.md";
const TIMEOUT_MS = 30_000;
const AGENT_ID = /^[a-z][a-z0-9-]{1,31}$/u;

const print = (value: unknown): void => {
  writeSync(1, `${JSON.stringify(value)}\n`);
};

const deny = (reason: string): void => {
  print({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: reason,
    },
  });
};

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

const readToken = (path: string): string | undefined => {
  try {
    const value = record(JSON.parse(readFileSync(path, "utf8")));
    return value.version === 1 && typeof value.token === "string" && value.token.length >= 20
      ? value.token
      : undefined;
  } catch {
    return undefined;
  }
};

const readStdin = (): string => {
  try {
    return readFileSync(0, "utf8");
  } catch {
    return "";
  }
};

/**
 * What HQ needs from a payload: the tool's response is dropped (HQ records only the tool and its
 * target), so a large Read result never makes the request too big.
 */
const slim = (payload: Record<string, unknown>): Record<string, unknown> => {
  const rest = { ...payload };
  delete rest.tool_response;
  return rest;
};

/** The role (next to the token file: `<workspace>/.git/kdsah-hq/agent.json`) and a resume prompt. */
const sessionContext = (tokenFile: string): string | undefined => {
  const parts: string[] = [];
  const role = join(dirname(tokenFile), "..", "..", ROLE_FILE);
  if (existsSync(role)) parts.push(readFileSync(role, "utf8"));
  // sbx passes it base64-encoded (its env file holds one line per variable, ADR 0019).
  const encoded = process.env.HQ_RESUME_PROMPT_B64;
  const resume =
    process.env.HQ_RESUME_PROMPT ??
    (encoded === undefined ? undefined : Buffer.from(encoded, "base64").toString("utf8"));
  if (resume !== undefined && resume !== "") parts.push(`## Where you left off\n\n${resume}`);
  return parts.length === 0 ? undefined : parts.join("\n\n");
};

const withSessionContext = (
  decision: Record<string, unknown>,
  context: string,
): Record<string, unknown> => {
  const specific = record(decision.hookSpecificOutput);
  const earlier =
    typeof specific.additionalContext === "string" ? `${specific.additionalContext}\n\n` : "";
  return {
    ...decision,
    hookSpecificOutput: {
      ...specific,
      hookEventName: "SessionStart",
      additionalContext: `${earlier}${context}`,
    },
  };
};

const run = async (): Promise<void> => {
  const [hqUrl = "", agentId = "", tokenFile = "", hook = ""] = process.argv.slice(2);
  const input = readStdin();
  const token = readToken(tokenFile);
  const base = hqUrl.replace(/\/+$/u, "");
  if (
    token === undefined ||
    !AGENT_ID.test(agentId) ||
    !/^https?:\/\//u.test(base) ||
    hook === ""
  ) {
    if (hook === "PreToolUse") {
      deny("KDSah-HQ's hook settings are missing or damaged; restart the agent.");
    }
    return;
  }
  let payload: Record<string, unknown> = {};
  try {
    payload = record(JSON.parse(input === "" ? "{}" : input));
  } catch {
    // forwarded as an empty payload; HQ validates it
  }
  let decision: Record<string, unknown>;
  try {
    const response = await fetch(`${base}/hooks/${agentId}/${hook}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(slim(payload)),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body: unknown = await response.json().catch(() => undefined);
    if (!response.ok || body === undefined) {
      if (hook === "PreToolUse") {
        const message = record(body).message;
        deny(
          `KDSah-HQ refused the hook (${String(response.status)})${typeof message === "string" ? `: ${message}` : ""}`,
        );
      }
      return;
    }
    decision = record(body);
  } catch {
    if (hook === "PreToolUse") {
      deny("KDSah-HQ cannot be reached, so no tool may run; wait for it to come back.");
    }
    return;
  }
  if (hook === "SessionStart") {
    const context = sessionContext(tokenFile);
    if (context !== undefined) decision = withSessionContext(decision, context);
  }
  if (Object.keys(decision).length > 0) print(decision);
};

await run();
