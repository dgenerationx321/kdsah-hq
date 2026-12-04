import { StatusBadge, type Status } from "../components/StatusGlyph.js";
import { useHqState } from "../data/react.js";
import type { ProjectConnection } from "../data/store.js";
import type { MessageKey } from "../i18n/en.js";
import { useT } from "../app/prefs.js";

const CONNECTION: Record<ProjectConnection["status"], { status: Status; label: MessageKey }> = {
  loading: { status: "waiting", label: "conn.loading" },
  connecting: { status: "waiting", label: "conn.connecting" },
  open: { status: "passed", label: "conn.open" },
  reconnecting: { status: "paused", label: "conn.reconnecting" },
  closed: { status: "stopped", label: "conn.closed" },
  unauthorized: { status: "failed", label: "conn.unauthorized" },
  error: { status: "failed", label: "conn.error" },
};

/** The project's live link to HQ: live, reconnecting, or why it failed. */
export const ConnectionBadge = ({ projectId }: { projectId: string }) => {
  const t = useT();
  const status = useHqState((s) => s.connections[projectId]?.status ?? "loading");
  const error = useHqState((s) => s.connections[projectId]?.error);
  const shown = CONNECTION[status];
  return (
    <span data-testid="connection" title={error?.message}>
      <StatusBadge status={shown.status} label={t(shown.label)} />
    </span>
  );
};
