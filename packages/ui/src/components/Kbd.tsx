/**
 * A hotkey drawn like a small key cap. Next to a control it is decorative (`hidden`): the control names
 * the shortcut with `aria-keyshortcuts`; on its own (a list of hotkeys) it is read as text.
 */
export const Kbd = ({ keys, hidden = false }: { keys: string; hidden?: boolean }) => (
  <kbd
    aria-hidden={hidden ? true : undefined}
    className="inline-flex h-5 min-w-5 items-center justify-center rounded-sm border border-border-input border-b-2 bg-raised px-1 font-mono text-xs leading-none text-text-muted"
  >
    {keys}
  </kbd>
);
