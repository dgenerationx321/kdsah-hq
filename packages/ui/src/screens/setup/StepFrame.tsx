import { useEffect, useRef, type ReactNode } from "react";
import { useT } from "../../app/prefs.js";
import { Button } from "../../components/Button.js";
import { DataPanel } from "../../components/Panel.js";
import { StatusGlyph } from "../../components/StatusGlyph.js";
import type { MessageKey } from "../../i18n/en.js";

/** One step's panel: its title, a done mark, its body, and Next. */
export const StepFrame = ({
  titleKey,
  leadKey,
  done,
  children,
  onNext,
  nextLabel,
}: {
  titleKey: MessageKey;
  leadKey: MessageKey;
  done: boolean;
  children: ReactNode;
  onNext?: () => void;
  nextLabel?: MessageKey;
}) => {
  const t = useT();
  const checked = useRef<HTMLParagraphElement>(null);
  const wasDone = useRef(done);
  // Done just now (the button pressed is gone): focus lands on what says so, not on the page.
  useEffect(() => {
    if (done && !wasDone.current) checked.current?.focus();
    wasDone.current = done;
  }, [done]);
  return (
    <DataPanel
      title={
        <span tabIndex={-1} className="outline-none" data-step-heading>
          {t(titleKey)}
        </span>
      }
    >
      <div className="flex flex-col gap-5" data-testid="setup-step">
        <p className="max-w-prose text-sm text-text-muted">{t(leadKey)}</p>
        {done ? (
          <p
            ref={checked}
            tabIndex={-1}
            className="inline-flex items-center gap-2 text-sm font-medium outline-none"
            role="status"
          >
            <StatusGlyph status="passed" />
            <span>{t("setup.verified")}</span>
          </p>
        ) : null}
        {children}
        {onNext === undefined ? null : (
          <div>
            <Button variant={done ? "primary" : "secondary"} onClick={onNext}>
              {t(nextLabel ?? (done ? "setup.next" : "setup.skipForNow"))}
            </Button>
          </div>
        )}
      </div>
    </DataPanel>
  );
};

/** A command to type, with a copy button (the fix for this OS only). */
export const Command = ({ text }: { text: string }) => {
  const t = useT();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <code
        className="num max-w-full overflow-x-auto rounded-sm border border-border bg-raised px-2 py-1 text-xs"
        lang="en"
      >
        {text}
      </code>
      <Button
        size="sm"
        variant="ghost"
        onClick={() => {
          void navigator.clipboard.writeText(text).catch(() => undefined);
        }}
      >
        {t("setup.copy")}
      </Button>
    </div>
  );
};
