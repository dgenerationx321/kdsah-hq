#!/usr/bin/env node
import { existsSync, readFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { BridgeConfigSchema, type BridgeConfig } from "./config.js";

/**
 * The hook bridge (§1.8, ADR 0015): `node hook-bridge.js <agent.json> <Hook>`. Reads the CLI's hook
 * JSON on stdin, sends it to HQ with the agent's own token, and prints HQ's decision for the CLI.
 *
 * - HQ unreachable: `PreToolUse` is denied (fail closed); other hooks pass silently.
 * - `SessionStart`: HQ's role file (`.kdsah-hq-role.md` in the session's folder) and a resume prompt
 *   (`HQ_RESUME_PROMPT`) are added as context, so the role survives resume, `/clear` and compaction.
 */

const ROLE_FILE = ".kdsah-hq-role.md";
const TIMEOUT_MS = 30_000;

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

const loadConfig = (path: string | undefined): BridgeConfig | undefined => {
  try {
    return BridgeConfigSchema.parse(JSON.parse(readFileSync(path ?? "", "utf8")));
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

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

/** The role and the resume prompt, for SessionStart's additionalContext. */
const sessionContext = (payload: Record<string, unknown>): string | undefined => {
  const cwd = typeof payload.cwd === "string" ? payload.cwd : process.cwd();
  const parts: string[] = [];
  const role = join(cwd, ROLE_FILE);
  if (existsSync(role)) parts.push(readFileSync(role, "utf8"));
  const resume = process.env.HQ_RESUME_PROMPT;
  if (resume !== undefined && resume !== "") parts.push(`## Where you left off\n\n${resume}`);
  return parts.length === 0 ? undefined : parts.join("\n\n");
};

const run = async (): Promise<void> => {
  const [configPath, hook] = process.argv.slice(2);
  const input = readStdin();
  const config = loadConfig(configPath);
  if (config === undefined || hook === undefined) {
    if (hook === "PreToolUse")
      deny("KDSah-HQ's hook settings are missing or damaged; restart the agent.");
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
    const response = await fetch(`${config.hqUrl}/hooks/${config.agentId}/${hook}`, {
      method: "POST",
      headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body: unknown = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (hook === "PreToolUse") {
        const message =
          typeof record(body).message === "string" ? String(record(body).message) : "";
        deny(`KDSah-HQ refused the hook (${String(response.status)}): ${message}`);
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
    const context = sessionContext(payload);
    if (context !== undefined) {
      const specific = record(decision.hookSpecificOutput);
      const earlier =
        typeof specific.additionalContext === "string" ? `${specific.additionalContext}\n\n` : "";
      decision = {
        ...decision,
        hookSpecificOutput: {
          ...specific,
          hookEventName: "SessionStart",
          additionalContext: `${earlier}${context}`,
        },
      };
    }
  }
  if (Object.keys(decision).length > 0) print(decision);
};

await run();
