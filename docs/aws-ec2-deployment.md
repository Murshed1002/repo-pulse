# AWS EC2 deployment

RepoPulse's deployment path is **GitHub Actions OIDC → ECR → SSM → EC2**.
GitHub receives short-lived AWS credentials from an IAM role, builds and
pushes an image tagged with the commit SHA, then asks Systems Manager to pull
that image and update the Compose service. It does not use a stored AWS access
key, SSH key, or public SSH ingress.

## 1. Prepare the EC2 instance

Use an Amazon Linux 2023 or Ubuntu LTS instance with:

* Docker Engine and the Docker Compose v2 plugin installed and enabled.
* AWS CLI v2 installed.
* The SSM Agent installed/running and the instance registered as a Systems
  Manager managed node.
* An instance profile attached, as described below.
* Outbound HTTPS access to ECR, SSM, and its SSM message endpoints. Use VPC
  endpoints if the instance has no NAT/internet route.

The workflow creates the deployment directory (default `/opt/repopulse`) and
copies `compose.yaml` there through SSM. The directory's `.env` file is not
replaced. Create it before the first deployment, for example:

```dotenv
APP_BIND_ADDRESS=127.0.0.1
APP_PORT=8080
CACHE_TTL_SECONDS=900
CACHE_MAX_ENTRIES=100
# Optional, read-only GitHub token:
# GITHUB_TOKEN=...
```

The default binds the web service to loopback on the EC2 host. For remote
browser access, put an HTTPS reverse proxy or load balancer with suitable
authentication in front of it and proxy to `127.0.0.1:8080`. Do not simply
open port 8080 to the public internet: the analyzer has no user
authentication. If you deliberately configure a different binding, restrict
the instance security group to trusted source ranges and terminate TLS
upstream.

### EC2 instance role permissions

Attach `AmazonSSMManagedInstanceCore` so the SSM Agent can receive commands.
Also grant ECR pull access scoped to this image repository, plus the ECR
authorization token action:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": "ecr:GetAuthorizationToken",
      "Resource": "*"
    },
    {
      "Effect": "Allow",
      "Action": [
        "ecr:BatchCheckLayerAvailability",
        "ecr:BatchGetImage",
        "ecr:GetDownloadUrlForLayer"
      ],
      "Resource": "arn:aws:ecr:REGION:ACCOUNT_ID:repository/REPOSITORY"
    }
  ]
}
```

Create the ECR repository in advance. Configure an ECR lifecycle policy to
expire old commit-tagged images according to your rollback/retention needs and
enable tag immutability so a commit-tagged image cannot be silently replaced.

## 2. Configure GitHub OIDC and IAM

Register GitHub's OIDC provider in the AWS account if it is not already
configured:

* Provider URL: `https://token.actions.githubusercontent.com`
* Audience: `sts.amazonaws.com`

