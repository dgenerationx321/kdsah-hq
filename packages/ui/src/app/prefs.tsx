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
/** "system": follow the OS; otherwise the user's own choice in this browser. */
export type MotionPref = "system" | "reduced" | "full";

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

const savedLang = (): Lang => {
  const saved = read("hq.lang");
  if (saved === "en" || saved === "hi") return saved;
  return navigator.language.toLowerCase().startsWith("hi") ? "hi" : "en";
};
const savedTheme = (): ThemePref => {
  const saved = read("hq.theme");
  return saved === "light" || saved === "dark" ? saved : "system";
};
/** Character-key shortcuts are on unless turned off in this browser (WCAG 2.1.4, ADR 0050). */
const savedShortcuts = (): boolean => read("hq.shortcuts") !== "off";
/** Soft sounds for "Needs you" and merges (§1.15 "optional"): off unless turned on in this browser. */
const savedSounds = (): boolean => read("hq.sounds") === "on";
const savedMotion = (): MotionPref => {
  const saved = read("hq.motion");
  return saved === "reduced" || saved === "full" ? saved : "system";
};

/** Reflects the preferences on `<html>`: `lang`, `data-theme`, `data-motion` (absent = the OS's). */
const reflect = (lang: Lang, theme: ThemePref, motion: MotionPref): void => {
  const root = document.documentElement;
  root.lang = lang;
  if (theme === "system") delete root.dataset.theme;
  else root.dataset.theme = theme;
  if (motion === "system") delete root.dataset.motion;
  else root.dataset.motion = motion;
};

/** Applies the saved preferences before React renders, so the first paint is already right. */
export const applyPrefs = (): void => {
  reflect(savedLang(), savedTheme(), savedMotion());
};

const osReducesMotion = (): boolean =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

interface Prefs {
  lang: Lang;
  setLang: (lang: Lang) => void;
  theme: ThemePref;
  setTheme: (theme: ThemePref) => void;
  /** Whether motion is reduced right now: the user's choice, else the OS setting. */
  reducedMotion: boolean;
  /** The user's choice; it overrides the OS setting from then on. */
  setReducedMotion: (on: boolean) => void;
  /** Whether the hotkeys of §1.15 are on (`Shift`+`Esc` emergency stop always is). */
  shortcuts: boolean;
  setShortcuts: (on: boolean) => void;
  /** Whether the office may play its soft sounds. */
  sounds: boolean;
  setSounds: (on: boolean) => void;
  /** The string for `key`, with `{name}` placeholders filled from `vars`. */
  t: (key: MessageKey, vars?: Record<string, string | number>) => string;
}

const PrefsContext = createContext<Prefs | null>(null);

/** Language, theme and motion, kept on `<html>` and in this browser's storage. */
export const PrefsProvider = ({ children }: { children: ReactNode }) => {
  const [lang, setLangState] = useState<Lang>(savedLang);
  const [theme, setThemeState] = useState<ThemePref>(savedTheme);
  const [motion, setMotionState] = useState<MotionPref>(savedMotion);
  const [shortcuts, setShortcutsState] = useState<boolean>(savedShortcuts);
  const [sounds, setSoundsState] = useState<boolean>(savedSounds);

  useEffect(() => {
    reflect(lang, theme, motion);
  }, [lang, theme, motion]);

  const setLang = useCallback((next: Lang) => {
    setLangState(next);
    write("hq.lang", next);
  }, []);
  const setTheme = useCallback((next: ThemePref) => {
    setThemeState(next);
    write("hq.theme", next);
  }, []);
  const setShortcuts = useCallback((on: boolean) => {
    setShortcutsState(on);
    write("hq.shortcuts", on ? "on" : "off");
  }, []);
  const setSounds = useCallback((on: boolean) => {
    setSoundsState(on);
    write("hq.sounds", on ? "on" : "off");
  }, []);
  const setReducedMotion = useCallback((on: boolean) => {
    const next: MotionPref = on ? "reduced" : "full";
    setMotionState(next);
    write("hq.motion", next);
  }, []);

  const value = useMemo<Prefs>(
    () => ({
      lang,
      setLang,
      theme,
      setTheme,
      reducedMotion: motion === "system" ? osReducesMotion() : motion === "reduced",
      setReducedMotion,
      shortcuts,
      setShortcuts,
      sounds,
      setSounds,
      t: (key, vars) =>
        vars === undefined
          ? MESSAGES[lang][key]
          : MESSAGES[lang][key].replace(/\{(\w+)\}/gu, (match, name: string) =>
              name in vars ? String(vars[name]) : match,
            ),
    }),
    [
      lang,
      setLang,
      theme,
      setTheme,
      motion,
      setReducedMotion,
      shortcuts,
      setShortcuts,
      sounds,
      setSounds,
    ],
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
