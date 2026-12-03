import { HudPanel } from "../components/Panel.js";
import { useT } from "./prefs.js";
import { PrefsBar } from "./PrefsBar.js";

/** The served page until the screens land (P3-04): the wordmark, the preferences, what comes next. */
export const Shell = () => {
  const t = useT();
  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col justify-center gap-8 px-4 py-12">
      <HudPanel>
        <div className="flex flex-col gap-3">
          <h1>{t("app.name")}</h1>
          <p className="text-md text-text-muted">{t("app.tagline")}</p>
        </div>
      </HudPanel>
      <p className="max-w-prose text-sm">{t("app.screensSoon")}</p>
      <PrefsBar />
    </main>
  );
};
