# Contributing to Rayspay

Thank you for your interest in contributing to Rayspay!

> **TEST MODE ONLY — FAKE MONEY:** Never introduce real card numbers, real bank details, or live payment provider integrations.

## Workflow

1. Create a topic branch from `main` (for example, `feat/short-description`, `fix/short-description`, or `docs/short-description`).
2. Keep changes focused and well-scoped.
3. Open a pull request against `main` using the PR template and wait for all required checks (`Repo Hygiene` and `CodeQL`) to pass.

## Repository Hygiene Rules

- **No secrets or `.env` files:** Only `.env.example` with safe placeholder values may be tracked. Never commit `.env`, `.env.local`, private keys, or API tokens.
- **Pinned GitHub Actions:** All third-party and first-party actions in `.github/workflows/` must be pinned to a full 40-character commit SHA with a version comment.
- **Least-privilege workflows:** Keep top-level workflow permissions set to `contents: read` and grant write permissions only per job when strictly necessary.
- **Line endings & formatting:** Follow `.editorconfig` and `.gitattributes` (UTF-8, LF line endings).

## Security Reports

If you discover a security vulnerability, follow [SECURITY.md](./SECURITY.md) rather than opening a public issue.
