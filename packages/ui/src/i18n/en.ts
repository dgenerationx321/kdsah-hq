/** English strings. `hi.ts` must have exactly these keys (typecheck enforces it). */
export const en = {
  "app.name": "KDSah HQ",
  "app.tagline": "Your AI team's headquarters",
  "app.loading": "Opening HQ…",
  "app.screensSoon": "The screens arrive step by step; this build shows the design system.",
  "app.noToken":
    "This tab has no access key. Run npx kdsah-hq in your project folder to open HQ with one.",

  "prefs.theme": "Theme",
  "prefs.theme.system": "System",
  "prefs.theme.light": "Light",
  "prefs.theme.dark": "Dark",
  "prefs.language": "Language",
  "prefs.motion": "Reduce motion",

  "status.passed": "Passed",
  "status.failed": "Failed",
  "status.waiting": "Waiting",
  "status.working": "Working",
  "status.needsYou": "Needs you",
  "status.paused": "Paused",
  "status.stopped": "Stopped",

  "action.approve": "Approve",
  "action.sendBack": "Send back",
  "action.pause": "Pause all",
  "action.emergencyStop": "Emergency stop",
  "action.cancel": "Cancel",
  "action.close": "Close",

  "gallery.title": "Design system",
  "gallery.intro": "Every component in every state, in the current theme and language.",
  "gallery.buttons": "Buttons",
  "gallery.status": "Status",
  "gallery.panels": "Panels",
  "gallery.hud": "HUD panel",
  "gallery.hudBody": "Milestone 2 of 4, 3 agents working, $4.20 spent today",
  "gallery.data": "Data panel",
  "gallery.dataBody": "Data screens stay plain: borders, no shadow, readable numbers.",
  "gallery.fields": "Fields",
  "gallery.repoLabel": "Repository folder",
  "gallery.repoHint": "The folder that holds your project's git repository.",
  "gallery.repoPlaceholder": "D:\\code\\shopkart",
  "gallery.repoError": "No git repository in this folder. Pick the folder that has .git in it.",
  "gallery.meters": "Meters",
  "gallery.budget": "Today's budget",
  "gallery.progress": "Milestone progress",
  "gallery.keys": "Hotkeys",
  "gallery.keyNeeds": "Jump to Needs you",
  "gallery.keyOffice": "Office or dashboard",
  "gallery.dialog": "Dialog",
  "gallery.openDialog": "Try emergency stop",
  "gallery.stopTitle": "Stop every agent now?",
  "gallery.stopBody":
    "All 4 agents stop at once and the project pauses. Their work stays on their branches.",
  "gallery.tooltip": "Tooltip",
  "gallery.tooltipText": "Pauses every agent; resume any time.",
} as const;

export type MessageKey = keyof typeof en;
export type Messages = Record<MessageKey, string>;
