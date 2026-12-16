# 16. Authentication and Security Architecture

Verification baseline: **OWASP ASVS 5.0 Level 2** for the web application and API, **OWASP MASVS** for the mobile app. The system holds children's data, health data and money; those three drive most decisions here.

## 1. Threats that matter most

| Threat | Primary controls |
|---|---|
| A parent reads another family's child | Server-side scope resolution on every request; 404 on out-of-scope ids; generated cross-scope test suite |
| An unauthorised adult collects a child | Gate pass with approved escort, photo check at the gate, audited overrides |
| Someone alters fees, receipts or marks | Immutable ledger, maker-checker, DB grants without UPDATE/DELETE on ledger, hash-chained audit log |
| Fake "payment successful" | Server-side signature verification and webhook HMAC; client claims never capture a payment |
| Staff account takeover | MFA for privileged roles, Argon2id, lockout, session revocation, new-device alerts |
| Malicious upload | Content sniffing, malware scan in quarantine, private buckets, short-lived download URLs |
| Bus location used to stalk a child | Location visible only to linked guardians, only while that trip is live |
| Insider browsing health or salary data | Separate permissions, column encryption for health, audited reads |

## 2. Authentication

```mermaid
sequenceDiagram
  participant U as Browser
  participant A as API
  participant R as Redis
  participant D as PostgreSQL

  U->>A: POST /auth/login {identifier, password}
  A->>R: check per-identifier and per-IP limits
  A->>D: load user, verify Argon2id hash
  alt MFA required or enrolled
    A-->>U: 200 {mfaRequired, challengeId}
    U->>A: POST /auth/mfa/verify {challengeId, code}
    A->>D: verify TOTP, reject reused time-step
  end
  A->>A: generate 256-bit random token
  A->>D: insert session (SHA-256 of token)
  A->>R: cache session
  A-->>U: Set-Cookie: session (HttpOnly, Secure, SameSite=Lax)
  A->>D: login_events + audit
```

### Why opaque server-side sessions rather than JWT access tokens

One deployment, one database, modest traffic. Opaque sessions give immediate revocation (a dismissed employee, a lost phone, a custody change) with no token blacklist and no signing-key lifecycle. The cost, one cached lookup per request, is irrelevant at this scale.

## 3. Credentials and tokens

| Item | Rule |
|---|---|
| Passwords | Argon2id (`argon2` package), parameters at or above the current OWASP Password Storage recommendation and tuned to ~250 ms on production hardware; minimum length 10 for staff, 8 for parents and students; checked against a breached-password list; no composition rules or forced periodic rotation |
| Session tokens | 256-bit random; only the SHA-256 hash is stored; rotated on login and on privilege change |
| OTP | 6 digits, 5-minute expiry, 5 attempts, stored hashed, single use |
| MFA | TOTP (`otplib`), secret encrypted with a KMS data key, 10 single-use recovery codes stored hashed |
| Invitation and reset links | Random, hashed at rest, 30-minute expiry for reset and 7 days for invitations, single use |
| QR tokens | Random opaque values, hashed at rest, revocable |
| API keys | Scoped, expiring, shown once, stored hashed |

## 4. Authorisation

