---
"@kdsah-hq/core": minor
---

A pure projection view for clients (ADR 0048): seeded from a snapshot, moved forward with events by the
same projections as the daemon, reporting a divergence when the stream has a gap or an event is refused.
