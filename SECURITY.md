# Security Policy

> **Reminder:** Rayspay operates in **TEST MODE ONLY** with **FAKE MONEY**. Never submit or test with real card numbers, real bank details, or production credentials.

## Reporting a Vulnerability

**Please do not open public GitHub issues for security vulnerabilities.**

Instead, report vulnerabilities privately through GitHub's **Private Vulnerability Reporting** feature:

1. Open the repository's **Security** tab on GitHub: `https://github.com/Yuvaraj-ui132/RaysPay/security/advisories`
2. Click **"Report a vulnerability"** (or navigate to `https://github.com/Yuvaraj-ui132/RaysPay/security/advisories/new`).
3. Include a clear description of the issue, affected component(s), reproduction steps or proof of concept, and potential impact.

## Response Times

- **Initial acknowledgment:** within **48 hours** of report submission.
- **Triage & severity assessment:** within **5 business days**.
- **Status updates & remediation plan:** provided at least **weekly** until resolved, with coordinated disclosure once a fix is ready.

## Scope & Hygiene

- Never commit `.env` files, private keys, API tokens, or real financial/PII data.
- CI enforces tracked-`.env` and secret-pattern checks on every pull request.
- All GitHub Actions workflows run with minimal `read` permissions and dependencies pinned to full commit SHAs.
