import { Dialog as Radix } from "radix-ui";
import { useId, useMemo, useState, type KeyboardEvent } from "react";
import {
  anyRunning,
  openEmergency,
  openPalette,
  runStatusOf,
  selectAgent,
  toggleAll,
  toggleRunning,
  useUi,
} from "../app/controls.js";
import { usePrefs } from "../app/prefs.js";
import { navigate, projectPath, SCREENS, type Route } from "../app/router.js";
import { Kbd } from "../components/Kbd.js";
import { useHq, useHqState } from "../data/react.js";
import { teamOrder } from "../data/selectors.js";
import { screenLabel } from "./Nav.js";

interface Command {
  id: string;
  label: string;
  /** The hotkey that does the same, shown as a key cap. */
  keys?: string;
  run: () => void;
}

/** Every command for where the user is: screens, projects, pause, emergency stop, agents, preferences. */
const useCommands = (route: Route): Command[] => {
  const prefs = usePrefs();
  const { t } = prefs;
  const hq = useHq();
  const projects = useHqState((s) => s.projects);
  const projectId = route.kind === "project" ? route.projectId : undefined;
  const state = useHqState((s) =>
    projectId === undefined ? undefined : s.connections[projectId]?.state,
  );
  const paused = useHqState((s) =>
    projectId === undefined ? false : runStatusOf(s, projectId).status === "paused",
  );
  const someRunning = useHqState(anyRunning);
  const shortcuts = prefs.shortcuts;
  return useMemo(() => {
    /** A command's key cap, only while the shortcuts are on. */
    const cap = (keys: string): { keys?: string } => (shortcuts ? { keys } : {});
    const list: Command[] = [];
    if (route.kind === "project") {
      const id = route.projectId;
      for (const screen of SCREENS) {
        if (screen === route.screen) continue;
        list.push({
          id: `go:${screen}`,
          label: t("palette.go", { screen: t(screenLabel(screen)) }),
          ...(screen === "inbox" ? cap("N") : {}),
          run: () => {
            navigate(projectPath(id, screen));
          },
        });
      }
      list.push({
        id: "run",
        label: t(paused ? "action.resume" : "action.pause"),
        ...cap(t("key.space")),
        run: () => void toggleRunning(hq, id),
      });
      if (state !== undefined) {
        teamOrder(state).forEach((agent, i) => {
          list.push({
            id: `agent:${agent.id}`,
            label: t("palette.select", { name: agent.name, role: agent.role }),
            ...(i < 9 ? cap(String(i + 1)) : {}),
            run: () => {
              selectAgent(id, agent.id);
              navigate(projectPath(id, "home"));
            },
          });
        });
      }
      list.push({
        id: "lobby",
        label: t("palette.lobby"),
        run: () => {
          navigate("/");
        },
      });
    } else {
      list.push({
        id: "run-all",
        label: t(someRunning ? "palette.pauseAll" : "palette.resumeAll"),
        ...cap(t("key.space")),
        run: () => void toggleAll(hq),
      });
    }
    for (const p of projects) {
      if (p.id === projectId) continue;
      list.push({
        id: `open:${p.id}`,
        label: t("palette.open", { name: p.name }),
        run: () => {
          navigate(projectPath(p.id));
        },
      });
    }
    if (route.kind !== "passkeys") {
      list.push({
        id: "passkeys",
        label: t("palette.passkeys"),
        run: () => {
          navigate("/passkeys");
        },
      });
    }
    list.push({
      id: "emergency",
      label: t("action.emergencyStop"),
      // The emergency stop keeps its key with the shortcuts off.
      keys: t("key.shiftEsc"),
      run: () => {
        openEmergency();
      },
    });
    for (const theme of ["system", "light", "dark"] as const) {
      list.push({
        id: `theme:${theme}`,
        label: t("palette.theme", { value: t(`prefs.theme.${theme}`) }),
        run: () => {
          prefs.setTheme(theme);
        },
      });
    }
    list.push(
      {
        id: "lang:en",
        label: t("palette.language", { value: "English" }),
        run: () => {
          prefs.setLang("en");
        },
      },
      {
        id: "lang:hi",
        label: t("palette.language", { value: "हिन्दी" }),
        run: () => {
          prefs.setLang("hi");
        },
      },
      {
        id: "shortcuts",
        label: t(prefs.shortcuts ? "palette.shortcutsOff" : "palette.shortcutsOn"),
        run: () => {
          prefs.setShortcuts(!prefs.shortcuts);
        },
      },
    );
    return list;
  }, [route, projects, projectId, state, paused, someRunning, shortcuts, hq, prefs, t]);
};

