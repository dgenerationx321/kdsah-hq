/** The repository's `knowledge/` folder as read by the daemon (§1.10 Knowledge). */
export interface KnowledgeFiles {
  architecture?: string;
  conventions?: string;
  lessons?: string;
  /** File names under `knowledge/decisions/`. */
  decisions: readonly string[];
}

const OPENING = 600;
const TOTAL = 2_000;
const DECISIONS = 10;
const LESSONS = 5;

/** The start of a Markdown file, cut at a paragraph or line end near `limit` characters. */
const opening = (text: string, limit: number): string => {
  const clean = text.replaceAll("\r\n", "\n").trim();
  if (clean.length <= limit) return clean;
  const cut = clean.slice(0, limit);
  const end = Math.max(cut.lastIndexOf("\n\n"), cut.lastIndexOf("\n"));
  return `${(end > limit / 2 ? cut.slice(0, end) : cut).trimEnd()} …`;
};

/**
 * The short knowledge summary for every role file (§1.10, ADR 0028 §9), pure: the opening of
 * `architecture.md` and `conventions.md`, the decision records' names, the latest lessons — each with
 * the path of the full file, at most 2,000 characters. Agents open the full files when they need them.
 */
export const summarizeKnowledge = (files: KnowledgeFiles | undefined): string => {
  if (files === undefined) {
    return "This repository has no `knowledge/` folder yet.";
  }
  const parts: string[] = [];
  if (files.architecture !== undefined && files.architecture.trim() !== "") {
    parts.push(
      `Architecture (full: \`knowledge/architecture.md\`):\n\n${opening(files.architecture, OPENING)}`,
    );
  }
  if (files.conventions !== undefined && files.conventions.trim() !== "") {
    parts.push(
      `Conventions (full: \`knowledge/conventions.md\`):\n\n${opening(files.conventions, OPENING)}`,
    );
  }
  if (files.decisions.length > 0) {
    const names = [...files.decisions].sort().slice(0, DECISIONS);
    const more = files.decisions.length - names.length;
    parts.push(
      `Decisions in \`knowledge/decisions/\`: ${names.join(", ")}${more > 0 ? ` and ${String(more)} more` : ""}.`,
    );
  }
  if (files.lessons !== undefined) {
    const lines = files.lessons
      .replaceAll("\r\n", "\n")
      .split("\n")
      .filter((l) => l.trim() !== "" && !l.startsWith("#"))
      .slice(-LESSONS);
    if (lines.length > 0) {
      parts.push(`Latest lessons (full: \`knowledge/lessons.md\`):\n\n${lines.join("\n")}`);
    }
  }
  if (parts.length === 0) return "The `knowledge/` folder is empty so far.";
  const text = parts.join("\n\n");
  return text.length <= TOTAL ? text : `${text.slice(0, TOTAL - 2).trimEnd()} …`;
};
