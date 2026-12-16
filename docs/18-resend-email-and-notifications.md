# 18. Resend Email and Notification Architecture

One notification engine serves all modules. Email (Resend), SMS, WhatsApp and push are adapters behind it. Modules never call a provider directly.

## 1. Flow

```mermaid
sequenceDiagram
  participant M as Domain module
  participant D as PostgreSQL
  participant R as Outbox relay
  participant E as Notification engine (worker)
  participant C as Channel queue
  participant P as Provider

  M->>D: business write + outbox_events row (one transaction)
  R->>D: poll unpublished rows
  R->>E: enqueue event
  E->>E: resolve recipients, check they may still see the subject
  E->>D: insert notifications (dedupe_key unique) = in-app delivered
  E->>E: preferences, quiet hours, suppressions, opt-ins, budget
  E->>D: insert notification_deliveries per channel
  E->>C: job per delivery
  C->>P: send with idempotency key = delivery id
  P-->>C: provider message id
  C->>D: SENT
  P->>D: signed webhook: DELIVERED / BOUNCED / COMPLAINED
```

## 2. Delivery states

```mermaid
stateDiagram-v2
  [*] --> QUEUED
  QUEUED --> SUPPRESSED: opt-out, bounce list, no consent, budget
  QUEUED --> SENT: provider accepted
  QUEUED --> FAILED: retries exhausted
  SENT --> DELIVERED: provider callback
  SENT --> FAILED: bounce or provider failure
```

## 3. Event catalogue (launch set)

| Event | Recipients | Category | In-app | Push | SMS | Email | WhatsApp |
|---|---|---|---|---|---|---|---|
| `attendance.absent` | Guardians | ATTENDANCE | ✓ | ✓ | if no app device | | opt-in |
| `invoice.issued` | Fee payer | FEES | ✓ | ✓ | | ✓ | opt-in |
| `invoice.due_soon`, `invoice.overdue` | Fee payer | FEES | ✓ | ✓ | ✓ | ✓ | opt-in |
| `payment.captured` | Fee payer | FEES | ✓ | ✓ | ✓ | ✓ with receipt link | opt-in |
| `refund.status` | Fee payer | FEES | ✓ | ✓ | | ✓ | |
| `application.status` | Applicant guardian | GENERAL | n/a | | ✓ | ✓ | opt-in |
| `report_card.published` | Guardians, student | ACADEMIC | ✓ | ✓ | | ✓ | opt-in |
| `homework.published`, `homework.evaluated` | Student, guardians | ACADEMIC | ✓ | ✓ | | | |
| `announcement.published` | Audience | GENERAL | ✓ | ✓ | urgent only | ✓ | opt-in |
| `trip.boarded`, `trip.alighted`, `trip.delayed` | Guardians | TRANSPORT | ✓ | ✓ | delay only | | |
| `gate_pass.exited`, `gate_pass.overdue` | Guardians, warden | SAFETY | ✓ | ✓ | ✓ | | |
| `roll_call.missing` | Chief warden, then Principal and guardians | SAFETY | ✓ | ✓ | ✓ | | |
| `security.broadcast` | Affected audience | SAFETY | ✓ | ✓ | ✓ | ✓ | |
| `message.received` | Other participant | MESSAGES | ✓ | ✓ | | | |
| `ticket.updated` | Reporter, assignee | GENERAL | ✓ | ✓ | | ✓ | |
| `approval.pending` | Eligible approvers | GENERAL | ✓ | ✓ | | ✓ digest | |
| `payslip.available` | Employee | ACCOUNT | ✓ | ✓ | | ✓ | |
| `auth.otp` | User | ACCOUNT | | | ✓ | if email login | |
| `auth.new_device`, `auth.password_changed` | User | ACCOUNT | ✓ | ✓ | | ✓ | |

Adding an event means: a typed event in `packages/contracts`, templates for its channels and a row in this table.

## 4. Resend specifics

| Topic | Decision |
|---|---|
| Sending domain | A subdomain of the school's domain, e.g. `mail.<school-domain>`, with SPF, DKIM and DMARC verified before launch |
| SDK | `resend` 6.x, called only from the worker's email adapter |
| Templates | React Email components versioned in the repository; subject and variable copy editable through `notification_templates` |
| Idempotency | Every send passes an idempotency key derived from `notification_deliveries.id`; batch sends use a key for the whole batch |
| Throughput | A dedicated queue with a client-side rate limiter configured from the account's actual limit; bulk mail uses the batch endpoint (up to 100 emails per call) |
| Webhooks | `POST /api/v1/webhooks/resend`; verified with the SDK's webhook verification against the raw body and `svix-*` headers |
| Bounces and complaints | Hard bounce or complaint inserts into `contact_suppressions` |
| Attachments | No report cards, payslips, certificates or health information as attachments; emails link to a signed-in download |

## 5. Other channels

| Channel | Adapter notes |
|---|---|
| Push | `firebase-admin` 14.x to FCM; APNs through FCM for iOS. Invalid tokens are removed on the provider's "unregistered" response |
| SMS | Provider chosen by the school (OD-04). Indian transactional SMS requires DLT registration of entity, header and each template; template rows store the DLT ids |
| WhatsApp | Official WhatsApp Business Platform only, directly or via a BSP (OD-04). Business-initiated messages use approved templates. Opt-in required |
| In-app | Database row + Socket.IO hint; always the first channel and the source of truth for history |

## 6. Queues

| Queue | Priority | Retry | Notes |
|---|---|---|---|
| `notify:otp` | Highest | 2 attempts in 60 s | Stale OTPs are dropped, not retried later |
| `notify:safety` | High | 8 attempts, exponential | Ignores quiet hours |
| `notify:transactional` | Normal | 6 attempts, exponential | Receipts, attendance |
| `notify:bulk` | Low | 5 attempts | Announcements, digests; rate limited so it cannot delay the others |

Jobs that exhaust retries go to the failed set, raise an alarm above a threshold and are visible on the system health page.

## 7. Guarantees and limits

- **No notification for a rolled-back change** (outbox).
- **At most one in-app notification per recipient per logical event** (`dedupe_key`).
- **External delivery is at-least-once** with provider idempotency where the provider supports it. A rare duplicate SMS is possible and accepted.
- **Recipient eligibility is re-checked at send time**, so a guardian whose access was revoked after the event was raised receives nothing.
- **Non-production environments cannot message real people**: adapters are replaced by a capture sink unless the destination is on an explicit allow-list.
