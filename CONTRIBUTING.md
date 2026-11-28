# Contributing to 6DAiNAS Cloud

1. Branch from `main` using milestone branches (`milestone/01-foundation`) or scoped `feat/` / `fix/` branches.
2. Follow Conventional Commits (`feat:`, `fix:`, `docs:`, `test:`, `refactor:`, `chore:`, `ci:`) referencing GitHub issue IDs (e.g., `#15`).
3. Ensure `pnpm typecheck`, `pnpm lint`, `pnpm build`, `pnpm test`, and `cargo test` pass before opening a pull request.
4. Never commit reference installers, `.apk`/`.exe`/`.msi`/`.dmg`, private screenshots, `.env` secrets, or local database files.
