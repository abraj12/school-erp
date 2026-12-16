# 22. Open-Source Research and Reusable Libraries

## Method

- Every repository below was looked up on the GitHub API on **16 December 2026**. "Last push" and archive status are from that lookup. Where GitHub could not classify a license, the repository's license file was read.
- "Security concerns" are review points for this project, from the nature of each component. **No code audit or vulnerability scan of these repositories was performed**, and none has been integrated or tested yet. Run dependency scanning when each is adopted.
- Policy: depend on maintained packages through the package manager, run separate products as separate services, and use GPL/AGPL products **for study only** unless legal review says otherwise. No repository is copied into this codebase (shadcn/ui components are the intended exception: that project is designed to be vendored, under MIT).

## Verdict key

| Verdict | Meaning |
|---|---|
| Adopt | Use as a dependency at baseline |
| Service | Run unmodified as a separate service |
| Candidate | Use later or if a decision goes that way |
| Reference | Study the domain model and UX only; do not take code |
| Reject | Do not use |

## 1. School management and student/admission management

| Repository | Purpose | License | Last push | Verdict | Security / fit concerns | Integration approach |
|---|---|---|---|---|---|---|
| https://github.com/frappe/education | School/college management on Frappe | GPL-3.0 | 2026-12-14 | Reference | Copyleft; Python/Frappe stack is incompatible with ours | Compare admission and fee-schedule domain model |
| https://github.com/GibbonEdu/core | Full school platform (PHP) | GPL-3.0 | 2026-12-09 | Reference | Copyleft; PHP | Study attendance, behaviour and report-card UX |
| https://github.com/francoisjacquet/rosariosis | Student information system (PHP) | GPL-2.0 | 2026-12-03 | Reference | Copyleft; PHP | Study grading and scheduling edge cases |
| https://github.com/OS4ED/openSIS-Classic | Student information system (PHP) | Not detected by GitHub, no `LICENSE` at the default path | 2026-12-14 | Reference | Licensing must be established before any reuse at all | Feature checklist only |
| https://github.com/openeducat/openeducat_erp | Education ERP on Odoo | LGPL-3.0 | 2026-11-25 | Reference | Would require adopting Odoo | Compare admission and library flows |
| https://github.com/projectfedena/fedena | Older Rails school ERP | No license detected | 2020-05-18 | Reject | Abandoned for over six years; outdated dependencies; unclear license | None |

**Conclusion.** The mature school systems are PHP or Python, mostly copyleft, and would replace the requested stack rather than fit into it. Student and admission management are custom modules.

## 2. Attendance

No maintained, permissively licensed TypeScript library fits school attendance as a component. It is custom (it is mostly our own rules and tables). Gibbon and RosarioSIS above are the references. Biometric and RFID adapters depend on hardware not yet chosen (OD-08); adapter libraries will be evaluated then.

## 3. Fees and accounting

| Repository | Purpose | License | Last push | Verdict | Concerns | Integration approach |
|---|---|---|---|---|---|---|
| https://github.com/razorpay/razorpay-node | Official Razorpay SDK | MIT | 2026-12-15 | Adopt | Webhook verification must use the raw body; keys are high-value secrets | Behind a `PaymentGateway` adapter in `finance` |
| https://github.com/MikeMcl/decimal.js | Arbitrary-precision decimals | MIT | 2026-12-15 | Adopt | Only needed for percentage and pro-ration maths; storage stays integer paise | Inside `finance/domain` |
| https://github.com/frappe/erpnext | Full ERP with accounting | GPL-3.0 | 2026-12-16 | Reference | Copyleft; far larger than needed | Study chart-of-accounts and period-closing design |

**Conclusion.** Custom double-entry ledger of modest size on PostgreSQL, with constraints from [11](11-database-relationships-and-constraints.md). If the school prefers Tally as book of record (OD-06), the ledger shrinks to a sub-ledger plus export.

## 4. Examinations and results

| Repository | Purpose | License | Last push | Verdict | Concerns | Integration approach |
|---|---|---|---|---|---|---|
| https://github.com/moodle/moodle | LMS with quizzes and gradebook | GPL-3.0 | 2026-12-15 | Reference (Candidate as a service if the school wants a full LMS) | Copyleft; a large PHP product to patch and operate | Study question-bank and attempt semantics; custom M011/M012/M018/M019 |

## 5. Timetable generation

| Repository | Purpose | License | Last push | Verdict | Concerns | Integration approach |
|---|---|---|---|---|---|---|
| https://github.com/TimefoldAI/timefold-solver | Constraint solver with school-timetabling support | Apache-2.0 | 2026-12-16 | Candidate | Adds a JVM service | If the greedy auto-fill proves insufficient: a stateless internal service called by the worker |
| https://github.com/google/or-tools | Optimisation toolkit incl. CP-SAT | Apache-2.0 | 2026-12-15 | Candidate | No first-party Node binding; needs a Python or C++ sidecar | Alternative to Timefold |
| https://github.com/UniTime/unitime | University timetabling system | Apache-2.0 | 2026-12-15 | Reference | Full Java application aimed at universities | Study constraint catalogue |

