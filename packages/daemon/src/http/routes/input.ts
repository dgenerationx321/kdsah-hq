import type { FastifyInstance } from "fastify";
import { HqError, hqErrorFromZod, PrdUploadBodySchema } from "@kdsah-hq/shared";
import { readSpec } from "../../actions/spec.js";
import type { AgentSupervisor } from "../../agents/supervisor.js";
import { newOpaqueId } from "../../crypto.js";
import type { HqHome } from "../../home.js";
import { ingestDocuments, refreshInput } from "../../projects/input.js";
import type { ProjectRegistry } from "../../projects/registry.js";

/** PDFs arrive as base64 inside JSON: room for about 10 MB of documents per call. */
const UPLOAD_LIMIT = 16 * 1024 * 1024;

/**
 * The project's input and spec (§2.3, P2-06, ADR 0039):
 * - `POST /api/projects/:id/prd` — the user's documents (a PRD, a design, or a task list for an existing
 *   project; Markdown, PDF or pasted text). Stored in HQ's home, recorded as `prd.ingested`; the next
 *   scheduler pass hires the lead if there is none, and a running lead is told.
 * - `GET /api/projects/:id/spec` — the inputs, the current spec (full text) and its questions.
 */
export const registerInputRoutes = (
  app: FastifyInstance,
  registry: ProjectRegistry,
  home: HqHome,
  supervisor: AgentSupervisor | undefined,
): void => {
  app.post<{ Params: { id: string } }>(
    "/api/projects/:id/prd",
    { bodyLimit: UPLOAD_LIMIT },
    async (request, reply) => {
      const parsed = PrdUploadBodySchema.safeParse(request.body);
      if (!parsed.success) {
        throw hqErrorFromZod("VALIDATION_FAILED", "The documents are not valid", parsed.error);
      }
      const project = registry.get(request.params.id);
      const runtime = registry.runtime(project.id);
      const spec = runtime.engine.state("spec").current;
      if (spec?.status === "waiting") {
        throw new HqError("CONFLICT", "The lead's spec is waiting for your decision", {
          fix: "Approve it, or send it back with a comment saying new documents are coming, then upload them.",
        });
      }
      if (spec?.status === "approved") {
        throw new HqError("CONFLICT", "This project's spec is already approved", {
          fix: "Tell the lead about new work through the Inbox; a second input arrives with a later version.",
        });
      }
      const events = await ingestDocuments(home, project.id, parsed.data);
      runtime.store.appendMany(events, { actor: "user" });
      const lead = Object.values(runtime.engine.state("agents")).find(
        (a) => a.role === "lead" && a.status !== "stopped",
      );
      if (lead !== undefined) {
        // The running lead reads the new documents at once (its workspace copy is refreshed).
        refreshInput(home, project.id, lead.id);
        runtime.store.append(
          {
            type: "message.sent",
            messageId: newOpaqueId("msg"),
            threadId: newOpaqueId("thr"),
            fromId: "user",
            toId: "lead",
            kind: "info",
            body: `New input from the user, now in .hq-input/: ${events.map((e) => (e.type === "prd.ingested" ? e.path.replace(/^input\//u, "") : "")).join(", ")}. Include it in your spec.`,
          },
          { actor: "user" },
        );
        supervisor?.wake(project.id, lead.id);
      }
      return reply.send({
        ingested: events.flatMap((e) => (e.type === "prd.ingested" ? [e.path] : [])),
      });
    },
  );

  app.get<{ Params: { id: string } }>("/api/projects/:id/spec", async (request, reply) => {
    const project = registry.get(request.params.id);
    const spec = readSpec(home, project.id, registry.runtime(project.id));
    return reply.send(spec ?? { inputs: [], status: "none", version: 0, questions: [] });
  });
};
