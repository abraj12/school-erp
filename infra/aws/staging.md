# Staging on AWS (ap-south-1)

Architecture for the staging environment. **Nothing here has been provisioned or deployed yet**: it needs an AWS account. The two images build from this repository; the rest is the specification to apply.

```mermaid
flowchart LR
  U[Browser] -->|HTTPS| W[WAF + ALB, public subnets]
  W --> WEB[ECS Fargate: web :3000]
  WEB -->|/api rewrite, Cloud Map| API[ECS Fargate: api :4000]
  API --> PG[(RDS PostgreSQL 18)]
  API --> VK[(ElastiCache Valkey 8)]
  API --> S3[(S3: files + quarantine)]
  WK[ECS Fargate: worker] --> PG
  WK --> VK
  WK --> S3
  WK --> CL[ECS Fargate: clamd]
  MIG[ECS run-task: migrate] --> PG
```

## Resources

| Resource | Staging setting |
|---|---|
| VPC | 2 AZs; ALB in public subnets; tasks in private subnets; data stores in isolated subnets |
| `web` service | `infra/aws/web.Dockerfile`, 0.5 vCPU / 1 GB, 1 task |
| `api` service | `infra/aws/api.Dockerfile`, 0.5 vCPU / 1 GB, 1 task, command `node dist/main.js`, health check `/health/ready` |
| `worker` service | same image, command `node dist/worker.js`, 0.5 vCPU / 1 GB, 1 task |
| `clamd` service | official ClamAV image, 1 vCPU / 3 GB, private only, port 3310 |
| RDS | PostgreSQL 18, `db.t4g.small`, encrypted, automated backups + PITR 7 days, deletion protection |
| ElastiCache | Valkey 8, `cache.t4g.micro`, TLS + auth, `maxmemory-policy noeviction` (BullMQ requires it) |
| S3 | two private buckets, SSE-KMS, versioning, Block Public Access, CORS for `PUT` from the staging origin only, lifecycle expiry on quarantine |
| Secrets Manager | database URLs, `FIELD_ENCRYPTION_KEY`, Valkey auth, Resend key and webhook secret; injected as task secrets, never baked into images |
| IAM | one task role per service; only `api` and `worker` can reach the two buckets |
| Logs | CloudWatch, 30 days; alarms on ALB 5xx, task restarts, RDS storage, outbox lag |

## Database roles

- Migrations run as the owner role, only from the `migrate` run-task.
- `api` and `worker` connect as `erp_app`, which cannot update or delete audit rows.

## Deploy order

1. Build and push both images, tagged with the commit SHA.
2. Run the migrate task: `pnpm exec prisma migrate deploy`, then `node dist/seed-roles.js`.
3. Update `api` and `worker`, wait for healthy, then `web`.
4. First deploy only: run-task `node dist/bootstrap-admin.js <email> <first name>` and open the printed link.

## Prerequisites still open

- AWS account and a staging domain with an ACM certificate.
- A Resend API key for staging and the real email adapter. With `NODE_ENV=production` the API refuses to start on the capture messenger by design.
- A restore drill: restore RDS to a new instance from PITR, point a task at it, run `GET /api/v1/audit/integrity`, record the result. Phase 0 is not signed off until this has passed once.
