# ADR 0079: Agents react in the office: wave, hand up, celebrate, scratch, chai (redesign R4)

Date: 2026-12-09 · Status: Accepted (the user's redesign: "a PR comes, the agent stands up and waves so
the user notices") · Adds to §1.15 (event → animation) and ADR 0060 (the director)

## Context

R1 drew the reaction poses. §1.15's table already gives the moments: needs the user, gate failed,
merged, stuck, rate-limit pause. Until now the office showed most of them with a bubble only.

## Decision

The director (pure) is unchanged. The life (`render/life.ts`) picks the new frames (`OfficeFrame`):

1. **Waiting on the user.** An agent at its desk with an open item waits on the user. If the user has
   not seen that item in the Inbox (the same "seen" as the Needs you pulse, ADR 0074), the agent stands
   and waves: two frames every 350 ms, in step with everyone else waving. Once the user has seen the
   item, the agent stands still with the "!". With reduced motion it holds a still raised hand.
   - The page tells the office who waves (`setWaving`, from `unseenAgentsOf`). A change re-places
     everyone (`life.refresh`).
2. **Merged.** The PR's author jumps for joy at its desk for 2.4 s. The author comes from the scene
   before the merge, since the parcel is gone from the new one. A PR opened and merged between two
   scenes has no parcel, so nobody celebrates it.
3. **Gate failed** (the parcel flies back). The author scratches its head for 2.4 s. Both reactions play
   only for an agent already at its desk, so a reaction never walks it there from the lounge.
4. **Stuck.** It paces as before; at its desk it scratches its head.
5. **Paused** (rate limit or the project). In the lounge it sits with chai on a sofa seat. A large team
   standing on the lounge's other tiles stands.
6. The frame wanted on arrival is kept per agent, so an agent who stops waving while it walks arrives
   standing still. Typing hands skip agents who wait on the user. `stats().frames` gives each agent's frame for tests
   (`data-frames`).

## Consequences

The office says what each agent needs with motion as well as the bubble. The user's attention goes
where an item waits, and stops once they have looked.
