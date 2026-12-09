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
          if (mine === asked.current) setLoadError(e);
          setTimeout(() => {
            setRetry((n) => n + 1);
          }, 5000);
        },
      );
    }, wait);
    return () => {
      clearTimeout(timer);
    };
  }, [hq, projectId, lastEventId, retry]);
  return { view, setView, loadError };
};

export const LeadChat = ({ projectId, leadName }: { projectId: string; leadName: string }) => {
  const t = useT();
  const f = useFormat();
  const hq = useHq();
  const { view, setView, loadError } = useLeadChat(projectId);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<ErrorText>();
  const [wide, setWide] = useState(false);
  const log = useRef<HTMLDivElement>(null);
  const count = view.messages.length;
  // The newest message in view, like any messenger.
  useEffect(() => {
    const el = log.current;
    if (el !== null) el.scrollTop = el.scrollHeight;
  }, [count, view.replying, wide]);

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
          // Shown at once; the next read brings the ticks and the answer.
          setView((v) => ({
            ...v,
            replying: true,
            messages: [
              ...v.messages,
              { ...sent, from: "user", body, at: new Date().toISOString() },
            ],
          }));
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
        className={`flex flex-col gap-2 overflow-y-auto rounded-sm border-2 border-border bg-surface p-2 ${
          wide ? "max-h-[60vh] min-h-64" : "max-h-64 min-h-32"
        }`}
      >
        {count === 0 ? (
          <p className="text-xs text-text-muted">{t("chat.empty", { name })}</p>
        ) : (
          view.messages.map((m) => (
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
                <time dateTime={m.at}>{f.time(m.at)}</time>
                {m.from === "user" ? (
                  <span
                    className="ml-1"
                    aria-label={t(m.readAt === undefined ? "chat.sent" : "chat.read", { name })}
                    title={t(m.readAt === undefined ? "chat.sent" : "chat.read", { name })}
                  >
                    {m.readAt === undefined ? "✓" : "✓✓"}
                  </span>
                ) : null}
              </span>
            </div>
          ))
        )}
        {view.replying ? (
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