- A global NestJS guard denies any route that does not declare `@RequirePermission` or `@Public`. A CI test enumerates routes and fails on undeclared ones.
- Abilities are evaluated with CASL from `role_permissions` + scope; scopes are translated into Prisma `where` clauses so filtering happens in the query.
- State guards and separation-of-duties checks run in the application layer inside the transaction.
- Locked invariants: [04 §6](04-user-roles-and-permission-matrix.md#6-locked-invariants).

## 5. Data classification and protection

| Class | Examples | At rest | Access |
|---|---|---|---|
| PUBLIC | Website content, published events | S3 SSE | Anyone |
| INTERNAL | Timetables, room lists | Volume/RDS encryption | Signed-in, by permission |
| CONFIDENTIAL | Student profiles, marks, invoices, messages | RDS and S3 encryption with KMS | Permission + scope; exports audited |
| RESTRICTED | Health records, national ids, bank details, police verification | The above **plus** application-level AES-256-GCM column encryption with a KMS-wrapped data key | Dedicated permission; every full read audited |

## 6. Encryption

- **In transit:** TLS 1.2+ (prefer 1.3) at the ALB and CloudFront, HSTS; TLS between the application and RDS and ElastiCache.
- **At rest:** RDS, snapshots, ElastiCache, S3 (SSE-KMS) and EBS encrypted with customer-managed KMS keys; mobile offline store encrypted with SQLCipher.
- **Key management:** AWS KMS with annual automatic rotation for key-encryption keys; column ciphertext carries a key version for re-encryption.
- **Secrets:** AWS Secrets Manager, injected into ECS tasks at start. Never in the repository, images, `settings` rows or logs.

## 7. Database access control

- RDS in private subnets, no public endpoint.
- Separate database roles for migration, application, read-only and backup ([11 §8](11-database-relationships-and-constraints.md#8-database-roles)).
- Human access only through AWS SSM Session Manager with MFA, time-boxed, logged.
- All queries parameterised; raw SQL only through tagged templates.

## 8. Web and API hardening

| Area | Control |
|---|---|
| Headers | `helmet`; CSP without `unsafe-inline` scripts (nonces); `frame-ancestors 'none'` |
| CSRF | `SameSite=Lax` cookie + CSRF token on unsafe methods; Origin check |
| CORS | Not needed for the web app (same origin); closed by default |
| Input | Zod validation with unknown keys stripped; body size limits |
| Output | React escaping; server-side sanitisation of stored rich text; CSV formula escaping |
| Rate limiting | AWS WAF + `@nestjs/throttler` with Redis, limits in [12 §4](12-api-architecture-and-endpoints.md#4-rate-limits) |
| SSRF | The server never fetches user-supplied URLs; meeting and material links are stored, not fetched |
| Public forms | Honeypot + CAPTCHA-class bot protection at WAF + rate limits |

## 9. Secure file handling

```mermaid
stateDiagram-v2
  [*] --> IntentIssued: presigned PUT to quarantine/
  IntentIssued --> Uploaded: client confirms
  Uploaded --> Scanning: worker sniffs type, runs ClamAV
  Scanning --> Clean: moved to private bucket
  Scanning --> Infected: deleted, uploader and admin notified
  Scanning --> Error: retried, stays unavailable
  Clean --> Served: per-request permission check, URL TTL ≤ 5 min
  Clean --> Expired: retention job
```

## 10. Payment verification

1. Order amount is computed server-side.
2. Checkout return is verified with `validatePaymentVerification` (order id + payment id + signature, key secret).
3. Webhooks are verified with `Razorpay.validateWebhookSignature` over the **raw** request body and the webhook secret, before JSON parsing is trusted.
4. Amount, currency and order id from the verified event are compared with the stored `payments` row.
5. Events are deduplicated; state changes are idempotent.
6. Card and bank credentials never reach ERP servers.

## 11. Audit trails

Scope, format and integrity are specified in [M094](02-modules/j-system.md#m094-audit-log). Retention in [27](27-privacy-and-compliance.md).

## 12. Logging, monitoring and error handling

- Structured JSON logs with `pino`, a request id on every line, and a redaction list covering passwords, tokens, OTPs, cookies, `Authorization`, phone numbers, emails and RESTRICTED fields.
- Errors to Sentry with `sendDefaultPii` off and a scrubbing hook; no request bodies.
- CloudWatch alarms: 5xx rate, p95 latency, failed-login spikes, webhook signature failures, queue backlog, audit-chain break, backup age.
- API errors return a stable code and request id; stack traces never leave the server.

## 13. Security floors (cannot be weakened in settings)

| Setting | Floor |
|---|---|
| Staff password length | ≥ 10 |
| Login lockout | At most 10 failures before a ≥ 15-minute lock |
| Idle timeout, privileged web sessions | ≤ 60 min |
| MFA for `SCHOOL_ADMIN`, `ACCOUNTANT` | Always required |
| Download URL lifetime, CONFIDENTIAL and above | ≤ 5 min |

## 14. Automated backups, retention and deletion

Backups: [25](25-backup-and-recovery.md). Retention and deletion schedules: [27 §5](27-privacy-and-compliance.md#5-retention-and-deletion).

## 15. Secure development lifecycle

- Dependencies pinned with a lockfile; Dependabot or Renovate; `pnpm audit` and secret scanning in CI.
- Every pull request reviewed; changes under `iam/`, `finance/`, `health` and any migration need a second reviewer.
- Threat review at the start of Phases 2 (money), 3 (children's academic data on mobile), 5 (location) and 7 (AI).
- Independent penetration test before production launch; findings of high severity block launch.

## 16. Incident response

1. Contain: revoke sessions, rotate affected secrets, disable the affected integration or feature flag.
2. Preserve: snapshot logs and the audit chain head.
3. Assess: what data, which people, what period.
4. Notify: the school's management, and the regulator and affected people as required (CERT-In reporting and DPDP breach notification; see [27](27-privacy-and-compliance.md)).
5. Recover through [WF-18](32-mandatory-workflows.md#wf-18-backup-restoration-and-data-recovery) if data was altered.
6. Review and add a regression test or alarm.
