import "./csp-safe.js";
import "@fontsource/silkscreen/400.css";
import "@fontsource-variable/geist";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/noto-sans-devanagari/400.css";
import "@fontsource/noto-sans-devanagari/600.css";
import "./index.css";
import { setNonce } from "get-nonce";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app/App.js";
import { applyPrefs, PrefsProvider } from "./app/prefs.js";
import { HqProvider } from "./data/react.js";
import { createHq } from "./data/store.js";

// The CSP allows one style element per page, by nonce: Radix's scroll lock adds it (ADR 0046).
const nonce = document.querySelector<HTMLMetaElement>('meta[name="csp-nonce"]')?.content;
if (nonce !== undefined && nonce !== "") setNonce(nonce);
const root = document.getElementById("root");
if (root === null) throw new Error("index.html has no #root");
// Theme, language and motion before the first paint (no flash of the other theme), and the saved
// language's strings before the first render (Hindi is its own chunk).
void applyPrefs().then(() => {
  createRoot(root).render(
    <StrictMode>
      <PrefsProvider>
        <HqProvider hq={createHq()}>
          <App />
        </HqProvider>
      </PrefsProvider>
    </StrictMode>,
  );
});