Create an IAM role for the deployment job. Its trust policy should restrict
the `sub` claim to this repository's protected GitHub environments. This
workflow uses `production` for default-branch pushes and `testing` for manual
branch deployments:

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": {
      "Federated": "arn:aws:iam::ACCOUNT_ID:oidc-provider/token.actions.githubusercontent.com"
    },
    "Action": "sts:AssumeRoleWithWebIdentity",
    "Condition": {
      "StringEquals": {
        "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
        "token.actions.githubusercontent.com:sub": [
          "repo:OWNER/REPOSITORY:environment:production",
          "repo:OWNER/REPOSITORY:environment:testing"
        ]
      }
    }
  }]
}
```

Attach permissions to the role for:

* `ecr:GetAuthorizationToken` on `*`.
* `ecr:BatchCheckLayerAvailability`, `ecr:CompleteLayerUpload`,
  `ecr:InitiateLayerUpload`, `ecr:PutImage`, and `ecr:UploadLayerPart` scoped
  to the ECR repository ARN.
* `ssm:SendCommand` for the `AWS-RunShellScript` document and the target EC2
  instance; `ssm:GetCommandInvocation` for observing completion. AWS may
  require `Resource: "*"` for command-result reads.

Prefer the narrowest account, region, repository, instance, and document
resources supported by the AWS IAM actions. The EC2 instance role and GitHub
deployment role are separate: the former pulls images; the latter pushes and
requests SSM execution.

## 3. Set up GitHub

Create GitHub Actions environments named `production` and `testing`. Restrict
`production` to the default branch and, where appropriate, require a reviewer
before deployment. Configure `testing` to allow the branches you want to test;
do not apply the production-only branch restriction to it. You can also
require reviewer approval for test deploys. Configure these as **repository
Actions variables** so both environments can access the non-secret
configuration:

| Variable | Example | Purpose |
|---|---|---|
| `AWS_REGION` | `us-west-2` | AWS region containing ECR and EC2 |
| `AWS_DEPLOY_ROLE_ARN` | `arn:aws:iam::123456789012:role/repopulse-github-deploy` | OIDC role for the workflow |
| `ECR_REPOSITORY` | `repopulse` | Existing ECR repository name |
| `EC2_INSTANCE_ID` | `i-0123456789abcdef0` | SSM-managed target instance |
| `EC2_PRODUCTION_DEPLOY_DIR` | `/opt/repopulse` | Optional production Compose directory |
| `EC2_TESTING_DEPLOY_DIR` | `/opt/repopulse-testing` | Optional test Compose directory |

No long-lived AWS secrets are required. The workflow has `id-token: write`
only on the deployment job. Protect the default branch and production
environment because pushes to the default branch trigger a production
deployment after CI.

### Deploy a selected branch for testing

The workflow uses GitHub's native **Run workflow** branch selector; it does not
use a hard-coded list of branches. In GitHub, open **Actions → CI → Run
workflow**, choose the branch in the **Use workflow from** dropdown, then
select **Run workflow**. The selected branch must exist on GitHub, and the
workflow must be present on the default branch for GitHub to offer manual
dispatch. The checkout uses that selected ref, and the image is tagged with
its commit SHA.

Manual branch deployments target a separate Compose project and default to
`/opt/repopulse-testing` on host port `8081`; normal default-branch pushes
deploy the production project under `/opt/repopulse` on port `8080`. Both are
bound to EC2 loopback by default. This prevents a test branch deployment from
replacing the production container. Configure separate `.env` files in the
two deployment directories if their runtime settings or GitHub tokens differ.
For access, use an SSH tunnel or an authenticated HTTPS proxy/reverse proxy
that routes to the relevant loopback port. Do not expose either port directly
to the public internet.

## 4. What the workflow does

1. Installs the lockfile dependencies, runs `npm audit`, Jest, the production
   frontend build, and a Docker build.
2. On the default branch or manual dispatch, assumes the OIDC role and pushes
   `ECR_REPOSITORY:GITHUB_SHA`.
3. Sends an SSM command that logs the EC2 host into ECR using its instance
   role, installs the current Compose file, pulls the commit image, and
   updates the production or isolated testing Compose project.
4. Waits for the SSM command to finish and fails the Actions job if the remote
   deploy command fails.

The workflow does not modify the EC2 `.env` file, so local runtime settings
and the optional `GITHUB_TOKEN` survive upgrades. Container cache and
comparison snapshots are in memory and will be lost on container replacement
or restart, as documented in the project architecture.

## Local Compose

From the repository root, copy `.env.example` to `.env`, optionally add a
read-only token, and run:

```sh
docker compose up --build -d
docker compose logs -f repopulse
docker compose down
```

Compose publishes only on host loopback by default, provides the runtime
settings, drops Linux capabilities, uses a read-only root filesystem, and
restarts the app unless explicitly stopped. `docker compose down` removes the
container/network but leaves the local image and `.env` file intact.
