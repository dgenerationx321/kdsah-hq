import { lazy, Suspense } from "react";
import { Shell } from "./Shell.js";

/** The component gallery (a separate chunk: it never weighs on the first load). */
const Gallery = lazy(() =>
  import("../gallery/Gallery.js").then((module) => ({ default: module.Gallery })),
);

/** Routes: the gallery at `/__gallery`, the shell everywhere else (the screens replace it, P3-04). */
export const App = () =>
  window.location.pathname.startsWith("/__gallery") ? (
    <Suspense fallback={null}>
      <Gallery />
    </Suspense>
  ) : (
    <Shell />
  );
