import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { submitSpec, type SubmitSpecInput } from "@kdsah-hq/shared";
import { newOpaqueId } from "../../crypto.js";
import { storeSpec } from "../../projects/input.js";
import { ok, parseInput, refused, type Guard, type ToolContext } from "./common.js";

/** What the spec item shows (the full spec is read through the API): the questions, then the start. */
const itemBody = (input: SubmitSpecInput): string => {
  const cut = (text: string, max: number): string =>
    text.length > max ? `${text.slice(0, max - 1)}…` : text;
  // Each question shortened on the item (the full text is in the spec and the API).
  const questions = input.questions.map(
    (q) => `- ${q.id}: ${cut(q.question, 200)} (suggested: ${cut(q.suggestedDefault, 100)})`,
  );
  const head = [
    questions.length === 0 ? "No questions." : "Questions (each has a suggested default):",
    ...questions,
    "",
    "Spec:",
    "",
  ].join("\n");
  const room = 10_000 - head.length - 40;
  const spec =
    input.markdown.length > room
      ? `${input.markdown.slice(0, Math.max(0, room))}\n… (the full spec is in HQ)`
      : input.markdown;
  return cut(`${head}${spec}`, 10_000);
};

/**
 * `submit_spec` (lead; OQ-19, ADR 0039): the spec and its questions, stored in HQ's home, become the spec
 * item (approval 1). Refused while one waits, once one is approved, or before the user gave any input.
 */
export const registerSpecTools = (server: McpServer, ctx: ToolContext, guarded: Guard): void => {
  const { agent, runtime, projectId } = ctx.caller;

  server.registerTool(
    "submit_spec",
    {
      description:
        "Lead only: sends your spec (Markdown) and its questions, each with a suggested default, for the user's approval (approval 1). Plan only after it is approved.",
      inputSchema: submitSpec.shape,
    },
    guarded("submit_spec", (args: SubmitSpecInput) => {
      const input = parseInput(submitSpec, args, "submit_spec");
      const spec = runtime.engine.state("spec").current;
      if (spec === undefined || spec.inputs.length === 0) {
        return refused(
          "The user has not given this project an input yet, so there is no spec to write",
          "Wait for the user's documents.",
        );
      }
      if (spec.status === "waiting") {
        return refused(
          "Your spec is already waiting for the user's approval",
          "Wait for the decision; if the user sends it back, change it and send it again.",
        );
      }
      if (spec.status === "approved") {
        return refused(
          "The spec is already approved",
          "Plan with create_milestone and create_task; ask the user (ask_user) if the scope must change.",
        );
      }
      if (ctx.home === undefined) return refused("HQ cannot store the spec here");
      const version = spec.version + 1;
      const stored = storeSpec(ctx.home, projectId, version, input.markdown);
      const actionId = newOpaqueId("act");
      runtime.store.appendMany(
        [
          {
            type: "spec.submitted",
            version,
            path: stored.path,
            sha256: stored.sha256,
            actionId,
            questions: input.questions,
          },
          {
            type: "action.created",
            actionId,
            kind: "spec",
            title:
              version === 1 ? "Approve the spec" : `Approve the spec (version ${String(version)})`,
            body: itemBody(input),
            agentId: agent.id,
            ref: `spec:${String(version)}`,
          },
        ],
        { actor: agent.id },
      );
      return ok({
        recorded: "submitted",
        version,
        message:
          "Sent to the user for approval. Their answers (or a send-back with a comment) come as a message.",
      });
    }),
  );
};
