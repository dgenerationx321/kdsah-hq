import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { hiringStep, leadPrompt } from "../agents/hiring.js";
import { deliverInput, extractPdfText, WORKSPACE_INPUT } from "../projects/input.js";
import { createAgentWorld, resultJson, resultText } from "../testing/agent-world.js";
import { createHarness } from "../testing/harness.js";

/** P2-06: input → spec → approval 1 (§1.9; ADR 0038, ADR 0039). */

let h = createHarness();
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
});

/** A one-page PDF with a text layer (built by hand: header, catalog, page, font, content, xref). */
const tinyPdf = (text: string): string => {
  const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${String(stream.length)} >>\nstream\n${stream}\nendstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(pdf.length);
    pdf += `${String(i + 1)} 0 obj\n${body}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${String(objects.length + 1)}\n0000000000 65535 f \n`;
  for (const o of offsets) pdf += `${String(o).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${String(objects.length + 1)} /Root 1 0 R >>\nstartxref\n${String(xref)}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1").toString("base64");
};

const SPEC = {
  markdown: `# Spec — ShopKart\n\nInput: task list for an existing project — 01-tasks.md\n\n## Work brief\n\n- L1 …\n- L2 …\n`,
  questions: [
    { id: "Q1", question: "Which payment provider?", suggestedDefault: "Stripe test mode" },
    { id: "Q2", question: "Keep the old cart page?", suggestedDefault: "Yes, behind a flag" },
  ],
};

const MILESTONE = {
  milestoneId: "M2",
  title: "Cart fixes",
  goal: "The cart works the way the task list asks",
  acceptance: ["Every listed cart item is done"],
};

const specWorld = async () => {
  const w = await createAgentWorld(h, { machineMax: 8 });
  const call = async (token: string, name: string, args: Record<string, unknown> = {}) =>
    (await w.mcp(token)).callTool({ name, arguments: args });
  const upload = (documents: unknown[]) =>
    h.api(w.daemon, `/api/projects/${w.project.id}/prd`, { body: { documents } });
  const specItem = () =>
    Object.values(w.runtime.engine.state("actions")).find(
      (a) => a.kind === "spec" && a.status === "open",
    );
  const leadInbox = () =>
    Object.values(w.runtime.engine.state("messages")).filter((m) => m.toId === "lead");
  return { ...w, call, upload, specItem, leadInbox, lead: w.tokens.lead };
};

