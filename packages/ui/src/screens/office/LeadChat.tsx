import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { errorText, type ErrorText } from "../../app/errors.js";
import { useFormat } from "../../app/format.js";
import { ErrorNote } from "../../app/passkey.js";
import { useT } from "../../app/prefs.js";
import { Button } from "../../components/Button.js";
import { useHq, useHqState } from "../../data/react.js";

/**
 * The user's chat with the lead (OQ-39, ADR 0089), like a messenger: the user's messages on the right
 * with a tick when sent and two when the lead has read them, the lead's answers on the left, "… is
 * replying" while the lead is on it. Enter sends, Shift+Enter starts a new line. A chat message is
 * never an approval: plan and team changes still come to the user to approve.
 */

export interface ChatMessage {
  messageId: string;
  threadId: string;
  from: "user" | "lead";
  body: string;
  at: string;
  readAt?: string;
}

interface ChatView {
  messages: ChatMessage[];
  replying: boolean;
  lead?: string;
}

/** Reads the chat again when the project changes (at most once a second), and on a retry. */
const useLeadChat = (projectId: string) => {
  const hq = useHq();
  const lastEventId = useHqState((s) => s.connections[projectId]?.lastEventId ?? 0);
  const [view, setView] = useState<ChatView>({ messages: [], replying: false });
  const [loadError, setLoadError] = useState<unknown>();
  const [retry, setRetry] = useState(0);
  const lastRead = useRef(0);
  const asked = useRef(0);
  useEffect(() => {
    const wait = Math.max(0, lastRead.current + 1000 - Date.now());
    let again: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(() => {
      lastRead.current = Date.now();
      const api = hq.api();
      if (api === undefined) return;
      const mine = (asked.current += 1);
      api.get<ChatView>(`/api/projects/${encodeURIComponent(projectId)}/lead-chat`).then(
        (v) => {
          if (mine !== asked.current) return;
          setView(v);
          setLoadError(undefined);
        },
        (e: unknown) => {
          if (mine !== asked.current) return;
          setLoadError(e);
          again = setTimeout(() => {
            setRetry((n) => n + 1);
          }, 5000);
        },
      );
    }, wait);
    // The effect owns its timers: cleared on every change and on unmount.
    return () => {
      clearTimeout(timer);
      if (again !== undefined) clearTimeout(again);
    };
  }, [hq, projectId, lastEventId, retry]);
  return { view, loadError };
};

/** Whether a time is today here (older messages show their date too). */
const sameDay = (iso: string): boolean =>
  new Date(iso).toDateString() === new Date().toDateString();

