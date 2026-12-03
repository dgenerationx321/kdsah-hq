/** A hotkey hint, drawn like a small key cap. `label` is the key's accessible name. */
export const Kbd = ({ keys, label }: { keys: string; label?: string }) => (
  <kbd
    aria-label={label}
    className="inline-flex h-5 min-w-5 items-center justify-center rounded-sm border border-border-input border-b-2 bg-raised px-1 font-mono text-xs leading-none text-text-muted"
  >
    {keys}
  </kbd>
);
