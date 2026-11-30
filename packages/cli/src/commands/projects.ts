import { z } from "zod";
import {
  HqError,
  ProjectSummarySchema,
  type DaemonJson,
  type ProjectSummary,
} from "@kdsah-hq/shared";
import { callOk } from "../client.js";

/** Finds a project by exact id, or by name when exactly one project has it. */
export const resolveProject = (
  projects: readonly ProjectSummary[],
  ref: string,
): ProjectSummary => {
  const byId = projects.find((p) => p.id === ref);
  if (byId !== undefined) return byId;
  const byName = projects.filter((p) => p.name.toLowerCase() === ref.toLowerCase());
  const [only] = byName;
  if (byName.length === 1 && only !== undefined) return only;
  throw new HqError(
    byName.length > 1 ? "CONFLICT" : "NOT_FOUND",
    byName.length > 1
      ? `More than one project is called ${ref}`
      : `No project with id or name ${ref}`,
    { fix: "See the ids with: npx kdsah-hq list" },
  );
};

export const listProjects = (info: DaemonJson): Promise<ProjectSummary[]> =>
  callOk(z.array(ProjectSummarySchema), info, "/api/projects");

/** One aligned line per project, no colour (works in any terminal and in logs). */
export const formatProjects = (projects: readonly ProjectSummary[]): string => {
  if (projects.length === 0) return "No projects yet. Run npx kdsah-hq inside a git repository.";
  const rows = projects.map((p) => [p.id, p.status, p.name, p.repoRoot]);
  const width = (column: number): number =>
    Math.max(...rows.map((row) => (row[column] ?? "").length));
  const widths = [width(0), width(1), width(2)];
  return rows
    .map((row) => row.map((cell, i) => (i < 3 ? cell.padEnd(widths[i] ?? 0) : cell)).join("  "))
    .join("\n");
};
