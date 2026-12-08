import { DropdownMenu } from "radix-ui";
import { useRef } from "react";
import { useT } from "../app/prefs.js";
import { navigate, projectPath, type Screen } from "../app/router.js";
import { PixelIcon } from "../components/PixelIcon.js";
import { useHqState } from "../data/react.js";

/**
 * The project's name in the top bar (the page's h1) and, beside it, the button opening a menu of every
 * project and the Lobby (the redesign, R2).
 * Keyboard: Enter or Space opens it, arrows move, Enter chooses, Escape closes (Radix menu).
 */
export const ProjectSwitcher = ({
  projectId,
  name,
  screen,
}: {
  projectId: string;
  name: string;
  screen: Screen;
}) => {
  const t = useT();
  const projects = useHqState((s) => s.projects);
  // A choice that navigates leaves focus to the new page (its heading); closing without one returns it
  // to the trigger as usual.
  const navigated = useRef(false);
  return (
    <div className="flex min-w-0 items-center gap-1" data-testid="project-switcher">
      <h1 className="truncate px-1 text-xl">{name}</h1>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger
          className="inline-flex h-7 w-7 items-center justify-center rounded-sm text-text-muted hover:bg-raised hover:text-text"
          aria-label={t("topbar.switch", { name })}
        >
          <PixelIcon name="down" size={12} />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            align="start"
            sideOffset={6}
            onCloseAutoFocus={(e) => {
              if (navigated.current) e.preventDefault();
              navigated.current = false;
            }}
            className="z-50 min-w-56 border-2 border-border bg-surface p-1 text-sm shadow-[4px_4px_0_var(--shadow)]"
          >
            <DropdownMenu.Label className="px-2 py-1 text-xs text-text-muted">
              {t("topbar.projects")}
            </DropdownMenu.Label>
            {projects.map((p) => (
              <DropdownMenu.Item
                key={p.id}
                className="flex cursor-pointer items-center justify-between gap-3 rounded-sm px-2 py-1.5 outline-none data-[highlighted]:bg-raised"
                onSelect={() => {
                  // Another project opens on the same screen; this one stays where it is.
                  if (p.id === projectId) return;
                  navigated.current = true;
                  navigate(projectPath(p.id, screen));
                }}
              >
                <span className="truncate">{p.name}</span>
                {p.id === projectId ? (
                  <span className="text-xs text-text-muted">{t("topbar.current")}</span>
                ) : null}
              </DropdownMenu.Item>
            ))}
            <DropdownMenu.Separator className="my-1 h-px bg-border" />
            <DropdownMenu.Item
              className="flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 outline-none data-[highlighted]:bg-raised"
              onSelect={() => {
                navigated.current = true;
                navigate("/");
              }}
            >
              <PixelIcon name="back" />
              {t("hud.lobby")}
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </div>
  );
};
