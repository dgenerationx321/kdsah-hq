import { useRef, useState } from "react";
import type { MilestoneReviewRow, SpecRow } from "@kdsah-hq/shared";
import { errorText, type ErrorText } from "../app/errors.js";
import { useFormat } from "../app/format.js";
import { ErrorNote } from "../app/passkey.js";
import { useT } from "../app/prefs.js";
import { Link, projectPath } from "../app/router.js";
import { Button } from "../components/Button.js";
import { Field } from "../components/Field.js";
import { DataPanel } from "../components/Panel.js";
import { StatusBadge, type Status } from "../components/StatusGlyph.js";
import { TextArea } from "../components/TextArea.js";
import { useHq, useHqState } from "../data/react.js";
import type { ProjectState } from "../data/selectors.js";
import type { MessageKey } from "../i18n/en.js";
import { LongText, ReadState, useRead } from "./inbox/parts.js";
import {
  listProblem,
  pastedDoc,
  readFile,
  sizeOf,
  uploadClosed,
  UPLOAD_LIMITS,
  type Refusal,
  type UploadDoc,
} from "./prd/upload.js";

type SpecStatus = SpecRow["status"];

const SPEC_STATUS: Record<SpecStatus, { status: Status; label: MessageKey }> = {
  none: { status: "waiting", label: "prd.spec.none" },
  waiting: { status: "needsYou", label: "prd.spec.waiting" },
  sent_back: { status: "working", label: "prd.spec.sentBack" },
  approved: { status: "passed", label: "prd.spec.approved" },
};

const REFUSED: Record<Refusal, MessageKey> = {
  kind: "prd.refused.kind",
  empty: "prd.refused.empty",
  tooLarge: "prd.refused.tooLarge",
  unreadable: "prd.refused.unreadable",
};

