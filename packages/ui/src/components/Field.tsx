import { useId, type InputHTMLAttributes, type Ref } from "react";

export interface FieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "id"> {
  label: string;
  hint?: string;
  /** What went wrong and how to fix it; marks the input invalid. */
  error?: string | undefined;
  /** The input itself (a secret is read from it, never kept in state). */
  ref?: Ref<HTMLInputElement>;
}

/** A labelled text input with an optional hint and error, wired for screen readers. */
export const Field = ({ label, hint, error, className = "", ...rest }: FieldProps) => {
  const id = useId();
  const hintId = hint === undefined ? undefined : `${id}-hint`;
  const errorId = error === undefined ? undefined : `${id}-error`;
  const describedBy = [errorId, hintId].filter((x) => x !== undefined).join(" ");
  return (
    <div className={`flex flex-col gap-1 ${className}`}>
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <input
        id={id}
        aria-invalid={error === undefined ? undefined : true}
        aria-describedby={describedBy === "" ? undefined : describedBy}
        className={[
          "h-10 rounded-sm border-2 bg-surface px-3 text-sm text-text placeholder:text-text-muted",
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
