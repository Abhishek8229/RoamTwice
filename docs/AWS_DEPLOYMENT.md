# AWS deployment

**Status: prepared and validated offline. Nothing has been provisioned.** Deployment is the owner's
operation. Every AWS-side check below that needs a real account is marked _pending (owner)_.

| What                                                                        | Evidence                                           | Status          |
| --------------------------------------------------------------------------- | -------------------------------------------------- | --------------- |
| Terraform formatting and validation (`init -backend=false`, `validate`)     | CI job `infra`; locally with Terraform 1.17.3      | verified        |
| Production images build (web, api, worker, migrate, optimizer)              | CI job `images`; `docker buildx build --target …`  | verified        |
| Images start, migrate, pass health checks, run as non-root, stop on SIGTERM | `scripts/smoke-images.sh` (CI job `images`)        | verified        |
| `terraform plan` against a real account                                     | needs credentials                                  | pending (owner) |
| SES domain verification, ACM certificates, DNS                              | needs the owner's domain                           | pending (owner) |
| Restore rehearsal on RDS                                                    | local rehearsal in [RUNBOOK.md](RUNBOOK.md#backup) | pending (owner) |

## Architecture

Single region, **ap-south-1 (Mumbai)**, two Availability Zones. Defined in
[`infra/terraform`](../infra/terraform) (one root module; one state per environment).

```
          Browser / installed PWA
                    │ HTTPS (HTTP/2, WebSocket upgrade on /ws)
     (optional) CloudFront ── caches /_next/static, /geo, /maplibre only
                    │
        Application Load Balancer (public subnets, TLS 1.2+/1.3, idle timeout 120 s)
           ├── /api/*, /ws ──► api  (ECS Fargate, private subnets, :4000)
           └── everything else ► web (ECS Fargate, Next.js standalone, :3000)
                                  │ server-side rewrite /api → http://api:4000 (Service Connect)
   worker (Fargate, no inbound) ──┤ BullMQ jobs: stress runs, purges, recap rendering
   optimizer (Fargate, optional) ◄┘ api → http://optimizer:8090 (Service Connect)
                    │
   RDS for PostgreSQL 17 (PostGIS, pgvector)   ElastiCache for Valkey 8 (TLS)   S3 private bucket
   Secrets Manager (one JSON secret + RDS-managed master secret)   CloudWatch logs/alarms   SES (mail)
```

### Choices and trade-offs

| Decision                                 | Why                                                                                                                                                | Cost / failure implication                                                                                                                      |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| ECS Fargate (not EC2, not App Runner)    | No hosts to patch; per-task IAM roles and security groups; WebSockets through the ALB; the worker needs long-running jobs and ffmpeg.              | Pay per vCPU/GB-hour even when idle. EC2 would be cheaper at steady load but adds patching and capacity work.                                   |
| One ALB, path routing                    | Browser traffic stays same-origin, so Better Auth cookies are first-party and no CORS is needed.                                                   | ~$18/month baseline. A single ALB spans two AZs.                                                                                                |
| Private subnets + **one** NAT gateway    | Tasks have no public IPs. S3 traffic uses a free gateway endpoint instead of NAT.                                                                  | ~$41/month. If the NAT's AZ fails, outbound internet (mail, image pulls) stops until it recovers. `single_nat_gateway = false` adds one per AZ. |
| RDS Single-AZ by default                 | Cheapest durable option; automated backups 7 days, PITR, deletion protection, final snapshot.                                                      | An AZ or instance failure means downtime until RDS recovers (minutes to an hour). `db_multi_az = true` roughly doubles database cost.           |
| ElastiCache for Valkey, cluster mode off | BullMQ keeps one queue's keys together; `maxmemory-policy noeviction` so jobs are never silently evicted. Redis is disposable for correctness.     | One node: a failure drops queued jobs and live presence; the outbox in Postgres re-dispatches committed events, users re-run stress/renders.    |
| S3 private bucket                        | Uploads and renders only through short-lived signed URLs after authorisation. SSE-S3, versioning, TLS-only policy, lifecycle on `renders/` (30 d). | Negligible at small scale.                                                                                                                      |
| CloudFront optional                      | Edge caching of immutable assets for Indian users; off until a us-east-1 certificate is supplied.                                                  | Adds a dependency in front of the ALB; WebSockets pass through.                                                                                 |
| x86_64 tasks by default                  | Matches the CI-tested images.                                                                                                                      | ARM64 (Graviton) saves ~$33/month at idle once images are built for `linux/arm64`.                                                              |

### Versions verified against AWS documentation (2026-12-15)

| Component                          | Local (Compose)            | AWS target                     | Source                                                                                                                                                        |
| ---------------------------------- | -------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PostgreSQL                         | 17.12                      | RDS for PostgreSQL **17.12**   | [RDS PostgreSQL extensions](https://docs.aws.amazon.com/AmazonRDS/latest/PostgreSQLReleaseNotes/postgresql-extensions.html)                                   |
| PostGIS                            | 3.7.0                      | **3.5.6** on 17.12             | same page. The schema uses only `geography(Point, 4326)`, available in 3.5.                                                                                   |
| pgvector                           | 0.8.1                      | **0.8.6** on 17.12             | same page                                                                                                                                                     |
| pgcrypto                           | bundled                    | 1.3                            | same page                                                                                                                                                     |
| Redis-compatible cache             | Redis 7 (Compose)          | ElastiCache for Valkey 8.0     | [ElastiCache supported versions](https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/supported-engine-versions.html)                                      |
| Node.js runtime                    | 24.13.1                    | `node:24.13.1-bookworm-slim`   | image tag pinned in `Dockerfile`                                                                                                                              |
| Python (optimizer)                 | 3.13                       | `python:3.13-slim-bookworm`    | `services/optimizer/Dockerfile`                                                                                                                               |
| ALB access logs bucket permissions | -                          | regional ELB account principal | [ALB access logs](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/enable-access-logging.html) (ap-south-1 predates the service principal) |
| Terraform AWS provider             | 6.75.0 (`.terraform.lock`) | same                           | lock file committed with linux/darwin/windows hashes                                                                                                          |

## Network, security groups and data paths

- **VPC** `10.40.0.0/16`: public subnets `10.40.0.0/24`, `10.40.1.0/24` (ALB, NAT only); private
  subnets `10.40.10.0/24`, `10.40.11.0/24` (tasks, RDS, Valkey). No resource in a private subnet has
  a public IP.
- **Security groups** reference each other, never CIDRs, except the ALB's 80/443 from the internet:
  ALB → tasks on 3000-4000; tasks → tasks on 3000-8090 (Service Connect); tasks → RDS 5432; tasks →
  Valkey 6379. RDS and Valkey accept nothing else.
- **Database connections**: TLS enforced (`rds.force_ssl=1`). The API pool is 15 connections per
  task, the worker 5; a `db.t4g.micro` allows ~80, so up to four API tasks fit before an RDS Proxy or a
  larger class is needed. Statement timeout 15 s.
- **Valkey**: in-transit TLS (use `rediss://` in `REDIS_URL`) and at-rest encryption. No AUTH token is
  stored in Terraform state; access is limited by security group.
- **Objects**: `uploads/` (photos, booking files, kept until the user deletes them; old versions
  expire after 7 days) and `renders/` (videos, expire after 30 days, matching the app's link expiry).
  Public access is blocked at bucket level. Downloads use 5-minute signed URLs.
- **WebSockets**: ALB idle timeout 120 s. The client sends a heartbeat every 25 s and reconnects with
  its last sequence number, so no stickiness is needed and a deploy (which drops sockets) recovers
  automatically.
- **Egress costs**: S3 traffic bypasses the NAT gateway. Everything else outbound (SES SMTP, optional
  Open-Meteo/AI providers, image pulls) is billed per GB at the NAT.
- **TLS/DNS**: the owner creates an ACM certificate for the domain in ap-south-1 (and us-east-1 if
  CloudFront is used) and points DNS at the ALB (or CloudFront). Terraform does not manage DNS.

## Secrets (by name)

Terraform creates the container `roamtwice/<environment>/app`; the owner writes its value. No secret
value is in Git, in Terraform state or in image layers.

| JSON key                 | Used by      | How to produce it                                                                                                                           |
| ------------------------ | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`           | api, worker  | `postgresql://roamtwice_app:<random 32+>@<db_endpoint>:5432/roamtwice?sslmode=require`                                                      |
| `MIGRATION_DATABASE_URL` | migrate task | Owner role from the RDS-managed master secret (`db_master_secret_arn`), `?sslmode=require`                                                  |
| `REDIS_URL`              | api, worker  | `rediss://<redis_endpoint>:6379`                                                                                                            |
| `BETTER_AUTH_SECRET`     | api          | `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`                                                            |
| `APP_ENCRYPTION_KEY`     | api, worker  | `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` (**back this up**: losing it makes stored budgets unreadable) |
| `METRICS_TOKEN`          | api          | random 32+ characters                                                                                                                       |
| `SMTP_USER`              | api          | SES SMTP username (IAM user with `ses:SendRawEmail` only)                                                                                   |
| `SMTP_PASSWORD`          | api          | SES SMTP password derived for that user                                                                                                     |

Optional provider keys (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`) are not wired into the task
definitions; the app runs without them. Add them to the secret and the API task definition only after
deciding on an AI provider and its cost ceiling.

## Prerequisites

1. An AWS account the owner controls, with billing alerts enabled and Cost Explorer tags `Project`
   activated (the budget filters on `Project=roamtwice`).
2. Terraform ≥ 1.9 (validated with 1.17.3), AWS CLI v2, Docker with buildx, `jq`.
3. A domain, an ACM certificate in ap-south-1 (and one in us-east-1 for CloudFront), SES domain
   identity verified in ap-south-1 and out of the SES sandbox for real users.
4. An S3 bucket + key for Terraform state (`backend.hcl`, not committed).

## Setup order (exact commands)

```bash
# 0. Credentials for the owner's admin session (not the CI role)
aws sso login --profile roamtwice-admin && export AWS_PROFILE=roamtwice-admin

# 1. Infrastructure
cd infra/terraform
cat > backend.hcl <<'EOF'
bucket       = "<state-bucket>"
key          = "roamtwice/staging.tfstate"
region       = "ap-south-1"
use_lockfile = true
encrypt      = true
EOF
cp example.tfvars staging.tfvars   # fill in domain, certificate ARNs, alarm email, image_tag
terraform init -backend-config=backend.hcl
terraform plan  -var-file=staging.tfvars -out=staging.plan     # review: ~70 resources, no deletions
terraform apply staging.plan
# Services start with desired_count from tfvars but fail health checks until images exist (step 3).

# 2. Secrets (values never pass through Terraform)
SECRET_ARN=$(terraform output -raw app_secret_arn)
aws secretsmanager put-secret-value --secret-id "$SECRET_ARN" --secret-string file://app-secret.json
shred -u app-secret.json

# 3. First images (afterwards the deploy workflow does this)
REG=$(terraform output -json ecr_repositories | jq -r .api | cut -d/ -f1)
aws ecr get-login-password | docker login --username AWS --password-stdin "$REG"
TAG=$(git rev-parse HEAD)
for t in api worker web migrate; do
  docker buildx build --target $t --push --build-arg API_INTERNAL_URL=http://api:4000 -t "$REG/roamtwice/$t:$TAG" ../..
done
docker buildx build --push -t "$REG/roamtwice/optimizer:$TAG" ../../services/optimizer
terraform apply -var-file=staging.tfvars -var image_tag=$TAG

# 4. Database roles and schema: one release task on the migrate image, inside the VPC. It creates or
#    updates the application role from DATABASE_URL, then runs `prisma migrate deploy` as the owner.
CLUSTER=$(terraform output -raw ecs_cluster)
NET="awsvpcConfiguration={subnets=[$(terraform output -json private_subnet_ids | jq -r 'join(",")')],securityGroups=[$(terraform output -raw task_security_group_id)],assignPublicIp=DISABLED}"
TASK=$(aws ecs run-task --cluster "$CLUSTER" --launch-type FARGATE --network-configuration "$NET" \
  --task-definition roamtwice-staging-migrate --query 'tasks[0].taskArn' --output text)
aws ecs wait tasks-stopped --cluster "$CLUSTER" --tasks "$TASK"
aws ecs describe-tasks --cluster "$CLUSTER" --tasks "$TASK" --query 'tasks[0].containers[0].exitCode'   # expect 0

# 5. GitHub deploy workflow
#   Repository → Settings → Environments → "staging": required reviewers = owner.
#   Environment variables: AWS_REGION=ap-south-1, AWS_DEPLOY_ROLE_ARN=$(terraform output -raw deploy_role_arn),
#   ECS_CLUSTER, PRIVATE_SUBNET_IDS (comma-separated), TASK_SECURITY_GROUP_ID, APP_DOMAIN.
#   Repository variable DEPLOY_ENABLED=true. Then: Actions → "Deploy (owner-gated)" → Run workflow.
```

The seed (`pnpm db:seed`) loads sample trips for local development only; do **not** run it against
production.

## Release, staging and production checks

1. CI green for the commit (`verify`, `infra`, `images`). The deploy workflow refuses otherwise.
2. Deploy to **staging** with the workflow; it builds, pushes immutable SHA tags, runs migrations as
   a one-off task (stops on a non-zero exit), rolls services with the ECS circuit breaker, then smokes
   `/api/v1/health/ready` and `/play/jaipur`.
3. Staging smoke scenarios (manual, ~10 minutes): guest sample playback and repair; sign up (mail
   arrives through SES); create a trip, invite a second account in a private window, edit live;
   Travel Mode offline check-in and reconnect; render a recap video and download it; publish and
   revoke a share from a third, signed-out browser.
4. Promote the same SHA to **production** with the workflow (environment `production`, its own
   reviewers and Terraform state).

## Monitoring

- CloudWatch alarms → SNS email: ALB 5xx > 10/5 min, no healthy web/api targets, API p95 > 1 s,
  worker not running, RDS CPU > 80 %, free storage < 2 GiB, Valkey memory > 80 %.
- AWS Budgets: email at 80 % actual and 100 % forecast of `monthly_budget_usd` (default $250).
- Logs: `/roamtwice/<env>/<service>`, 30-day retention. Pino JSON; no traveler identifiers in metric
  labels. `/api/v1/metrics` (Prometheus) is blocked at the ALB and also requires `METRICS_TOKEN`.

## Cost worksheet

Generated by `node scripts/cost/worksheet.mjs` from unit prices pulled with
`node scripts/cost/prices.mjs ap-south-1` (AWS Price List bulk API, offers published 2026-12-10 to
2026-12-14; NAT gateway from the AmazonEC2 offer of 2026-12-14, $0.056/hour and $0.056/GB). On-demand,
USD, 730 hours/month, before tax, Free Tier, credits and Savings Plans. Confirm in the
[AWS Pricing Calculator](https://calculator.aws/) before committing.

| Line item                                             | Idle staging |       Light |      Larger |
| ----------------------------------------------------- | -----------: | ----------: | ----------: |
| Fargate tasks (web, api, worker, optimizer)           |       $75.73 |      $85.20 |     $255.59 |
| RDS for PostgreSQL (instance + gp3 storage)           |       $17.95 |      $33.28 |     $148.11 |
| ElastiCache for Valkey                                |       $11.68 |      $11.68 |      $23.94 |
| Application Load Balancer (hours + LCU)               |       $18.62 |      $23.29 |      $64.17 |
| NAT gateway (hours + GB processed)                    |       $40.99 |      $41.44 |      $86.24 |
| Public IPv4 addresses                                 |       $10.95 |      $10.95 |      $14.60 |
| Data transfer out to the internet                     |        $0.00 |       $5.46 |     $207.67 |
| S3 storage + requests                                 |        $0.03 |       $1.22 |      $16.90 |
| CloudWatch logs, 8 alarms, Container Insights metrics |       $11.20 |      $29.30 |     $150.80 |
| Secrets Manager (app + RDS master)                    |        $0.80 |       $0.80 |       $0.80 |
| ECR image storage                                     |        $1.00 |       $1.50 |       $2.00 |
| **Estimated monthly total**                           |  **$188.95** | **$244.12** | **$970.82** |

Assumptions:

- **Idle staging**: Terraform defaults (web and api 0.5 vCPU/1 GB, worker 1 vCPU/2 GB, optimizer
  off), `db.t4g.micro` Single-AZ 20 GB, `cache.t4g.micro`, 2 GB logs, 5 GB egress.
- **Light**: ~500 weekly active travellers, ~50 recap renders/month, optimizer on, `db.t4g.small`,
  15 GB logs, 150 GB egress (100 GB/month is free across AWS).
- **Larger**: ~10,000 weekly active travellers, 3 web + 3 api (1 vCPU/2 GB) + 2 workers,
  `db.t4g.medium` Multi-AZ 100 GB, `cache.t4g.small`, 2 NAT gateways, 150 GB logs, 2 TB egress
  (CloudFront would move most of that to its own, cheaper-at-volume pricing).

Items that cost nothing in this design, and when they would start to:

| Item               | Today                                                                                     | Changes when                                                                           |
| ------------------ | ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Video rendering    | Runs on the always-on worker (~5-9 s of one vCPU per 20 s recap, measured locally)        | Concurrency rises: add worker tasks (~$38/month each at 1 vCPU/2 GB, x86)              |
| Map tiles          | Bundled Natural Earth + OSM extract served by the web task; optional OpenFreeMap (no key) | A commercial tile provider is chosen (per-request fees)                                |
| Routing            | Precomputed/schematic geometry; OSRM is optional and self-hosted                          | Live routing is enabled (another task, ~1-2 GB RAM for an India extract)               |
| Weather            | Fixture mode in the task definition                                                       | `WEATHER_MODE=live`: Open-Meteo is free for non-commercial use only; check terms       |
| AI tokens          | Not wired; the deterministic parser is used                                               | A provider key is added: cost per request × `AI_MAX_REQUESTS_PER_USER_PER_DAY` × users |
| Rail/fare provider | None (no authorised Indian provider; see [API_RESEARCH.md](API_RESEARCH.md))              | An agreement is signed; fees are per that contract                                     |
| SES                | Low volume; SES charges per 1,000 emails                                                  | Volume grows (verification and invite mail only)                                       |

Savings levers: Graviton tasks (−$33/month idle), tasks in public subnets without NAT (−$30/month;
weaker isolation), Compute Savings Plans for Fargate, `desired_count = 0` for staging outside
working hours (`aws ecs update-service --desired-count 0`), RDS stop for up to 7 days.

### Quotas to check before launch

Fargate On-Demand vCPU (default per-region quota is usually sufficient for < 20 vCPU), Elastic IPs
(5 per region), ALBs per region (50), SES sending quota (sandbox: 200/day; request production access),
RDS instances (40). View in Service Quotas for ap-south-1.

## Shutdown and teardown

- **Pause** (keep data): set every service's desired count to 0 and stop RDS (auto-restarts after 7
  days). NAT, ALB, Valkey and IPv4 still bill (~$82/month).
- **Teardown**: take a manual RDS snapshot, copy any objects to keep, then set
  `deletion_protection = false` / `enable_deletion_protection = false` in a reviewed change, and
  `terraform destroy -var-file=<env>.tfvars`. The versioned private bucket and the ALB log bucket must
  be emptied first (`aws s3 rm --recursive` plus version deletion); Terraform will not force-delete them.
  The final RDS snapshot remains (and bills for storage) until deleted manually.

## Known limitations

- The web image bakes `API_INTERNAL_URL` at build time (Next.js rewrites). Images built for AWS use
  `http://api:4000`; the CI smoke maps `api` to localhost.
- The release task updates the application role's password from `DATABASE_URL` on every run. To
  rotate it, write a new `DATABASE_URL` into the secret, run a deploy (the release task applies the
  new password) and the rolled tasks pick it up; old tasks fail authentication until replaced, so
  rotate during a quiet period.
- No WAF is defined. Add AWS WAF managed rules (common, known bad inputs, IP reputation) on the ALB or
  CloudFront before a public launch; the API already rate-limits auth and writes per IP/user.
- Single-region; no cross-region backup copy. Add AWS Backup with a copy rule if RPO across regions
  matters.
- Pricing is from bulk price files, not a quote. Data-transfer, log volume and LCU numbers are
  assumptions until measured in staging.
