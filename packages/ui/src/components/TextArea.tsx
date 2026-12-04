import { useId, type TextareaHTMLAttributes } from "react";

export interface TextAreaProps extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "id"> {
  label: string;
  hint?: string;
  /** What went wrong and how to fix it; marks the field invalid. */
  error?: string | undefined;
}

/** A labelled multi-line text field with an optional hint and error, wired for screen readers. */
export const TextArea = ({
  label,
  hint,
  error,
  className = "",
  rows = 3,
  ...rest
}: TextAreaProps) => {
  const id = useId();
  const hintId = hint === undefined ? undefined : `${id}-hint`;
  const errorId = error === undefined ? undefined : `${id}-error`;
  const describedBy = [errorId, hintId].filter((x) => x !== undefined).join(" ");
  return (
    <div className={`flex flex-col gap-1 ${className}`}>
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <textarea
        id={id}
        rows={rows}
        aria-invalid={error === undefined ? undefined : true}
        aria-describedby={describedBy === "" ? undefined : describedBy}
        className={[
          "rounded-sm border-2 bg-surface px-3 py-2 text-sm text-text placeholder:text-text-muted",
          error === undefined ? "border-border-input" : "border-danger",
        ].join(" ")}
        {...rest}
      />
      {error === undefined ? null : (
        <p id={errorId} className="text-xs text-danger">
          {error}
        </p>
      )}
      {hint === undefined ? null : (
        <p id={hintId} className="text-xs text-text-muted">
          {hint}
        </p>
      )}
    </div>
  );
};