describe("input and spec (ADR 0039)", () => {
  it("extracts the text of a PDF", async () => {
    const text = await extractPdfText(
      new Uint8Array(Buffer.from(tinyPdf("Ten tasks to do"), "base64")),
    );
    expect(text).toContain("Ten tasks to do");
  });

  it("stores the documents in HQ's home and records prd.ingested; refuses a non-PDF as PDF", async () => {
    const w = await specWorld();
    const res = await w.upload([
      { name: "Tasks.md", kind: "markdown", content: "1. Fix the cart total\n2. Add coupons" },
      { name: "Design notes", kind: "paste", content: "Keep the API stable." },
      { name: "Old PRD.pdf", kind: "pdf", content: tinyPdf("Original PRD text") },
    ]);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ingested: ["input/01-tasks.md", "input/02-design-notes.md", "input/03-old-prd.md"],
    });
    const dir = join(w.home.projectDir(w.project.id), "input");
    expect(readFileSync(join(dir, "01-tasks.md"), "utf8")).toBe(
      "1. Fix the cart total\n2. Add coupons\n",
    );
    expect(readFileSync(join(dir, "03-old-prd.md"), "utf8")).toContain("Original PRD text");
    expect(existsSync(join(dir, "03-old-prd.pdf"))).toBe(true);
    expect(w.runtime.engine.state("spec").current?.inputs.map((i) => i.source)).toEqual([
      "markdown",
      "paste",
      "pdf",
    ]);
    const bad = await w.upload([
      { name: "x.pdf", kind: "pdf", content: Buffer.from("hello").toString("base64") },
    ]);
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { message: string }).message).toMatch(
      /x\.pdf is not a PDF file/u,
    );
  });

  it("hires a lead once there is input, when the project has none", async () => {
    const w = await specWorld();
    writeFileSync(
      join(w.home.root, "settings.json"),
      JSON.stringify({ version: 1, sandboxMode: "lite" }),
    );
    w.runtime.store.append(
      { type: "agent.state", agentId: "leela" as never, status: "stopped" },
      { actor: "hq" },
    );
    expect(hiringStep(w.runtime, w.home, []).hires).toEqual([]);
    await w.upload([{ name: "Tasks.md", kind: "markdown", content: "1. Fix the cart total" }]);
    const step = hiringStep(w.runtime, w.home, []);
    expect(step.hires.map((x) => [x.role, x.cli])).toEqual([["lead", "claude-code"]]);
  });

  it("tells a (re)started lead what fits the spec's state", () => {
    expect(leadPrompt("none", true)).toMatch(/write the spec/u);
    expect(leadPrompt("sent_back", true)).toMatch(/write the spec/u);
    expect(leadPrompt("waiting", true)).toMatch(/waiting for the user's approval/u);
    expect(leadPrompt("approved", true)).toMatch(/carry on leading/u);
    expect(leadPrompt("none", false)).toMatch(/carry on leading/u);
  });

  it("refreshes a running lead's copy at once when new input arrives", async () => {
    const w = await specWorld();
    const workspace = w.workspaceOf("leela");
    mkdirSync(workspace, { recursive: true });
    await w.upload([{ name: "Tasks.md", kind: "markdown", content: "1. Fix the cart total" }]);
    await w.upload([{ name: "More.md", kind: "markdown", content: "2. Add coupons" }]);
    expect(readFileSync(join(workspace, WORKSPACE_INPUT, "02-more.md"), "utf8")).toContain(
      "coupons",
    );
    expect(w.leadInbox().map((m) => m.body)).toContainEqual(
      expect.stringContaining("now in .hq-input/: 02-more.md"),
    );
  });

  it("refuses an upload while the spec waits, and after it is approved", async () => {
    const w = await specWorld();
    await w.upload([{ name: "PRD", kind: "paste", content: "A small shop." }]);
    await w.call(w.lead, "submit_spec", SPEC);
    const waiting = await w.upload([{ name: "More", kind: "paste", content: "More." }]);
    expect(waiting.status).toBe(409);
    expect(((await waiting.json()) as { message: string }).message).toMatch(
      /waiting for your decision/u,
    );
    await w.resolve(w.specItem()?.id ?? "", { decision: "approve" });
    expect((await w.upload([{ name: "Late", kind: "paste", content: "Late." }])).status).toBe(409);
  });

  it("keeps a long spec item within its limit and every long answer in full", async () => {
    const w = await specWorld();
    const workspace = w.workspaceOf("leela");
    mkdirSync(workspace, { recursive: true });
    await w.upload([{ name: "PRD", kind: "paste", content: "A small shop." }]);
    const questions = Array.from({ length: 30 }, (_, i) => ({
      id: `Q${String(i + 1)}`,
      question: `${"Q".repeat(990)} ${String(i)}`,
      suggestedDefault: "D".repeat(1000),
    }));
    expect(
      resultJson<{ version: number }>(
        await w.call(w.lead, "submit_spec", { markdown: "S".repeat(150_000), questions }),
      ).version,
    ).toBe(1);
    const item = w.specItem();
    expect((item?.body ?? "").length).toBeLessThanOrEqual(10_000);
    const answers = Object.fromEntries(
      Array.from({ length: 5 }, (_, i) => [`Q${String(i + 1)}`, `${String(i)}${"a".repeat(1500)}`]),
    );
    expect(
      (await w.resolve(item?.id ?? "", { decision: "approve", payload: { answers } })).status,
    ).toBe(200);
    const file = readFileSync(join(workspace, WORKSPACE_INPUT, "answers-1.md"), "utf8");
    expect(file).toContain(`4${"a".repeat(1500)}`);
    expect(file).toContain("No answer: your suggested default applies");
    expect(w.leadInbox().map((m) => m.body)).toContainEqual(
      expect.stringContaining("Every answer in full is in .hq-input/answers-1.md"),
    );
  });

  it("refuses to plan before approval 1; the spec item; answers go to the lead; then planning", async () => {
    const w = await specWorld();
    // Without input there is nothing to spec.
    expect(resultText(await w.call(w.lead, "submit_spec", SPEC))).toMatch(
      /has not given this project an input yet/u,
    );
    await w.upload([{ name: "Tasks.md", kind: "markdown", content: "1. Fix the cart total" }]);
    expect(resultText(await w.call(w.lead, "create_milestone", MILESTONE))).toMatch(
      /The spec is not approved yet, so the plan cannot start/u,
    );
    expect(resultJson<{ version: number }>(await w.call(w.lead, "submit_spec", SPEC)).version).toBe(
      1,
    );
    expect(resultText(await w.call(w.lead, "submit_spec", SPEC))).toMatch(/already waiting/u);
    const item = w.specItem();
    expect(item?.title).toBe("Approve the spec");
    expect(item?.body).toContain("- Q1: Which payment provider? (suggested: Stripe test mode)");

    const read = (await (await h.api(w.daemon, `/api/projects/${w.project.id}/spec`)).json()) as {
      status: string;
      markdown: string;
    };
    expect(read).toMatchObject({ status: "waiting" });
    expect(read.markdown).toContain("## Work brief");

    // An answer to a question the spec does not ask is refused before the passkey is used.
    const wrong = await w.resolve(item?.id ?? "", {
      decision: "approve",
      payload: { answers: { Q9: "?" } },
    });
    expect(wrong.status).toBe(400);
    const res = await w.resolve(item?.id ?? "", {
      decision: "approve",
      payload: { answers: { Q1: "Razorpay test mode" } },
    });
    expect(res.status).toBe(200);
    expect(w.runtime.engine.state("spec").current?.status).toBe("approved");
    const told = w
      .leadInbox()
      .map((m) => m.body)
      .join("\n");
    expect(told).toContain("Q1: Razorpay test mode");
    expect(told).toContain("Q2: default (Yes, behind a flag)");
    // The PRD screen reads the answers file with the approved spec (ADR 0052); none before approval.
    expect(read).not.toHaveProperty("answers");
    const approved = (await (
      await h.api(w.daemon, `/api/projects/${w.project.id}/spec`)
    ).json()) as { status: string; answers?: string };
    expect(approved.status).toBe("approved");
    expect(approved.answers).toContain("Razorpay test mode");
    expect(approved.answers).toContain("No answer: your suggested default applies");
    expect(
      resultJson<{ recorded: string }>(await w.call(w.lead, "create_milestone", MILESTONE))
        .recorded,
    ).toBe("drafted");
  });

  it("sends the spec back with a comment; the lead sends version 2", async () => {
    const w = await specWorld();
    await w.upload([{ name: "PRD", kind: "paste", content: "A small shop." }]);
    await w.call(w.lead, "submit_spec", SPEC);
    const back = await w.resolve(w.specItem()?.id ?? "", {
      decision: "deny",
      payload: { comment: "Split L1 into two" },
    });
    expect(back.status).toBe(200);
    expect(w.leadInbox().map((m) => m.body)).toContainEqual(
      expect.stringContaining("The user sent the spec back: Split L1 into two"),
    );
    expect(resultJson<{ version: number }>(await w.call(w.lead, "submit_spec", SPEC)).version).toBe(
      2,
    );
    expect(w.specItem()?.title).toBe("Approve the spec (version 2)");
  });

  it("only the lead submits a spec", async () => {
    const w = await specWorld();
    expect(resultText(await w.call(w.tokens.meera, "submit_spec", SPEC))).toMatch(
      /Your role \(frontend-dev\) may not call submit_spec/u,
    );
  });

  it("copies the input into a workspace's .hq-input/ folder", async () => {
    const w = await specWorld();
    await w.upload([{ name: "Tasks.md", kind: "markdown", content: "1. Fix the cart total" }]);
    const workspace = w.workspaceOf("leela");
    mkdirSync(workspace, { recursive: true });
    expect(deliverInput(w.home, w.project.id, workspace)).toBe(`${WORKSPACE_INPUT}/`);
    expect(readFileSync(join(workspace, WORKSPACE_INPUT, "01-tasks.md"), "utf8")).toContain(
      "Fix the cart total",
    );
  });
});
