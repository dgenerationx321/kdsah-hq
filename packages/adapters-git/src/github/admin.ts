import { z } from "zod";
import { HqError } from "@kdsah-hq/shared";
import type { GithubClient } from "./client.js";

/** A repository just created on the host, as HQ needs it. */
export interface CreatedRepository {
  /** The https clone address (no credentials). */
  httpsUrl: string;
  defaultBranch: string;
}

export interface CreateRepositoryInput {
  /** An organisation (or group) to create it in; absent: the token's own account. */
  owner?: string;
  name: string;
  visibility: "private" | "public";
}

const CreatedSchema = z.looseObject({
  clone_url: z.url(),
  default_branch: z.string().min(1).optional(),
});

/**
 * Creates an empty repository on GitHub (ADR 0064): `POST /orgs/{owner}/repos` for an organisation,
 * `POST /user/repos` for the token's own account. Nothing is pushed here.
 */
export const createGithubRepository = async (
  client: GithubClient,
  input: CreateRepositoryInput,
): Promise<CreatedRepository> => {
  const body = { name: input.name, private: input.visibility === "private", auto_init: false };
  const path =
    input.owner === undefined ? "/user/repos" : `/orgs/${encodeURIComponent(input.owner)}/repos`;
  const raw = await client.forAction().rest("POST", path, { body, kind: "action" });
  const parsed = CreatedSchema.safeParse(raw);
  if (!parsed.success) {
    throw new HqError(
      "GIT_FAILED",
      "GitHub created the repository but its answer was not understood",
    );
  }
  return { httpsUrl: parsed.data.clone_url, defaultBranch: parsed.data.default_branch ?? "main" };
};
