import { openEmergency, openPalette } from "../app/controls.js";
import { usePrefs } from "../app/prefs.js";
import { Button } from "../components/Button.js";

/** The visible twins of `/` and `Shift`+`Esc` (§1.15, ADR 0050): every hotkey has a button. */
export const CommandButtons = () => {
  const { t, shortcuts } = usePrefs();
  return (
    <>
      <Button
        variant="ghost"
        {...(shortcuts ? { shortcut: "/" } : {})}
        onClick={() => {
          openPalette();
        }}
      >
        {t("action.commands")}
      </Button>
      <Button
        variant="danger"
        shortcut="Shift+Escape"
        shortcutLabel={t("key.shiftEsc")}
        onClick={() => {
          openEmergency();
        }}
      >
        {t("action.emergencyStop")}
      </Button>
    </>
  );
};
