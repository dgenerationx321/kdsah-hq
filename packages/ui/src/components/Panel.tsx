import type { ReactNode } from "react";

/** The HUD panel: pixel-notched edge and hard ink shadow (the office and HUD only). */
export const HudPanel = ({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) => (
  <div className={`hud-panel ${className}`}>
    <div className="hud-edge">
      <div className="hud-body p-4">{children}</div>
    </div>
  </div>
);

/** A data panel: plain border, no shadow, for the readable screens. */
export const DataPanel = ({
  title,
  children,
  className = "",
}: {
  title?: ReactNode;
  children: ReactNode;
  className?: string;
}) => (
  <section className={`rounded-md border border-panel-edge bg-panel-bg p-4 ${className}`}>
    {title === undefined ? null : <h3 className="mb-3">{title}</h3>}
    {children}
  </section>
);
