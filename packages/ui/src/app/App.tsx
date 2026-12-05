import { lazy, Suspense, useEffect, type ReactNode } from "react";
import { ChunkBoundary } from "../components/ChunkBoundary.js";
import { useHqState } from "../data/react.js";
import { ChunkFailed } from "../shell/ChunkFailed.js";
import { Lobby } from "../screens/Lobby.js";
import { NotFound } from "../screens/NotFound.js";
import { CommandPalette } from "../shell/CommandPalette.js";
import { EmergencyDialog } from "../shell/EmergencyDialog.js";
import { ProjectShell } from "../shell/ProjectShell.js";
import { HotkeyLayer } from "./HotkeyLayer.js";
import { useT } from "./prefs.js";
import { PrefsBar } from "./PrefsBar.js";
import { closeAgent, openEmergency, openPalette } from "./controls.js";
import { usePathname, useRoute } from "./router.js";

/** The passkeys screen (its own chunk, like the screens past Home). */
const Passkeys = lazy(() =>
  import("../screens/Passkeys.js").then((module) => ({ default: module.Passkeys })),
);

/** The setup wizard (its own chunk: most visits never open it). */
const Setup = lazy(() =>
  import("../screens/Setup.js").then((module) => ({ default: module.Setup })),
);

/** The component gallery (a separate chunk: it never weighs on the first load). */
const Gallery = lazy(() =>
  import("../gallery/Gallery.js").then((module) => ({ default: module.Gallery })),
);

/** Until the token and the project list are ready: opening, or how to get access. */
const AuthGate = ({ children }: { children: ReactNode }) => {
  const t = useT();
  const auth = useHqState((s) => s.auth);
  if (auth === "ready") return <>{children}</>;
  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col justify-center gap-8 px-4 py-12">
      <div className="flex flex-col gap-3">
        <h1>{t("app.name")}</h1>
        <p className="text-md text-text-muted">{t("app.tagline")}</p>
      </div>
      {auth === "checking" ? (
        <p className="text-sm text-text-muted">{t("app.loading")}</p>
      ) : (
        <p role="alert" className="max-w-prose text-sm">
          {t(auth === "missing" ? "app.noToken" : "app.unreachable")}
        </p>
      )}
      <PrefsBar />
    </main>
  );
};

/** Routes (ADR 0049, 0051): the gallery, the Lobby, the passkeys, a project's screens. */
export const App = () => {
  const route = useRoute();
  const path = usePathname();
  // A dialog belongs to the page it opened on: Back or a link closes it, so the emergency stop never
  // silently changes what it would stop.
  useEffect(() => {
    openEmergency(false);
    openPalette(false);
    closeAgent();
  }, [path]);
  if (window.location.pathname.startsWith("/__gallery")) {
    return (
      <Suspense fallback={null}>
        <Gallery />
      </Suspense>
    );
  }
  return (
    <AuthGate>
      <HotkeyLayer route={route} />
      <CommandPalette route={route} />
      <EmergencyDialog {...(route.kind === "project" ? { projectId: route.projectId } : {})} />
      {route.kind === "lobby" ? (
        <Lobby />
      ) : route.kind === "passkeys" ? (
        <ChunkBoundary fallback={(reload) => <ChunkFailed reload={reload} />}>
          <Suspense fallback={null}>
            <Passkeys />
          </Suspense>
        </ChunkBoundary>
      ) : route.kind === "setup" ? (
        <ChunkBoundary fallback={(reload) => <ChunkFailed reload={reload} />}>
          <Suspense fallback={null}>
            <Setup />
          </Suspense>
        </ChunkBoundary>
      ) : route.kind === "project" ? (
        <ProjectShell projectId={route.projectId} screen={route.screen} />
      ) : (
        <NotFound />
      )}
    </AuthGate>
  );
};
