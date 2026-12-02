import { describe, expect, it } from "vitest";
import type { ProjectSummary } from "@kdsah-hq/shared";
import { parseCli, UsageError } from "./args.js";
import { formatProjects, resolveProject } from "./commands/projects.js";

describe("parseCli", () => {
  it("reads passkeys add and reset (ADR 0011, P1-18) and refuses other passkeys commands", () => {
    expect(parseCli(["passkeys", "reset"])).toEqual({ command: "passkeys-reset" });
    expect(parseCli(["passkeys", "add"])).toEqual({ command: "passkeys-add" });
    expect(() => parseCli(["passkeys"])).toThrow(/passkeys add/);
    expect(() => parseCli(["passkeys", "remove"])).toThrow(/passkeys reset/);
  });

  it.each([
    [[], { command: "open" }],
    [["--port", "8420"], { command: "open", port: "8420" }],
    [["--existing"], { command: "open", onRemoteExists: "open-existing" }],
    [["--new"], { command: "open", onRemoteExists: "create-new" }],
    [["list"], { command: "list" }],
    [["pause", "shopkart"], { command: "pause", project: "shopkart" }],
    [["resume", "shopkart-7f3a2c"], { command: "resume", project: "shopkart-7f3a2c" }],
    [["stop"], { command: "stop" }],
    [["emergency-stop"], { command: "emergency-stop" }],
    [["emergency-stop", "shopkart"], { command: "emergency-stop", project: "shopkart" }],
    [["doctor"], { command: "doctor" }],
    [["--help"], { command: "help" }],
    [["-v"], { command: "version" }],
  ])("parses %j", (argv, expected) => {
    expect(parseCli(argv)).toEqual(expected);
  });

  it.each([
    [["frobnicate"], /Unknown command/],
    [["pause"], /needs a project/],
    [["list", "extra"], /Too many/],
    [["pause", "a", "b"], /Too many/],
    [["emergency-stop", "a", "b"], /Too many/],
    [["--existing", "--new"], /either --existing or --new/],
    [["--bogus"], /Unknown option/],
  ])("rejects %j as a usage error", (argv, message) => {
    expect(() => parseCli(argv)).toThrow(UsageError);
    expect(() => parseCli(argv)).toThrow(message);
  });
});

const project = (id: string, name: string): ProjectSummary => ({
  id,
  name,
  repoRoot: `/work/${name}`,
  status: "active",
  priority: 0,
  createdAt: "2026-12-01T00:00:00.000Z",
});

describe("project lookup and listing", () => {
  const projects = [
    project("shop-aaaaaa", "Shop"),
    project("blog-bbbbbb", "blog"),
    project("shop-cccccc", "shop2"),
  ];

  it("finds by id, or by a unique name ignoring case", () => {
    expect(resolveProject(projects, "blog-bbbbbb").name).toBe("blog");
    expect(resolveProject(projects, "BLOG").id).toBe("blog-bbbbbb");
  });

  it("says what is wrong when nothing or several match", () => {
    expect(() => resolveProject(projects, "nope")).toThrow(/No project with id or name nope/);
    expect(() => resolveProject([...projects, project("shop-dddddd", "shop")], "shop")).toThrow(
      /More than one project/,
    );
  });

  it("prints aligned columns, or a hint when there are no projects", () => {
    const text = formatProjects(projects.slice(0, 2));
    const [first, second] = text.split("\n");
    expect(first?.indexOf("active")).toBe(second?.indexOf("active"));
    expect(formatProjects([])).toMatch(/inside a git repository/);
  });
});
