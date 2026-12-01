# Team 4-09 Web App

Deployed on AWS Elastic Beanstalk (us-east-1) with PostgreSQL on Amazon RDS.

## Infrastructure as code

`infra/vpc.yaml` is a CloudFormation template that builds the foundational network:
VPC `10.40.0.0/16` across two Availability Zones, public subnets (load balancer + app
instances), private subnets (database), Internet Gateway, route tables, three security
groups (load balancer → app → database) and the RDS DB subnet group.

To recreate it: AWS Console → CloudFormation → Create stack → Upload `infra/vpc.yaml`.

## Live site

https://app.4-09.is404.net (Elastic Beanstalk environment `team409-env`, us-east-1)

## How changes go live

1. Work on a feature branch and open a pull request into `main`.
2. Merge the pull request.
3. GitHub Actions (`.github/workflows/deploy.yml`) zips the app, uploads it as a new
   Beanstalk application version and deploys it to `team409-env`, then checks that the
   environment is Green and https://app.4-09.is404.net/health answers.

AWS access for the workflow uses GitHub OIDC and the IAM role `team409-github-deploy`,
which only this repo's `main` branch can assume and which can only deploy this app.
No AWS keys are stored in GitHub. Watch deploys in the repo's **Actions** tab.

## App endpoints

- `/` status page (HTTPS and database check)
- `/health` load balancer health check
- `/api/db-check` PostgreSQL round trip
