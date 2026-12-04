import { useT } from "../app/prefs.js";
import { Link } from "../app/router.js";
import { usePageTitle } from "../app/title.js";
import { HudPanel } from "../components/Panel.js";

/** An address that leads nowhere, or a project HQ does not have. */
export const NotFound = ({ project = false }: { project?: boolean }) => {
  const t = useT();
  usePageTitle([t("notFound.title"), t("app.name")]);
  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col justify-center gap-6 px-4 py-12">
      <HudPanel>
        <div className="flex flex-col items-start gap-4">
          <h1 data-page-heading tabIndex={-1}>
            {t("notFound.title")}
          </h1>
          <p className="text-sm text-text-muted">
            {t(project ? "notFound.project" : "notFound.page")}
          </p>
          <Link href="/" className="text-sm underline underline-offset-4">
            {t("notFound.toLobby")}
          </Link>
        </div>
      </HudPanel>
    </main>
  );
};
