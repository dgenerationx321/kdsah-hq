import { Segmented } from "../components/Segmented.js";
import { Switch } from "../components/Switch.js";
import { usePrefs, type Lang, type ThemePref } from "./prefs.js";

/** Theme, language, motion and keyboard shortcuts: the preferences every screen offers. */
export const PrefsBar = () => {
  const {
    t,
    theme,
    setTheme,
    lang,
    setLang,
    reducedMotion,
    setReducedMotion,
    shortcuts,
    setShortcuts,
  } = usePrefs();
  return (
    <div className="flex flex-wrap items-center gap-4">
      <Segmented<ThemePref>
        label={t("prefs.theme")}
        value={theme}
        onChange={setTheme}
        options={[
          { value: "system", label: t("prefs.theme.system") },
          { value: "light", label: t("prefs.theme.light") },
          { value: "dark", label: t("prefs.theme.dark") },
        ]}
      />
      <Segmented<Lang>
        label={t("prefs.language")}
        value={lang}
        onChange={setLang}
        // Each language is named in its own script, whatever the current language is.
        options={[
          { value: "en", label: "English", lang: "en" },
          { value: "hi", label: "हिन्दी", lang: "hi" },
        ]}
      />
      <Switch label={t("prefs.motion")} checked={reducedMotion} onChange={setReducedMotion} />
      <Switch label={t("prefs.shortcuts")} checked={shortcuts} onChange={setShortcuts} />
    </div>
  );
};
