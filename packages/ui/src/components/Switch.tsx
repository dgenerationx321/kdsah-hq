import { useId } from "react";

/** An on/off setting with its label (reduce motion, sounds). */
export const Switch = ({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) => {
  const id = useId();
  return (
    <div className="inline-flex items-center gap-2">
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => {
          onChange(!checked);
        }}
        className={[
          "relative h-5 w-9 rounded-sm border-2 transition-colors duration-[var(--dur-fast)]",
          checked ? "border-accent bg-accent" : "border-border-input bg-surface",
        ].join(" ")}
      >
        <span
          aria-hidden="true"
          className={[
            "absolute top-0.5 h-3 w-3 transition-[left] duration-[var(--dur-fast)] ease-[var(--ease-enter)]",
            checked ? "left-[18px] bg-on-accent" : "left-0.5 bg-text-muted",
          ].join(" ")}
        />
      </button>
      <label htmlFor={id} className="text-xs">
        {label}
      </label>
    </div>
  );
};
