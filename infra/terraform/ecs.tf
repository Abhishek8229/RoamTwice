# ───────── Container registry (immutable tags, scan on push, bounded history)

locals {
  images = ["web", "api", "worker", "optimizer", "migrate"]
}

resource "aws_ecr_repository" "app" {
  for_each             = toset(local.images)
  name                 = "roamtwice/${each.key}"
  image_tag_mutability = "IMMUTABLE"
  image_scanning_configuration {
    scan_on_push = true
  }
  encryption_configuration {
    encryption_type = "AES256"
  }
}

resource "aws_ecr_lifecycle_policy" "app" {
  for_each   = aws_ecr_repository.app
  repository = each.value.name
  policy = jsonencode({
    rules = [{
      rulePriority = 1
      description  = "Keep the 30 most recent images (rollback window)"
      selection    = { tagStatus = "any", countType = "imageCountMoreThan", countNumber = 30 }
      action       = { type = "expire" }
    }]
  })
}

# ───────── Cluster, logs and service discovery

resource "aws_ecs_cluster" "main" {
  name = local.name
  setting {
    name  = "containerInsights"
    value = "enabled"
  }
}

resource "aws_ecs_cluster_capacity_providers" "main" {
  cluster_name       = aws_ecs_cluster.main.name
  capacity_providers = ["FARGATE", "FARGATE_SPOT"]
  default_capacity_provider_strategy {
    capacity_provider = "FARGATE"
    weight            = 1
  }
}

resource "aws_service_discovery_http_namespace" "main" {
  name        = "${local.name}.internal"
  description = "Service Connect namespace (web -> api, api -> optimizer)"
}

resource "aws_cloudwatch_log_group" "svc" {
  for_each          = toset(local.images)
  name              = "/roamtwice/${var.environment}/${each.key}"
  retention_in_days = var.log_retention_days
}

locals {
  image      = { for k in local.images : k => "${aws_ecr_repository.app[k].repository_url}:${var.image_tag}" }
  secret_arn = aws_secretsmanager_secret.app.arn
  app_url    = "https://${var.domain_name}"
  smtp_host  = "email-smtp.${var.region}.amazonaws.com"

  secret = { for k in [
    "DATABASE_URL", "MIGRATION_DATABASE_URL", "REDIS_URL", "BETTER_AUTH_SECRET",
    "APP_ENCRYPTION_KEY", "METRICS_TOKEN", "SMTP_USER", "SMTP_PASSWORD",
  ] : k => { name = k, valueFrom = "${local.secret_arn}:${k}::" } }

  common_env = [
    { name = "NODE_ENV", value = "production" },
    { name = "LOG_LEVEL", value = "info" },
    { name = "S3_REGION", value = var.region },
    { name = "S3_BUCKET", value = aws_s3_bucket.private.bucket },
  ]

  log = { for k in local.images : k => {
    logDriver = "awslogs"
    options = {
      awslogs-group         = aws_cloudwatch_log_group.svc[k].name
      awslogs-region        = var.region
      awslogs-stream-prefix = k
    }
  } }

  runtime_platform = {
    operating_system_family = "LINUX"
    cpu_architecture        = var.cpu_architecture
  }
}

# ───────── Task definitions

