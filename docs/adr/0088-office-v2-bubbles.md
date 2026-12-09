# ADR 0088: Office v2 speech bubbles and uncluttered room pills (V4)

Date: 2026-12-09 · Status: Accepted (the user's request: finish the redesign) · Follows ADR 0083 to 0085

## Context

After V1 to V3, two parts of the office still showed the old look:

- The agents' bubbles were 16 px icons, drawn where the name tags now sit, so a tag covered its bubble.
- Zoomed far out, the room pills (a fixed size on screen) overlapped each other.

## Decision

1. **Bubbles at the redesign's scale.**
   - A warm-white rounded pill with a tail toward the agent, drawn at 2x and shown at half scale.
   - Inside is the same sign as before: needs you (!), signing in (a key), a clock, stuck (?) or
     talking (…). The sign carries the meaning, never colour alone.
   - The bubble sits beside the head on its right, below the name tag, so the tag no longer covers it.
2. **Room pills never overlap.** A pill that would cover one placed before it is hidden until there is
   room again. Rooms keep their order (war room first). A hidden pill is not reported or clickable, and
   it returns on zoom-in, with the language and font repaint.

## Consequences

- The office redesign is complete: avatars, walls, floors, props, pills, light and bubbles.
- The old 16 px bubble frames stay in the atlas for the gallery and are no longer drawn in the office.
