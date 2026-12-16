# 24. CI/CD and AWS Deployment Architecture

## 1. Production topology

Region **ap-south-1 (Mumbai)**, disaster-recovery copies in **ap-south-2 (Hyderabad)**. One production environment for the one school.

```mermaid
flowchart TB
  U[Browsers and mobile apps] --> CF[CloudFront<br/>public site assets]
  U --> WAF[AWS WAF]
  WAF --> ALB[Application Load Balancer<br/>TLS]

  subgraph VPC["VPC, 2 availability zones"]
    subgraph PRIV["Private subnets"]
      WEB[ECS Fargate: web<br/>2 tasks]
      API[ECS Fargate: api<br/>2+ tasks]
      WRK[ECS Fargate: worker<br/>1-3 tasks]
      GOT[ECS Fargate: gotenberg<br/>no public ingress]
      AV[ECS Fargate: clamav]
    end
    subgraph DATA["Isolated subnets"]
      PG[(RDS PostgreSQL 18<br/>Multi-AZ)]
      VK[(ElastiCache for Valkey 8<br/>noeviction)]
    end
  end

  ALB --> WEB
  ALB --> API
  WEB --> API
  API --> PG
  API --> VK
  WRK --> PG
  WRK --> VK
  WRK --> GOT
  WRK --> AV
  API --> S3[(S3, SSE-KMS)]
  WRK --> S3
  CF --> S3
  PG -.automated backups.-> DR[(ap-south-2 copies)]
  S3 -.replication.-> DR
  API -.logs, metrics.-> CW[CloudWatch + Sentry]
```

## 2. Sizing at launch (starting points, to be adjusted from k6 and production metrics)

| Component | Start |
|---|---|
| `api` | 2 tasks × 1 vCPU / 2 GB; autoscale to 6 on CPU and request count |
| `web` | 2 tasks × 0.5 vCPU / 1 GB |
| `worker` | 1 task × 1 vCPU / 2 GB; autoscale on queue depth |
| `gotenberg` | 1 task × 1 vCPU / 2 GB; scaled up for report-card publication |
| `clamav` | 1 task × 1 vCPU / 4 GB |
| RDS PostgreSQL | `db.t4g.medium` class, Multi-AZ, 100 GB gp3 with autoscaling |
| ElastiCache | Smallest node class that supports replication |

No cost figure is given here: it depends on current AWS pricing and the school's choices on Multi-AZ and reserved capacity (OD-17). Produce it with the AWS Pricing Calculator in Phase 0.

## 3. Environments

| Environment | Purpose | Data | External messaging and payments |
|---|---|---|---|
| Local | Development, Docker Compose | Synthetic seed | Fakes |
| CI | Automated tests | Ephemeral containers | Fakes |
| Staging | Release verification, UAT | Synthetic, school-shaped | Capture sink; Razorpay test mode |
| Production | The school | Real | Live |

Production data is never copied to staging or local.

## 4. Pipeline

```mermaid
flowchart LR
  subgraph PR["Pull request"]
    A[Install, lockfile check] --> B[Lint + typecheck + boundary rules]
    B --> C[Unit tests]
    C --> D[Integration tests<br/>Testcontainers]
    D --> E[Build web, api]
    E --> F[Playwright smoke]
    B --> G[Secret scan + dependency audit]
  end
  subgraph MAIN["Merge to main"]
    H[Build images, tag with commit SHA] --> I[Scan images, push to ECR]
    I --> J[Deploy to staging]
    J --> K[Run migrations]
    K --> L[Full Playwright suite]
  end
  subgraph REL["Release"]
    M[Manual approval] --> N[Confirm fresh backup]
    N --> O[Run migrations as one-off task]
    O --> P[Rolling deploy, ECS circuit breaker]
    P --> Q[Health checks + smoke test]
    Q -->|fail| R[Automatic rollback to previous task definition]
  end
  PR --> MAIN --> REL
```

## 5. GitHub Actions workflows

| Workflow | Trigger | Jobs |
|---|---|---|
| `ci.yml` | Pull request | Lint, typecheck, unit, integration, build, Playwright smoke, scans |
| `deploy-staging.yml` | Push to `main` | Build and push images, migrate, deploy, full E2E |
| `deploy-production.yml` | Manual, protected environment with required reviewers | Migrate, rolling deploy, smoke, rollback on failure |
| `mobile.yml` | Tag `mobile-v*` | EAS build, Maestro, submit to stores after approval |
| `nightly.yml` | Schedule | Dependency audit, Playwright on WebKit, k6 smoke against staging |

Rules: AWS access through GitHub OIDC roles (no stored access keys); third-party actions pinned to commit SHAs; production deploys avoid school hours unless fixing an incident.

## 6. Infrastructure as code

All resources above are defined in `infra/` (Terraform or AWS CDK; choose in Phase 0 by team familiarity) so the stack can be recreated in ap-south-2 during a regional incident.

## 7. Configuration and secrets

- Secrets in AWS Secrets Manager, injected as ECS task secrets.
- Non-secret environment config in the task definition.
- School-level behaviour in the database (M092, M093, M100), not in environment variables.
- Startup validates required configuration with a schema and refuses to boot if anything is missing.

## 8. Database migrations

- Run once per release as a dedicated ECS task using the `erp_migrator` role, before new application tasks start.
- Migrations are backward compatible with the previous application version (expand/contract), so an application rollback never needs a schema rollback.

## 9. Observability

| Signal | Tool | Alert |
|---|---|---|
| Errors | Sentry | New error in `finance` or `iam`; error-rate spike |
| Logs | CloudWatch, JSON from pino | Webhook signature failures; audit-chain break |
| Metrics | CloudWatch | 5xx > 1% for 5 min; p95 > 1 s for 10 min; RDS CPU/storage; queue lag > 5 min |
| Uptime | External probe on `/api/v1/health/ready` | Two consecutive failures |
| Backups | `backup_runs` + CloudWatch | No success in 26 h |
