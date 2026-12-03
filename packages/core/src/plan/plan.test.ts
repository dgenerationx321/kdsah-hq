import { describe, expect, it } from "vitest";
import type {
  DraftMilestone,
  DraftTask,
  MilestoneRow,
  ProposeTeamInput,
  TaskRow,
} from "@kdsah-hq/shared";
import { patternsOverlap } from "./overlap.js";
import { featureProgress, taskProgress } from "./progress.js";
import { validatePlan, type PlanInput } from "./validate-plan.js";
import { validateTeam, type TeamInput } from "./validate-team.js";

/** P2-04: plan and team validation and progress, pure (§1.9, §1.10.1, §2.4; ADR 0026). */

const milestone = (id: string, position: number): DraftMilestone => ({
  id: id as never,
  title: `Milestone ${id}`,
  goal: "Something the user can see and review.",
  acceptance: ["It works end to end"],
  position,
});

/** Task ids are plain strings in tests (the schemas brand them). */
type Loose<T> = { [K in keyof T]?: unknown };

const draft = (id: string, over: Loose<DraftTask> = {}): DraftTask =>
  ({
    id: id as never,
    milestoneId: (id.split("-")[0] ?? "M1") as never,
    title: `Task ${id}`,
    body: "What and why, in enough words to be useful.",
    role: "backend-dev",
    files: [`src/${id}.ts`],
    needs: [],
    size: "S",
    acceptance: ["It returns 200"],
    shared: [],
    implements: [],
    ...over,
  }) as DraftTask;

const approved = (id: string, over: Partial<TaskRow> = {}): TaskRow =>
  ({
    id,
    milestoneId: id.split("-")[0] ?? "M1",
    title: `Task ${id}`,
    body: "Approved earlier.",
    role: "backend-dev",
    files: [`src/${id}.ts`],
    needs: [],
    shared: [],
    size: "S",
    acceptance: ["It works"],
    status: "in_progress",
    rounds: 0,
    createdAt: "2026-12-03T00:00:00Z",
    updatedAt: "2026-12-03T00:00:00Z",
    ...over,
  }) as TaskRow;

const plan = (
  drafts: DraftTask[],
  extra: Partial<PlanInput> = {},
  milestones: DraftMilestone[] = [milestone("M1", 0), milestone("M2", 1)],
): PlanInput => ({
  draftMilestones: Object.fromEntries(milestones.map((m) => [m.id, m])),
  draftTasks: Object.fromEntries(drafts.map((t) => [t.id, t])),
  milestones: {},
  tasks: {},
  ...extra,
});

const codes = (input: PlanInput) => validatePlan(input).map((p) => p.code);

describe("path overlap", () => {
  it.each([
    ["src/a.ts", "src/a.ts", true],
    ["src/a.ts", "src/b.ts", false],
    ["src/api/**", "src/api/orders.ts", true],
    ["src/api/**", "src/web/page.tsx", false],
    ["src/**", "src/api/**", true],
    ["src/**/*.css", "src/**/*.ts", false],
    ["**/*.test.ts", "src/api/**", true],
    ["src/api/*.ts", "src/api/v1/x.ts", false],
    // Case-insensitive file systems (Windows, macOS): the same file.
    ["src/App.tsx", "src/app.tsx", true],
    ["SRC/**", "src/api/x.ts", true],
  ])("%s ~ %s → %s", (a, b, expected) => {
    expect(patternsOverlap(a, b)).toBe(expected);
    expect(patternsOverlap(b, a)).toBe(expected);
  });
});

