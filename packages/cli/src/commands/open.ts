import {
  HqError,
  RegisterProjectConflictSchema,
  RegisterProjectResultSchema,
  type DaemonJson,
  type RegisterProjectBody,
  type RegisterProjectResult,
} from "@kdsah-hq/shared";
import { callDaemon, errorFrom, parseReply } from "../client.js";
import type { CliIo } from "../io.js";

/**
 * Registers or opens the project in `cwd` (§1.4 step 2). A second copy of a known project, or another
 * folder with the same remote, needs a choice: asked on a terminal, otherwise taken from a flag.
 */
export const openProject = async (
  io: CliIo,
  info: DaemonJson,
  cwd: string,
  choice: RegisterProjectBody["onRemoteExists"],
): Promise<RegisterProjectResult> => {
  const body: RegisterProjectBody = {
    path: cwd,
    ...(choice === undefined ? {} : { onRemoteExists: choice }),
  };
  const response = await callDaemon(info, "/api/projects", { body });
  if (response.status === 409) {
    const conflict = parseReply(RegisterProjectConflictSchema, response);
    if (!io.interactive) {
      throw new HqError("CONFLICT", conflict.message, {
        fix: "Run again with --existing to open that project, or --new to register this folder separately.",
      });
    }
    io.out(conflict.message);
    const answer = await io.ask(
      "Open the existing project [e] or register this folder as a new one [n]? ",
    );
    return openProject(io, info, cwd, /^n/i.test(answer) ? "create-new" : "open-existing");
  }
  if (response.status >= 300) throw errorFrom(response);
  return parseReply(RegisterProjectResultSchema, response);
};
