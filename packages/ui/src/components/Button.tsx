import type { ButtonHTMLAttributes, Ref } from "react";
import { Kbd } from "./Kbd.js";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";

const VARIANT: Record<ButtonVariant, string> = {
  // The one call to action: marigold with a hard ink shadow that the press closes, like a game key.
  primary:
    "bg-accent text-on-accent shadow-[2px_2px_0_var(--shadow)] active:translate-x-[2px] active:translate-y-[2px] active:shadow-none",
  danger:
    "bg-danger text-on-danger shadow-[2px_2px_0_var(--shadow)] active:translate-x-[2px] active:translate-y-[2px] active:shadow-none",
  secondary: "border-2 border-border-input bg-surface text-text hover:bg-raised",
  ghost: "text-text hover:bg-raised",
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: "sm" | "md";
  /** React 19 passes `ref` as a prop: a dialog focuses its Cancel button with it. */
  ref?: Ref<HTMLButtonElement>;
  /** The button's hotkey (e.g. "A", "Shift+Escape"): shown as a key cap and announced as a shortcut. */
  shortcut?: string;
  /** How the key cap reads ("A", "Shift Esc"); the shortcut itself by default. */
  shortcutLabel?: string;
}

/** A button. Text comes from the caller (translated); the label says exactly what happens. */
export const Button = ({
  variant = "secondary",
  size = "md",
  shortcut,
  shortcutLabel,
  className = "",
  children,
  type = "button",
  ...rest
}: ButtonProps) => (
  <button
    type={type}
    className={[
      "inline-flex items-center gap-2 rounded-sm font-medium select-none",
      "transition-[transform,box-shadow,background-color] duration-[var(--dur-fast)] ease-[var(--ease-enter)]",
      "disabled:cursor-not-allowed disabled:opacity-50 disabled:shadow-none disabled:translate-0",
      size === "sm" ? "h-8 px-3 text-xs" : "h-10 px-4 text-sm",
      VARIANT[variant],
      className,
    ].join(" ")}
    aria-keyshortcuts={shortcut}
    {...rest}
  >
    {children}
    {shortcut === undefined ? null : <Kbd keys={shortcutLabel ?? shortcut} hidden />}
  </button>
);
