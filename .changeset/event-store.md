---
"@kdsah-hq/core": minor
"@kdsah-hq/daemon": minor
"@kdsah-hq/shared": minor
---

Add the append-only event store (core) with ordered subscriptions and paged reads, and its SQLite
storage adapter (daemon) with WAL, migrations for every project.db table and plain-language storage
errors. `EventStorage.readSince` now takes a page limit.
