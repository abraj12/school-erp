# 30. Production Readiness Checklist

Every item needs a name and a date when ticked. Items marked **(blocker)** must be complete before real school data or real users are admitted.

## Product

- [ ] **(blocker)** Acceptance criteria demonstrated for every module in the release
- [ ] **(blocker)** All mandatory workflows in scope for the release pass end to end
- [ ] **(blocker)** UAT signed off by Principal, Accountant and Admission Officer
- [ ] User guides for office staff, teachers and parents
- [ ] Support contact and escalation path published

## Security

- [ ] **(blocker)** Scope-matrix test suite green for all roles
- [ ] **(blocker)** Independent penetration test done; high-severity findings fixed
- [ ] **(blocker)** MFA enrolled for every account whose role requires it
- [ ] **(blocker)** No default, seed or test accounts in production
- [ ] **(blocker)** Secrets only in Secrets Manager; secret scan clean
- [ ] **(blocker)** Database and cache unreachable from the internet
- [ ] WAF rules and rate limits verified
- [ ] Dependency audit reviewed
- [ ] Log redaction verified on production-like traffic

## Data

- [ ] **(blocker)** Migrated students, guardians and staff reconciled against source records and signed off
- [ ] **(blocker)** Opening fee balances reconciled to the school's books
- [ ] **(blocker)** Number sequences set above any numbers already issued on paper
- [ ] **(blocker)** Automated backups on; full restore drill passed and timed
- [ ] Cross-region copies verified
- [ ] Retention jobs configured with confirmed periods

## Privacy and compliance

- [ ] **(blocker)** Privacy notice published; parental consent flow approved by counsel
- [ ] **(blocker)** Retention periods confirmed (OD-16)
- [ ] **(blocker)** Breach runbook with named decision-makers
- [ ] Processor agreements in place
- [ ] Data-principal request procedure tested

## Finance

- [ ] **(blocker)** Razorpay live keys, webhook and a real low-value payment and refund verified
- [ ] **(blocker)** One month of parallel running reconciles
- [ ] **(blocker)** Chart of accounts and fee-head mappings approved by the Accountant
- [ ] Receipt format approved and printed on the school's printer
- [ ] Payroll parallel run matches (before payroll goes live)

## Integrations

- [ ] **(blocker)** SMS OTP delivered on real devices with DLT-approved templates
- [ ] **(blocker)** Email domain passes SPF, DKIM and DMARC
- [ ] Push verified on real Android and iPhone
- [ ] WhatsApp templates approved (if enabled)
- [ ] GPS verified on a real route (if enabled)
- [ ] Biometric/RFID verified on real devices (if enabled)

## Performance and reliability

- [ ] **(blocker)** k6 scenarios relevant to the release pass their thresholds
- [ ] **(blocker)** Alarms fire to a real person: tested by triggering one
- [ ] **(blocker)** Rollback of an application release rehearsed
- [ ] Autoscaling limits reviewed
- [ ] Status page or maintenance banner process ready

## Mobile

- [ ] App published under the agreed accounts (OD-19)
- [ ] Background-location disclosure approved by both stores (if driver app is enabled)
- [ ] Offline encryption verified on release builds (`PRAGMA cipher_version` returns a value)
- [ ] Minimum-version endpoint tested

## Accessibility and quality

- [ ] Automated axe checks clean on portal and staff critical paths
- [ ] Keyboard-only and screen-reader pass on parent payment flow
- [ ] Print checks: receipt, report card, ID card, certificate

## Operations

- [ ] **(blocker)** Two named operators with tested access to production and the runbooks
- [ ] **(blocker)** Incident response process agreed with the school
- [ ] Scheduled jobs verified: invoice reminders, register locks, trip generation, partition creation, retention, backups
- [ ] Training sessions completed for each staff role
- [ ] Hypercare plan for the first four weeks
