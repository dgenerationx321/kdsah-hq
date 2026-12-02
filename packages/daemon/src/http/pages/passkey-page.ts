/**
 * The passkey page (P1-18, decided by the user 2026-12-02): until the Phase 3 UI exists, the one screen
 * HQ serves — add the first passkey (Windows Hello, Touch ID, a security key) so agents may start
 * (ADR 0011). Static: no secret is in it. The browser token arrives in the URL fragment (`#t=…`), which
 * a browser never sends to a server, and the page uses it for the same API every client uses.
 * Hindi and English side by side, light and dark, keyboard and screen-reader friendly, no motion.
 */

export const PASSKEY_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>KDSah-HQ — Passkey / पासकी</title>
<link rel="stylesheet" href="/passkey.css">
<script src="/passkey.js" defer></script>
</head>
<body>
<main>
  <h1>KDSah-HQ</h1>
  <p class="lead">Add a passkey so your agents can start. Every approval you give later needs it.</p>
  <p class="lead" lang="hi">पासकी जोड़ें ताकि आपके एजेंट शुरू हो सकें। आगे आप जो भी मंज़ूरी देंगे, हर एक के लिए इसकी ज़रूरत होगी।</p>
  <label for="name">Name for this passkey <span lang="hi">(पासकी का नाम)</span></label>
  <input id="name" maxlength="60" value="This computer" autocomplete="off">
  <button id="add" type="button">Add passkey <span lang="hi">/ पासकी जोड़ें</span></button>
  <p id="status" role="status" aria-live="polite"></p>
  <section aria-labelledby="have">
    <h2 id="have">Passkeys <span lang="hi">/ पासकियाँ</span></h2>
    <ul id="list"><li>Loading / लोड हो रहा है</li></ul>
  </section>
