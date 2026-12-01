# AGENTS.md — ISP Billing VPS Workflow

## Environment
- Project directory: `/opt/isp/isp-billing`.
- Runtime account: `opencode`. Do not run project tasks as root.
- PM2 applications: `isp-api` and `isp-web`, supervised by `pm2-opencode.service`.
- Reverse proxy: Nginx. OpenCode server listens on loopback and is reached from Windows through SSH forwarding.
- Previous-state snapshots: `/opt/isp/backups/pre-edit`. Archives: `/opt/isp/backups/ready`.
- Windows is a GUI/client only. Project reads, edits, builds, tests, Git, PM2, and browser automation run on the VPS.

## Safety requirements
1. Before modifying any project file, run `/home/opencode/capture_pre_edit.sh /opt/isp/isp-billing`. If it refuses because the tree is dirty, stop and inspect existing changes. Use `ALLOW_DIRTY=1` only when intentionally snapshotting those changes. Never overwrite or discard user work.
2. Never expose, print, copy, or commit `.env`, provider credentials, SSH private keys, tokens, customer records, payment records, or OTPs. Read only secret key names when needed.
3. Do not run `git commit` unless the user explicitly says `গিট কমিট` or `git commit`.
4. After implementation and verification, summarize the diff and tests, then stop and ask for commit permission.
5. After the explicit commit phrase, inspect the diff, generate a descriptive Conventional Commit message, stage and commit the reviewed changes, then run `/home/opencode/backup_previous.sh`. Confirm the archive came from the pre-edit snapshot and report its path. Do not push.
6. Do not push or deploy unless the user explicitly says `গিট পুশ` or `Git push and deploy`.
7. After the explicit push phrase, confirm the tree is clean, run `/opt/isp/isp-billing/push_and_deploy.sh`, inspect health checks, and if successful tell the user they can test. Never force-push.
8. Never run destructive Git commands, database drops, or destructive filesystem commands without specific permission.
9. Do not run `npm run db:push` unless the user separately approves the schema change and production database backup. The deploy script must stop for Prisma schema changes unless `RUN_DB_PUSH=1` is deliberately supplied after approval.
10. Do not start subagents unless the user asks.

## Implementation and verification
- Inspect related UI, API, Prisma schema, integrations, permissions, and tests before edits.
- Make the smallest change consistent with project patterns. Preserve Bengali and English support and light and dark themes where applicable.
- Run relevant typecheck, tests, and workspace builds. Do not claim checks passed unless actually run.
- Review Git status and diff for accidental files and secrets.
- Do not commit or push as part of verification.

## Debugging
Reproduce the problem and inspect code plus server logs before editing. Inspect PM2 status and logs for both apps; systemd journal logs for PM2, OpenCode, and Nginx; Nginx access and error logs; disk and memory; and kernel logs when relevant. Redact secrets and personal/customer data from outputs. Before the fix, take the required snapshot. Afterward verify and stop before commit.

## Commit message style
Use Conventional Commit prefixes such as `feat(scope):`, `fix(scope):`, `refactor(scope):`, `docs:`, and `chore:`. Describe actual changes, not planned ones.
