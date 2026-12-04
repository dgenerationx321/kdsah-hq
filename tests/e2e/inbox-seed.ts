import type { HqEvent } from "@kdsah-hq/shared";

/**
 * A project with an Inbox item of every kind (P3-05 part B): the four approval points, a question, an
 * access request, a gate escalation, a watchdog escalation, a budget warning and a sign-in notice. The
 * e2e daemon wires no agents, so nothing acts on these events; deciding an item runs the real routes
 * and the real passkey ceremony. The spec and review texts are files in HQ's home (`INBOX_FILES`).
 */
const SHA = (n: number): string => n.toString(16).padStart(40, "0");
const HASH = "a".repeat(64);
const ev = (event: Record<string, unknown>): HqEvent => event as unknown as HqEvent;

const hire = (agentId: string, name: string, role: string): HqEvent[] => [
  ev({
    type: "agent.hired",
    agentId,
    name,
    role,
    cli: "claude-code",
    modelTier: "medium",
    sandboxMode: "lite",
    tokenHash: HASH,
  }),
  ev({ type: "agent.state", agentId, status: "idle" }),
];

const task = (taskId: string, title: string, role: string): HqEvent =>
  ev({
    type: "task.created",
    taskId,
    milestoneId: taskId.slice(0, 2),
    title,
    body: title,
    role,
    // Each task its own folder: the draft task must not overlap approved ones (the plan check).
    files: [`src/${taskId.toLowerCase()}/**`],
    needs: [],
    size: "S",
    acceptance: ["Works as described"],
    shared: [],
  });

export const INBOX_FILES: Record<string, string> = {
  "input/01-prd.md": "# Shop\n\nBrowse products, keep a cart, pay with a test card.",
  "input/spec-1.md": [
    "# Shop — spec v1",
    "",
    "## Goal",
    "A small shop: browse products, keep a cart, pay with a test card.",
    "",
    "## Out of scope",
    "Accounts and order history arrive later.",
  ].join("\n"),
  "input/review-M1-1.md": [
    "# Milestone M1 — review",
    "",
    "The app boots, the home page renders and the health route answers 200.",
    "Two tasks merged; no open findings.",
  ].join("\n"),
};

