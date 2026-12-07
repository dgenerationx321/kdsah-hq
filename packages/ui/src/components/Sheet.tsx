import { Dialog as Radix } from "radix-ui";
import { useRef, type ReactNode } from "react";

/**
 * A side sheet (the agent drawer, §1.15): modal, focus trapped, Escape and the close button shut it,
 * focus returns to what opened it. Drawn as a HUD panel along the right edge.
 */
export const Sheet = ({
  open,
  onOpenChange,
  title,
  description,
  closeLabel,
  closeText,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description: string;
  closeLabel: string;
  /** The close button's short text (the key that also closes it). */
  closeText: string;
  children: ReactNode;
}) => {
  // What had focus when the sheet opened; if it is gone when the sheet closes (the row of an agent
  // just stopped), focus goes to the page heading instead of the page body.
  // Taken while rendering the opening, before Radix moves focus into the sheet.
  const opener = useRef<Element | null>(null);
  const wasOpen = useRef(false);
  if (open && !wasOpen.current) opener.current = document.activeElement;
  wasOpen.current = open;
  return (
    <Radix.Root open={open} onOpenChange={onOpenChange}>
      <Radix.Portal>
        <Radix.Overlay className="fixed inset-0 z-40 bg-shadow/60" />
        <Radix.Content
          onCloseAutoFocus={(event) => {
            // Opened from a row or a key, not a Radix trigger: return focus ourselves.
            event.preventDefault();
            const back = opener.current;
            if (back instanceof HTMLElement && back.isConnected && back !== document.body) {
              back.focus();
            } else {
              document.querySelector<HTMLElement>("[data-page-heading]")?.focus();
            }
          }}
          className="fixed inset-y-0 right-0 z-40 flex w-[min(100vw,560px)] flex-col border-l-2 border-hud-edge bg-hud-bg shadow-[-4px_0_0_var(--hud-shadow)]"
        >
          <div className="flex items-start justify-between gap-3 border-b border-border p-4">
            <div className="flex min-w-0 flex-col gap-1">
              <Radix.Title asChild>
                <h2 className="text-lg">{title}</h2>
              </Radix.Title>
              <Radix.Description className="text-sm text-text-muted">
                {description}
              </Radix.Description>
            </div>
            <Radix.Close
              className="h-8 shrink-0 rounded-sm border-2 border-border-input px-2.5 text-xs text-text hover:bg-raised"
              aria-label={closeLabel}
            >
              {closeText}
            </Radix.Close>
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">{children}</div>
        </Radix.Content>
      </Radix.Portal>
    </Radix.Root>
  );
};
