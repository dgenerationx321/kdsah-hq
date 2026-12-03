import { Dialog as Radix } from "radix-ui";
import type { ReactNode } from "react";

/** A modal dialog (focus trapped, Escape closes, focus returns), drawn as a HUD panel. */
export const Dialog = ({
  open,
  onOpenChange,
  title,
  description,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  children: ReactNode;
}) => (
  <Radix.Root open={open} onOpenChange={onOpenChange}>
    <Radix.Portal>
      <Radix.Overlay className="fixed inset-0 bg-shadow/70" />
      <Radix.Content className="hud-panel fixed top-1/2 left-1/2 w-[min(92vw,440px)] -translate-x-1/2 -translate-y-1/2">
        <div className="hud-edge">
          <div className="hud-body flex flex-col gap-3 p-5">
            <Radix.Title asChild>
              <h2 className="text-lg">{title}</h2>
            </Radix.Title>
            <Radix.Description className="text-sm text-text-muted">{description}</Radix.Description>
            <div className="mt-2 flex justify-end gap-2">{children}</div>
          </div>
        </div>
      </Radix.Content>
    </Radix.Portal>
  </Radix.Root>
);

export const DialogClose = Radix.Close;
