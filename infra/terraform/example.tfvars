# Copy to <environment>.tfvars (ignored by git) and fill in. No secret values belong here.
environment     = "staging"
region          = "ap-south-1"
domain_name     = "staging.example.com"
certificate_arn = "arn:aws:acm:ap-south-1:123456789012:certificate/00000000-0000-0000-0000-000000000000"
# cloudfront_certificate_arn = "arn:aws:acm:us-east-1:123456789012:certificate/..."
alarm_email        = "ops@example.com"
monthly_budget_usd = 250
image_tag          = "0000000000000000000000000000000000000000"
mail_from          = "RoamTwice <no-reply@example.com>"
