import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useFormat, useNow } from "../app/format.js";
import { useT } from "../app/prefs.js";
import { useThemeTokens } from "../app/theme-tokens.js";
import { Meter } from "../components/Meter.js";
import { DataPanel } from "../components/Panel.js";
import { useHqState } from "../data/react.js";
import type { MessageKey } from "../i18n/en.js";
import {
  budgets,
  daily,
  estimateVsActual,
  perAgent,
  perMilestone,
  perModel,
  shares,
  today,
  type Budget,
  type Line,
} from "./cost/model.js";

// SVG attributes cannot read CSS variables: the chart takes the theme's colours as values.
const CHART_TOKENS = [
  "--accent",
  "--info",
  "--border",
  "--text",
  "--text-muted",
  "--raised",
] as const;

/** A budget bar (§1.14): spent of the limit; the cells turn danger-coloured at 80 %. */
const BudgetBar = ({ label, budget, daily }: { label: string; budget: Budget; daily: boolean }) => {
  const t = useT();
  const f = useFormat();
  return (
    <div className="flex flex-col gap-1" data-testid="budget">
      <Meter
        label={label}
        value={budget.spentUsd}
        max={budget.limitUsd}
        warnAt={0.8}
        valueText={t("cost.ofLimit", {
          spent: f.usd(budget.spentUsd),
          limit: f.usd(budget.limitUsd),
        })}
      />
      {budget.level === "ok" ? null : (
        <p className={`text-xs ${budget.level === "spent" ? "text-danger" : "text-accent"}`}>
          {t(
            budget.level === "warn"
              ? "cost.budget.warn"
              : daily
                ? "cost.budget.spentDaily"
                : "cost.budget.spent",
          )}
        </p>
      )}
    </div>
  );
};

