import { useEffect } from "react";

/** The tab's title for the current page; every page sets its own, so none is left from the last one. */
export const usePageTitle = (parts: readonly string[]): void => {
  const title = parts.join(" · ");
  useEffect(() => {
    document.title = title;
  }, [title]);
};
