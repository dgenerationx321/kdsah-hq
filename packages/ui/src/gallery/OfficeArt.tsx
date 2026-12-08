import { useEffect, useRef } from "react";
import {
  AVATAR_POSES,
  SCREEN_STATES,
  avatarImage,
  avatarLookOf,
  chairBackImage,
  deskLaptopImage,
  deskMonitorsImage,
  plantImage,
  type PixelImage,
  type ScreenState,
} from "@kdsah-hq/office";
import type { RoleId } from "@kdsah-hq/shared";
import { useT } from "../app/prefs.js";

/** The redesign's office art (docs/plans/p4-redesign.md R1), shown before it goes into the office. */

const SCALE = 3;

/** One pixel image, scaled up with hard edges. Decorative: the row around it carries the label. */
const Sprite = ({ image }: { image: PixelImage }) => {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (canvas === null || ctx === null || ctx === undefined) return;
    const source = document.createElement("canvas");
    source.width = image.w;
    source.height = image.h;
    source
      .getContext("2d")
      ?.putImageData(new ImageData(new Uint8ClampedArray(image.data), image.w, image.h), 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(source, 0, 0, image.w * SCALE, image.h * SCALE);
  }, [image]);
  return (
    <canvas
      ref={ref}
      aria-hidden="true"
      width={image.w * SCALE}
      height={image.h * SCALE}
      style={{ imageRendering: "pixelated" }}
    />
  );
};

/** Images drawn over one another into one picture (as the office will place them). */
const compose = (
  w: number,
  h: number,
  parts: readonly [PixelImage, number, number][],
): PixelImage => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (const [img, ox, oy] of parts) {
    for (let y = 0; y < img.h; y += 1)
      for (let x = 0; x < img.w; x += 1) {
        const si = (y * img.w + x) * 4;
        const a = (img.data[si + 3] ?? 0) / 255;
        const X = ox + x;
        const Y = oy + y;
        if (a === 0 || X < 0 || Y < 0 || X >= w || Y >= h) continue;
        const di = (Y * w + X) * 4;
        for (let k = 0; k < 3; k += 1)
          data[di + k] = Math.round((img.data[si + k] ?? 0) * a + (data[di + k] ?? 0) * (1 - a));
        data[di + 3] = Math.max(data[di + 3] ?? 0, img.data[si + 3] ?? 0);
      }
  }
  return { w, h, data };
};

/** Sample agents: every role, and looks from their ids. */
const PEOPLE: readonly [string, string, RoleId][] = [
  ["deepak", "Deepak", "lead"],
  ["kabir", "Kabir", "pm"],
  ["pooja", "Pooja", "frontend-dev"],
  ["sameer", "Sameer", "backend-dev"],
  ["ravi", "Ravi", "qa"],
  ["asha", "Asha", "security-engineer"],
  ["meera", "Meera", "reviewer"],
  ["isha", "Isha", "frontend-dev"],
];

export const OfficePeople = () => {
  const t = useT();
  return (
    <ul className="flex flex-col gap-2" data-testid="gallery-people">
      {PEOPLE.map(([id, name, role]) => {
        const look = avatarLookOf(id, role);
        return (
          <li
            key={id}
            className="flex items-end gap-1 overflow-x-auto"
            aria-label={t("gallery.person", { name, role })}
          >
            <span className="w-20 shrink-0 text-xs text-text-muted">{name}</span>
            {AVATAR_POSES.map((pose) => (
              <Sprite key={pose} image={avatarImage(look, pose)} />
            ))}
          </li>
        );
      })}
    </ul>
  );
};

/** Agents at their desks, as the office will seat them: desk, the agent from behind, the chair over it. */
const SEATED: readonly [string, RoleId, ScreenState, "monitors" | "laptop"][] = [
  ["pooja", "frontend-dev", "p3", "monitors"],
  ["sameer", "backend-dev", "on", "laptop"],
  ["ravi", "qa", "p5", "laptop"],
  ["asha", "security-engineer", "p1", "monitors"],
];

export const OfficeDesks = () => {
  const t = useT();
  return (
    <div
      className="flex flex-wrap items-end gap-3"
      data-testid="gallery-desks"
      aria-label={t("gallery.atDesks")}
    >
      {SEATED.map(([id, role, state, kind]) => (
        <Sprite
          key={id}
          image={compose(64, 80, [
            [kind === "monitors" ? deskMonitorsImage(state) : deskLaptopImage(state), 0, 0],
            [avatarImage(avatarLookOf(id, role), "sitType1"), 12, 16],
            [chairBackImage(), 12, 54],
          ])}
        />
      ))}
      <Sprite
        image={compose(64, 80, [
          [deskMonitorsImage("off"), 0, 0],
          [chairBackImage(), 8, 44],
        ])}
      />
    </div>
  );
};

export const OfficeFurniture = () => {
  const t = useT();
  return (
    <div className="flex flex-col gap-3" data-testid="gallery-furniture">
      <div className="flex flex-wrap items-end gap-2" aria-label={t("gallery.desks")}>
        {SCREEN_STATES.map((state) => (
          <Sprite key={`m-${state}`} image={deskMonitorsImage(state)} />
        ))}
      </div>
      <div className="flex flex-wrap items-end gap-2" aria-label={t("gallery.desks")}>
        {SCREEN_STATES.map((state) => (
          <Sprite key={`l-${state}`} image={deskLaptopImage(state)} />
        ))}
        <Sprite image={chairBackImage()} />
        <Sprite image={plantImage(0)} />
        <Sprite image={plantImage(1)} />
      </div>
    </div>
  );
};
