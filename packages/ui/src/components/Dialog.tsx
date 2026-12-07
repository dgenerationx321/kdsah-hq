import { Dialog as Radix } from "radix-ui";
import type { ReactNode, RefObject } from "react";

/** A modal dialog (focus trapped, Escape closes, focus returns), drawn as a HUD panel. */
export const Dialog = ({
  open,
  onOpenChange,
  title,
  description,
  body,
  children,
  initialFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  /** Content between the description and the buttons (what a confirmation names). */
  body?: ReactNode;
  /** The buttons. */
  children: ReactNode;
  /** The element focused on open (a confirmation focuses Cancel, not the destructive button). */
  initialFocus?: RefObject<HTMLElement | null>;
}) => (
  <Radix.Root open={open} onOpenChange={onOpenChange}>
    <Radix.Portal>
      <Radix.Overlay className="fixed inset-0 z-50 bg-shadow/70" />
      <Radix.Content
        className="hud-panel fixed top-1/2 z-50 left-1/2 max-h-[90vh] w-[min(92vw,480px)] -translate-x-1/2 -translate-y-1/2"
        onOpenAutoFocus={(event) => {
          if (initialFocus?.current == null) return;
          event.preventDefault();
          initialFocus.current.focus();
        }}
      >
        <div className="hud-edge">
          <div className="hud-body flex flex-col gap-3 p-5">
            <Radix.Title asChild>
              <h2 className="text-lg">{title}</h2>
            </Radix.Title>
            <Radix.Description className="text-sm text-text-muted">{description}</Radix.Description>
            {body}
            <div className="mt-2 flex justify-end gap-2">{children}</div>
          </div>
        </div>
      </Radix.Content>
    </Radix.Portal>
  </Radix.Root>
);

export const DialogClose = Radix.Close;
