# 21. Third-Party Integrations

Owner module: [M096](02-modules/j-system.md#m096-api--third-party-integration).

> **Test status: none.** No integration below has been connected or tested. They are designed from current vendor documentation. Each has an acceptance test that must pass against the school's own accounts before it is enabled.

## 1. Inventory

| Integration | Purpose | Method | Needs from the school | Phase | If unavailable | Official docs |
|---|---|---|---|---|---|---|
| Razorpay | Online fee payments, refunds, settlements | Orders API + Standard Checkout + webhooks; `razorpay` SDK 2.9.x | KYC-verified merchant account, live and test keys, webhook secret | 2 | Counter collection only | https://razorpay.com/docs/ |
| Resend | Transactional email | REST via `resend` SDK 6.x + webhooks | Domain with DNS access, API key | 1 | In-app and SMS | https://resend.com/docs |
| Firebase Cloud Messaging | Push to Android and iOS | `firebase-admin` 14.x | Firebase project, APNs key from an Apple Developer account | 3 | In-app and SMS | https://firebase.google.com/docs/cloud-messaging |
| SMS gateway | OTP and alerts | HTTP API of the chosen provider behind an adapter | DLT entity, header, templates; provider account (OD-04) | 1 | Email OTP for staff; parents blocked from OTP login, so this is launch-critical | Provider-specific |
| WhatsApp Business Platform | Opt-in messaging | Meta Cloud API or a BSP, with signed webhooks | Business verification, phone number, approved templates (OD-04) | 6 | SMS | https://developers.facebook.com/docs/whatsapp |
| AWS S3 | File storage | AWS SDK v3, presigned URLs | AWS account | 0 | Uploads unavailable | https://docs.aws.amazon.com/s3/ |
| GPS source | Live bus positions | Driver app, Traccar forward, or vendor adapter | Decision OD-09 | 5 | Transport works without live tracking | https://www.traccar.org/documentation/ |
| Biometric terminals | Staff/student punches | Vendor push/pull protocol behind an adapter | Device make, model and protocol documentation (OD-08) | 7 | Manual attendance | Vendor-specific |
| RFID readers | Card taps | Same ingestion pipeline | Reader model (OD-08) | 7 | Manual / QR | Vendor-specific |
| Meeting provider | Online class links | Pasted links at launch; API later | Workspace choice (OD-14) | 6 | Pasted links | Provider-specific |
| LLM provider | Optional AI features | Server-side gateway in M078 | Provider decision and data-residency approval (OD-07) | 7 | AI panels hidden | Provider-specific |
| Sentry | Error monitoring | `@sentry/nestjs`, Next.js and React Native SDKs | Sentry organisation and data region choice | 0 | CloudWatch logs only | https://docs.sentry.io |
| Accounting export | Hand-off to auditor or Tally | File export (CSV/XML), no live connection | Sample import file from the school's accountant (OD-06) | 2 | Manual entry | n/a |

## 2. Adapter pattern

Every integration is reached through an interface owned by the consuming context, with three implementations: the real provider, a fake for tests, and a capture sink for non-production environments.

```mermaid
flowchart LR
  UC[Use case] --> IF[Interface<br/>e.g. PaymentGateway, SmsSender]
  IF --> P[Provider adapter<br/>production]
  IF --> F[In-memory fake<br/>unit and integration tests]
  IF --> S[Capture sink<br/>dev and staging]
  P --> EXT[External service]
```

## 3. Inbound webhooks

```mermaid
sequenceDiagram
  participant P as Provider
  participant A as API
  participant D as PostgreSQL
  participant Q as Worker

  P->>A: POST /webhooks/{provider}
  A->>A: verify signature over raw body
  alt invalid
    A-->>P: 400
  else valid
    A->>D: insert webhook_events (unique provider + external id)
    alt duplicate
      A-->>P: 200, no-op
    else new
      A-->>P: 200
      A->>Q: enqueue processing
      Q->>D: idempotent state change
    end
  end
```

## 4. Rules for all outbound calls

- Explicit timeout (default 10 s), bounded retries with jitter, and a circuit breaker on repeated failure.
- Retries of non-idempotent operations happen only with a provider idempotency key or after querying the provider for the outcome.
- Credentials from Secrets Manager; rotation does not need a redeploy.
- Health status is checked on a schedule and shown on the integrations page.
- Personal data sent is the minimum the operation needs, and each provider is listed in the school's privacy notice.

## 5. Go-live acceptance test per integration

| Integration | Must be demonstrated |
|---|---|
| Razorpay | Test-mode and then a small live payment end to end; webhook with browser closed; refund; settlement match |
| Resend | Delivered mail passing SPF/DKIM/DMARC; a forced bounce creates a suppression |
| FCM | Push received on a real Android and a real iPhone, app closed |
| SMS | OTP delivered on at least two Indian operators within 30 s |
| WhatsApp | Template delivered to an opted-in number; opt-out respected |
| GPS | A real bus on a real route visible to a test guardian with < 15 s median delay |
| Biometric / RFID | 100 real punches/taps matched, including after a device offline period |
