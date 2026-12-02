#!/usr/bin/env node
import { readFileSync, writeSync } from "node:fs";

/**
 * The git credential helper of a Lite agent clone (§1.11, §1.13, ADR 0018):
 * `node git-credential.js <hqUrl> <token file> get|store|erase`. On `get` it asks HQ — with the agent's
 * own token — for the credential of the URL git names; HQ answers only for the project's own remote,
 * from its keychain. The repo token is never written to the clone, an environment variable or a file;
 * `store` and `erase` do nothing (git must not keep it either). On any refusal it tells git `quit`, so
 * git fails at once instead of asking another helper or waiting at a prompt.
 */

const [hqUrl = "", tokenFile = "", operation = ""] = process.argv.slice(2);

const readToken = (): string | undefined => {
  try {
    const value: unknown = JSON.parse(readFileSync(tokenFile, "utf8"));
    if (typeof value !== "object" || value === null) return undefined;
    const fields = value as Record<string, unknown>;
    return fields.version === 1 && typeof fields.token === "string" ? fields.token : undefined;
  } catch {
    return undefined;
  }
};

/** git's credential input: `key=value` lines until an empty line. */
const parseInput = (text: string): Record<string, string> => {
  const fields: Record<string, string> = {};
  for (const line of text.split(/\r?\n/u)) {
    if (line === "") break;
    const eq = line.indexOf("=");
    if (eq > 0) fields[line.slice(0, eq)] = line.slice(eq + 1);
  }
  return fields;
};

/** Tells git to stop asking anyone else — no other helper, no prompt (git 2.12+ `quit`). */
const giveUp = (reason: string): void => {
  writeSync(2, `KDSah-HQ: ${reason}\n`);
  writeSync(1, "quit=1\n");
};

const run = async (): Promise<void> => {
  // Read git's input first, whatever happens next: git writes it before reading the answer.
  const input = parseInput(readFileSync(0, "utf8"));
  if (operation !== "get") return; // store / erase: never keep the credential
  const token = readToken();
  if (token === undefined || !/^https?:\/\//u.test(hqUrl)) {
    giveUp("the agent's token file is missing; restart the agent.");
    return;
  }
  try {
    const response = await fetch(`${hqUrl.replace(/\/+$/u, "")}/agent/git-credential`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        protocol: input.protocol ?? "",
        host: input.host ?? "",
        path: input.path ?? "",
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      const message = typeof body.message === "string" ? body.message : String(response.status);
      giveUp(`no credential for ${input.host ?? "this host"}: ${message}`);
      return;
    }
    if (
      typeof body.username !== "string" ||
      typeof body.password !== "string" ||
      // Values come from HQ; a newline would let them inject extra fields.
      /[\r\n]/u.test(body.username + body.password)
    ) {
      giveUp("HQ sent an unusable credential.");
      return;
    }
    writeSync(1, `username=${body.username}\npassword=${body.password}\n`);
  } catch {
    giveUp("HQ cannot be reached, so git has no credential.");
  }
};

await run();