**Conclusion.** Launch with a manual editor, conflict detection and a simple in-process auto-fill. Add a solver only if the school asks for full automatic generation.

## 6. Hostel

No credible, maintained standalone open-source hostel system for schools was found suitable for this stack. M059–M068 are custom, built largely on shared engines (fees, tickets, work orders, visitors, gate passes) plus PostgreSQL exclusion constraints for bed allocation.

## 7. Transport

| Repository | Purpose | License | Last push | Verdict | Concerns | Integration approach |
|---|---|---|---|---|---|---|
| https://github.com/traccar/traccar | GPS tracking server, many device protocols | Apache-2.0 | 2026-12-15 | Service (with hardware trackers) | Internet-facing device ports; holds location data of children's buses; must be patched and network-restricted | Separate container; forwards positions to `/ingest/vehicle-positions` |
| https://github.com/maplibre/maplibre-gl-js | Web map rendering | BSD-3-Clause | 2026-12-15 | Adopt | Needs a tile provider with suitable terms | Fleet map and parent view, loaded dynamically |
| https://github.com/Project-OSRM/osrm-backend | Routing and ETA engine | BSD-2-Clause | 2026-12-16 | Candidate | Memory-heavy map data; extra service | Only if road ETA is added |

## 8. Library

| Repository | Purpose | License | Last push | Verdict | Concerns | Integration approach |
|---|---|---|---|---|---|---|
| https://github.com/Koha-Community/Koha | Full integrated library system (mirror) | GPL-3.0 | 2026-12-15 | Reference | Copyleft, Perl, large | Study circulation rules; custom M033 |
| https://github.com/zxing-js/library | Barcode and QR decoding in JS | Apache-2.0 | 2026-10-17 | Adopt (web scanning) | Project is in a low-activity phase; camera access needs HTTPS | Circulation desk scanner; mobile uses Expo's camera scanning |

## 9. Dashboards and data tables

| Repository | Purpose | License | Last push | Verdict | Concerns | Integration approach |
|---|---|---|---|---|---|---|
| https://github.com/shadcn-ui/ui | Component source and CLI | MIT | 2026-12-15 | Adopt | Vendored code does not update itself; review on upgrades | `packages/ui` |
| https://github.com/TanStack/table | Headless data tables | MIT | 2026-12-09 | Adopt | v9 is a new major; shadcn examples may still target v8. Pin one in the Phase 0 spike | Shared `DataTable` |
| https://github.com/recharts/recharts | React charts | MIT | 2026-12-15 | Adopt | Bundle size; load dynamically | Dashboard charts |

## 10. Authentication and permissions

| Repository | Purpose | License | Last push | Verdict | Concerns | Integration approach |
|---|---|---|---|---|---|---|
| https://github.com/stalniy/casl | Isomorphic authorisation | MIT | 2026-12-16 | Adopt | Rules must be enforced server-side and pushed into queries | Ability factory in `iam` |
| https://github.com/ranisalt/node-argon2 | Argon2 password hashing | MIT | 2026-12-12 | Adopt | Native module: verify prebuilds for Node 26 on the deployment image | `iam` |
| https://github.com/yeojz/otplib | TOTP | MIT | 2026-12-12 | Adopt | Must add replay protection for used time-steps | MFA |
| https://github.com/panva/jose | JOSE/JWT/JWS | MIT | 2026-12-12 | Adopt (narrow) | Not used for sessions | Signing the offline gate-pass manifest |
| https://github.com/better-auth/better-auth | TypeScript auth framework | MIT | 2026-12-16 | Candidate | Fast-moving; phone-first parents, admission-number logins and device PINs need heavy customisation | Re-evaluate in Phase 0; baseline is a small custom session service |
| https://github.com/keycloak/keycloak | Identity server | Apache-2.0 | 2026-12-16 | Reject for launch | A JVM service to operate and theme for one school | Revisit only if the school needs SSO with other systems |

## 11. PDF and report generation

| Repository | Purpose | License | Last push | Verdict | Concerns | Integration approach |
|---|---|---|---|---|---|---|
| https://github.com/gotenberg/gotenberg | HTML → PDF service (Chromium) | MIT | 2026-12-16 | Service | Must have no public ingress and no outbound internet; templates must not fetch remote URLs (SSRF) | Internal container called by the worker |
| https://github.com/puppeteer/puppeteer | Headless Chromium control | Apache-2.0 | 2026-12-16 | Candidate | Would put Chromium inside our worker image | Fallback to Gotenberg |
| https://github.com/bpampuch/pdfmake | Programmatic PDF in JS | MIT | 2026-12-12 | Reject for documents | Complex-script shaping is a risk for Indic-language report cards | None |
| https://github.com/exceljs/exceljs | XLSX read/write | MIT | 2025-01-21 | Adopt with caution | **No push in almost two years.** Parse only files from authenticated staff, with size limits, in the worker; keep CSV as the fallback; re-evaluate at Phase 0 | Imports and XLSX exports behind one interface |