export const LeadChat = ({ projectId, leadName }: { projectId: string; leadName: string }) => {
  const t = useT();
  const f = useFormat();
  const hq = useHq();
  const { view, loadError } = useLeadChat(projectId);
  // Sent but not yet in a read from HQ: shown until HQ lists them (a read already under way when the
  // message was sent would otherwise drop it for a moment).
  const [pending, setPending] = useState<ChatMessage[]>([]);
  const listed = new Set(view.messages.map((m) => m.messageId));
  const shown = [...view.messages, ...pending.filter((m) => !listed.has(m.messageId))];
  useEffect(() => {
    setPending((p) =>
      p.some((m) => listed.has(m.messageId)) ? p.filter((m) => !listed.has(m.messageId)) : p,
    );
    // Re-run when HQ's list changes (`listed` is derived from it).
  }, [view.messages]);
  const replying = view.replying || pending.some((m) => !listed.has(m.messageId));
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<ErrorText>();
  const [wide, setWide] = useState(false);
  const log = useRef<HTMLDivElement>(null);
  const newest = shown.at(-1)?.messageId;
  /** Whether the reader is at the bottom (or close): only then a new message scrolls into view. */
  const atBottom = useRef(true);
  useEffect(() => {
    const el = log.current;
    if (el !== null && atBottom.current) el.scrollTop = el.scrollHeight;
  }, [newest, replying, wide]);

  const send = (): void => {
    const body = draft.trim();
    const api = hq.api();
    if (body === "" || sending || api === undefined) return;
    setSending(true);
    setError(undefined);
    api
      .send<{ messageId: string; threadId: string }>(
        "POST",
        `/api/projects/${encodeURIComponent(projectId)}/lead-chat`,
        { body },
      )
      .then(
        (sent) => {
          setDraft("");
          atBottom.current = true;
          // Shown at once; the next read brings the ticks and the answer.
          setPending((p) => [...p, { ...sent, from: "user", body, at: new Date().toISOString() }]);
        },
        (e: unknown) => {
          setError(errorText(t, e));
        },
      )
      .finally(() => {
        setSending(false);
      });
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    }
  };

  const name = view.lead ?? leadName;
  return (
    <section className="flex flex-col gap-2" aria-label={t("chat.title")} data-testid="lead-chat">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-medium">{t("chat.title")}</h3>
        <button
          type="button"
          className="text-xs text-text-muted underline"
          aria-expanded={wide}
          onClick={() => {
            setWide((w) => !w);
          }}
        >
          {t(wide ? "chat.smaller" : "chat.bigger")}
        </button>
      </div>
      <div
        ref={log}
        role="log"
        aria-live="polite"
        tabIndex={0}
        onScroll={(e) => {
          const el = e.currentTarget;
          atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
        className={`flex flex-col gap-2 overflow-y-auto rounded-sm border-2 border-border bg-surface p-2 ${
          wide ? "max-h-[60vh] min-h-64" : "max-h-64 min-h-32"
        }`}
      >
        {shown.length === 0 ? (
          <p className="text-xs text-text-muted">{t("chat.empty", { name })}</p>
        ) : (
          shown.map((m) => (
            <div
              key={m.messageId}
              className={`flex max-w-[85%] flex-col gap-0.5 rounded-sm px-2 py-1 text-sm ${
                m.from === "user"
                  ? "self-end border-2 border-accent bg-surface"
                  : "self-start bg-raised"
              }`}
              data-from={m.from}
            >
              <span className="sr-only">{m.from === "user" ? t("chat.you") : name}</span>
              <span className="whitespace-pre-wrap break-words">{m.body}</span>
              <span className="self-end text-[0.7rem] text-text-muted">
                <time dateTime={m.at}>{sameDay(m.at) ? f.time(m.at) : f.dateTime(m.at)}</time>
                {m.from === "user" ? (
                  <span
                    className="ml-1"
                    title={t(m.readAt === undefined ? "chat.sent" : "chat.read", { name })}
                  >
                    <span aria-hidden="true">{m.readAt === undefined ? "✓" : "✓✓"}</span>
                    <span className="sr-only">
                      {t(m.readAt === undefined ? "chat.sent" : "chat.read", { name })}
                    </span>
                  </span>
                ) : null}
              </span>
            </div>
          ))
        )}
        {replying ? (
          <p className="self-start text-xs text-text-muted">{t("chat.replying", { name })}</p>
        ) : null}
      </div>
      {loadError === undefined ? null : <ErrorNote error={errorText(t, loadError)} />}
      <div className="flex items-end gap-2">
        <label className="sr-only" htmlFor={`chat-${projectId}`}>
          {t("chat.write", { name })}
        </label>
        <textarea
          id={`chat-${projectId}`}
          rows={2}
          maxLength={4000}
          value={draft}
          placeholder={t("chat.write", { name })}
          className="min-h-10 flex-1 resize-none rounded-sm border-2 border-border bg-surface px-2 py-1 text-sm"
          onChange={(e) => {
            setDraft(e.target.value);
          }}
          onKeyDown={onKey}
        />
        <Button
          size="sm"
          variant="primary"
          disabled={sending || draft.trim() === ""}
          onClick={send}
        >
          {t("chat.send")}
        </Button>
      </div>
      <p className="text-[0.7rem] text-text-muted">{t("chat.hint")}</p>
      {error === undefined ? null : <ErrorNote error={error} />}
    </section>
  );
};
