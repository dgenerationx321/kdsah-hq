import type { Achievement, Cue, Scene } from "@kdsah-hq/office/life";
import type { MessageKey } from "../../i18n/en.js";
import { playSound } from "./sound.js";

export const ACHIEVEMENT: Record<Achievement, MessageKey> = {
  firstMerge: "office.achievement.firstMerge",
  zeroFailureMilestone: "office.achievement.zeroFailureMilestone",
  hundredTasks: "office.achievement.hundredTasks",
};

/**
 * What the screen does with a scene's cues besides drawing them (ADR 0061): the sentence for screen
 * readers (milestone done, an achievement earned — each achievement said once per visit), and the
 * optional sounds (a merge; the inbox dot turning on), never during a catch-up or in a hidden tab.
 */
export const reactToCues = (options: {
  cues: readonly Cue[];
  scene: Scene;
  before: Scene | undefined;
  catchUp: boolean;
  sounds: boolean;
  said: Set<Achievement>;
  t: (key: MessageKey, vars?: Record<string, string>) => string;
}): string => {
  const { cues, scene, before, catchUp, sounds, said, t } = options;
  const words: string[] = [];
  for (const cue of cues) {
    if (cue.kind === "celebrate") words.push(t("office.milestoneDone"));
    if (cue.kind === "earned" && !said.has(cue.achievement)) {
      said.add(cue.achievement);
      words.push(t("office.earned", { name: t(ACHIEVEMENT[cue.achievement]) }));
    }
  }
  if (sounds && !catchUp && !document.hidden) {
    if (cues.some((c) => c.kind === "merged")) playSound("merged");
    else if (scene.inboxDot && before !== undefined && !before.inboxDot) playSound("needsYou");
  }
  return words.join(" ");
};