</main>
</body>
</html>
`;

export const PASSKEY_CSS = `:root {
  --bg: #f7f7f5; --fg: #1d1d1b; --muted: #5c5c57; --line: #d6d6d0;
  --accent: #0b5cad; --accent-fg: #ffffff; --ok: #1e6b34; --bad: #a42a1f;
  --radius: 6px; --gap: 1rem; color-scheme: light dark;
}
@media (prefers-color-scheme: dark) {
  :root { --bg: #161615; --fg: #ececea; --muted: #a8a8a2; --line: #3a3a37;
    --accent: #6aa8ec; --accent-fg: #0d0d0c; --ok: #7ccf92; --bad: #f0877c; }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg);
  font: 16px/1.5 system-ui, "Segoe UI", "Noto Sans", "Noto Sans Devanagari", sans-serif; }
main { max-width: 36rem; margin: 3rem auto; padding: 0 var(--gap); }
h1 { font-size: 1.5rem; margin: 0 0 var(--gap); }
h2 { font-size: 1.1rem; margin: 2rem 0 0.5rem; }
.lead { color: var(--muted); margin: 0 0 0.5rem; }
label { display: block; margin-top: 1.5rem; font-weight: 600; }
input { width: 100%; margin: 0.4rem 0 var(--gap); padding: 0.6rem; font: inherit; color: var(--fg);
  background: transparent; border: 1px solid var(--line); border-radius: var(--radius); }
button { font: inherit; font-weight: 600; padding: 0.7rem 1.2rem; border: 0; border-radius: var(--radius);
  background: var(--accent); color: var(--accent-fg); cursor: pointer; }
button:disabled { opacity: 0.6; cursor: default; }
:focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
#status { min-height: 1.5rem; margin: var(--gap) 0 0; }
#status.ok { color: var(--ok); } #status.bad { color: var(--bad); }
ul { padding-left: 1.2rem; margin: 0; }
@media (prefers-reduced-motion: reduce) { * { transition: none !important; animation: none !important; } }
`;

export const PASSKEY_JS = `"use strict";
(() => {
  const token = new URLSearchParams(location.hash.slice(1)).get("t");
  // The fragment never reaches a server. Drop it from the address bar (the browser's own history may
  // still hold the first visit; the token works only until HQ restarts).
  history.replaceState(null, "", location.pathname);
  const $ = (id) => document.getElementById(id);
  const say = (text, kind) => { const s = $("status"); s.textContent = text; s.className = kind || ""; };
  const api = async (path, body) => {
    const res = await fetch(path, {
      method: body === undefined ? "GET" : "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((data.message || res.statusText) + (data.fix ? " — " + data.fix : ""));
    return data;
  };
  const fromB64 = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=")), (c) => c.charCodeAt(0));
  const toB64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, "");
  const creationOptions = (o) => PublicKeyCredential.parseCreationOptionsFromJSON
    ? PublicKeyCredential.parseCreationOptionsFromJSON(o)
    : { ...o, challenge: fromB64(o.challenge), user: { ...o.user, id: fromB64(o.user.id) },
        excludeCredentials: (o.excludeCredentials || []).map((c) => ({ ...c, id: fromB64(c.id) })) };
  const asJson = (cred) => {
    if (typeof cred.toJSON === "function") return cred.toJSON();
    const r = cred.response;
    return { id: cred.id, rawId: toB64(cred.rawId), type: cred.type,
      clientExtensionResults: cred.getClientExtensionResults(),
      authenticatorAttachment: cred.authenticatorAttachment || undefined,
      response: { clientDataJSON: toB64(r.clientDataJSON), attestationObject: toB64(r.attestationObject),
        transports: typeof r.getTransports === "function" ? r.getTransports() : undefined } };
  };
  const refresh = async () => {
    const list = $("list");
    try {
      const keys = await api("/api/passkeys");
      list.replaceChildren(...(keys.length === 0
        ? [Object.assign(document.createElement("li"), { textContent: "None yet / अभी कोई नहीं" })]
        : keys.map((k) => Object.assign(document.createElement("li"), { textContent: k.name + " — " + new Date(k.createdAt).toLocaleString() }))));
      if (keys.length > 0) {
        $("add").disabled = true;
        say("A passkey is set up; agents may start. More passkeys can be added from HQ's full screens later. / पासकी तैयार है; एजेंट शुरू हो सकते हैं। और पासकियाँ बाद में HQ की पूरी स्क्रीन से जोड़ी जा सकेंगी।", "ok");
      }
    } catch (e) { list.replaceChildren(); say("HQ said / HQ का जवाब: " + String(e.message || e), "bad"); }
  };
  const add = async () => {
    if (!window.PublicKeyCredential) { say("This browser cannot use passkeys; try Chrome, Edge, Firefox or Safari. / यह ब्राउज़र पासकी नहीं चला सकता; Chrome, Edge, Firefox या Safari आज़माएँ।", "bad"); return; }
    $("add").disabled = true;
    say("Follow your device's prompt… / अपने डिवाइस के निर्देश का पालन करें…");
    try {
      const { registrationId, options } = await api("/api/passkeys/options", {});
      const cred = await navigator.credentials.create({ publicKey: creationOptions(options) });
      await api("/api/passkeys", { registrationId, name: $("name").value.trim() || "Passkey", response: asJson(cred) });
      await refresh();
    } catch (e) {
      $("add").disabled = false;
      say(e && e.name === "NotAllowedError" ? "Cancelled or timed out; try again. / रद्द हुआ या समय निकल गया; फिर से कोशिश करें।" : "HQ said / HQ का जवाब: " + String(e.message || e), "bad");
    }
  };
  // WebAuthn accepts only the origin HQ expects (http://localhost:<port>, ADR 0011).
  if (location.hostname !== "localhost") {
    say("Open this page as localhost: run npx kdsah-hq passkeys add. / यह पेज localhost से खोलें: npx kdsah-hq passkeys add चलाएँ।", "bad");
    $("add").disabled = true;
    return;
  }
  if (!token) { say("Open this page with: npx kdsah-hq passkeys add / यह पेज npx kdsah-hq passkeys add से खोलें।", "bad"); $("add").disabled = true; return; }
  $("add").addEventListener("click", () => { void add(); });
  void refresh();
})();
`;
