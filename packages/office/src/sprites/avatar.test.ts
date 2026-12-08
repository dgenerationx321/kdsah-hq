import { describe, expect, it } from "vitest";
import {
  ACCESSORIES,
  AVATAR_H,
  HAIR_STYLES,
  AVATAR_POSES,
  AVATAR_W,
  avatarImage,
  avatarLookOf,
  type AvatarLook,
} from "./avatar.js";
import {
  CHAIR_H,
  CHAIR_W,
  DESK_H,
  DESK_W,
  PLANT_H,
  PLANT_W,
  SCREEN_STATES,
  chairBackImage,
  deskLaptopImage,
  deskMonitorsImage,
  plantImage,
} from "./furniture.js";
import type { PixelImage } from "./image.js";
import { INK } from "./palette.js";

const filled = (img: PixelImage): number => {
  let n = 0;
  for (let i = 3; i < img.data.length; i += 4) if ((img.data[i] ?? 0) > 0) n += 1;
  return n;
};
const at = (img: PixelImage, x: number, y: number): number[] =>
  Array.from(img.data.slice((y * img.w + x) * 4, (y * img.w + x) * 4 + 4));

describe("office people at 40×60 (redesign R1)", () => {
  it("draws every pose of every look at 40×60, inside the frame, never touching its edges", () => {
    const base = avatarLookOf("pooja", "frontend-dev");
    const looks = HAIR_STYLES.flatMap((style) =>
      ACCESSORIES.map((accessory): AvatarLook => ({ ...base, style, accessory })),
    );
    for (const look of looks)
      for (const pose of AVATAR_POSES) {
        const img = avatarImage(look, pose);
        expect([img.w, img.h]).toEqual([AVATAR_W, AVATAR_H]);
        expect(filled(img)).toBeGreaterThan(300);
        for (let y = 0; y < img.h; y += 1) {
          expect(at(img, 0, y)[3], `${look.style}/${look.accessory} ${pose}: left edge`).toBe(0);
          expect(
            at(img, img.w - 1, y)[3],
            `${look.style}/${look.accessory} ${pose}: right edge`,
          ).toBe(0);
        }
        for (let x = 0; x < img.w; x += 1) {
          expect(at(img, x, 0)[3], `${look.style}/${look.accessory} ${pose}: top edge`).toBe(0);
          expect(
            at(img, x, img.h - 1)[3],
            `${look.style}/${look.accessory} ${pose}: bottom edge`,
          ).toBe(0);
        }
      }
  });

  it("outlines every figure in ink", () => {
    const img = avatarImage(avatarLookOf("deepak", "lead"), "down");
    let ink = 0;
    for (let i = 0; i < img.data.length; i += 4)
      if (img.data[i] === INK[0] && img.data[i + 1] === INK[1] && img.data[i + 2] === INK[2])
        ink += 1;
    expect(ink).toBeGreaterThan(60);
  });

  it("gives an agent the same look every time, and different agents different looks", () => {
    expect(avatarLookOf("sameer", "backend-dev")).toEqual(avatarLookOf("sameer", "backend-dev"));
    const ids = [
      "deepak",
      "pooja",
      "sameer",
      "ravi",
      "asha",
      "meera",
      "kabir",
      "isha",
      "arjun",
      "neha",
    ];
    const key = (l: AvatarLook) => `${l.skin.join()}|${l.hair.join()}|${l.style}|${l.accessory}`;
    expect(new Set(ids.map((id) => key(avatarLookOf(id, "frontend-dev")))).size).toBeGreaterThan(7);
  });

  it("dresses each role in its own colours (the outfit, never a status)", () => {
    const a = avatarLookOf("x", "qa");
    const b = avatarLookOf("x", "reviewer");
    expect(a.shirt).not.toEqual(b.shirt);
    expect(a.skin).toEqual(b.skin);
  });

  it("changes the picture between the frames of a motion", () => {
    const look = avatarLookOf("ravi", "qa");
    const differ = (p: Parameters<typeof avatarImage>[1], q: Parameters<typeof avatarImage>[1]) => {
      const other = avatarImage(look, q).data;
      return avatarImage(look, p).data.some((v, i) => v !== other[i]);
    };
    expect(differ("downWalk1", "downWalk2")).toBe(true);
    expect(differ("wave1", "wave2")).toBe(true);
    expect(differ("sitType1", "sitType2")).toBe(true);
    expect(differ("down", "celebrate")).toBe(true);
  });
});

describe("office furniture (redesign R1)", () => {
  it("draws desks in every screen state, the chair and the plants at their sizes", () => {
    for (const state of SCREEN_STATES) {
      for (const img of [deskMonitorsImage(state), deskLaptopImage(state)]) {
        expect([img.w, img.h]).toEqual([DESK_W, DESK_H]);
        expect(filled(img)).toBeGreaterThan(400);
      }
    }
    expect([chairBackImage().w, chairBackImage().h]).toEqual([CHAIR_W, CHAIR_H]);
    for (const v of [0, 1]) expect([plantImage(v).w, plantImage(v).h]).toEqual([PLANT_W, PLANT_H]);
  });

  it("shows a task's progress on the screens: more fifths, more of the bar", () => {
    const marigold = (img: PixelImage): number => {
      let n = 0;
      for (let i = 0; i < img.data.length; i += 4)
        if (img.data[i] === 0xf2 && img.data[i + 1] === 0xa5 && img.data[i + 2] === 0x3a) n += 1;
      return n;
    };
    expect(marigold(deskLaptopImage("p4"))).toBeGreaterThan(marigold(deskLaptopImage("p1")));
    expect(marigold(deskLaptopImage("p0"))).toBe(0);
  });
});
