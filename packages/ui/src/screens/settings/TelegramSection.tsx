import { useCallback, useEffect, useRef, useState, type SyntheticEvent } from "react";
import {
  TelegramTokenSchema,
  type TelegramPairingView,
  type TelegramStatus,
} from "@kdsah-hq/shared";
import { errorText, type ErrorText } from "../../app/errors.js";
import { ErrorNote } from "../../app/passkey.js";
import { useT } from "../../app/prefs.js";
import { Button } from "../../components/Button.js";
import { Field } from "../../components/Field.js";
import { DataPanel } from "../../components/Panel.js";
import { useHq } from "../../data/react.js";
import type { MessageKey } from "../../i18n/en.js";

/** How often the status is asked for while a pairing code waits. */
const PAIRING_POLL_MS = 1_500;

/**
 * Telegram in Settings (§1.18, ADR 0063): paste the bot token BotFather gave (it goes to the keychain
 * through `POST /api/accounts` and is never shown again), pair with a one-time code sent from the
 * user's private chat, and unpair. Telegram notifies and offers pause, resume and emergency stop only.
 */
export const TelegramSection = ({
  onStatus,
}: {
  /** Told when the bot or pairing changes (the setup wizard updates its tick). */
  onStatus?: () => void;
} = {}) => {
  const t = useT();
  const hq = useHq();
  const token = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<TelegramStatus>();
  const [pairing, setPairing] = useState<TelegramPairingView>();
  const [replacing, setReplacing] = useState(false);
  const [tokenError, setTokenError] = useState<MessageKey>();
  const [note, setNoteState] = useState<{ key: MessageKey; params?: Record<string, string> }>();
  const setNote = (key: MessageKey | undefined, params?: Record<string, string>): void => {
    setNoteState(
      key === undefined ? undefined : { key, ...(params === undefined ? {} : { params }) },
    );
  };
  // Each step replaces the button just pressed: focus moves to what comes next, so keyboard and
  // screen-reader users keep their place.
  const [focus, setFocus] = useState<"pair" | "code" | "token" | "unpair">();
  const pairButton = useRef<HTMLButtonElement>(null);
  const unpairButton = useRef<HTMLButtonElement>(null);
  const codeBox = useRef<HTMLParagraphElement>(null);
  const [error, setError] = useState<ErrorText>();
  const [busy, setBusy] = useState(false);

  const run = useCallback(
    async <T,>(work: (api: NonNullable<ReturnType<typeof hq.api>>) => Promise<T>) => {
      const api = hq.api();
      if (api === undefined) {
        setError({ lead: t("app.noToken") });
        return undefined;
      }
      setError(undefined);
      try {
        return await work(api);
      } catch (e) {
        setError(errorText(t, e));
        return undefined;
      }
    },
    [hq, t],
  );

  const refresh = useCallback(async () => {
    const next = await run((api) => api.get<TelegramStatus>("/api/telegram"));
    if (next !== undefined) setStatus(next);
    return next;
  }, [run]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Whoever shows this panel hears when the bot or the pairing changes.
  const statusKey =
    status === undefined ? "" : `${String(status.connected)}/${String(status.paired)}`;
  const told = useRef(statusKey);
  useEffect(() => {
    if (statusKey === told.current) return;
    told.current = statusKey;
    if (statusKey !== "") onStatus?.();
  }, [statusKey, onStatus]);

  useEffect(() => {
    if (focus === undefined) return;
    const target = { pair: pairButton, code: codeBox, token, unpair: unpairButton }[focus].current;
    if (target === null) return;
    target.focus();
    setFocus(undefined);
  }, [focus, status, pairing, replacing]);

  // While a code waits, ask until the chat is paired or the code runs out.
  useEffect(() => {
    if (pairing === undefined) return;
    const timer = setInterval(() => {
      void (async () => {
        const api = hq.api();
        if (api === undefined) return;
        const next = await api.get<TelegramStatus>("/api/telegram").catch(() => undefined);
        if (next === undefined) return;
        setStatus(next);
        if (next.paired) {
          setPairing(undefined);
          setNote("telegram.paired.done");
          setFocus("unpair");
        } else if (!next.pairingOpen) {
          setPairing(undefined);
          setNote("telegram.pair.expired");
          setFocus("pair");
        }
      })();
    }, PAIRING_POLL_MS);
    return () => {
      clearInterval(timer);
    };
  }, [pairing, hq]);

  const connect = async (event: SyntheticEvent): Promise<void> => {
    event.preventDefault();
    const value = token.current?.value.trim() ?? "";
    if (!TelegramTokenSchema.safeParse(value).success) {
      setTokenError("telegram.token.bad");
      token.current?.focus();
      return;
    }
    setTokenError(undefined);
    // Out of the page at once, whatever the answer.
    if (token.current !== null) token.current.value = "";
    setBusy(true);
    const done = await run((api) =>
      api.send("POST", "/api/accounts", {
        provider: "telegram",
        kind: "bot_token",
        label: "Telegram bot",
        secret: value,
      }),
    );
    if (done !== undefined) {
      setReplacing(false);
      setPairing(undefined);
      setNote("telegram.connected");
      await refresh();
      setFocus("pair");
    }
    setBusy(false);
  };

  const pair = async (): Promise<void> => {
    setBusy(true);
    setNote(undefined);
    const code = await run((api) => api.send<TelegramPairingView>("POST", "/api/telegram/pairing"));
    if (code !== undefined) {
      setPairing(code);
      // Read out at once: the code and where to send it.
      setNote("telegram.pair.announce", {
        code: code.code.split("").join(" "),
        bot: code.botUsername === undefined ? t("telegram.pair.yourBot") : `@${code.botUsername}`,
      });
      setFocus("code");
    }
    setBusy(false);
  };

  const unpair = async (): Promise<void> => {
    setBusy(true);
    const next = await run((api) => api.send<TelegramStatus>("DELETE", "/api/telegram/pairing"));
    if (next !== undefined) {
      setStatus(next);
      setNote("telegram.unpaired");
      setFocus("pair");
    }
    setBusy(false);
  };

  const bot = (name: string | undefined): string =>
    name === undefined ? t("telegram.pair.yourBot") : `@${name}`;

  const tokenForm = (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => void connect(e)}
      noValidate
      autoComplete="off"
    >
      <p className="max-w-prose text-xs text-text-muted">{t("telegram.connect.body")}</p>
      <Field
        ref={token}
        label={t("telegram.token")}
        type="password"
        spellCheck={false}
        autoComplete="off"
        hint={t("telegram.token.hint")}
        error={tokenError === undefined ? undefined : t(tokenError)}
        onChange={() => {
          setTokenError(undefined);
        }}
        className="max-w-md"
        data-testid="telegram-token"
      />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" disabled={busy}>
          {t("telegram.connect")}
        </Button>
        {replacing ? (
          <Button
            variant="ghost"
            onClick={() => {
              setReplacing(false);
              setFocus(status?.paired === true ? "unpair" : "pair");
            }}
          >
            {t("action.cancel")}
          </Button>
        ) : null}
      </div>
    </form>
  );

  return (
    <DataPanel title={t("telegram.title")}>
      <div className="flex flex-col gap-4" data-testid="telegram">
        <p className="max-w-prose text-xs text-text-muted">{t("telegram.body")}</p>
        {status === undefined ? (
          error === undefined ? (
            <p className="text-sm text-text-muted">{t("telegram.loading")}</p>
          ) : null
        ) : !status.connected || replacing ? (
          <>
            {replacing ? (
              <p className="max-w-prose text-xs text-accent">{t("telegram.replace.body")}</p>
            ) : null}
            {tokenForm}
          </>
        ) : status.paired ? (
          <div className="flex flex-col gap-3">
            <p className="text-sm">{t("telegram.paired", { bot: bot(status.botUsername) })}</p>
            <div className="flex flex-wrap gap-2">
              <Button ref={unpairButton} disabled={busy} onClick={() => void unpair()}>
                {t("telegram.unpair")}
              </Button>
              <Button
                variant="ghost"
                onClick={() => {
                  setReplacing(true);
                  setFocus("token");
                  setNote(undefined);
                }}
              >
                {t("telegram.replace")}
              </Button>
            </div>
          </div>
        ) : pairing === undefined ? (
          <div className="flex flex-col gap-3">
            <p className="max-w-prose text-xs text-text-muted">{t("telegram.pair.body")}</p>
            <div className="flex flex-wrap gap-2">
              <Button
                ref={pairButton}
                variant="primary"
                disabled={busy}
                onClick={() => void pair()}
              >
                {t("telegram.pair")}
              </Button>
              <Button
                variant="ghost"
                onClick={() => {
                  setReplacing(true);
                  setFocus("token");
                  setNote(undefined);
                }}
              >
                {t("telegram.replace")}
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-3" data-testid="telegram-pairing">
            <p className="text-sm">{t("telegram.pair.code", { bot: bot(pairing.botUsername) })}</p>
            <p
              className="w-fit rounded-sm border-2 border-accent px-4 py-2 font-display text-2xl tracking-[0.3em]"
              ref={codeBox}
              tabIndex={-1}
              data-testid="telegram-code"
              lang="en"
            >
              {pairing.code}
            </p>
            {pairing.botUsername === undefined ? null : (
              <a
                className="w-fit text-sm text-accent underline underline-offset-2"
                href={`https://t.me/${encodeURIComponent(pairing.botUsername)}?start=${encodeURIComponent(pairing.code)}`}
                target="_blank"
                rel="noreferrer noopener"
              >
                {t("telegram.pair.open")}
              </a>
            )}
            <p className="text-xs text-text-muted" aria-live="polite">
              {t("telegram.pair.waiting")}
            </p>
          </div>
        )}
        <p className="text-xs text-text-muted">{t("telegram.off")}</p>
        <p role="status" className="text-xs text-text-muted">
          {note === undefined ? "" : t(note.key, note.params)}
        </p>
        {error === undefined ? null : <ErrorNote error={error} alert />}
      </div>
    </DataPanel>
  );
};
