terraform {
  required_version = ">= 1.9.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }

  # Remote state is configured by the owner at init time, for example:
  #   terraform init -backend-config=backend.hcl
  # with bucket/key/region/use_lockfile set to an S3 bucket the owner controls.
  # CI validates with `terraform init -backend=false`, which never touches AWS.
  backend "s3" {}
}

provider "aws" {
  region = var.region

  default_tags {
    tags = {
      Project     = "roamtwice"
      Environment = var.environment
      ManagedBy   = "terraform"
    }
  }
}

# CloudFront requires ACM certificates in us-east-1.
provider "aws" {
  alias  = "us_east_1"
  region = "us-east-1"

  default_tags {
    tags = {
      Project     = "roamtwice"
      Environment = var.environment
      ManagedBy   = "terraform"
    }
  }
}