describe("plan validation", () => {
  it("accepts a clean plan", () => {
    expect(validatePlan(plan([draft("M1-T01"), draft("M1-T02", { needs: ["M1-T01"] })]))).toEqual(
      [],
    );
  });

  it("flags a draft task left in a milestone that has since completed", () => {
    const done: MilestoneRow = {
      id: "M1" as never,
      title: "Done",
      position: 0,
      acceptance: ["x"],
      status: "completed",
    };
    expect(validatePlan(plan([draft("M1-T05")], { milestones: { M1: done } }, []))).toEqual([
      {
        code: "completed-milestone",
        taskId: "M1-T05",
        message:
          "Task M1-T05 is in milestone M1, which is completed; remove it and create it in an open milestone",
      },
    ]);
  });

  it("refuses an L task without a reason, with the §2.4 sentence", () => {
    const problems = validatePlan(plan([draft("M1-T01", { size: "L" })]));
    expect(problems).toEqual([
      {
        code: "size-l",
        taskId: "M1-T01",
        message: "Task M1-T01 has size L; split it or add a reason",
      },
    ]);
    expect(
      codes(plan([draft("M1-T01", { size: "L", sizeReason: "One migration, cannot split" })])),
    ).toEqual([]);
  });

  it("finds a cycle once, with its path", () => {
    const problems = validatePlan(
      plan([
        draft("M1-T01", { needs: ["M1-T03"] }),
        draft("M1-T02", { needs: ["M1-T01"] }),
        draft("M1-T03", { needs: ["M1-T02"] }),
      ]),
    );
    const cycles = problems.filter((p) => p.code === "cycle");
    expect(cycles).toHaveLength(1);
    expect(cycles[0]?.message).toMatch(
      /needs creates a cycle \(M1-T0\d → M1-T0\d → M1-T0\d → M1-T0\d\); reorder/u,
    );
  });

  it("refuses unknown needs, needs on later milestones and tasks in unknown milestones", () => {
    expect(codes(plan([draft("M1-T01", { needs: ["M1-T09"] })]))).toContain("unknown-need");
    expect(codes(plan([draft("M1-T01", { needs: ["M2-T01"] }), draft("M2-T01")]))).toContain(
      "need-later-milestone",
    );
    expect(codes(plan([draft("M1-T01"), draft("M7-T01")]))).toContain("unknown-milestone");
  });

  it("refuses parallel tasks that change the same files, unless ordered or both mark them shared", () => {
    const overlapping = [
      draft("M1-T01", { files: ["src/api/**"] }),
      draft("M1-T02", { files: ["src/api/orders.ts"] }),
    ];
    expect(validatePlan(plan(overlapping))[0]?.message).toBe(
      "Tasks M1-T01 and M1-T02 can run at the same time but both change src/api/** / src/api/orders.ts; add a need between them, or list the path in both tasks' shared",
    );
    expect(
      codes(
        plan([
          draft("M1-T01", { files: ["src/api/**"] }),
          draft("M1-T02", { files: ["src/api/orders.ts"], needs: ["M1-T01"] }),
        ]),
      ),
    ).toEqual([]);
    const shared = [
      draft("M1-T01", { files: ["package.json"], shared: ["package.json"] }),
      draft("M1-T02", { files: ["package.json"], shared: ["package.json"] }),
    ];
    expect(codes(plan(shared))).toEqual([]);
  });

  it("refuses a draft that overlaps a running approved task, in the skill's words", () => {
    const input = plan(
      [draft("M2-T01", { files: ["src/api/**"] })],
      {
        tasks: { "M1-T05": approved("M1-T05", { files: ["src/api/auth.ts"] }) },
        milestones: {
          M1: {
            id: "M1",
            title: "M1",
            position: 0,
            acceptance: [],
            status: "open",
          } as unknown as MilestoneRow,
        },
      },
      [milestone("M2", 1)],
    );
    expect(validatePlan(input)[0]?.message).toBe(
      "Task M2-T01's files overlap with approved task M1-T05 (src/api/**); add a need on M1-T05 or move the shared part into its own task",
    );
    expect(
      codes({
        ...input,
        draftTasks: { "M2-T01": draft("M2-T01", { files: ["src/api/**"], needs: ["M1-T05"] }) },
      }),
    ).toEqual([]);
    // A finished task holds nothing.
    expect(
      codes({
        ...input,
        tasks: { "M1-T05": approved("M1-T05", { files: ["src/api/auth.ts"], status: "done" }) },
      }),
    ).toEqual([]);
  });

  it("never lets a shared pair hide another overlap, and compares files with shared paths too", () => {
    // Review of P2-04: package.json is shared by both, but src/orders.ts is not.
    const both = [
      draft("M1-T01", { files: ["package.json", "src/orders.ts"], shared: ["package.json"] }),
      draft("M1-T02", { files: ["package.json", "src/orders.ts"], shared: ["package.json"] }),
    ];
    expect(validatePlan(plan(both))[0]?.message).toMatch(/both change src\/orders\.ts;/u);
    // A writes package.json through shared; B lists it in files without sharing it: a conflict.
    const sharedVsFiles = [
      draft("M1-T01", { files: ["src/a/**"], shared: ["package.json"] }),
      draft("M1-T02", { files: ["package.json"] }),
    ];
    expect(codes(plan(sharedVsFiles))).toEqual(["overlap"]);
  });

  it("refuses a need on a cancelled task (it would never become done)", () => {
    const input = plan([draft("M1-T02", { needs: ["M1-T01"] })], {
      tasks: { "M1-T01": approved("M1-T01", { status: "cancelled" }) },
    });
    expect(validatePlan(input).map((p) => p.message)).toContain(
      "Task M1-T02 needs M1-T01, which was cancelled; drop the need",
    );
  });

  it("refuses a current milestone without tasks", () => {
    expect(validatePlan(plan([]))).toEqual([
      {
        code: "empty-milestone",
        milestoneId: "M1",
        message: "Milestone M1 has no tasks; add its tasks before proposing the team",
      },
    ]);
  });
});