resource "aws_ecs_task_definition" "api" {
  family                   = "${local.name}-api"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = var.services.api.cpu
  memory                   = var.services.api.memory
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.api.arn
  runtime_platform {
    operating_system_family = local.runtime_platform.operating_system_family
    cpu_architecture        = local.runtime_platform.cpu_architecture
  }
  volume {
    name = "tmp"
  }
  container_definitions = jsonencode([{
    name                   = "api"
    mountPoints            = [{ sourceVolume = "tmp", containerPath = "/tmp", readOnly = false }]
    image                  = local.image.api
    essential              = true
    readonlyRootFilesystem = true
    user                   = "1000:1000"
    portMappings           = [{ name = "api", containerPort = 4000, protocol = "tcp", appProtocol = "http" }]
    environment = concat(local.common_env, [
      { name = "API_PORT", value = "4000" },
      # Proxies whose X-Forwarded-For entries are trusted: the ALB, plus CloudFront when enabled.
      { name = "TRUST_PROXY_HOPS", value = local.cdn_enabled ? "2" : "1" },
      { name = "NEXT_PUBLIC_APP_URL", value = local.app_url },
      { name = "AUTH_REQUIRE_EMAIL_VERIFICATION", value = "true" },
      { name = "SMTP_HOST", value = local.smtp_host },
      { name = "SMTP_PORT", value = "587" },
      { name = "SMTP_SECURE", value = "false" },
      { name = "MAIL_FROM", value = var.mail_from },
      { name = "WEATHER_MODE", value = "fixture" },
      { name = "MODERATOR_EMAILS", value = var.moderator_emails },
      { name = "OPTIMIZER_URL", value = var.services.optimizer.desired_count > 0 ? "http://optimizer:8090" : "" },
    ])
    secrets = [for k in ["DATABASE_URL", "REDIS_URL", "BETTER_AUTH_SECRET", "APP_ENCRYPTION_KEY", "METRICS_TOKEN", "SMTP_USER", "SMTP_PASSWORD"] : local.secret[k]]
    healthCheck = {
      command     = ["CMD", "node", "-e", "fetch('http://127.0.0.1:4000/api/v1/health/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
      interval    = 15
      timeout     = 5
      retries     = 3
      startPeriod = 30
    }
    stopTimeout      = 20
    logConfiguration = local.log.api
  }])
}

resource "aws_ecs_task_definition" "worker" {
  family                   = "${local.name}-worker"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = var.services.worker.cpu
  memory                   = var.services.worker.memory
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.worker.arn
  runtime_platform {
    operating_system_family = local.runtime_platform.operating_system_family
    cpu_architecture        = local.runtime_platform.cpu_architecture
  }
  # Video rendering writes temporary MP4 files; /tmp is the only writable path.
  volume {
    name = "tmp"
  }
  container_definitions = jsonencode([{
    name                   = "worker"
    image                  = local.image.worker
    essential              = true
    readonlyRootFilesystem = true
    user                   = "1000:1000"
    mountPoints            = [{ sourceVolume = "tmp", containerPath = "/tmp", readOnly = false }]
    environment = concat(local.common_env, [
      { name = "WORKER_HEALTH_PORT", value = "4100" },
      { name = "RENDER_MAX_CONCURRENCY", value = "1" },
    ])
    secrets = [for k in ["DATABASE_URL", "REDIS_URL", "APP_ENCRYPTION_KEY"] : local.secret[k]]
    healthCheck = {
      command     = ["CMD", "node", "-e", "fetch('http://127.0.0.1:4100/healthz/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
      interval    = 30
      timeout     = 5
      retries     = 3
      startPeriod = 30
    }
    # Lets an in-flight render or stress job finish its current step and release locks.
    stopTimeout      = 30
    logConfiguration = local.log.worker
  }])
}

resource "aws_ecs_task_definition" "web" {
  family                   = "${local.name}-web"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = var.services.web.cpu
  memory                   = var.services.web.memory
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.web.arn
  runtime_platform {
    operating_system_family = local.runtime_platform.operating_system_family
    cpu_architecture        = local.runtime_platform.cpu_architecture
  }
  # Next.js writes its image/ISR cache under .next/cache.
  volume {
    name = "next-cache"
  }
  container_definitions = jsonencode([{
    name                   = "web"
    image                  = local.image.web
    essential              = true
    readonlyRootFilesystem = true
    user                   = "1000:1000"
    portMappings           = [{ name = "web", containerPort = 3000, protocol = "tcp", appProtocol = "http" }]
    mountPoints            = [{ sourceVolume = "next-cache", containerPath = "/app/apps/web/.next/cache", readOnly = false }]
    environment            = [{ name = "NODE_ENV", value = "production" }, { name = "PORT", value = "3000" }, { name = "HOSTNAME", value = "0.0.0.0" }]
    healthCheck = {
      command     = ["CMD", "node", "-e", "fetch('http://127.0.0.1:3000/').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
      interval    = 15
      timeout     = 5
      retries     = 3
      startPeriod = 30
    }
    stopTimeout      = 15
    logConfiguration = local.log.web
  }])
}

resource "aws_ecs_task_definition" "optimizer" {
  family                   = "${local.name}-optimizer"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = var.services.optimizer.cpu
  memory                   = var.services.optimizer.memory
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.web.arn # no AWS permissions needed
  runtime_platform {
    operating_system_family = local.runtime_platform.operating_system_family
    cpu_architecture        = local.runtime_platform.cpu_architecture
  }
  container_definitions = jsonencode([{
    name                   = "optimizer"
    image                  = local.image.optimizer
    essential              = true
    readonlyRootFilesystem = true
    portMappings           = [{ name = "optimizer", containerPort = 8090, protocol = "tcp", appProtocol = "http" }]
    healthCheck = {
      command     = ["CMD", "python", "-c", "import urllib.request;urllib.request.urlopen('http://127.0.0.1:8090/health')"]
      interval    = 15
      timeout     = 5
      retries     = 3
      startPeriod = 20
    }
    logConfiguration = local.log.optimizer
  }])
}

# One-off release task run by the deploy workflow before services roll: application role bootstrap
# (from DATABASE_URL) followed by `prisma migrate deploy` (as the owner from MIGRATION_DATABASE_URL).
resource "aws_ecs_task_definition" "migrate" {
  family                   = "${local.name}-migrate"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 512
  memory                   = 1024
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.web.arn
  runtime_platform {
    operating_system_family = local.runtime_platform.operating_system_family
    cpu_architecture        = local.runtime_platform.cpu_architecture
  }
  container_definitions = jsonencode([{
    name             = "migrate"
    image            = local.image.migrate
    essential        = true
    secrets          = [local.secret.MIGRATION_DATABASE_URL, local.secret.DATABASE_URL]
    logConfiguration = local.log.migrate
  }])
}

# ───────── Services

locals {
  task_network = {
    subnets          = aws_subnet.private[*].id
    security_groups  = [aws_security_group.tasks.id]
    assign_public_ip = false
  }
}

resource "aws_ecs_service" "api" {
  name                               = "api"
  cluster                            = aws_ecs_cluster.main.id
  task_definition                    = aws_ecs_task_definition.api.arn
  desired_count                      = var.services.api.desired_count
  launch_type                        = "FARGATE"
  deployment_minimum_healthy_percent = 100
  deployment_maximum_percent         = 200
  health_check_grace_period_seconds  = 30
  enable_execute_command             = false
  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }
  network_configuration {
    subnets          = local.task_network.subnets
    security_groups  = local.task_network.security_groups
    assign_public_ip = local.task_network.assign_public_ip
  }
  load_balancer {
    target_group_arn = aws_lb_target_group.api.arn
    container_name   = "api"
    container_port   = 4000
  }
  service_connect_configuration {
    enabled   = true
    namespace = aws_service_discovery_http_namespace.main.arn
    service {
      port_name      = "api"
      discovery_name = "api"
      client_alias {
        port     = 4000
        dns_name = "api"
      }
    }
  }
  depends_on = [aws_lb_listener.https]
}

resource "aws_ecs_service" "web" {
  name                               = "web"
  cluster                            = aws_ecs_cluster.main.id
  task_definition                    = aws_ecs_task_definition.web.arn
  desired_count                      = var.services.web.desired_count
  launch_type                        = "FARGATE"
  deployment_minimum_healthy_percent = 100
  deployment_maximum_percent         = 200
  health_check_grace_period_seconds  = 30
  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }
  network_configuration {
    subnets          = local.task_network.subnets
    security_groups  = local.task_network.security_groups
    assign_public_ip = local.task_network.assign_public_ip
  }
  load_balancer {
    target_group_arn = aws_lb_target_group.web.arn
    container_name   = "web"
    container_port   = 3000
  }
  # Client-only: the web image's rewrite target is http://api:4000 (baked at build time).
  service_connect_configuration {
    enabled   = true
    namespace = aws_service_discovery_http_namespace.main.arn
  }
  depends_on = [aws_lb_listener.https]
}

resource "aws_ecs_service" "worker" {
  name                               = "worker"
  cluster                            = aws_ecs_cluster.main.id
  task_definition                    = aws_ecs_task_definition.worker.arn
  desired_count                      = var.services.worker.desired_count
  launch_type                        = "FARGATE"
  deployment_minimum_healthy_percent = 0
  deployment_maximum_percent         = 100
  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }
  network_configuration {
    subnets          = local.task_network.subnets
    security_groups  = local.task_network.security_groups
    assign_public_ip = local.task_network.assign_public_ip
  }
}