/** Commands whose label holds every word typed, in any order (case-insensitive). */
export const matchCommands = <C extends { label: string }>(commands: C[], query: string): C[] => {
  const words = query
    .toLocaleLowerCase()
    .split(/\s+/u)
    .filter((w) => w !== "");
  return commands.filter((c) => {
    const label = c.label.toLocaleLowerCase();
    return words.every((w) => label.includes(w));
  });
};

const PaletteBody = ({ route }: { route: Route }) => {
  const { t } = usePrefs();
  const commands = useCommands(route);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listId = useId();
  const shown = matchCommands(commands, query);
  const current = Math.min(active, Math.max(0, shown.length - 1));

  const run = (command: Command | undefined): void => {
    if (command === undefined) return;
    openPalette(false);
    command.run();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    const last = shown.length - 1;
    const moves: Record<string, number> = {
      ArrowDown: current >= last ? 0 : current + 1,
      ArrowUp: current <= 0 ? last : current - 1,
      Home: 0,
      End: last,
    };
    const next = moves[event.key];
    if (next !== undefined && shown.length > 0) {
      event.preventDefault();
      setActive(next);
      document.getElementById(`${listId}-${String(next)}`)?.scrollIntoView({ block: "nearest" });
    } else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      run(shown[current]);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <input
        role="combobox"
        aria-expanded="true"
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={shown.length === 0 ? undefined : `${listId}-${String(current)}`}
        aria-label={t("palette.title")}
        placeholder={t("palette.placeholder")}
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setActive(0);
        }}
        onKeyDown={onKeyDown}
        className="h-10 w-full rounded-sm border-2 border-border-input bg-surface px-3 text-sm text-text placeholder:text-text-muted"
      />
      {/* The match count is announced as it changes; the list is left out when nothing matches. */}
      <p
        role="status"
        className={shown.length === 0 ? "px-1 py-2 text-sm text-text-muted" : "sr-only"}
      >
        {shown.length === 0 ? t("palette.empty") : t("palette.count", { n: shown.length })}
      </p>
      <ul
        hidden={shown.length === 0}
        id={listId}
        role="listbox"
        aria-label={t("palette.results")}
        className="flex max-h-80 flex-col overflow-y-auto"
      >
        {shown.map((command, i) => (
          <li
            key={command.id}
            id={`${listId}-${String(i)}`}
            role="option"
            aria-selected={i === current}
            onMouseMove={() => {
              if (i !== current) setActive(i);
            }}
            onClick={() => {
              run(command);
            }}
            className={[
              "flex cursor-pointer items-center justify-between gap-3 border-l-[3px] px-3 py-2 text-sm",
              i === current ? "border-accent bg-surface" : "border-transparent",
            ].join(" ")}
          >
            <span>{command.label}</span>
            {command.keys === undefined ? null : <Kbd keys={command.keys} hidden />}
          </li>
        ))}
      </ul>
    </div>
  );
};

/** The command palette (`/`, §1.15): every action by name, from the keyboard. */
export const CommandPalette = ({ route }: { route: Route }) => {
  const { t } = usePrefs();
  const open = useUi((s) => s.palette);
  return (
    <Radix.Root open={open} onOpenChange={openPalette}>
      <Radix.Portal>
        <Radix.Overlay className="fixed inset-0 bg-shadow/70" />
        <Radix.Content
          aria-describedby={undefined}
          className="hud-panel fixed top-[12vh] left-1/2 w-[min(92vw,560px)] -translate-x-1/2"
        >
          <div className="hud-edge">
            <div className="hud-body flex flex-col gap-3 p-4">
              <Radix.Title className="sr-only">{t("palette.title")}</Radix.Title>
              {open ? <PaletteBody route={route} /> : null}
            </div>
          </div>
        </Radix.Content>
      </Radix.Portal>
    </Radix.Root>
  );
};
