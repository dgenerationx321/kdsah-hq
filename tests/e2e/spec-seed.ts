import type { HqEvent } from "@kdsah-hq/shared";

/**
 * A project whose spec the user approved with answers (P3-06 part A): the PRD screen shows the spec,
 * the answers file and that uploading is closed. The files live in HQ's home (`SPEC_FILES`).
 */
const HASH = "c".repeat(64);
const ev = (event: Record<string, unknown>): HqEvent => event as unknown as HqEvent;

export const SPEC_FILES: Record<string, string> = {
  "input/01-brief.md": "# Blog\n\nPosts, tags and an RSS feed.",
  "input/spec-1.md": "# Blog — spec v1\n\n## Goal\nWrite posts, tag them, publish an RSS feed.",
  "input/answers-1.md": [
    "# Answers to spec version 1",
    "",
    "## Q1: Comments on posts?",
    "",
    "No comments in the first version.",
    "",
  ].join("\n"),
};

export const SPEC_EVENTS: HqEvent[] = [
  ev({ type: "prd.ingested", source: "markdown", path: "input/01-brief.md", sha256: HASH }),
  ev({
    type: "spec.submitted",
    version: 1,
    path: "input/spec-1.md",
    sha256: HASH,
    actionId: "act_specb1",
    questions: [{ id: "Q1", question: "Comments on posts?", suggestedDefault: "Yes, moderated" }],
  }),
  ev({
    type: "action.created",
    actionId: "act_specb1",
    kind: "spec",
    title: "Review the spec (version 1)",
    ref: "spec:1",
  }),
  ev({
    type: "action.resolved",
    actionId: "act_specb1",
    resolution: "approved",
    by: "user",
    payload: { answers: { Q1: "No comments in the first version." } },
  }),
  ev({ type: "spec.approved", path: "input/spec-1.md", actionId: "act_specb1" }),
];