/** Documents for the lead (§1.8, ADR 0039): files and pasted text, checked here, sent together. */
const AddDocuments = ({ projectId, state }: { projectId: string; state: ProjectState }) => {
  const t = useT();
  const f = useFormat();
  const hq = useHq();
  const fileInput = useRef<HTMLInputElement>(null);
  const [docs, setDocs] = useState<UploadDoc[]>([]);
  const [refused, setRefused] = useState<string[]>([]);
  const [pasteName, setPasteName] = useState("");
  const [pasteText, setPasteText] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<number>();
  const [error, setError] = useState<ErrorText>();
  const closed = uploadClosed(state.spec.current?.status);
  const problem = listProblem(docs);

  const choose = async (files: FileList | null): Promise<void> => {
    if (files === null) return;
    const read = await Promise.all([...files].map((file) => readFile(file)));
    setDocs((d) => [...d, ...read.flatMap((r) => ("doc" in r ? [r.doc] : []))]);
    setRefused(
      read.flatMap((r) => ("refused" in r ? [t(REFUSED[r.refused], { name: r.name })] : [])),
    );
    setSent(undefined);
    if (fileInput.current !== null) fileInput.current.value = "";
  };

  const addPaste = (): void => {
    const doc = pastedDoc(pasteName, pasteText, t("prd.paste.defaultName"));
    if (doc === undefined) return;
    setDocs([...docs, doc]);
    setPasteName("");
    setPasteText("");
    setSent(undefined);
  };

  const send = async (): Promise<void> => {
    const api = hq.api();
    if (api === undefined || problem !== undefined) return;
    setBusy(true);
    setError(undefined);
    try {
      await api.send("POST", `/api/projects/${encodeURIComponent(projectId)}/prd`, {
        documents: docs,
      });
      setSent(docs.length);
      // Only what was sent leaves the list.
      const sentDocs = new Set(docs);
      setDocs((d) => d.filter((doc) => !sentDocs.has(doc)));
      setRefused([]);
    } catch (e) {
      setError(errorText(t, e));
    } finally {
      setBusy(false);
    }
  };

  if (closed !== undefined) {
    return (
      <DataPanel title={t("prd.add.title")}>
        <p className="max-w-prose text-sm text-text-muted" data-testid="upload-closed">
          {t(closed === "waiting" ? "prd.closed.waiting" : "prd.closed.approved")}
        </p>
        {closed === "waiting" && state.spec.current?.actionId !== undefined ? (
          <Link
            href={projectPath(projectId, "inbox")}
            className="mt-2 inline-block text-sm underline underline-offset-4"
          >
            {t("prd.toInbox")}
          </Link>
        ) : null}
      </DataPanel>
    );
  }

  return (
    <DataPanel title={t("prd.add.title")}>
      <div className="flex flex-col gap-4">
        <p className="max-w-prose text-sm text-text-muted">
          {t("prd.add.body", { max: UPLOAD_LIMITS.maxDocuments })}
        </p>
        <div className="flex flex-col gap-1">
          <label htmlFor="prd-files" className="text-sm font-medium">
            {t("prd.files")}
          </label>
          <input
            id="prd-files"
            ref={fileInput}
            type="file"
            multiple
            disabled={busy}
            accept=".md,.markdown,.txt,.pdf,text/markdown,text/plain,application/pdf"
            className="text-sm file:mr-3 file:h-9 file:rounded-sm file:border-2 file:border-border-input file:bg-surface file:px-3 file:text-sm file:text-text"
            onChange={(e) => void choose(e.target.files)}
          />
          <p className="text-xs text-text-muted">{t("prd.files.hint")}</p>
        </div>
        <div className="flex flex-col gap-2">
          <Field
            label={t("prd.paste.name")}
            value={pasteName}
            maxLength={UPLOAD_LIMITS.maxName}
            placeholder={t("prd.paste.defaultName")}
            onChange={(e) => {
              setPasteName(e.target.value);
            }}
          />
          <TextArea
            label={t("prd.paste.text")}
            rows={5}
            value={pasteText}
            onChange={(e) => {
              setPasteText(e.target.value);
            }}
          />
          <div>
            <Button size="sm" disabled={pasteText.trim() === "" || busy} onClick={addPaste}>
              {t("prd.paste.add")}
            </Button>
          </div>
        </div>
        {refused.length === 0 ? null : (
          <ul className="flex flex-col gap-1 text-sm text-danger" role="alert">
            {refused.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        )}
        {docs.length === 0 ? null : (
          <ul className="flex flex-col" data-testid="upload-list">
            {docs.map((doc, i) => (
              <li
                key={`${doc.name}-${String(i)}`}
                className="flex flex-wrap items-center gap-3 border-b border-border py-2 text-sm last:border-b-0"
              >
                <span className="min-w-0 flex-1 truncate font-medium">{doc.name}</span>
                <span className="text-xs text-text-muted">{t(`prd.kind.${doc.kind}`)}</span>
                <span className="num text-xs text-text-muted">{f.bytes(sizeOf(doc))}</span>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  aria-label={t("prd.remove", { name: doc.name })}
                  onClick={() => {
                    setDocs(docs.filter((_, j) => j !== i));
                  }}
                >
                  {t("prd.removeShort")}
                </Button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-col gap-2">
          <div>
            <Button
              variant="primary"
              disabled={problem !== undefined || busy}
              aria-busy={busy}
              onClick={() => void send()}
            >
              {t("prd.send", { n: docs.length })}
            </Button>
          </div>
          <div role="status" className="min-h-5 text-sm">
            {problem === "tooMany" ? (
              <p className="text-danger">{t("prd.tooMany", { max: UPLOAD_LIMITS.maxDocuments })}</p>
            ) : problem === "tooLarge" ? (
              <p className="text-danger">{t("prd.tooLarge")}</p>
            ) : sent !== undefined ? (
              <p className="text-ok">{t("prd.sent", { n: sent })}</p>
            ) : null}
          </div>
          {error === undefined ? null : <ErrorNote error={error} alert />}
        </div>
      </div>
    </DataPanel>
  );
};

/** The lead's spec (approval 1): its state, the text, the questions, the inputs and, once approved, the answers. */
const Spec = ({ projectId, state }: { projectId: string; state: ProjectState }) => {
  const t = useT();
  const current = state.spec.current;
  const status = current?.status ?? "none";
  const read = useRead<SpecRow & { markdown?: string; answers?: string }>(
    current?.path === undefined
      ? undefined
      : // Read again when the version or its state changes (sent back, approved).
        `/api/projects/${encodeURIComponent(projectId)}/spec?v=${String(current.version)}-${status}`,
  );
  const shown = SPEC_STATUS[status];
  return (
    <DataPanel title={t("prd.spec.title")}>
      <div className="flex flex-col gap-4" data-testid="spec">
        <div className="flex flex-wrap items-center gap-3">
          <StatusBadge status={shown.status} label={t(shown.label)} />
          {current === undefined || current.version === 0 ? null : (
            <span className="num text-xs text-text-muted">
              {t("prd.spec.version", { n: current.version })}
            </span>
          )}
          {status === "waiting" ? (
            <Link
              href={projectPath(projectId, "inbox")}
              className="text-sm underline underline-offset-4"
            >
              {t("prd.toInbox")}
            </Link>
          ) : null}
        </div>
        {current === undefined || current.inputs.length === 0 ? (
          <p className="text-sm text-text-muted">{t("prd.inputs.none")}</p>
        ) : (
          <div className="flex flex-col gap-1">
            <h4 className="text-sm font-medium">{t("prd.inputs.title")}</h4>
            <ul className="flex flex-col gap-0.5 text-sm" data-testid="inputs">
              {current.inputs.map((input) => (
                <li key={input.path} className="flex gap-3">
                  <span className="num">{input.path.replace(/^input\//u, "")}</span>
                  <span className="text-xs text-text-muted">{t(`prd.kind.${input.source}`)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {current?.path === undefined ? null : (
          <ReadState read={read}>
            {(spec) => (
              <div className="flex flex-col gap-4">
                {spec.markdown === undefined ? null : (
                  <LongText text={spec.markdown} label={t("prd.spec.text")} />
                )}
                {spec.questions.length === 0 ? null : (
                  <div className="flex flex-col gap-1">
                    <h4 className="text-sm font-medium">{t("prd.spec.questions")}</h4>
                    <ul className="flex flex-col gap-1 text-sm">
                      {spec.questions.map((q) => (
                        <li key={q.id}>
                          <span className="num text-text-muted">{q.id}</span>{" "}
                          <span lang="en">{q.question}</span>{" "}
                          <span className="text-text-muted">
                            {t("inbox.spec.default", { value: q.suggestedDefault })}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {spec.answers === undefined ? null : (
                  <div className="flex flex-col gap-1" data-testid="answers">
                    <h4 className="text-sm font-medium">{t("prd.answers")}</h4>
                    <LongText text={spec.answers} label={t("prd.answers")} />
                  </div>
                )}
              </div>
            )}
          </ReadState>
        )}
      </div>
    </DataPanel>
  );
};

const REVIEW_STATUS: Record<MilestoneReviewRow["status"], { status: Status; label: MessageKey }> = {
  ready: { status: "working", label: "prd.review.ready" },
  waiting: { status: "needsYou", label: "prd.review.waiting" },
  sent_back: { status: "working", label: "prd.review.sentBack" },
  approved: { status: "passed", label: "prd.review.approved" },
};

/** One milestone's review, read in full on request. */
const Review = ({
  projectId,
  milestoneId,
  title,
  row,
}: {
  projectId: string;
  milestoneId: string;
  title: string;
  row: ProjectState["milestoneReviews"][string];
}) => {
  const t = useT();
  const [open, setOpen] = useState(false);
  const read = useRead<{ markdown: string }>(
    open && row.path !== undefined
      ? `/api/projects/${encodeURIComponent(projectId)}/milestones/${encodeURIComponent(milestoneId)}/review?v=${String(row.version)}`
      : undefined,
  );
  const shown = REVIEW_STATUS[row.status];
  return (
    <li className="flex flex-col gap-2 border-b border-border py-3 last:border-b-0">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span className="num text-text-muted">{milestoneId}</span>
        <span className="font-medium" lang="en">
          {title}
        </span>
        <StatusBadge status={shown.status} label={t(shown.label)} />
        {row.path === undefined ? null : (
          <Button
            size="sm"
            aria-expanded={open}
            onClick={() => {
              setOpen(!open);
            }}
          >
            {t(open ? "prd.review.hide" : "prd.review.read")}
          </Button>
        )}
        {row.status === "waiting" ? (
          <Link href={projectPath(projectId, "inbox")} className="underline underline-offset-4">
            {t("prd.toInbox")}
          </Link>
        ) : null}
      </div>
      {open ? (
        <ReadState read={read}>
          {(r) => <LongText text={r.markdown} label={t("prd.review.text", { id: milestoneId })} />}
        </ReadState>
      ) : null}
    </li>
  );
};

/** Milestone reviews (approval 4, ADR 0040), in plan order. */
const Reviews = ({ projectId, state }: { projectId: string; state: ProjectState }) => {
  const t = useT();
  const rows = Object.values(state.milestoneReviews).sort(
    (a, b) =>
      (state.milestones[a.milestoneId]?.position ?? 0) -
      (state.milestones[b.milestoneId]?.position ?? 0),
  );
  return (
    <DataPanel title={t("prd.reviews.title")}>
      {rows.length === 0 ? (
        <p className="text-sm text-text-muted">{t("prd.reviews.none")}</p>
      ) : (
        <ul data-testid="reviews">
          {rows.map((row) => (
            <Review
              key={row.milestoneId}
              projectId={projectId}
              milestoneId={row.milestoneId}
              title={state.milestones[row.milestoneId]?.title ?? row.milestoneId}
              row={row}
            />
          ))}
        </ul>
      )}
    </DataPanel>
  );
};

/** The PRD screen (§1.8, §1.15): what the lead works from, its spec, the answers and milestone reviews. */
export const Prd = ({ projectId }: { projectId: string }) => {
  const t = useT();
  const state = useHqState((s) => s.connections[projectId]?.state);
  if (state === undefined) {
    return <p className="text-sm text-text-muted">{t("app.loadingProject")}</p>;
  }
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <div className="flex flex-col gap-4">
        <AddDocuments projectId={projectId} state={state} />
        <Reviews projectId={projectId} state={state} />
      </div>
      <Spec projectId={projectId} state={state} />
    </div>
  );
};
