import { useEffect, useState } from "react";

/**
 * Theme tokens as colour values, for drawing code that cannot read CSS variables (SVG attributes,
 * charts). Read again whenever the theme switch sets `data-theme` (after React renders) and whenever
 * the OS changes its scheme while the theme follows the system.
 */
export const useThemeTokens = <K extends string>(names: readonly K[]): Record<K, string> => {
  const key = names.join(" ");
  const read = (): Record<K, string> => {
    const style = getComputedStyle(document.documentElement);
    return Object.fromEntries(names.map((n) => [n, style.getPropertyValue(n).trim()])) as Record<
      K,
      string
    >;
  };
  const [values, setValues] = useState(read);
  useEffect(() => {
    const update = (): void => {
      setValues(read);
    };
    update();
    const themeWatch = new MutationObserver(update);
    themeWatch.observe(document.documentElement, { attributeFilter: ["data-theme"] });
    const scheme = window.matchMedia("(prefers-color-scheme: light)");
    scheme.addEventListener("change", update);
    return () => {
      themeWatch.disconnect();
      scheme.removeEventListener("change", update);
    };
    // `key` stands for `names`: a new array with the same names must not restart the watch.
  }, [key]);
  return values;
};
