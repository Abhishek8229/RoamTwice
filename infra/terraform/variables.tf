variable "region" {
  description = "Hosting region. Mumbai keeps latency low for Indian travelers."
  type        = string
  default     = "ap-south-1"
}

variable "environment" {
  description = "Deployment name, e.g. staging or production."
  type        = string
  default     = "staging"
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{1,20}$", var.environment))
    error_message = "environment must be lowercase letters, digits and dashes."
  }
}

variable "domain_name" {
  description = "Public host name of the app, e.g. app.example.com. The owner manages DNS."
  type        = string
}

variable "certificate_arn" {
  description = "ACM certificate (same region) covering domain_name, for the load balancer."
  type        = string
}

variable "cloudfront_certificate_arn" {
  description = "ACM certificate in us-east-1 covering domain_name. Leave empty to skip CloudFront."
  type        = string
  default     = ""
}

variable "alarm_email" {
  description = "Address subscribed to alarm and budget notifications (confirmation required)."
  type        = string
}

variable "monthly_budget_usd" {
  description = "AWS Budgets threshold; notifications at 80% actual and 100% forecast."
  type        = number
  default     = 250 # idle staging is ~$189/month at on-demand prices (docs/AWS_DEPLOYMENT.md)
}

variable "vpc_cidr" {
  type    = string
  default = "10.40.0.0/16"
}

variable "az_count" {
  description = "Availability zones used for subnets (ALB and RDS subnet groups need two)."
  type        = number
  default     = 2
}

variable "single_nat_gateway" {
  description = "One NAT gateway for all private subnets (cheaper; an AZ outage stops egress)."
  type        = bool
  default     = true
}

variable "image_tag" {
  description = "Immutable image tag (git SHA) deployed for every service."
  type        = string
}

variable "cpu_architecture" {
  description = "X86_64 matches the CI-tested images. ARM64 (Graviton) is cheaper once images are built for arm64."
  type        = string
  default     = "X86_64"
  validation {
    condition     = contains(["X86_64", "ARM64"], var.cpu_architecture)
    error_message = "cpu_architecture must be X86_64 or ARM64."
  }
}

variable "services" {
  description = "Per-service Fargate size and count."
  type = map(object({
    cpu           = number
    memory        = number
    desired_count = number
  }))
  default = {
    web       = { cpu = 512, memory = 1024, desired_count = 1 }
    api       = { cpu = 512, memory = 1024, desired_count = 1 }
    worker    = { cpu = 1024, memory = 2048, desired_count = 1 }
    optimizer = { cpu = 256, memory = 512, desired_count = 0 }
  }
}

variable "db_instance_class" {
  type    = string
  default = "db.t4g.micro"
}

variable "db_engine_version" {
  description = "RDS for PostgreSQL 17 minor version. Checked 2026-12-15: 17.12 offers PostGIS 3.5.6 and pgvector (see docs/AWS_DEPLOYMENT.md)."
  type        = string
  default     = "17.12"
}

variable "db_allocated_storage_gb" {
  type    = number
  default = 20
}

variable "db_multi_az" {
  description = "Standby in a second AZ (roughly doubles database cost)."
  type        = bool
  default     = false
}

variable "db_backup_retention_days" {
  type    = number
  default = 7
}

variable "cache_node_type" {
  type    = string
  default = "cache.t4g.micro"
}

variable "log_retention_days" {
  type    = number
  default = 30
}

variable "render_retention_days" {
  description = "Rendered recap videos expire after this many days (matches the app's 30-day link)."
  type        = number
  default     = 30
}

variable "github_repository" {
  description = "owner/name allowed to assume the deploy role through GitHub OIDC."
  type        = string
  default     = "Abhishek8229/RoamTwice"
}

variable "create_github_oidc_provider" {
  description = "Create the account-wide GitHub OIDC provider (set false if it already exists)."
  type        = bool
  default     = true
}

variable "mail_from" {
  description = "Verified SES sender, e.g. \"RoamTwice <no-reply@example.com>\"."
  type        = string
  default     = ""
}

variable "moderator_emails" {
  description = "Comma-separated emails allowed to review reports at /moderation."
  type        = string
  default     = ""
}