export const INBOX_EVENTS: HqEvent[] = [
  ev({
    type: "plan.created",
    milestones: [
      { milestoneId: "M1", title: "Walking skeleton", position: 0, acceptance: ["App boots"] },
      { milestoneId: "M2", title: "Catalogue and cart", position: 1, acceptance: ["Cart works"] },
    ],
  }),
  ...hire("asha", "Asha", "lead"),
  ...hire("meera", "Meera", "frontend-dev"),
  ...hire("kabir", "Kabir", "backend-dev"),
  task("M1-T01", "App shell with routing", "frontend-dev"),
  // For the Plan screen: one task waiting on another, one waiting on files a running task holds.
  ev({
    type: "task.created",
    taskId: "M1-T02",
    milestoneId: "M1",
    title: "Navigation bar",
    body: "The navigation bar on every page, built on the app shell.",
    role: "frontend-dev",
    files: ["src/m1-t02/**"],
    needs: ["M1-T01"],
    size: "S",
    acceptance: ["Works as described"],
    shared: [],
  }),
  ev({
    type: "task.created",
    taskId: "M1-T03",
    milestoneId: "M1",
    title: "Shared product types",
    body: "Product types shared by the grid and the cart API.",
    role: "backend-dev",
    files: ["src/m1-t03/**"],
    needs: [],
    size: "S",
    acceptance: ["Works as described"],
    shared: ["src/m2-t01/types.ts"],
  }),
  task("M2-T01", "Product grid with filters", "frontend-dev"),
  task("M2-T02", "Cart API with stock checks", "backend-dev"),
  ev({ type: "task.assigned", taskId: "M2-T01", agentId: "meera", branch: "meera/M2-T01-grid" }),
  ev({ type: "task.status", taskId: "M2-T01", from: "assigned", to: "in_progress" }),
  ev({ type: "task.assigned", taskId: "M2-T02", agentId: "kabir", branch: "kabir/M2-T02-cart" }),
  ev({ type: "task.status", taskId: "M2-T02", from: "assigned", to: "in_progress" }),

  // The user's input, then approval 1: the spec.
  ev({ type: "prd.ingested", source: "markdown", path: "input/01-prd.md", sha256: HASH }),
  ev({
    type: "spec.submitted",
    version: 1,
    path: "input/spec-1.md",
    sha256: HASH,
    actionId: "act_spec01",
    questions: [
      { id: "Q1", question: "Which payment provider?", suggestedDefault: "Stripe test mode" },
      { id: "Q2", question: "Show prices with tax?", suggestedDefault: "Yes, tax included" },
    ],
  }),
  ev({
    type: "action.created",
    actionId: "act_spec01",
    kind: "spec",
    title: "Review the spec (version 1)",
    ref: "spec:1",
  }),

  // Approval 2: the team and the draft plan.
  ev({
    type: "plan.milestone.drafted",
    milestoneId: "M3",
    title: "Checkout",
    goal: "Orders are placed with a test card.",
    acceptance: ["An order is placed"],
    position: 2,
  }),
  ev({
    type: "plan.task.drafted",
    taskId: "M3-T01",
    milestoneId: "M3",
    title: "Checkout page",
    body: "The checkout form and its validation.",
    role: "frontend-dev",
    files: ["src/checkout/**"],
    needs: [],
    size: "M",
    acceptance: ["Form validates"],
    shared: [],
  }),
  ev({
    type: "team.proposed",
    proposalId: "prop_inbox1",
    actionId: "act_team01",
    proposal: {
      reason: "Checkout needs one more frontend developer; the backend keeps its one.",
      agents: [
        { role: "frontend-dev", count: 2, cli: "claude", why: "Checkout page and cart polish" },
        { role: "backend-dev", count: 1, cli: "codex", why: "Orders API and payments" },
      ],
      parallelMax: 2,
      estimate: { milestones: 1, tokensByMilestone: ["medium"] },
    },
  }),
  ev({
    type: "action.created",
    actionId: "act_team01",
    kind: "team",
    title: "Approve the team and plan for checkout",
    ref: "proposal:prop_inbox1",
  }),

  // Approval 3: a merge, with HQ's checks and a review gate.
  ev({
    type: "pr.opened",
    prNumber: 5,
    taskId: "M2-T01",
    branch: "meera/M2-T01-grid",
    title: "[M2-T01] Product grid with filters",
    headSha: SHA(5),
  }),
  ev({ type: "gate.started", prNumber: 5, gate: "checks", runId: "run_inbox1", round: 1 }),
  ev({
    type: "gate.passed",
    prNumber: 5,
    gate: "checks",
    runId: "run_inbox1",
    round: 1,
    report: { verdict: "pass", findings: [] },
  }),
  ev({
    type: "action.created",
    actionId: "act_merge1",
    kind: "merge",
    title: "Merge [M2-T01] Product grid with filters",
    taskId: "M2-T01",
    prNumber: 5,
  }),

  // Approval 4: a milestone review.
  ev({ type: "milestone.ready", milestoneId: "M1" }),
  ev({
    type: "milestone.review.submitted",
    milestoneId: "M1",
    version: 1,
    path: "input/review-M1-1.md",
    sha256: HASH,
    actionId: "act_review1",
  }),
  ev({
    type: "action.created",
    actionId: "act_review1",
    kind: "milestone",
    title: "Review milestone M1: Walking skeleton",
    ref: "milestone:M1",
  }),

  // A question and an access request.
  ev({
    type: "action.created",
    actionId: "act_quest1",
    kind: "question",
    title: "Should out-of-stock products stay visible in the grid?",
    body: "Should out-of-stock products stay visible in the grid?\n\nOptions:\n- Show them greyed out\n- Hide them",
    agentId: "meera",
    taskId: "M2-T01",
    ref: "thread:thr_inbox1",
  }),
  ev({
    type: "access.requested",
    requestId: "req_inbox1",
    actionId: "act_acces1",
    agentId: "kabir",
    taskId: "M2-T02",
    kind: "domain",
    value: "registry.npmjs.org",
    reason: "Installing the payment SDK for the orders API",
  }),
  ev({
    type: "action.created",
    actionId: "act_acces1",
    kind: "access",
    title: "Kabir asks for domain registry.npmjs.org",
    body: "Installing the payment SDK for the orders API",
    agentId: "kabir",
    taskId: "M2-T02",
    ref: "request:req_inbox1",
  }),

  // An escalation: a PR that keeps failing the security gate.
  ev({
    type: "pr.opened",
    prNumber: 6,
    taskId: "M2-T02",
    branch: "kabir/M2-T02-cart",
    title: "[M2-T02] Cart API with stock checks",
    headSha: SHA(6),
  }),
  ev({ type: "gate.started", prNumber: 6, gate: "security", runId: "run_inbox2", round: 3 }),
  ev({
    type: "gate.failed",
    prNumber: 6,
    gate: "security",
    runId: "run_inbox2",
    round: 3,
    report: {
      verdict: "fail",
      findings: [
        {
          severity: "high",
          file: "src/api/cart.ts",
          line: 42,
          message: "The cart endpoint trusts the price the client sends",
          fix: "Read the price from the catalogue on the server",
        },
      ],
    },
  }),
  ev({
    type: "action.created",
    actionId: "act_escal1",
    kind: "escalation",
    title: "M2-T02 keeps failing the security gate",
    body: "It failed 4 times, the lead was told after 3.",
    taskId: "M2-T02",
    prNumber: 6,
    ref: "M2-T02:security",
  }),

  // Items that only inform.
  ev({
    type: "action.created",
    actionId: "act_watch1",
    kind: "escalation",
    title: "kabir is stuck on M2-T02",
    body: "kabir on M2-T02 has shown no activity for 30 minutes; HQ restarted it twice without result.",
    agentId: "kabir",
    taskId: "M2-T02",
    ref: "watchdog:kabir:M2-T02",
  }),
  ev({
    type: "action.created",
    actionId: "act_budg01",
    kind: "budget",
    title: "80 % of today's budget (UTC day) is spent",
    body: "$8.00 of $10.00 spent. Agents pause at 100 %.",
    ref: "budget:daily:80:2026-12-04:10",
  }),
  ev({
    type: "action.created",
    actionId: "act_auth01",
    kind: "auth",
    title: "Meera must sign in to Claude Code again",
    agentId: "meera",
  }),
];
