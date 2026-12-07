import { Tooltip as Radix } from "radix-ui";
import type { ReactNode } from "react";

/** A short hint on hover and keyboard focus; the control it describes must work without it. */
export const Tooltip = ({ text, children }: { text: string; children: ReactNode }) => (
  <Radix.Provider delayDuration={300}>
    <Radix.Root>
      <Radix.Trigger asChild>{children}</Radix.Trigger>
      <Radix.Portal>
        <Radix.Content
          sideOffset={6}
          className="z-50 max-w-60 rounded-sm border border-border-input bg-raised px-2 py-1 text-xs text-text shadow-[2px_2px_0_var(--shadow)]"
        >
          {text}
        </Radix.Content>
      </Radix.Portal>
    </Radix.Root>
  </Radix.Provider>
);
