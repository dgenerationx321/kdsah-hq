import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { HqError } from "../errors.js";
import { parseDaemonJson } from "./daemon-json.js";
import { NotificationSettingsSchema } from "./settings-json.js";
import { parseNetworkYaml } from "./network-yaml.js";
import { parsePrices } from "./prices.js";
import { migrateProjectJson, parseProjectJson } from "./project-json.js";
import { parseRoleFile } from "./role.js";
import { parseSkillsLock, SkillFrontmatterSchema } from "./skills.js";
import { parseStackEntry } from "./stack-registry.js";
import { parseTeamYaml } from "./team-yaml.js";

const fixture = (name: string): string =>
  readFileSync(resolve(import.meta.dirname, "../../test-fixtures", name), "utf8");

const expectHqError = (fn: () => unknown, code: string, pattern?: RegExp): void => {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(HqError);
    expect((error as HqError).code).toBe(code);
    if (pattern) expect((error as HqError).message).toMatch(pattern);
    return;
  }
  throw new Error("expected an HqError");
};

describe("project.json", () => {
  it("parses the §2.6 example", () => {
    const config = parseProjectJson(fixture("project.json"));
    expect(config.id).toBe("shopkart-7f3a2c");
    expect(config.limits.maxGateRounds).toBe(3);
  });

  it("fills defaults for checks, mode and limits", () => {
    const config = migrateProjectJson({
      version: 1,
      id: "demo-abc123",
      name: "Demo",
      provider: { kind: "gitlab", repo: "group/sub/demo", baseUrl: "https://git.example.com" },
      defaultBranch: "main",
    });
    expect(config.mode).toBe("copilot");
    expect(config.checks).toEqual({});
    expect(config.limits).toEqual({ maxParallel: 3, maxGateRounds: 3, allowedOnDemandRoles: [] });
  });

  it("refuses a newer version with an update hint", () => {
    expectHqError(
      () => migrateProjectJson({ version: 2 }),
      "CONFIG_VERSION_UNSUPPORTED",
      /version 2.*up to version 1/,
    );
  });

  it("reports broken JSON as CONFIG_INVALID", () => {
    expectHqError(() => parseProjectJson("{ nope"), "CONFIG_INVALID", /not valid JSON/);
  });

  it("explains a bad provider repo", () => {
    expectHqError(
      () =>
        migrateProjectJson({
          ...JSON.parse(fixture("project.json")),
          provider: { kind: "github", repo: "shopkart" },
        }),
      "CONFIG_INVALID",
      /provider\.repo must look like owner\/repo/,
    );
  });
});

describe("network.yaml", () => {
  it("parses the §1.7 example and reads a missing version as 1", () => {
    const config = parseNetworkYaml(fixture("network.yaml"));
    expect(config.version).toBe(1);
    expect(config.roles["security-engineer"]).toEqual(["osv.dev", "nvd.nist.gov"]);
  });

  it.each(["https://osv.dev", "osv.dev/path", "osv.dev:443", "OSV.DEV"])(
    "rejects domain %s",
    (domain) => {
      expectHqError(() => parseNetworkYaml(`project: ["${domain}"]`), "CONFIG_INVALID");
    },
  );

  it("reports a YAML syntax error with its line", () => {
    expectHqError(
      () => parseNetworkYaml("preset: balanced\nproject: [a.com\n"),
      "CONFIG_INVALID",
      /not valid YAML at line \d+/,
    );
  });
});

describe("role file", () => {
  it("parses the §1.10 example", () => {
    const role = parseRoleFile(fixture("security-engineer.role.yaml"), "security-engineer.yaml");
    expect(role.gate).toEqual({ can_block: true, block_on: ["critical", "high"] });
    expect(role.watchdog.idle_minutes).toBe(20);
  });

  it("rejects a skill not pinned to a commit", () => {
    const text = fixture("security-engineer.role.yaml").replace(
      "0123456789abcdef0123456789abcdef01234567",
      "main",
    );
    expectHqError(
      () => parseRoleFile(text, "role.yaml"),
      "CONFIG_INVALID",
      /ref must be a 40-character/,
    );
  });
});

