# Team 4-09 Web App

Deployed on AWS Elastic Beanstalk (us-east-1) with PostgreSQL on Amazon RDS.

## Infrastructure as code

`infra/vpc.yaml` is a CloudFormation template that builds the foundational network:
VPC `10.40.0.0/16` across two Availability Zones, public subnets (load balancer + app
instances), private subnets (database), Internet Gateway, route tables, three security
groups (load balancer → app → database) and the RDS DB subnet group.

To recreate it: AWS Console → CloudFormation → Create stack → Upload `infra/vpc.yaml`.
