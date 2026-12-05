import { afterEach, describe, expect, it } from "vitest";
import type { RegisterProjectResult, StackDomainDecision } from "@kdsah-hq/shared";
import type { DetectedStack } from "@kdsah-hq/core";
import { createHarness } from "../testing/harness.js";
import { createStackService } from "./stack.js";

/** The stack service's rules (ADR 0065), with a fake detector. */

let h = createHarness();
afterEach(async () => {
  await h.cleanup();
  h = createHarness();
});

const stackOf = (id: string, domains: string[]): DetectedStack => ({
  id,
  label: id,
  versions: {},
  domains,
  env: [],
  skills: [],
  notes: [],
});

const start = async () => {
  const daemon = await h.daemon(h.home());
  const repo = await h.repo("shop");
  const reg = await h.api(daemon, "/api/projects", { body: { path: repo } });
  const id = ((await reg.json()) as RegisterProjectResult).project.id;
  let stacks: DetectedStack[] = [];
  let own = new Set<string>();
  const service = createStackService({
    registry: daemon.registry,
    skills: { stacksOf: () => ({ stacks, warnings: [] }) },
    projectEntries: () => own,
  });
  const detect = (next: DetectedStack[], project: string[] = []) => {
    stacks = next;
    own = new Set(project);
  };
  const decide = (decisions: StackDomainDecision[]) => {
    daemon.registry
      .runtime(id)
      .store.append({ type: "stack.domains.decided", decisions }, { actor: "user" });
  };
  return { id, service, detect, decide };
};

describe("stack service", () => {
  it("a dependency removed takes its domains out; detected again, they come back as decided", async () => {
    const { id, service, detect, decide } = await start();
    detect([stackOf("nextjs", ["nextjs.org"])]);
    decide([{ domain: "nextjs.org", stackId: "nextjs", decision: "allow" }]);
    expect(service.allowed(id)).toEqual(["nextjs.org"]);
    detect([]);
    expect(service.allowed(id)).toEqual([]);
    detect([stackOf("nextjs", ["nextjs.org"])]);
    expect(service.allowed(id)).toEqual(["nextjs.org"]);
  });

  it("a domain detected later stays pending", async () => {
    const { id, service, detect, decide } = await start();
    detect([stackOf("nextjs", ["nextjs.org"])]);
    decide([{ domain: "nextjs.org", stackId: "nextjs", decision: "allow" }]);
    detect([stackOf("nextjs", ["nextjs.org"]), stackOf("stripe", ["api.stripe.com"])]);
    expect(service.allowed(id)).toEqual(["nextjs.org"]);
    expect(service.view(id).domains).toContainEqual({
      domain: "api.stripe.com",
      stackId: "stripe",
      status: "pending",
    });
  });

  it("a decision made for another stack counts as none: a project entry naming the domain asks again", async () => {
    const { id, service, detect, decide } = await start();
    detect([stackOf("nextjs", ["nextjs.org"])]);
    decide([{ domain: "nextjs.org", stackId: "nextjs", decision: "allow" }]);
    detect([stackOf("mine", ["nextjs.org"])], ["mine"]);
    expect(service.allowed(id)).toEqual([]);
    const v = service.view(id);
    expect(v.stacks[0]).toMatchObject({ source: "project", file: ".kdsah-hq/registry/mine.yaml" });
    expect(v.domains[0]?.status).toBe("pending");
    expect(
      service.check(id, [{ domain: "nextjs.org", stackId: "mine", decision: "allow" }]).widens,
    ).toBe(true);
  });

  it("allowing again after a deny widens; allowing what is allowed does not", async () => {
    const { id, service, detect, decide } = await start();
    detect([stackOf("nextjs", ["nextjs.org"])]);
    const allow: StackDomainDecision[] = [
      { domain: "nextjs.org", stackId: "nextjs", decision: "allow" },
    ];
    decide([{ domain: "nextjs.org", stackId: "nextjs", decision: "deny" }]);
    expect(service.check(id, allow).widens).toBe(true);
    decide(allow);
    expect(service.check(id, allow).widens).toBe(false);
  });

  it("the binding does not depend on the order of the decisions", async () => {
    const { id, service } = await start();
    const a: StackDomainDecision = { domain: "a.example.com", stackId: "x", decision: "allow" };
    const b: StackDomainDecision = { domain: "b.example.com", stackId: "x", decision: "deny" };
    expect(service.binding(id, [a, b])).toEqual(service.binding(id, [b, a]));
    expect(service.binding(id, [a])).not.toEqual(service.binding(id, [a, b]));
  });
});