describe("team.yaml", () => {
  it("parses an approved team", () => {
    const team = parseTeamYaml(
      "version: 1\nagents:\n  - { id: meera, name: Meera, role: frontend-dev, cli: claude-code, account: Personal Claude }\n",
    );
    expect(team.agents[0]?.id).toBe("meera");
  });

  it("rejects an unknown field such as a secret", () => {
    expectHqError(
      () =>
        parseTeamYaml(
          "version: 1\nagents:\n  - { id: meera, name: Meera, role: qa, cli: codex, apiKey: x }\n",
        ),
      "CONFIG_INVALID",
      /unknown field apiKey/,
    );
  });
});

describe("daemon.json", () => {
  it("parses a valid file and rejects a short token", () => {
    const valid = {
      version: 1,
      pid: 4242,
      port: 7420,
      startedAt: "2026-11-30T12:00:00.000Z",
      cliVersion: "0.0.0",
      localToken: "x".repeat(43),
    };
    expect(parseDaemonJson(JSON.stringify(valid)).port).toBe(7420);
    expectHqError(
      () => parseDaemonJson(JSON.stringify({ ...valid, localToken: "short" })),
      "CONFIG_INVALID",
    );
  });
});

describe("skills (§1.10.1, ADR 0025)", () => {
  it("checks a skill's frontmatter and the lock file's pins", () => {
    expect(
      SkillFrontmatterSchema.safeParse({
        name: "lead-planning",
        description: "Use when turning a spec into milestones and tasks.",
      }).success,
    ).toBe(true);
    expect(
      SkillFrontmatterSchema.safeParse({ name: "Lead Planning", description: "x".repeat(30) })
        .success,
    ).toBe(false);
    const lock = {
      version: 1,
      skills: [
        {
          source: "vercel/skills",
          skill: "next",
          ref: "a".repeat(40),
          hash: "b".repeat(64),
          trust: "official",
        },
      ],
    };
    expect(parseSkillsLock(JSON.stringify(lock)).skills[0]?.scripts).toEqual([]);
    expectHqError(
      () =>
        parseSkillsLock(JSON.stringify({ ...lock, skills: [{ ...lock.skills[0], ref: "main" }] })),
      "CONFIG_INVALID",
    );
  });
});

describe("stack registry entry (§1.10)", () => {
  it("parses an entry with detection, domains and env names", () => {
    const entry = parseStackEntry(
      "version: 1\nid: nextjs\nlabel: Next.js\ndetect:\n  packages: [next]\ndomains: [nextjs.org, vercel.com]\nenv: [NEXT_PUBLIC_API_URL]\n",
      "registry/nextjs.yaml",
    );
    expect(entry).toMatchObject({
      id: "nextjs",
      domains: ["nextjs.org", "vercel.com"],
      skills: [],
      notes: [],
    });
    expectHqError(
      () => parseStackEntry("version: 1\nid: Next\nlabel: x\ndetect: {}\n", "r.yaml"),
      "CONFIG_INVALID",
    );
  });
});

describe("prices.json (§1.14)", () => {
  it("holds per-model rates per million tokens and refuses negative ones", () => {
    const prices = {
      version: 1,
      updatedAt: "2026-12-03",
      currency: "USD",
      models: { "claude-sonnet-5-5": { input: 3, output: 15, cacheRead: 0.3 } },
    };
    expect(parsePrices(JSON.stringify(prices)).models["claude-sonnet-5-5"]?.output).toBe(15);
    expectHqError(
      () => parsePrices(JSON.stringify({ ...prices, models: { x: { input: -1, output: 1 } } })),
      "CONFIG_INVALID",
    );
  });
});

describe("notification choices (ADR 0086)", () => {
  const old = {
    needsYou: true,
    milestoneDone: false,
    gateFailed: true,
    budget: true,
    rateLimit: true,
    watchdog: true,
  };
  it("a file saved before Autopilot merge existed gets its notice on", () => {
    expect(NotificationSettingsSchema.parse({ events: old }).events).toEqual({
      ...old,
      autoMerged: true,
    });
  });
  it("still refuses a choice it does not know", () => {
    expect(
      NotificationSettingsSchema.safeParse({ events: { ...old, autoMerged: false, other: true } })
        .success,
    ).toBe(false);
  });
});
