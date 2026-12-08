import { useEffect, useRef, useState } from "react";
import type { AgentRow, TaskRow } from "@kdsah-hq/shared";
import type { OfficeHandle } from "@kdsah-hq/office/render";
import { useFormat } from "../../app/format.js";
import { useT } from "../../app/prefs.js";

/** A label over the canvas: whom it names, where, and what it says. */
export interface Mark {
  id: string;
  x: number;
  y: number;
  text: string;
  kind: "name" | "reset";
}

const sameMarks = (a: readonly Mark[], b: readonly Mark[]): boolean =>
  a.length === b.length &&
  a.every((m, i) => {
    const n = b[i];
    return m.id === n?.id && m.x === n.x && m.y === n.y && m.text === n.text;
  });

/**
 * The labels over the canvas (ADR 0061 §2): the agent under the pointer, the selected one, and when
 * each paused agent is back (the lounge clock). Read a few times a second while the office runs; the
 * screen re-renders only when a label changes.
 */
export const useMarks = (
  office: { readonly current: OfficeHandle | undefined },
  ready: boolean,
  hover: string | undefined,
  selected: string | undefined,
  agents: Readonly<Record<string, AgentRow>> | undefined,
  tasks?: Readonly<Record<string, TaskRow>>,
): Mark[] => {
  const t = useT();
  const f = useFormat();
  const [marks, setMarks] = useState<Mark[]>([]);
  const latest = useRef({ selected, agents, tasks });
  latest.current = { selected, agents, tasks };
  useEffect(() => {
    if (!ready) return;
    const read = (): void => {
      const handle = office.current;
      const people = latest.current.agents;
      if (handle === undefined || people === undefined) return;
      const next: Mark[] = [];
      for (const id of new Set([hover, latest.current.selected])) {
        if (id === undefined) continue;
        const p = handle.pointOf(id);
        const name = people[id]?.name;
        if (p !== undefined && name !== undefined) {
          // The agent under the pointer also says what it works on (R3b): its active task.
          const task =
            id === hover
              ? Object.values(latest.current.tasks ?? {}).find(
                  (k) =>
                    k.assignee === id &&
                    k.status !== "done" &&
                    k.status !== "todo" &&
                    k.status !== "cancelled" &&
                    k.status !== "reverted",
                )
              : undefined;
          const text = task === undefined ? name : `${name} · ${task.id} ${task.title}`;
          next.push({ id, x: p.x, y: p.y, text, kind: "name" });
        }
      }
      for (const a of Object.values(people)) {
        if (a.status !== "paused" || a.resetAt === undefined) continue;
        const p = handle.pointOf(a.id);
        if (p !== undefined) {
          next.push({
            id: `${a.id}:reset`,
            x: p.x,
            y: p.y,
            text: t("office.backAt", { time: f.time(a.resetAt) }),
            kind: "reset",
          });
        }
      }
      setMarks((prev) => (sameMarks(prev, next) ? prev : next));
    };
    read();
    const timer = setInterval(read, 250);
    return () => {
      clearInterval(timer);
    };
  }, [office, ready, hover, t, f]);
  return marks;
};

/** The labels, drawn over the canvas (names above their agent, the "back at" time below it). */
export const Marks = ({ marks }: { marks: readonly Mark[] }) => (
  <div
    className="pointer-events-none absolute inset-0"
    aria-hidden="true"
    data-testid="office-marks"
  >
    {marks.map((m) => (
      <span
        key={m.id}
        className={[
          "absolute max-w-72 -translate-x-1/2 truncate whitespace-nowrap px-1.5 py-0.5 text-xs shadow-[2px_2px_0_var(--shadow)]",
          m.kind === "name"
            ? "-translate-y-full bg-surface text-text"
            : "bg-raised text-text-muted",
        ].join(" ")}
        // Names (and the hovered agent's task) sit above its name tag on the canvas; the reset time just
        // under the feet.
        style={{ left: m.x, top: m.kind === "name" ? m.y - 22 : m.y + 34 }}
      >
        {m.text}
      </span>
    ))}
  </div>
);
