output "alb_dns_name" {
  description = "Point the app's DNS record here (or at the CloudFront domain when enabled)."
  value       = aws_lb.main.dns_name
}

output "cloudfront_domain_name" {
  value = local.cdn_enabled ? aws_cloudfront_distribution.main[0].domain_name : null
}

output "ecr_repositories" {
  value = { for k, r in aws_ecr_repository.app : k => r.repository_url }
}

output "ecs_cluster" {
  value = aws_ecs_cluster.main.name
}

output "private_subnet_ids" {
  description = "Used by the deploy workflow to run the migration task."
  value       = aws_subnet.private[*].id
}

output "task_security_group_id" {
  value = aws_security_group.tasks.id
}

output "deploy_role_arn" {
  description = "Set as the AWS_DEPLOY_ROLE_ARN variable of the GitHub environment."
  value       = aws_iam_role.deploy.arn
}

output "app_secret_arn" {
  description = "Write the JSON secret values here before the first deploy."
  value       = aws_secretsmanager_secret.app.arn
}

output "db_endpoint" {
  value = aws_db_instance.main.address
}

output "db_master_secret_arn" {
  description = "RDS-managed master credentials (owner role, used for bootstrap and migrations)."
  value       = aws_db_instance.main.master_user_secret[0].secret_arn
}

output "redis_endpoint" {
  description = "Use rediss://<endpoint>:6379 (TLS) in REDIS_URL."
  value       = aws_elasticache_replication_group.main.primary_endpoint_address
}

output "private_bucket" {
  value = aws_s3_bucket.private.bucket
}
