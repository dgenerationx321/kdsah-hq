import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Starts one real daemon (in-memory secrets, a temporary home) serving `packages/ui/dist`, and hands
 * its address to the tests as `HQ_E2E_URL`. Returns the teardown. Needs `pnpm build` first.
 */
export default async function globalSetup(): Promise<() => Promise<void>> {
  const uiDist = fileURLToPath(new URL("../../packages/ui/dist", import.meta.url));
  const daemonDist = fileURLToPath(new URL("../../packages/daemon/dist", import.meta.url));
  if (!existsSync(join(uiDist, "index.html")) || !existsSync(daemonDist)) {
    throw new Error("The e2e tests run against the built daemon and UI: run pnpm build first.");
  }
  // Loaded after the check: without a build this import would fail with a bare module error.
  const { addPasskey, createHarness, startFakeBotApi } = await import("@kdsah-hq/daemon/testing");
  const h = createHarness();
  try {
    const home = h.home();
    // Telegram talks to a fake Bot API only (P3-12); the tests drive it over its test routes.
    const bot = await startFakeBotApi();
    h.defer(() => bot.close());
    process.env.HQ_E2E_TELEGRAM = bot.url;
    process.env.HQ_E2E_TELEGRAM_TOKEN = bot.token;
    // The agent limit is pinned: by default it comes from the runner's size (1 on a 3-core macOS
    // runner), which would make a team approval depend on the machine the tests run on.
    const daemon = await h.daemon(home, {
      uiDist,
      machineMax: 8,
      telegram: { baseUrl: bot.url, pollSeconds: 1 },
    });
    process.env.HQ_E2E_URL = `http://localhost:${String(daemon.port)}`;
    process.env.HQ_E2E_TOKEN = daemon.browserToken;
    // The user's passkey (ADR 0011), registered before any agent exists. Its key goes to the tests,
    // which hand it to Chrome's virtual authenticator, so every approval runs the real ceremony.
    const passkey = await addPasskey(h, daemon);
    // This machine counts as set up, so the Lobby opens as itself (the wizard has its own e2e daemon).
    await h.api(daemon, "/api/setup/finish", { body: {} });
    process.env.HQ_E2E_PASSKEY = JSON.stringify(passkey.exportForBrowser());
    // One registered project, so the data layer has something to load and follow.
    const registered = await h.api(daemon, "/api/projects", {
      body: { path: await h.repo("e2e-shop") },
    });
    const { project } = (await registered.json()) as { project: { id: string } };
    process.env.HQ_E2E_PROJECT = project.id;
    // A second project in the middle of its work, for the Lobby, HUD and Home (and their screenshots).
    const demo = await h.api(daemon, "/api/projects", {
      body: { path: await h.repo("e2e-studio") },
    });
    const { project: studio } = (await demo.json()) as { project: { id: string } };
    const { DEMO_EVENTS } = await import("./seed.js");
    daemon.registry.runtime(studio.id).store.appendMany(DEMO_EVENTS, { actor: "hq" });
    process.env.HQ_E2E_DEMO = studio.id;
    // A third with an Inbox item of every kind (P3-05 part B); its spec and review live in HQ's home.
    const inbox = await h.api(daemon, "/api/projects", {
      body: { path: await h.repo("e2e-inbox") },
    });
    const { project: inboxProject } = (await inbox.json()) as { project: { id: string } };
    const { INBOX_EVENTS, INBOX_FILES } = await import("./inbox-seed.js");
    for (const [path, text] of Object.entries(INBOX_FILES)) {
      const file = join(home.projectDir(inboxProject.id), path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
    }
    daemon.registry.runtime(inboxProject.id).store.appendMany(INBOX_EVENTS, { actor: "hq" });
    process.env.HQ_E2E_INBOX = inboxProject.id;
    // A project with no input yet, for the PRD upload (so no other test depends on what it sends).
    const docs = await h.api(daemon, "/api/projects", { body: { path: await h.repo("e2e-docs") } });
    process.env.HQ_E2E_DOCS = ((await docs.json()) as { project: { id: string } }).project.id;
    // And one whose spec was approved with answers (P3-06).
    const specRes = await h.api(daemon, "/api/projects", {
      body: { path: await h.repo("e2e-blog") },
    });
    const { project: blog } = (await specRes.json()) as { project: { id: string } };
    const { SPEC_EVENTS, SPEC_FILES } = await import("./spec-seed.js");
    for (const [path, text] of Object.entries(SPEC_FILES)) {
      const file = join(home.projectDir(blog.id), path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
    }
    daemon.registry.runtime(blog.id).store.appendMany(SPEC_EVENTS, { actor: "hq" });
    process.env.HQ_E2E_BLOG = blog.id;
    // A long log for the Timeline (§1.16: 10,000 events scroll smoothly).
    const logRes = await h.api(daemon, "/api/projects", {
      body: { path: await h.repo("e2e-log") },
    });
    const { project: logProject } = (await logRes.json()) as { project: { id: string } };
    const { longLog } = await import("./log-seed.js");
    daemon.registry.runtime(logProject.id).store.appendMany(longLog(10_000), { actor: "hq" });
    process.env.HQ_E2E_LOG = logProject.id;
    // One for Settings (P3-09 part B), whose project.json (in the working tree, which HQ reads) changed after HQ seeded from it.
    const settingsRepo = await h.repo("e2e-config");
    const settingsRes = await h.api(daemon, "/api/projects", { body: { path: settingsRepo } });
    process.env.HQ_E2E_SETTINGS = (
      (await settingsRes.json()) as { project: { id: string } }
    ).project.id;
    const { NETWORK_EVENTS } = await import("./network-seed.js");
    daemon.registry
      .runtime(process.env.HQ_E2E_SETTINGS)
      .store.appendMany(NETWORK_EVENTS, { actor: "hq" });
    const projectJson = join(settingsRepo, ".kdsah-hq", "project.json");
    const committed = JSON.parse(readFileSync(projectJson, "utf8")) as {
      limits?: Record<string, unknown>;
    };
    committed.limits = { ...committed.limits, maxParallel: 2 };
    writeFileSync(
      projectJson,
      `${JSON.stringify(committed, null, 2)}
`,
    );
  } catch (error) {
    await h.cleanup();
    throw error;
  }
  return () => h.cleanup();
}
