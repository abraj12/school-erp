# 25. Backup and Recovery Strategy

Operational procedure with decision points: [WF-18](32-mandatory-workflows.md#wf-18-backup-restoration-and-data-recovery). Module: [M097](02-modules/j-system.md#m097-database-backup--recovery).

## 1. Objectives

| Scenario | RPO (data we may lose) | RTO (time to working system) |
|---|---|---|
| Accidental deletion or bad bulk operation | ≤ 15 min | ≤ 4 h |
| Database instance failure | Near zero (Multi-AZ failover) | ≤ 15 min |
| Database corruption | ≤ 15 min | ≤ 4 h |
| Loss of the ap-south-1 region | ≤ 24 h | ≤ 24 h |
| Deleted or overwritten files | 0 for versioned objects | ≤ 2 h |

These are design targets. They count as achieved only after a restore drill has measured them.

## 2. What is backed up

| Data | Method | Frequency | Retention | Location |
|---|---|---|---|---|
| PostgreSQL | RDS automated backups with point-in-time recovery | Continuous logs + daily snapshot | 35 days | ap-south-1 |
| PostgreSQL | AWS Backup snapshot copy | Daily | 35 days; month-end copies 12 months | ap-south-2 |
| PostgreSQL | Encrypted logical dump (`pg_dump`, custom format) | Nightly | 30 days, object-locked | Separate S3 bucket |
| Files | S3 versioning + cross-region replication | Continuous | Noncurrent versions 90 days | ap-south-1 and ap-south-2 |
| Audit chain anchor | Chain-head hash to object-locked storage | Daily | Audit retention period | S3 Object Lock |
| Infrastructure | Terraform/CDK in Git; state backed up | Every change | Indefinite | GitHub + S3 |
| Secrets | Secrets Manager with replica region | On change | n/a | Both regions |
| Valkey/Redis | **Not backed up** | n/a | n/a | Holds only caches and queues; pending work is re-derivable from `outbox_events` and scheduled jobs |

## 3. Flow

```mermaid
flowchart LR
  PG[(RDS primary<br/>ap-south-1)] -->|sync replica| SB[(Multi-AZ standby)]
  PG -->|logs + snapshots| PITR[PITR, 35 days]
  PG -->|nightly pg_dump| LK[(Object-locked bucket)]
  PITR -->|AWS Backup copy| DR[(ap-south-2)]
  S3[(Files bucket<br/>versioned)] -->|CRR| S3DR[(Files replica<br/>ap-south-2)]
  LK --> M[backup_runs row + alarms]
  PITR --> M
```

## 4. Protecting the backups

- Backups and dumps are encrypted with KMS keys separate from the application's keys.
- Logical dumps use S3 Object Lock so a compromised application or operator credential cannot delete them within the retention window.
- The application's IAM role has no permission to delete backups.
- Restore access is limited to two or more named operators with MFA.

## 5. Verification

| Check | Frequency |
|---|---|
| Backup job succeeded | Automated, alarm after 26 h without success |
| Logical dump is readable (`pg_restore --list`) and checksum recorded | Nightly |
| Full restore into an isolated environment with verification checklist | Monthly |
| Regional recovery rehearsal from ap-south-2 | Twice a year |
| Single-record recovery exercise | Once before go-live, then yearly |

## 6. Verification checklist after any restore

1. Migration version matches the expected release.
2. Row counts for students, enrolments, invoices, payments within expectation.
3. Trial balance difference is zero.
4. Highest receipt and invoice numbers recorded; sequence floors raised past anything issued after the recovery point.
5. Audit hash chain verifies up to the last anchor before the recovery point.
6. A sample of 20 files resolves and matches stored checksums.
7. Workers and outbound integrations are still disabled until the outbox has been reviewed.

## 7. After the recovery point

Events that happened in the outside world are not undone by a restore:

- **Payments** captured by Razorpay after the recovery point are re-ingested from the provider.
- **Counter receipts** issued after the recovery point are re-entered from paper or cashier records with their original numbers noted.
- **Messages already sent** are not re-sent.
- **Offline devices** may still hold operations from before the incident; they sync normally and are deduplicated.

## 8. Deletion requests and backups

When personal data is erased under the retention policy, it persists in backups until those backups age out. A restore therefore re-runs the erasure log as part of the checklist, so erased data does not come back into service.