const team = (over: Partial<ProposeTeamInput> = {}, input: Partial<TeamInput> = {}) =>
  validateTeam({
    proposal: {
      reason: "Cart, checkout and payments in two milestones.",
      agents: [
        {
          role: "frontend-dev",
          count: 1,
          cli: "claude",
          modelTier: "medium",
          why: "Cart and checkout pages",
        },
        {
          role: "backend-dev",
          count: 1,
          cli: "claude",
          modelTier: "medium",
          why: "Orders API and webhooks",
        },
        { role: "qa", count: 1, type: "gate", cli: "codex", why: "Tests on every PR" },
      ],
      parallelMax: 2,
      estimate: { milestones: 2, tokensByMilestone: ["low", "high"] },
      ...over,
    },
    catalog: ["lead", "pm", "frontend-dev", "backend-dev", "qa", "security-engineer", "reviewer"],
    planRoles: new Set(["frontend-dev", "backend-dev"]),
    milestones: new Set(["M1", "M2"]),
    machineMax: 6,
    lead: { cli: "codex" },
    ...input,
  });

describe("team validation", () => {
  it("accepts a sound team", () => {
    expect(team().problems).toEqual([]);
  });

  it("refuses a team that misses a role the plan needs, or proposes the lead", () => {
    const missing = team(
      {},
      { planRoles: new Set(["frontend-dev", "backend-dev", "security-engineer"]) },
    );
    expect(missing.problems.map((p) => p.message)).toEqual([
      "The plan has security-engineer tasks but the team has no security-engineer; add one or change those tasks",
    ]);
    const withLead = team(
      {
        agents: [{ role: "lead", count: 1, cli: "claude", why: "Plans the work" }],
        parallelMax: 1,
      },
      { planRoles: new Set() },
    );
    expect(withLead.problems.map((p) => p.code)).toContain("lead-proposed");
  });

  it("refuses more agents than the machine or the accounts allow (the lead counts too)", () => {
    const tooMany = team({}, { machineMax: 3 }).problems;
    expect(tooMany.map((p) => p.code)).toEqual(["too-many-agents"]);
    expect(tooMany[0]?.message).toBe(
      "The team has 4 agents (with the lead) but this machine allows 3; propose fewer agents",
    );
    // Two claude agents plus a claude lead: three for an account that allows two.
    expect(
      team({}, { accountMax: { claude: 2 }, lead: { cli: "claude" } }).problems.map((p) => p.code),
    ).toEqual(["too-many-for-account"]);
    expect(team({}, { accountMax: { claude: 2 } }).problems).toEqual([]);
    expect(team({}, { accountMax: { claude: 1 } }).problems.map((p) => p.code)).toEqual([
      "too-many-for-account",
    ]);
  });

  it("refuses parallelMax above the agents that take tasks, a bad joinAt and a malformed estimate", () => {
    expect(team({ parallelMax: 5 }).problems.map((p) => p.code)).toEqual(["parallel-too-high"]);
    // A QA agent with QA tasks in the plan takes tasks too.
    expect(
      team({ parallelMax: 3 }, { planRoles: new Set(["frontend-dev", "backend-dev", "qa"]) })
        .problems,
    ).toEqual([]);
    expect(
      team(
        { parallelMax: 3 },
        { planRoles: new Set(["frontend-dev", "backend-dev", "qa"]), machineMax: 2 },
      ).problems.map((p) => p.code),
    ).toContain("parallel-too-high");
    const gate = team({
      agents: [
        { role: "frontend-dev", count: 1, cli: "claude", why: "Cart and checkout pages" },
        { role: "backend-dev", count: 1, cli: "claude", why: "Orders API and webhooks" },
        {
          role: "security-engineer",
          count: 1,
          type: "gate",
          cli: "claude",
          joinAt: "M9",
          why: "Payments arrive later",
        },
      ],
      estimate: { milestones: 2, tokensByMilestone: ["low"] },
    });
    expect(gate.problems.map((p) => p.code)).toEqual([
      "unknown-join-milestone",
      "estimate-mismatch",
    ]);
  });

  it("flags roles outside the catalog as custom and adds budget notes, without blocking", () => {
    const custom = team(
      {
        agents: [
          { role: "frontend-dev", count: 1, cli: "claude", why: "Cart and checkout pages" },
          { role: "backend-dev", count: 1, cli: "claude", why: "Orders API and webhooks" },
          { role: "data-engineer", count: 1, cli: "claude", why: "Analytics pipeline for orders" },
        ],
      },
      { dailyBudgetUsd: 10 },
    );
    expect(custom.problems).toEqual([]);
    expect(custom.customRoles).toEqual(["data-engineer"]);
    expect(custom.notes.join("\n")).toMatch(/Daily budget: \$10/u);
    expect(custom.notes.join("\n")).toMatch(/data-engineer is not in the role catalog/u);
  });
});

describe("progress (§1.9)", () => {
  it("is merged size over total size, ignoring cancelled tasks", () => {
    const tasks = [
      approved("M1-T01", { size: "S", status: "done" }),
      approved("M1-T02", { size: "M", status: "in_progress" }),
      approved("M1-T03", { size: "L", status: "cancelled" }),
    ];
    expect(taskProgress(tasks)).toBeCloseTo(1 / 3);
    expect(taskProgress([])).toBe(0);
  });

  it("is passing acceptance over total, within 0 and 1", () => {
    expect(featureProgress(3, 4)).toBe(0.75);
    expect(featureProgress(5, 4)).toBe(1);
    expect(featureProgress(1, 0)).toBe(0);
  });
});
