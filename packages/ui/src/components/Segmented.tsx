import { useId } from "react";

export interface SegmentedProps<T extends string> {
  label: string;
  /** null: none chosen yet (no option is checked). */
  value: T | null;
  /** `lang`: the label's own language (a language named in its own script). */
  options: readonly { value: T; label: string; lang?: string }[];
  onChange: (value: T) => void;
}

/** A small set of exclusive choices (theme, language), as a radio group the keyboard can move through. */
export const Segmented = <T extends string>({
  label,
  value,
  options,
  onChange,
}: SegmentedProps<T>) => {
  const name = useId();
  return (
    <fieldset className="flex items-center gap-2">
      <legend className="sr-only">{label}</legend>
      <span aria-hidden="true" className="text-xs text-text-muted">
        {label}
      </span>
      <div className="inline-flex rounded-sm border-2 border-border-input">
        {options.map((option) => (
          <label
            key={option.value}
            lang={option.lang}
            className={[
              // The radio is hidden, so its label shows the focus ring, offset like every other one.
              "cursor-pointer px-2.5 py-1 text-xs",
              "has-[:focus-visible]:relative has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2",
              "has-[:focus-visible]:outline-focus-ring has-[:focus-visible]:shadow-[0_0_0_4px_var(--focus-outline)]",
              option.value === value ? "bg-accent text-on-accent" : "text-text hover:bg-raised",
            ].join(" ")}
          >
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={option.value === value}
              onChange={() => {
                onChange(option.value);
              }}
              className="sr-only"
            />
            {option.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
};
