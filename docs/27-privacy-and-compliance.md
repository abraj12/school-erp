# 27. Privacy and Compliance Requirements

> This is an engineering specification of privacy controls. It is **not legal advice**. Items marked *Confirm* must be validated by the school's counsel or accountant before production launch.

## 1. Applicable frameworks (assuming a school in India)

| Framework | Why it matters here | Status |
|---|---|---|
| Digital Personal Data Protection Act, 2023 and DPDP Rules, 2025 | The school is a Data Fiduciary for students, parents and staff. Rules were notified in November 2025 and commence in phases; the main fiduciary duties, including those for children's data, are expected to apply from **May 2027** | *Confirm* exact dates and the scope of the educational-institution exemptions against the Gazette text (G.S.R. 846(E)) |
| IT Act, 2000 and CERT-In Directions (April 2022) | Security incident reporting (6-hour window for specified incidents) and log retention expectations | *Confirm* applicability and process |
| POCSO Act, 2012 | Safeguarding: confidential complaint routing, staff verification, access to children's information | School policy drives configuration |
| Board and state education rules (CBSE/CISCE/state) | Records to maintain, fee regulation, disclosures, transfer certificate formats | Depends on OD-01, OD-02 |
| RBI payment-aggregator rules / PCI DSS | Card data handling | Met by design through Razorpay-hosted checkout: the ERP does not process card data |
| TRAI TCCCPR (DLT) | Commercial and transactional SMS | DLT registration required (OD-04) |
| Payroll and tax law (PF, ESI, professional tax, TDS, GST) | Payroll components, receipts | *Confirm* with the school's accountant |

## 2. Personal data inventory

| Data subject | Data | Class | Purpose |
|---|---|---|---|
| Student | Name, photo, date of birth, class, attendance, marks, homework | CONFIDENTIAL | Education and administration |
| Student | Health records, national id, APAAR id | RESTRICTED | Care, statutory reporting |
| Student | Bus allocation and boarding events | CONFIDENTIAL | Safety |
| Guardian | Name, phone, email, address, relationship, payments | CONFIDENTIAL | Communication, fees |
| Employee | Employment record, attendance, appraisal | CONFIDENTIAL | Employment |
| Employee | Bank details, salary, police verification | RESTRICTED | Payroll, safeguarding |
| Driver | Location during live trips | CONFIDENTIAL | Transport safety |
| Visitor | Name, phone, photo, last 4 of an id | CONFIDENTIAL | Campus security |
| Applicant / enquirer | Contact and application data | CONFIDENTIAL | Admission |

## 3. Principles as system requirements

| Principle | Implementation |
|---|---|
| Notice and consent | Versioned privacy notice; `consents` rows per purpose with method and time; withdrawal from the portal |
| Verifiable parental consent | Required before a child's registration is completed (WF-01 step 9) and recorded against the guardian; method to be agreed with counsel |
| Purpose limitation | Optional purposes (website photos, alumni directory, WhatsApp, AI features) have their own consent or switch and default off |
| Data minimisation | No Aadhaar collection by default; visitor ids stored as last 4 only; no biometric templates; offline caches exclude fees and health |
| No tracking or profiling of children beyond school needs | No advertising or third-party analytics SDKs in portal or app; location only for live bus trips; no behavioural scoring of families or children |
| Accuracy | Guardians can request corrections; corrections are audited |
| Security safeguards | [16](16-authentication-and-security.md) |
| Transparency of processors | Privacy notice lists AWS, Razorpay, Resend, Google (FCM), the SMS/WhatsApp provider, Sentry and, if enabled, the AI provider |

## 4. Data-principal requests

```mermaid
flowchart TD
  A[Request from guardian, student of age, or employee] --> B[Verify identity and relationship]
  B --> C{Type}
  C -->|Access| D[Generate a data export for that person]
  C -->|Correction| E[Route to owning office; apply with audit]
  C -->|Erasure| F{Retention obligation applies?}
  C -->|Consent withdrawal| G[Stop the optional processing immediately]
  F -->|Yes| H[Explain what is kept, why, and until when]
  F -->|No| I[Delete or anonymise; record in erasure log]
  D --> J[Respond within the period in the privacy notice]
  E --> J
  G --> J
  H --> J
  I --> J
```

## 5. Retention and deletion

Proposed defaults, configurable in M100. *Confirm every period with counsel* (OD-16).

| Data | Proposed retention | At end of period |
|---|---|---|
| Admission register, enrolment history, transfer certificates, annual results | Permanent (school record) | n/a |
| Financial records, receipts, ledger, payroll | 8 years after the financial year | Archive, then delete |
| Employee file | 8 years after exit | Delete except statutory minimum |
| Daily attendance detail | 5 years after the academic year | Aggregate, delete detail |
| Homework submissions and files | 2 years after the academic year | Delete |
| Parent-teacher messages | 3 years after the academic year | Delete |
| Health visit records | Until 3 years after the student leaves | Delete |
| Unsuccessful applications and closed enquiries | 1 year after the cycle closes | Delete or anonymise |
| Unsuccessful job applications | 1 year | Delete |
| Visitor records and photos | 1 year; photos 90 days | Delete |
| Bus position history | 90 days | Drop partition |
| Login events | 1 year | Drop partition |
| Audit events | 8 years | Archive to cold storage, then delete |
| Generated report exports | 30 days | Delete |

Deletion runs as a scheduled, audited job driven by `retention_class` on files and by per-table rules. Anonymisation replaces identifying fields in `persons` while keeping referential integrity.

## 6. Children's data: specific rules

1. Student logins exist only from the class the school chooses (OD-10) and only after guardian-approved activation.
2. Photos of students are published publicly only with a consent record and a per-item check (M073).
3. Guardian access follows the current `student_guardians` link; custody changes take effect on the next request.
4. Children cannot message adults through the system; messaging is guardian ↔ staff.
5. AI features never receive names, health data, caste, religion or family income.

## 7. Data location

All primary data and backups are in Indian AWS regions (ap-south-1, ap-south-2). Third parties that process data outside India (for example email delivery or error monitoring, depending on their region settings) must be identified in the privacy notice and reviewed with counsel.

## 8. Breach handling

Follow [16 §16](16-authentication-and-security.md#16-incident-response). The school must name, before launch: the person who decides on notifications, the contact for CERT-In and the Data Protection Board, and the template messages to affected families.

## 9. Pre-launch compliance checklist

- [ ] Privacy notice approved and published in the languages the school uses
- [ ] Parental consent method approved by counsel
- [ ] Retention periods confirmed
- [ ] Processor agreements in place with each third party
- [ ] Grievance/privacy contact named in the product and on the website
- [ ] Data-principal request procedure tested end to end
- [ ] Breach runbook with named people rehearsed once
