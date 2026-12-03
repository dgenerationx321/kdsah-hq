import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { en, type MessageKey } from "../i18n/en.js";
import { hi } from "../i18n/hi.js";

export type Lang = "en" | "hi";
export type ThemePref = "system" | "light" | "dark";

const MESSAGES = { en, hi } as const;

/** Per-browser conveniences only; storage can be missing or refuse (private windows): never required. */
const read = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const write = (key: string, value: string): void => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // The choice lasts for this page only.
  }
};

const initialLang = (): Lang => {
  const saved = read("hq.lang");
  if (saved === "en" || saved === "hi") return saved;
  return navigator.language.toLowerCase().startsWith("hi") ? "hi" : "en";
};
const initialTheme = (): ThemePref => {
  const saved = read("hq.theme");
  return saved === "light" || saved === "dark" ? saved : "system";
};

interface Prefs {
  lang: Lang;
  setLang: (lang: Lang) => void;
  theme: ThemePref;
  setTheme: (theme: ThemePref) => void;
  /** True: the user asked this app for reduced motion (the OS setting applies on its own too). */
  reducedMotion: boolean;
  setReducedMotion: (on: boolean) => void;
  t: (key: MessageKey) => string;
}

const PrefsContext = createContext<Prefs | null>(null);

/** Language, theme and motion, reflected on `<html>` (`lang`, `data-theme`, `data-motion`). */
export const PrefsProvider = ({ children }: { children: ReactNode }) => {
  const [lang, setLangState] = useState<Lang>(initialLang);
  const [theme, setThemeState] = useState<ThemePref>(initialTheme);
  const [reducedMotion, setMotionState] = useState(() => read("hq.motion") === "reduced");

  useEffect(() => {
    const root = document.documentElement;
    root.lang = lang;
    if (theme === "system") delete root.dataset.theme;
    else root.dataset.theme = theme;
    if (reducedMotion) root.dataset.motion = "reduced";
    else delete root.dataset.motion;
  }, [lang, theme, reducedMotion]);

  const setLang = useCallback((next: Lang) => {
    setLangState(next);
    write("hq.lang", next);
  }, []);
  const setTheme = useCallback((next: ThemePref) => {
    setThemeState(next);
    write("hq.theme", next);
  }, []);
  const setReducedMotion = useCallback((on: boolean) => {
    setMotionState(on);
    write("hq.motion", on ? "reduced" : "full");
  }, []);

  const value = useMemo<Prefs>(
    () => ({
      lang,
      setLang,
      theme,
      setTheme,
      reducedMotion,
      setReducedMotion,
      t: (key) => MESSAGES[lang][key],
    }),
    [lang, setLang, theme, setTheme, reducedMotion, setReducedMotion],
  );
  return <PrefsContext.Provider value={value}>{children}</PrefsContext.Provider>;
};

export const usePrefs = (): Prefs => {
  const prefs = useContext(PrefsContext);
  if (prefs === null) throw new Error("usePrefs needs a PrefsProvider");
  return prefs;
};

/** The current language's string for a key. */
export const useT = (): Prefs["t"] => usePrefs().t;