resource "aws_ecs_service" "optimizer" {
  name            = "optimizer"
  cluster         = aws_ecs_cluster.main.id
  task_definition = aws_ecs_task_definition.optimizer.arn
  desired_count   = var.services.optimizer.desired_count
  launch_type     = "FARGATE"
  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }
  network_configuration {
    subnets          = local.task_network.subnets
    security_groups  = local.task_network.security_groups
    assign_public_ip = local.task_network.assign_public_ip
  }
  service_connect_configuration {
    enabled   = true
    namespace = aws_service_discovery_http_namespace.main.arn
    service {
      port_name      = "optimizer"
      discovery_name = "optimizer"
      client_alias {
        port     = 8090
        dns_name = "optimizer"
      }
    }
  }
}

# Autoscaling for the request-serving services (CPU target tracking).
resource "aws_appautoscaling_target" "svc" {
  for_each           = { api = aws_ecs_service.api.name, web = aws_ecs_service.web.name }
  service_namespace  = "ecs"
  resource_id        = "service/${aws_ecs_cluster.main.name}/${each.value}"
  scalable_dimension = "ecs:service:DesiredCount"
  min_capacity       = var.services[each.key].desired_count
  max_capacity       = max(4, var.services[each.key].desired_count)
}

resource "aws_appautoscaling_policy" "cpu" {
  for_each           = aws_appautoscaling_target.svc
  name               = "${each.key}-cpu"
  policy_type        = "TargetTrackingScaling"
  service_namespace  = each.value.service_namespace
  resource_id        = each.value.resource_id
  scalable_dimension = each.value.scalable_dimension
  target_tracking_scaling_policy_configuration {
    target_value       = 60
    scale_in_cooldown  = 300
    scale_out_cooldown = 60
    predefined_metric_specification {
      predefined_metric_type = "ECSServiceAverageCPUUtilization"
    }
  }
}
