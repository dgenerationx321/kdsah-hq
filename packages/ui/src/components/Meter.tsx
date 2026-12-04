/**
 * Progress or spend against a limit, as pixel blocks (12 cells), with its label and value in words. At
 * `warnAt` (a share, e.g. 0.8 for the budget warning) the filled cells turn danger-coloured.
 */
export const Meter = ({
  label,
  value,
  max,
  valueText,
  warnAt,
  ariaLabel,
}: {
  label: string;
  /** The meter's accessible name when the visible label alone is ambiguous (several on a page). */
  ariaLabel?: string;
  value: number;
  max: number;
  /** The value as a person reads it ("$4.20 of $10"). */
  valueText: string;
  warnAt?: number;
}) => {
  const share = max <= 0 ? 0 : Math.min(1, Math.max(0, value / max));
  const filled = Math.round(share * 12);
  const warn = warnAt !== undefined && share >= warnAt;
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-baseline justify-between gap-4 text-xs">
        <span>{label}</span>
        <span className="num text-text-muted">{valueText}</span>
      </div>
      <div
        role="meter"
        aria-label={ariaLabel ?? label}
        aria-valuemin={0}
        aria-valuemax={max}
        // Within the range ARIA allows; the real amount (an overrun too) is in the value text.
        aria-valuenow={Math.min(Math.max(value, 0), max)}
        aria-valuetext={valueText}
        className="grid grid-cols-12 gap-0.5"
      >
        {Array.from({ length: 12 }, (_, i) => (
          <span
            key={i}
            className={[
              "h-2",
              i < filled
                ? warn
                  ? "bg-danger"
                  : "bg-ok"
                : "bg-raised outline outline-1 outline-border",
            ].join(" ")}
          />
        ))}
      </div>
    </div>
  );
};
