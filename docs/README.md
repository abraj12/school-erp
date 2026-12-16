# School ERP: Technical and Functional Documentation

Documentation for a School ERP for **one individual school**, owned by ALGIONS AI LABS PRIVATE LIMITED. It is school-specific software: not SaaS and not multi-tenant.

**Status:** specification for review, 16 December 2026. No application code has been written. Development starts after this documentation is reviewed and approved.

## Where to start

| If you are | Read |
|---|---|
| Reviewing scope as the owner or the school | [01 Overview](01-project-overview-and-requirements.md), [03 Features by phase](03-module-features-and-subfeatures.md), [29 Open decisions](29-technical-risks-and-decisions.md#2-open-decisions) |
| An engineer joining the project | [31 Master Implementation Specification](31-final-master-implementation-specification.md) |
| A designer | [05 User journeys](05-user-journeys-and-workflows.md), [13 Design system](13-ui-ux-design-system.md), [14 Dashboards](14-dashboard-specifications.md) |
| QA | [23 Testing strategy](23-testing-strategy.md), [32 Mandatory workflows](32-mandatory-workflows.md) |
| DevOps | [24 CI/CD and AWS](24-cicd-and-aws-deployment.md), [25 Backup and recovery](25-backup-and-recovery.md) |
| Accountant, auditor, counsel | [17 Financial workflows](17-fees-and-financial-workflows.md), [27 Privacy and compliance](27-privacy-and-compliance.md) |

## Documentation index

### Requirements and behaviour

1. [Project Overview and Requirements](01-project-overview-and-requirements.md)
2. [Complete 100-Module Functional Specification](02-complete-module-functional-specification.md)
   - [A. Core, M001–M010](02-modules/a-core.md)
   - [B. Academic, M011–M020](02-modules/b-academic.md)
   - [C. Finance and administration, M021–M030](02-modules/c-finance-admin.md)
   - [D. Operations, M031–M040](02-modules/d-operations.md)
   - [E. Communication, M041–M050](02-modules/e-communication.md)
   - [F. HR and staff, M051–M058](02-modules/f-hr.md)
   - [G. Hostel and residential, M059–M068](02-modules/g-hostel.md)
   - [H. Website and events, M069–M077](02-modules/h-website-events.md)
   - [I. Advanced, M078–M087](02-modules/i-advanced.md)
   - [J. System, M088–M100](02-modules/j-system.md)
3. [Module Features and Subfeatures](03-module-features-and-subfeatures.md)
4. [User Roles and Permission Matrix](04-user-roles-and-permission-matrix.md)
5. [Complete User Journeys and Workflows](05-user-journeys-and-workflows.md)
6. [Business Logic and Validation Rules](06-business-logic-and-validation-rules.md)

### Architecture and data

7. [System Architecture](07-system-architecture.md)
8. [Frontend Architecture and Page Structure](08-frontend-architecture-and-pages.md)
9. [Complete Database Schema](09-database-schema.md)
10. [Entity Relationship Diagrams](10-entity-relationship-diagrams.md)
11. [Database Relationships and Constraints](11-database-relationships-and-constraints.md)
12. [API Architecture and Endpoint Documentation](12-api-architecture-and-endpoints.md)

### Experience

13. [UI/UX Design System](13-ui-ux-design-system.md)
14. [Dashboard Specifications](14-dashboard-specifications.md)
15. [Mobile Application Architecture](15-mobile-application-architecture.md)

### Domain and integration design

16. [Authentication and Security Architecture](16-authentication-and-security.md)
17. [Fees and Financial Workflows](17-fees-and-financial-workflows.md)
18. [Resend Email and Notification Architecture](18-resend-email-and-notifications.md)
19. [Transport and GPS Integration](19-transport-and-gps.md)
20. [Complete Hostel Management Workflows](20-hostel-management-workflows.md)
21. [Third-Party Integrations](21-third-party-integrations.md)
22. [Open-Source Research and Reusable Libraries](22-open-source-research.md)

### Delivery and operations

23. [Testing Strategy and Test Cases](23-testing-strategy.md)
24. [CI/CD and AWS Deployment Architecture](24-cicd-and-aws-deployment.md)
25. [Backup and Recovery Strategy](25-backup-and-recovery.md)
26. [Performance and Scalability Requirements](26-performance-and-scalability.md)
27. [Privacy and Compliance Requirements](27-privacy-and-compliance.md)
28. [Development Roadmap](28-development-roadmap.md)
29. [Technical Risks and Decisions](29-technical-risks-and-decisions.md)
30. [Production Readiness Checklist](30-production-readiness-checklist.md)

### Master documents

31. [Final Master Implementation Specification](31-final-master-implementation-specification.md)
32. [Mandatory Workflows](32-mandatory-workflows.md)

## Conventions used throughout

| Notation | Meaning |
|---|---|
| `M001`–`M100` | Functional modules, numbered as in the original requirement |
| `WF-01`–`WF-18` | Mandatory workflows in document 32 |
| `C-xx` | Database constraints in document 11 |
| `FR-xx`, `A-xx` | System requirements and assumptions in document 01 |
| `D-xx`, `OD-xx`, `R-xx` | Decisions taken, open decisions and risks in document 29 |
| Diagrams | Mermaid, rendered natively by GitHub and by most Markdown previewers |

## What has and has not been verified

- **Verified on 16 December 2026:** existence, last activity and license of the open-source repositories in document 22 (GitHub); current package versions (npm registry); selected framework behaviour (official documentation through Context7).
- **Not verified:** that the stack installs and builds together, any third-party integration, any hardware, any performance figure. These are targets or designs and are marked as such.
- **Needs professional confirmation:** legal, tax and statutory points flagged in documents 17 and 27.
