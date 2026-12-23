# @twiggy/db

PostgreSQL / Neon persistence package for Twiggy Genie.

## Current Status (Phase 1A)

This package is initialized as a buildable TypeScript workspace package only.
No database connection, Drizzle schema, migrations, or seed script are implemented yet.

## Planned Scope (Phase 1B)

- Neon PostgreSQL client (`pg` or Neon WebSocket pool for interactive transactions)
- Drizzle ORM schema preserving raw dataset IDs (`R001`–`R120`, `D0001`–`D3000`)
- Users, dietary profiles, hashed opaque eval tokens, carts, expiring confirmations, and orders
- Idempotent seed script reading `data/raw/*.json`
