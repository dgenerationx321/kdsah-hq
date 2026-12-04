import { useMemo, useSyncExternalStore } from "react";
import { usePrefs, type Lang } from "./prefs.js";

/** Numbers, money and times in the reader's language (Hindi uses the Indian grouping). */

const LOCALE: Record<Lang, string> = { en: "en-US", hi: "hi-IN" };

export interface Format {
  /** US dollars, as the AI providers bill them: "$4.20". */
  usd(amount: number): string;
  /** "3 minutes ago", "in 2 hours". */
  ago(iso: string, now: Date): string;
  /** A clock time in the reader's zone: "14:30". */
  time(iso: string): string;
  /** A day and time in the reader's zone: "4 Dec 2026, 14:30". */
  dateTime(iso: string): string;
  /** A whole number with the reader's grouping: "120,000" / "1,20,000". */
  count(n: number): string;
  /** A size: "820 byte", "12 kB", "1.4 MB". */
  bytes(n: number): string;
  /** A UTC day (`YYYY-MM-DD`, the budget day) as a short date: "5 Dec" / "5 दिस॰". */
  day(utcDay: string): string;
}

export const formatFor = (lang: Lang): Format => {
  const locale = LOCALE[lang];
  const money = new Intl.NumberFormat(locale, {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const clock = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" });
  const stamp = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
  const whole = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  // Day before month in both languages, so "12-05" is never read as 12 May.
  const shortDay = new Intl.DateTimeFormat(lang === "en" ? "en-GB" : locale, {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
  return {
    usd: (amount) => money.format(amount),
    ago: (iso, now) => {
      const seconds = Math.round((Date.parse(iso) - now.getTime()) / 1000);
      const abs = Math.abs(seconds);
      if (abs < 60) return relative.format(seconds, "second");
      if (abs < 3600) return relative.format(Math.round(seconds / 60), "minute");
      if (abs < 86_400) return relative.format(Math.round(seconds / 3600), "hour");
      return relative.format(Math.round(seconds / 86_400), "day");
    },
    time: (iso) => clock.format(new Date(iso)),
    dateTime: (iso) => stamp.format(new Date(iso)),
    count: (n) => whole.format(n),
    day: (utcDay) => shortDay.format(new Date(`${utcDay}T00:00:00Z`)),
    bytes: (n) => {
      const [value, unit] =
        n < 1000
          ? [n, "byte"]
          : n < 1_000_000
            ? [n / 1000, "kilobyte"]
            : [n / 1_000_000, "megabyte"];
      return new Intl.NumberFormat(locale, {
        style: "unit",
        unit,
        unitDisplay: "short",
        maximumFractionDigits: 1,
      }).format(value);
    },
  };
};

export const useFormat = (): Format => {
  const { lang } = usePrefs();
  return useMemo(() => formatFor(lang), [lang]);
};

/** The time, updated once a minute (today's cost turns over at the UTC day; "3 minutes ago" moves). */
let minute = Math.floor(Date.now() / 60_000);
const minuteListeners = new Set<() => void>();
let minuteTimer: ReturnType<typeof setInterval> | undefined;
const subscribeMinute = (listener: () => void): (() => void) => {
  minuteListeners.add(listener);
  minuteTimer ??= setInterval(() => {
    const next = Math.floor(Date.now() / 60_000);
    if (next === minute) return;
    minute = next;
    for (const l of minuteListeners) l();
  }, 5_000);
  return () => {
    minuteListeners.delete(listener);
    if (minuteListeners.size === 0 && minuteTimer !== undefined) {
      clearInterval(minuteTimer);
      minuteTimer = undefined;
    }
  };
};

export const useNow = (): Date => {
  const m = useSyncExternalStore(subscribeMinute, () => minute);
  // The minute is the cache key: the same Date until it changes.
  return useMemo(() => new Date(Math.max(Date.now(), m * 60_000)), [m]);
};
