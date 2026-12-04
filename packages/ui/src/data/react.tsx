import { createContext, useContext, useEffect, type ReactNode } from "react";
import { useStore } from "zustand";
import type { Hq, HqState } from "./store.js";

const HqContext = createContext<Hq | null>(null);

/** Provides the page's data and starts it (token, then the project list). */
export const HqProvider = ({ hq, children }: { hq: Hq; children: ReactNode }) => {
  useEffect(() => {
    void hq.boot();
  }, [hq]);
  return <HqContext.Provider value={hq}>{children}</HqContext.Provider>;
};

export const useHq = (): Hq => {
  const hq = useContext(HqContext);
  if (hq === null) throw new Error("useHq needs an HqProvider");
  return hq;
};

/** A slice of the page's data; the component re-renders only when that slice changes. */
export const useHqState = <T,>(select: (state: HqState) => T): T => useStore(useHq().store, select);

/** Keeps a project's snapshot and live stream open while the component is mounted (ADR 0049). */
export const useProjectStream = (projectId: string | undefined): void => {
  const hq = useHq();
  useEffect(() => (projectId === undefined ? undefined : hq.hold(projectId)), [hq, projectId]);
};
