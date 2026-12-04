import type { HqEvent } from "@kdsah-hq/shared";

/**
 * A project in the middle of its work, for the screens and their screenshots: a plan with three
 * milestones (one done), a team of four, tasks in flight, merged PRs, Inbox items and today's spend.
 * The e2e daemon wires no agents, so nothing acts on these events; they only fill the projections.
 */
const SHA = (n: number): string => n.toString(16).padStart(40, "0");
const HASH = "a".repeat(64);

const hire = (agentId: string, name: string, role: string): HqEvent[] => [
  {
    type: "agent.hired",
    agentId,
    name,
    role,
    cli: "claude-code",
    modelTier: "medium",
    sandboxMode: "lite",
    tokenHash: HASH,
  } as unknown as HqEvent,
  { type: "agent.state", agentId, status: "idle" } as unknown as HqEvent,
];

const task = (taskId: string, title: string, role: string): HqEvent =>
  ({
    type: "task.created",
    taskId,
    milestoneId: taskId.slice(0, 2),
    title,
    body: title,
    role,
    files: ["src/**"],
    needs: [],
    size: "S",
    acceptance: ["Works as described"],
    shared: [],
  }) as unknown as HqEvent;

const working = (taskId: string, agentId: string, slug: string): HqEvent[] => [
  {
    type: "task.assigned",
    taskId,
    agentId,
    branch: `${agentId}/${taskId}-${slug}`,
  } as unknown as HqEvent,
  { type: "task.status", taskId, from: "assigned", to: "in_progress" } as unknown as HqEvent,
  { type: "agent.state", agentId, status: "working" } as unknown as HqEvent,
];

/** A task's whole way to done (§2.1), so the PRs screen can offer to revert it. */
const toDone = (taskId: string, agentId: string): HqEvent[] => [
  { type: "task.assigned", taskId, agentId, branch: `${agentId}/${taskId}` } as unknown as HqEvent,
  ...(
    [
      ["assigned", "in_progress"],
      ["in_progress", "checks"],
      ["checks", "gates"],
      ["gates", "ready_to_merge"],
      ["ready_to_merge", "done"],
    ] as const
  ).map(([from, to]) => ({ type: "task.status", taskId, from, to }) as unknown as HqEvent),
];

const merged = (prNumber: number, taskId: string, title: string, agentId: string): HqEvent[] => [
  {
    type: "pr.opened",
    prNumber,
    taskId,
    branch: `${agentId}/${taskId}`,
    title: `[${taskId}] ${title}`,
    headSha: SHA(prNumber),
  } as unknown as HqEvent,
  {
    type: "pr.merged",
    prNumber,
    taskId,
    mergeSha: SHA(prNumber + 100),
    by: "user",
  } as unknown as HqEvent,
];

export const DEMO_EVENTS: HqEvent[] = [
  {
    type: "plan.created",
    milestones: [
      { milestoneId: "M1", title: "Walking skeleton", position: 0, acceptance: ["App boots"] },
      { milestoneId: "M2", title: "Catalogue and cart", position: 1, acceptance: ["Cart works"] },
      { milestoneId: "M3", title: "Checkout", position: 2, acceptance: ["Orders are placed"] },
    ],
  } as unknown as HqEvent,
  ...hire("asha", "Asha", "lead"),
  ...hire("meera", "Meera", "frontend-dev"),
  ...hire("kabir", "Kabir", "backend-dev"),
  ...hire("ravi", "Ravi", "qa"),
  task("M1-T01", "App shell with routing", "frontend-dev"),
  task("M1-T02", "Health route and database setup", "backend-dev"),
  task("M2-T01", "Product grid with filters", "frontend-dev"),
  task("M2-T02", "Cart API with stock checks", "backend-dev"),
  ...merged(1, "M1-T01", "App shell with routing", "meera"),
  ...merged(2, "M1-T02", "Health route and database setup", "kabir"),
  ...toDone("M1-T01", "meera"),
  ...toDone("M1-T02", "kabir"),
  { type: "milestone.completed", milestoneId: "M1", actionId: "act_mile01" } as unknown as HqEvent,
  ...working("M2-T01", "meera", "product-grid"),
  ...working("M2-T02", "kabir", "cart-api"),
  // For the agent drawer (P3-07): Meera's last handoff and a message to her.
  {
    type: "handoff.written",
    taskId: "M2-T01",
    agentId: "meera",
    summary: "The grid renders products with price and stock; filters are next.",
    howToTest: ["pnpm dev, open /products", "Toggle the in-stock filter"],
    risky: ["The stock badge reads a field the API may rename"],
    leftOut: ["Sorting"],
    files: ["src/products/grid.tsx"],
  } as unknown as HqEvent,
  {
    type: "message.sent",
    messageId: "msg_demo01",
    threadId: "thr_demo01",
    fromId: "lead",
    toId: "meera",
    kind: "info",
    body: "Keep the filter state in the URL so a shared link shows the same products.",
  } as unknown as HqEvent,
  {
    type: "action.created",
    actionId: "act_q00001",
    kind: "question",
    title: "Should out-of-stock products stay visible in the grid?",
    agentId: "meera",
    taskId: "M2-T01",
  } as unknown as HqEvent,
  {
    type: "action.created",
    actionId: "act_acc001",
    kind: "access",
    title: "Kabir asks to reach registry.npmjs.org for one hour",
    agentId: "kabir",
  } as unknown as HqEvent,
  {
    type: "usage.recorded",
    agentId: "meera",
    taskId: "M2-T01",
    mode: "api",
    usage: {
      model: "fake-small",
      inputTokens: 120_000,
      outputTokens: 30_000,
      cacheRead: 0,
      cacheWrite: 0,
      usdEstimate: 2.75,
    },
  } as unknown as HqEvent,
  {
    type: "usage.recorded",
    agentId: "kabir",
    taskId: "M2-T02",
    mode: "api",
    usage: {
      model: "fake-small",
      inputTokens: 80_000,
      outputTokens: 20_000,
      cacheRead: 0,
      cacheWrite: 0,
      usdEstimate: 1.45,
    },
  } as unknown as HqEvent,
];
