import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import {
  HqError,
  hqErrorFromZod,
  MilestoneIdSchema,
  PRD_UPLOAD_LIMITS,
  PrdUploadBodySchema,
} from "@kdsah-hq/shared";
import { readSpec } from "../../actions/spec.js";
import type { AgentSupervisor } from "../../agents/supervisor.js";
import { newOpaqueId } from "../../crypto.js";
import type { HqHome } from "../../home.js";
import { ingestDocuments, refreshInput } from "../../projects/input.js";
import type { ProjectRegistry } from "../../projects/registry.js";

/** PDFs arrive as base64 inside JSON: room for about 10 MB of documents per call. */
const UPLOAD_LIMIT = PRD_UPLOAD_LIMITS.maxBodyBytes;

/**
 * The project's input and spec (§2.3, P2-06, ADR 0039):
 * - `POST /api/projects/:id/prd` — the user's documents (a PRD, a design, or a task list for an existing
 *   project; Markdown, PDF or pasted text). Stored in HQ's home, recorded as `prd.ingested`; the next
 *   scheduler pass hires the lead if there is none, and a running lead is told.
 * - `GET /api/projects/:id/spec` — the inputs, the current spec (full text) and its questions.
 * - `GET /api/projects/:id/milestones/:milestoneId/review` — a milestone review in full (ADR 0040).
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

  // The full text of a milestone review (the item shows at most 10 000 characters; ADR 0040).
  app.get<{ Params: { id: string; milestoneId: string } }>(
    "/api/projects/:id/milestones/:milestoneId/review",
    async (request, reply) => {
      const project = registry.get(request.params.id);
      const milestoneId = MilestoneIdSchema.safeParse(request.params.milestoneId);
      if (!milestoneId.success) {
        throw hqErrorFromZod(
          "VALIDATION_FAILED",
          "The milestone id is not valid",
          milestoneId.error,
        );
      }
      const row = registry.runtime(project.id).engine.state("milestoneReviews")[milestoneId.data];
      if (row?.path === undefined) {
        throw new HqError("NOT_FOUND", `Milestone ${request.params.milestoneId} has no review yet`);
      }
      const file = join(home.projectDir(project.id), row.path);
      if (!existsSync(file))
        throw new HqError("NOT_FOUND", `The review file ${row.path} is missing from HQ's home`);
      return reply.send({ ...row, markdown: readFileSync(file, "utf8") });
    },
  );
};
