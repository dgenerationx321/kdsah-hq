/**
 * How dark the office is at a local time (§1.15 day / night lighting): 0 by day, up to 0.4 at night,
 * with an hour of dusk (19:00-20:00) and dawn (6:00-7:00) in between. Hours and minutes in, a shade out.
 */
export const nightShade = (hour: number, minute = 0): number => {
  const t = hour + minute / 60;
  const NIGHT = 0.4;
  if (t >= 20 || t < 6) return NIGHT;
  if (t >= 19) return NIGHT * (t - 19);
  if (t < 7) return NIGHT * (7 - t);
  return 0;
};