/** One breakdown: each line's spend (or API-price equivalent) and tokens, with a bar for its share. */
const Breakdown = ({ title, lines, testId }: { title: string; lines: Line[]; testId: string }) => {
  const t = useT();
  const f = useFormat();
  const share = shares(lines);
  return (
    <DataPanel title={title}>
      {lines.length === 0 ? (
        <p className="text-sm text-text-muted">{t("cost.none")}</p>
      ) : (
        <ul className="flex flex-col gap-2" data-testid={testId}>
          {lines.map((l, i) => (
            <li key={l.key} className="flex flex-col gap-1 text-sm">
              <div className="flex flex-wrap items-baseline justify-between gap-x-4">
                <span className="min-w-0 truncate font-medium" lang="en">
                  {l.label}
                </span>
                <span className="num text-xs">
                  {/* API spend, then subscription use at API prices; no figure for unpriced use. */}
                  {[
                    ...(l.apiUsd > 0 ? [f.usd(l.apiUsd)] : []),
                    ...(l.equivalentUsd > 0
                      ? [t("team.equivalent", { cost: f.usd(l.equivalentUsd) })]
                      : []),
                  ].join(" + ")}
                  <span className="text-text-muted">
                    {l.apiUsd > 0 || l.equivalentUsd > 0 ? " · " : null}
                    {t("cost.tokens", { n: f.count(l.tokens) })}
                  </span>
                </span>
              </div>
              <div className="h-1.5 w-full bg-raised" aria-hidden="true">
                <div
                  className="h-full bg-info"
                  style={{ width: `${String((share[i] ?? 0) * 100)}%` }}
                />
              </div>
              {l.unpricedTokens > 0 ? (
                <span className="text-xs text-text-muted">
                  {t("cost.unpriced", { n: f.count(l.unpricedTokens) })}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </DataPanel>
  );
};

const ESTIMATE: Record<"low" | "medium" | "high", MessageKey> = {
  low: "inbox.team.tokens.low",
  medium: "inbox.team.tokens.medium",
  high: "inbox.team.tokens.high",
};

/** The Cost screen (§1.14, §1.15): today, the last two weeks, budgets, breakdowns, estimate vs actual. */
export const Cost = ({ projectId }: { projectId: string }) => {
  const t = useT();
  const f = useFormat();
  const now = useNow();
  const state = useHqState((s) => s.connections[projectId]?.state);
  const tokens = useThemeTokens(CHART_TOKENS);
  const colours = {
    api: tokens["--accent"],
    equivalent: tokens["--info"],
    grid: tokens["--border"],
    text: tokens["--text-muted"],
  };
  if (state === undefined) {
    return <p className="text-sm text-text-muted">{t("app.loadingProject")}</p>;
  }
  const day = today(state, now);
  const total = state.costs.project;
  const limits = budgets(state, now);
  const days = daily(state, now).map((d) => ({ ...d, label: f.day(d.day) }));
  const estimate = estimateVsActual(state);
  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-4 md:grid-cols-3">
        <DataPanel title={t("cost.today")}>
          <p className="num text-2xl" data-testid="cost-today">
            {f.usd(day?.apiUsd ?? 0)}
          </p>
          {(day?.equivalentUsd ?? 0) > 0 ? (
            <p className="text-xs text-text-muted">
              {t("cost.equivalentLine", { cost: f.usd(day?.equivalentUsd ?? 0) })}
            </p>
          ) : null}
        </DataPanel>
        <DataPanel title={t("cost.total")}>
          <p className="num text-2xl" data-testid="cost-total">
            {f.usd(total?.apiUsd ?? 0)}
          </p>
          {(total?.equivalentUsd ?? 0) > 0 ? (
            <p className="text-xs text-text-muted">
              {t("cost.equivalentLine", { cost: f.usd(total?.equivalentUsd ?? 0) })}
            </p>
          ) : null}
        </DataPanel>
        <DataPanel title={t("cost.budgets")}>
          <div className="flex flex-col gap-3">
            {limits.daily === undefined && limits.project === undefined ? (
              <p className="text-sm text-text-muted">{t("cost.noBudget")}</p>
            ) : null}
            {limits.daily === undefined ? null : (
              <BudgetBar label={t("cost.budget.daily")} budget={limits.daily} daily />
            )}
            {limits.project === undefined ? null : (
              <BudgetBar label={t("cost.budget.project")} budget={limits.project} daily={false} />
            )}
          </div>
        </DataPanel>
      </div>
      <DataPanel title={t("cost.days")}>
        <p className="mb-2 text-xs text-text-muted">{t("cost.days.body")}</p>
        {/* The chart is a picture; the table below it gives screen readers every day. */}
        <div className="h-56" data-testid="cost-chart" aria-hidden="true">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart
              data={days}
              margin={{ top: 4, right: 4, bottom: 0, left: 0 }}
              accessibilityLayer={false}
            >
              <CartesianGrid stroke={colours.grid} vertical={false} />
              <XAxis dataKey="label" stroke={colours.text} fontSize={11} tickLine={false} />
              <YAxis
                stroke={colours.text}
                fontSize={11}
                tickLine={false}
                width={52}
                tickFormatter={(v: number) => f.usd(v)}
              />
              <Tooltip
                formatter={(value) => (typeof value === "number" ? f.usd(value) : String(value))}
                cursor={{ fill: colours.grid }}
                isAnimationActive={false}
                contentStyle={{
                  backgroundColor: tokens["--raised"],
                  border: `1px solid ${colours.grid}`,
                  borderRadius: 0,
                }}
                labelStyle={{ color: tokens["--text"] }}
                itemStyle={{ color: tokens["--text"] }}
              />
              <Bar
                dataKey="apiUsd"
                name={t("cost.api")}
                stackId="spend"
                fill={colours.api}
                isAnimationActive={false}
              />
              <Bar
                dataKey="equivalentUsd"
                name={t("cost.equivalent")}
                stackId="spend"
                fill={colours.equivalent}
                isAnimationActive={false}
              />
            </BarChart>
          </ResponsiveContainer>
        </div>
        <table className="sr-only">
          <caption>{t("cost.days")}</caption>
          <thead>
            <tr>
              <th scope="col">{t("cost.day")}</th>
              <th scope="col">{t("cost.api")}</th>
              <th scope="col">{t("cost.equivalent")}</th>
            </tr>
          </thead>
          <tbody>
            {days.map((d) => (
              <tr key={d.day}>
                <th scope="row">{d.label}</th>
                <td>{f.usd(d.apiUsd)}</td>
                <td>{f.usd(d.equivalentUsd)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-2 flex gap-4 text-xs text-text-muted">
          <span>
            <span className="mr-1 inline-block size-2 bg-accent" aria-hidden="true" />
            {t("cost.api")}
          </span>
          <span>
            <span className="mr-1 inline-block size-2 bg-info" aria-hidden="true" />
            {t("cost.equivalent")}
          </span>
        </p>
      </DataPanel>
      <div className="grid gap-4 lg:grid-cols-3">
        <Breakdown
          title={t("cost.perMilestone")}
          lines={perMilestone(state)}
          testId="per-milestone"
        />
        <Breakdown title={t("cost.perAgent")} lines={perAgent(state)} testId="per-agent" />
        <Breakdown title={t("cost.perModel")} lines={perModel(state)} testId="per-model" />
      </div>
      <DataPanel title={t("cost.estimate")}>
        {estimate.length === 0 ? (
          <p className="text-sm text-text-muted">{t("cost.noPlan")}</p>
        ) : (
          <table className="w-full text-left text-sm" data-testid="estimate">
            <thead className="text-xs text-text-muted">
              <tr>
                <th className="py-1 pr-4 font-normal">{t("cost.milestone")}</th>
                <th className="py-1 pr-4 font-normal">{t("cost.estimated")}</th>
                <th className="py-1 font-normal">{t("cost.used")}</th>
              </tr>
            </thead>
            <tbody>
              {estimate.map((row) => (
                <tr key={row.milestoneId} className="border-t border-border">
                  <td className="py-1.5 pr-4">
                    <span className="num text-text-muted">{row.milestoneId}</span>{" "}
                    <span lang="en">{row.title}</span>
                  </td>
                  <td className="py-1.5 pr-4">
                    {row.estimate === undefined ? "—" : t(ESTIMATE[row.estimate])}
                  </td>
                  <td className="num py-1.5">{t("cost.tokens", { n: f.count(row.tokens) })}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </DataPanel>
    </div>
  );
};
