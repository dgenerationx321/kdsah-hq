import { lazy, Suspense, useCallback, useState, type ReactNode } from "react";
import { PrefsBar } from "../app/PrefsBar.js";
import { useT } from "../app/prefs.js";
import { Button } from "../components/Button.js";
import { Dialog, DialogClose } from "../components/Dialog.js";
import { Field } from "../components/Field.js";
import { Kbd } from "../components/Kbd.js";
import { Meter } from "../components/Meter.js";
import { DataPanel, HudPanel } from "../components/Panel.js";
import { StatusBadge, type Status } from "../components/StatusGlyph.js";
import { Tooltip } from "../components/Tooltip.js";
import { OfficeDesks, OfficeFurniture, OfficePeople } from "./OfficeArt.js";

const TerminalView = lazy(() =>
  import("../shell/terminal/TerminalView.js").then((m) => ({ default: m.TerminalView })),
);

/** A terminal's history as the daemon's mirror sends it (ANSI colours included), for the gallery. */
const SAMPLE_OUTPUT = [
  "\u001b[2m$\u001b[0m pnpm test",
  "\u001b[32m\u2713\u001b[0m cart/total.test.ts (4 tests)",
  "\u001b[31m\u2717\u001b[0m cart/stock.test.ts > refuses an empty cart",
  "\u001b[33mwarn\u001b[0m a slow test took 2.1 s",
  "Tests  1 failed | 4 passed",
  // Truecolour, as Claude Code draws it, and a line wider than the drawer (the terminal is 200 wide).
  "\u001b[38;2;242;165;58mtruecolour marigold\u001b[0m and \u001b[48;2;94;211;165m mint \u001b[0m",
  `${"wide line ".repeat(17)}end`,
  "",
].join("\r\n");

const STATUSES: readonly Status[] = [
  "passed",
  "failed",
  "waiting",
  "working",
  "needsYou",
  "paused",
  "stopped",
];

const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="flex flex-col gap-3">
    <h2 className="text-md">{title}</h2>
    {children}
  </section>
);

/**
 * Every component in every state (docs/plans/p3-02-design-system.md), in the current theme and
 * language. Playwright screenshots it in each theme and language (part B).
 */
export const Gallery = () => {
  const t = useT();
  const [open, setOpen] = useState(false);
  const sample = useCallback((listener: (chunk: { data: string }) => void) => {
    listener({ data: SAMPLE_OUTPUT });
    return () => undefined;
  }, []);
  return (
    <main className="mx-auto flex max-w-4xl flex-col gap-10 px-4 py-10">
      <header className="flex flex-col gap-4">
        <h1>{t("gallery.title")}</h1>
        <p className="text-text-muted">{t("gallery.intro")}</p>
        <PrefsBar />
      </header>

      <Section title={t("gallery.buttons")}>
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="primary" shortcut="A">
            {t("action.approve")}
          </Button>
          <Button>{t("action.sendBack")}</Button>
          <Button variant="ghost">{t("action.cancel")}</Button>
          <Button variant="danger">{t("action.emergencyStop")}</Button>
          <Button variant="primary" disabled>
            {t("action.approve")}
          </Button>
          <Button size="sm">{t("action.pause")}</Button>
        </div>
      </Section>

      <Section title={t("gallery.status")}>
        <div className="flex flex-wrap gap-2">
          {STATUSES.map((status) => (
            <StatusBadge key={status} status={status} />
          ))}
        </div>
      </Section>

      <Section title={t("gallery.panels")}>
        <div className="grid gap-6 sm:grid-cols-2">
          <HudPanel>
            <h3 className="mb-2">{t("gallery.hud")}</h3>
            <p className="text-sm">{t("gallery.hudBody")}</p>
          </HudPanel>
          <DataPanel title={t("gallery.data")}>
            <p className="text-sm text-text-muted">{t("gallery.dataBody")}</p>
          </DataPanel>
        </div>
      </Section>

      <Section title={t("gallery.fields")}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label={t("gallery.repoLabel")}
            hint={t("gallery.repoHint")}
            placeholder={t("gallery.repoPlaceholder")}
          />
          <Field
            label={t("gallery.repoLabel")}
            error={t("gallery.repoError")}
            defaultValue={t("gallery.repoPlaceholder")}
          />
        </div>
      </Section>

      <Section title={t("gallery.meters")}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Meter label={t("gallery.progress")} value={5} max={12} valueText="5 / 12" />
          <Meter
            label={t("gallery.budget")}
            value={8.6}
            max={10}
            valueText="$8.60 / $10.00"
            warnAt={0.8}
          />
        </div>
      </Section>

      <Section title={t("gallery.keys")}>
        <ul className="flex flex-col gap-2 text-sm">
          <li className="flex items-center gap-2">
            <Kbd keys="N" />
            <span>{t("gallery.keyNeeds")}</span>
          </li>
          <li className="flex items-center gap-2">
            <Kbd keys="Tab" />
            <span>{t("gallery.keyOffice")}</span>
          </li>
        </ul>
      </Section>

      <Section title={t("gallery.dialog")}>
        <div className="flex flex-wrap gap-3">
          <Button
            variant="danger"
            onClick={() => {
              setOpen(true);
            }}
          >
            {t("gallery.openDialog")}
          </Button>
          <Tooltip text={t("gallery.tooltipText")}>
            <Button>{t("action.pause")}</Button>
          </Tooltip>
        </div>
        <Dialog
          open={open}
          onOpenChange={setOpen}
          title={t("gallery.stopTitle")}
          description={t("gallery.stopBody")}
        >
          <DialogClose asChild>
            <Button variant="ghost">{t("action.cancel")}</Button>
          </DialogClose>
          <DialogClose asChild>
            <Button variant="danger">{t("action.emergencyStop")}</Button>
          </DialogClose>
        </Dialog>
      </Section>
      <Section title={t("gallery.people")}>
        <OfficePeople />
      </Section>
      <Section title={t("gallery.atDesks")}>
        <OfficeDesks />
      </Section>
      <Section title={t("gallery.furniture")}>
        <OfficeFurniture />
      </Section>
      <Section title={t("drawer.terminal")}>
        <Suspense fallback={null}>
          <TerminalView follow={sample} label={t("drawer.terminal")} />
        </Suspense>
      </Section>
    </main>
  );
};