## 12. Notifications and background jobs

| Repository | Purpose | License | Last push | Verdict | Concerns | Integration approach |
|---|---|---|---|---|---|---|
| https://github.com/taskforcesh/bullmq | Job queues and schedulers | MIT | 2026-12-16 | Adopt | Requires `maxmemory-policy=noeviction`; job payloads should carry ids, not personal data | `worker` |
| https://github.com/felixmosh/bull-board | Queue dashboard | MIT | 2026-12-15 | Adopt (internal) | Powerful UI: admin-only, not internet-exposed | Ops tooling |
| https://github.com/resend/resend-node | Resend SDK | MIT | 2026-12-15 | Adopt | API key scope; webhook verification | Email adapter |
| https://github.com/resend/react-email | Email templates in React | MIT | 2026-12-15 | Adopt | Escape user content | Email templates |
| https://github.com/firebase/firebase-admin-node | FCM server SDK | Apache-2.0 | 2026-12-15 | Adopt | Service-account key is high-value | Push adapter |
| https://github.com/socketio/socket.io | Realtime | MIT | 2026-12-15 | Adopt | Rooms must be joined server-side only | `/rt` namespace |
| https://github.com/novuhq/novu | Notification infrastructure platform | Open core; check the per-directory licenses before use | 2026-12-16 | Reject for launch | Another platform to run or a SaaS holding parents' contact data | Own engine on BullMQ is smaller |

## 13. File uploads and document management

| Repository | Purpose | License | Last push | Verdict | Concerns | Integration approach |
|---|---|---|---|---|---|---|
| https://github.com/aws/aws-sdk-js-v3 | S3 client and presigner | Apache-2.0 | 2026-12-16 | Adopt | Constrain presigned uploads by size and type | `files` |
| https://github.com/transloadit/uppy | Browser upload UI | MIT | 2026-12-16 | Candidate | Only needed if the plain upload component is not enough | Web uploads |
| https://github.com/Cisco-Talos/clamav | Malware scanner | GPL-2.0 | 2026-12-16 | Service | Run unmodified over its socket; keep signatures updated; memory footprint ~2–4 GB | Internal container |
| https://github.com/sindresorhus/file-type | Content-type sniffing | MIT | 2026-12-14 | Adopt | Sniffing is one layer, not proof of safety; needs Node ≥ 22 | Upload validation |
| https://github.com/lovell/sharp | Image processing | Apache-2.0 | 2026-12-15 | Adopt | Native module; cap input pixels against decompression bombs | Resizing, EXIF stripping |
| https://github.com/paperless-ngx/paperless-ngx | Document management system | GPL-3.0 | 2026-12-16 | Reject | A separate product with its own users and permissions would duplicate our access model | None |

## 14. Analytics and reporting

| Repository | Purpose | License | Last push | Verdict | Concerns | Integration approach |
|---|---|---|---|---|---|---|
| https://github.com/metabase/metabase | BI tool | AGPL-3.0, with a commercial-licensed `enterprise/` directory | 2026-12-16 | Candidate | Direct SQL access can bypass the ERP's scopes; only against read-only views, for a few named staff | Optional, post-launch |
| https://github.com/apache/superset | BI platform | Apache-2.0 | 2026-12-16 | Candidate | Heavier to operate than Metabase | Alternative |

## 15. Cross-cutting tooling

| Repository | Purpose | License | Last push | Verdict | Concerns |
|---|---|---|---|---|---|
| https://github.com/pinojs/pino | Structured logging | MIT | 2026-11-27 | Adopt | Configure redaction |
| https://github.com/getsentry/sentry-javascript | Error monitoring SDKs | MIT | 2026-12-16 | Adopt | Keep PII off; choose data region |
| https://github.com/soldair/node-qrcode | QR image generation | MIT | 2024-08-23 | Adopt | Small and stable but inactive for over two years; easily replaceable |
| https://github.com/mobile-dev-inc/Maestro | Mobile UI testing | Apache-2.0 | 2026-12-15 | Adopt (dev) | None in production |
| https://github.com/grafana/k6 | Load testing | AGPL-3.0 | 2026-12-15 | Adopt (dev) | Used as a tool, not linked into the product |

## 16. Build versus reuse summary

| Area | Decision |
|---|---|
| Domain modules (students, admissions, attendance, fees, exams, hostel, library, HR) | Custom |
| UI primitives, tables, charts | Reuse |
| Auth primitives (hashing, TOTP, authorisation rules) | Reuse; session service custom |
| Jobs, realtime, email, push, payments | Reuse |
| PDF rendering, malware scanning | Reuse as internal services |
| GPS device protocols | Reuse (Traccar) if hardware is used |
| Timetable optimisation | Custom simple first; solver later if needed |
| BI | Built-in reports first; external tool optional |
