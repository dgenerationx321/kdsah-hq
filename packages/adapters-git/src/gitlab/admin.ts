import { z } from "zod";
import { HqError } from "@kdsah-hq/shared";
import type { CreatedRepository, CreateRepositoryInput } from "../github/admin.js";
import type { GitlabClient } from "./client.js";

const NamespaceSchema = z.looseObject({ id: z.number().int().positive() });
const CreatedSchema = z.looseObject({
  http_url_to_repo: z.url(),
  default_branch: z.string().min(1).nullish(),
});

/**
 * Creates an empty project on GitLab (ADR 0064): `POST /projects`, in a group when `owner` names one
 * (looked up with `GET /namespaces/:path`), else in the token's own namespace. Nothing is pushed here.
 */
export const createGitlabRepository = async (
  client: GitlabClient,
  input: CreateRepositoryInput,
): Promise<CreatedRepository> => {
  const api = client.forAction();
  let namespaceId: number | undefined;
  if (input.owner !== undefined) {
    const ns = NamespaceSchema.safeParse(
      await api.rest("GET", `/namespaces/${encodeURIComponent(input.owner)}`, { kind: "action" }),
    );
    if (!ns.success) {
      throw new HqError("NOT_FOUND", `GitLab has no group or user named ${input.owner}`, {
        fix: "Check the group's path (as in its address), or leave it empty for your own namespace.",
      });
    }
    namespaceId = ns.data.id;
  }
  const raw = await api.rest("POST", "/projects", {
    body: {
      name: input.name,
      path: input.name,
      visibility: input.visibility,
      initialize_with_readme: false,
      ...(namespaceId === undefined ? {} : { namespace_id: namespaceId }),
    },
    kind: "action",
  });
  const parsed = CreatedSchema.safeParse(raw);
  if (!parsed.success) {
    throw new HqError("GIT_FAILED", "GitLab created the project but its answer was not understood");
  }
  return {
    httpsUrl: parsed.data.http_url_to_repo,
    defaultBranch: parsed.data.default_branch ?? "main",
  };
};
