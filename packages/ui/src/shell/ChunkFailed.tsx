import { useT } from "../app/prefs.js";
import { Button } from "../components/Button.js";

/** A part of the page could not load (HQ was updated while this tab stayed open): reload it. */
export const ChunkFailed = ({ reload }: { reload: () => void }) => {
  const t = useT();
  return (
    <div role="alert" className="flex flex-col items-start gap-2 text-sm">
      <p>{t("app.chunkFailed")}</p>
      <Button size="sm" onClick={reload}>
        {t("app.reload")}
      </Button>
    </div>
  );
};
