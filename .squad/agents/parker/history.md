# Parker History

## Project Context

- Project: ejemplo-transversal-starter
- Requested by: Sergio Valverde
- Initial focus: backend increments that bridge the gap between starter and target course architecture

## Learnings

- The implemented API baseline currently contains only health/version-style starter routes and wiring.
- 2026-05-31T16:55:30.679+02:00 — `main` already includes `users.password_hash`, so issue #3 could stay service-only: password hashing plus stateless JWT issuance/refresh without starting auth routes.
