# Launch status

Where the project stands against [30. Production Readiness Checklist](30-production-readiness-checklist.md), as of 17 December 2026. **The system is not ready for real student data or real money yet.** This page says what is left and who has to do it.

## Done and checked

| Checklist item | Evidence |
|---|---|
| Permission tests for all roles | Integration suite, including a test that fails if any endpoint is added without a permission rule (`rbac.test.ts`) |
| Dependency audit | `pnpm audit --prod --audit-level high` |
| Secret scan of the repository | No keys or passwords in tracked files; only local development placeholders in `.env.example` |
| Automated accessibility checks | axe runs inside the end-to-end tests on staff, parent and public screens |
| A backup can be restored | `node infra/backup/restore-drill.mjs`, passed 17 Dec 2026: all 205 tables identical after restore. See [runbooks/backup-and-restore.md](runbooks/backup-and-restore.md) |
| Minimum-version endpoint for the app | Integration test in `mobile.test.ts` |

## Needs the school

| Item | What is needed |
|---|---|
| User acceptance | Principal, Accountant and Admission Officer try their own work in the system and sign off |
| Opening data | Student, guardian and staff records; opening fee balances; the last used receipt and admission numbers |
| Fees and accounts | Accountant approves the chart of accounts and fee heads; one month run in parallel with the current books |
| Payroll | PF, ESI, professional tax and TDS rules; one month run in parallel with the current payroll |
| Privacy | Privacy notice and parental consent wording approved by a lawyer; retention periods; who decides what in a data breach |
| Operations | Two named people who can run the system and respond to an incident |

## Needs an account, a key or a device

| Item | What is needed |
|---|---|
| Servers, scheduled backups, alarms, off-site copies | An AWS account (design is in `infra/aws/staging.md`) |
| Online fee payment | Razorpay keys, then one real small payment and refund |
| Email | A Resend key and a domain with SPF, DKIM and DMARC set up |
| SMS (login codes, absence alerts, emergency alerts) | An SMS provider and DLT-approved templates. Until then no SMS is sent |
| Push notifications | A Firebase project and Apple and Google developer accounts |
| Card and fingerprint readers | The actual readers, to build and test the bridge to them |
| AI summaries | A chosen provider and a decision on what may be sent to it |

## Needs more engineering

| Item | State |
|---|---|
| Mobile app for Android and iPhone | Not written. The server side for it exists |
| Data import from the school's current records | Students, guardians and staff: built (Import data screen), not yet tried with the school's real files. Opening fee balances: not built |
| Load testing against the targets in doc 30 | Not done |
| Independent penetration test | Not done; needs an outside firm |
| Rollback rehearsal for a release | Not done; needs the servers |
| User guides and staff training material | Not written |
| CAPTCHA on the public enquiry form | Not added; the form has a rate limit and a honeypot field only |
| Feature gaps in each phase | Listed in [IMPLEMENTATION_PROGRESS.md](IMPLEMENTATION_PROGRESS.md#known-gaps-by-phase) |
