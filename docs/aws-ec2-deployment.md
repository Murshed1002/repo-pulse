# AWS EC2 deployment

RepoPulse's deployment path is **GitHub Actions OIDC → SSM → EC2**. GitHub
receives short-lived AWS credentials, asks Systems Manager to fetch the
selected public GitHub commit on EC2, and builds/runs the Docker image locally
on that instance. This avoids ECR and does not require stored AWS access keys,
SSH keys, or public SSH ingress.

## Guided setup: do these steps in order

This walkthrough assumes an AWS account, the public GitHub repository
`Murshed1002/repo-pulse`, Ubuntu Server 24.04 LTS on an x86_64 EC2 instance,
and one AWS region for IAM operations and EC2. Substitute your AWS account ID
and region wherever shown. The EC2 instance needs outbound HTTPS access to
GitHub and Docker Hub to fetch source and base images, as well as SSM
connectivity. You can do the setup in the AWS Console; the EC2 shell commands
below are pasted into Launch Instance **User data**, so SSH access is not
needed.

Write these values down first:

```text
AWS region:       e.g. us-west-2
AWS account ID:   12-digit number (AWS Console account menu)
EC2 instance ID:  filled in after launch (i-...)
```

### Step 1 — Skip ECR

This deployment builds the Docker image directly on EC2, so you do not need to
create an ECR repository, grant ECR permissions, or configure `ECR_REPOSITORY`.

### Step 2 — Create the EC2 instance role (the instance's permissions)

This role lets EC2 register with and communicate with Systems Manager.

1. Open **IAM → Roles → Create role**. Choose **AWS service → EC2 → Next**.
2. Attach the AWS managed policy `AmazonSSMManagedInstanceCore`.
3. Name the role `RepoPulseEc2Role` and create it. No ECR policy is needed.

### Step 3 — Launch EC2 with Docker already installed

1. Open **EC2 → Instances → Launch instances**.
2. Set a name such as `repopulse-ec2`.
3. Under **Application and OS Images**, choose **Ubuntu Server 24.04 LTS,
   64-bit x86**. Under **Instance type**, choose at least `t3.small` for a
   simple test deployment.
4. Under **Key pair**, choose **Proceed without a key pair**. This deployment
   uses SSM rather than SSH.
5. Under **Network settings**, create/select a security group with **no
   inbound rules**. Leave outbound HTTPS access available. A public IPv4
   address is optional; if used, the instance still has no inbound access.
   A private-only instance needs NAT or SSM VPC endpoints and outbound
   connectivity to GitHub and Docker Hub.
6. Expand **Advanced details → IAM instance profile** and select
   `RepoPulseEc2Role`.
7. Expand **Advanced details → User data** and paste this bootstrap script.
   It installs SSM Agent, Git, and Docker Compose v2. The workflow deploys the
   app later.

   ```bash
   #!/bin/bash
   set -euxo pipefail

   apt-get update
   apt-get install -y ca-certificates curl snapd git

   if ! snap list amazon-ssm-agent >/dev/null 2>&1; then
     snap install amazon-ssm-agent --classic
   fi
   snap start amazon-ssm-agent

   install -m 0755 -d /etc/apt/keyrings
   curl -fsSL https://download.docker.com/linux/ubuntu/gpg \
     -o /etc/apt/keyrings/docker.asc
   chmod a+r /etc/apt/keyrings/docker.asc

   . /etc/os-release
   CODENAME="${UBUNTU_CODENAME:-$VERSION_CODENAME}"
   ARCH="$(dpkg --print-architecture)"
   cat > /etc/apt/sources.list.d/docker.sources <<EOF
   Types: deb
   URIs: https://download.docker.com/linux/ubuntu
   Suites: ${CODENAME}
   Components: stable
   Architectures: ${ARCH}
   Signed-By: /etc/apt/keyrings/docker.asc
   EOF

   apt-get update
   apt-get install -y docker-ce docker-ce-cli containerd.io \
     docker-buildx-plugin docker-compose-plugin
   systemctl enable --now docker
   ```

8. Select **Launch instance**. Copy its instance ID, which looks like
   `i-0123456789abcdef0`.
9. Wait a few minutes. In **Systems Manager → Fleet Manager → Managed nodes**,
   confirm this instance appears as **Online**. If it does not, check the
   troubleshooting steps immediately below before proceeding.

The user-data script runs as root during first boot. To check whether it
completed, open **EC2 → Instances → select the instance → Actions → Monitor
and troubleshoot → Get system log**. Alternatively use **Connect → Session
Manager** after the node becomes Online and run:

```sh
sudo docker --version
sudo docker compose version
git --version
```

### If the EC2 instance does not appear in Systems Manager

Check these in order; do not open an inbound port for SSM:

1. **Confirm region and instance state.** In the AWS Console, switch to the
   same region where the instance was launched. Under **EC2 → Instances**,
   verify it is **Running** and copy its exact instance ID.
2. **Confirm its instance role.** Select the instance and open the
   **Security** tab. Under **IAM role**, confirm `RepoPulseEc2Role` is attached.
   If missing, use **Actions → Security → Modify IAM role**, choose it, and
   save. In **IAM → Roles → RepoPulseEc2Role**, verify:
   * **Trusted entities** includes `ec2.amazonaws.com`.
   * **Permissions** includes `AmazonSSMManagedInstanceCore`.

   Allow a few minutes after attaching/changing the role, then refresh
   **Systems Manager → Fleet Manager → Managed nodes**.
3. **Check instance networking.** SSM Agent initiates outbound HTTPS (TCP
   443); the instance does not need inbound access. For a public subnet,
   confirm the instance has a public IPv4 address, its route table has a
   default route to an Internet Gateway, and the security group allows
   outbound HTTPS. The deployment also needs HTTPS access to GitHub to fetch
   the source and Docker Hub to fetch base images. For a private subnet,
   provide NAT egress for those services or configure an approved egress
   proxy, and create the Systems Manager interface VPC endpoints for
   `ssm`, `ssmmessages`, and
   `ec2messages` in this region. Their endpoint security group must allow
   inbound TCP 443 from the EC2 instance's security group. VPC DNS support and
   DNS hostnames must be enabled.
4. **If you can open a shell on the instance**, check the Ubuntu Snap service:

   ```sh
   sudo snap list amazon-ssm-agent
   sudo snap services amazon-ssm-agent
   sudo snap start amazon-ssm-agent
   sudo systemctl status snap.amazon-ssm-agent.amazon-ssm-agent.service
   sudo tail -n 100 /var/log/amazon/ssm/amazon-ssm-agent.log
   ```

   If the agent is not installed, install and start it:

   ```sh
   sudo snap install amazon-ssm-agent --classic
   sudo snap start amazon-ssm-agent
   sudo snap services amazon-ssm-agent
   ```

   On Ubuntu, the Snap service is named
   `snap.amazon-ssm-agent.amazon-ssm-agent.service`. Do not install a second
   copy if the Snap agent is already present.
5. **If SSM is unavailable and you have no shell access**, use EC2 Serial
   Console only if it is enabled and supported for the instance/account. You
   can also temporarily enable a tightly restricted recovery access method,
   such as SSH from your own IP, if your organization permits it; remove that
   rule as soon as the agent is fixed. Since this instance was created without
   a key pair, the simplest safe recovery for a new, empty deployment is often
   to launch a replacement with `RepoPulseEc2Role` selected and the updated
   user-data script above. Keep the current instance until the replacement
   shows **Online**, then update the GitHub `EC2_INSTANCE_ID` variable and
   terminate the old instance after successful deployment.

Do not continue to GitHub deployment until the instance shows **Online** in
Systems Manager. The deployment workflow sends commands through SSM and will
fail if the instance is not a managed node.

### Step 4 — Create the GitHub Actions deployment role

This is separate from `RepoPulseEc2Role`: GitHub uses this role to ask SSM to
run the deployment. It needs no ECR permissions.

1. Open **IAM → Identity providers**. If
   `token.actions.githubusercontent.com` is absent, choose **Add provider**:
   * Provider type: **OpenID Connect**
   * Provider URL: `https://token.actions.githubusercontent.com`
   * Audience: `sts.amazonaws.com`
2. Open **IAM → Policies → Create policy → JSON**. Paste the following,
   replacing `REGION`, `ACCOUNT_ID`, and `INSTANCE_ID`. Name the policy
   `RepoPulseGithubDeploy`.

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Effect": "Allow",
         "Action": "ssm:SendCommand",
         "Resource": [
           "arn:aws:ssm:REGION::document/AWS-RunShellScript",
           "arn:aws:ec2:REGION:ACCOUNT_ID:instance/INSTANCE_ID"
         ]
       },
       {
         "Effect": "Allow",
         "Action": "ssm:GetCommandInvocation",
         "Resource": "*"
       }
     ]
   }
   ```

   If IAM validation rejects `ssm:GetCommandInvocation` with `Resource: "*"`,
   retain `Resource: "*"` for that read-only action; AWS does not support
   resource-level restriction for every SSM command-result action.
3. Open **IAM → Roles → Create role**. For trusted entity, choose
   **Web identity**, select the GitHub provider, set audience to
   `sts.amazonaws.com`, and create the role.
4. Attach `RepoPulseGithubDeploy` and name the role
   `RepoPulseGithubDeployRole`.
5. Open that role's **Trust relationships → Edit trust policy**. Replace its
   policy with the following, changing `ACCOUNT_ID` only. The repository and
   immutable owner/repository IDs below match the current OIDC claims for this
   project. If GitHub reports different IDs in the diagnostic step, use those
   exact subject values instead.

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
             "repo:Murshed1002@98701704/repo-pulse@1512852920:environment:production",
             "repo:Murshed1002@98701704/repo-pulse@1512852920:environment:testing"
           ]
         },
         "StringLike": {
           "token.actions.githubusercontent.com:ref": "refs/heads/*"
         }
       }
     }]
   }
   ```

6. Copy the role ARN from the IAM role summary. It looks like
   `arn:aws:iam::ACCOUNT_ID:role/RepoPulseGithubDeployRole`.

The current OIDC subjects include immutable owner and repository IDs:
`Murshed1002@98701704` and `repo-pulse@1512852920`. Do not use the older
name-only subject format for this repository.

### Step 5 — Add GitHub environments and variables

1. In GitHub, open the repository **Settings → Environments → New environment**.
   Create `production`. Set its deployment branch rule to the repository's
   default branch. Optionally add required reviewers.
2. Create another environment named `testing`. Choose **No restriction** for
   deployment branches if you want to test any branch. You can add reviewers
   here too; they approve deployments but do not change which refs can be
   selected.
3. Open **Settings → Secrets and variables → Actions → Variables →
   New repository variable**. Add:

   | Name | Value |
   |---|---|
   | `AWS_REGION` | Your region, e.g. `us-west-2` |
   | `AWS_DEPLOY_ROLE_ARN` | The role ARN from Step 4 |
   | `EC2_INSTANCE_ID` | The instance ID from Step 3 |

   These must be **repository variables**, not secrets or environment-only
   variables, because the workflow needs them in both `production` and
   `testing`. Optional variables `EC2_PRODUCTION_DEPLOY_DIR` and
   `EC2_TESTING_DEPLOY_DIR` override the default paths; leave them unset for
   the first deployment.

### Step 6 — Run the first production deployment

1. Confirm all prior setup is complete and `RepoPulseEc2Role`'s instance is
   **Online** in Systems Manager.
2. Push/merge the workflow and application to the repository's default
   branch. A push to that branch starts the `CI` workflow automatically.
3. In GitHub, open **Actions → CI → latest run**. Wait for `verify` to pass,
   then inspect the `Deploy to AWS EC2` job. If it fails, expand the failed
   step; the SSM deployment step prints the remote command output/error.
4. On EC2, the workflow fetches the commit into
   `/opt/repopulse/source`, builds the image locally, and starts the Compose
   project on host loopback port `8080`. It preserves
   `/opt/repopulse/.env`.
5. If you have not configured a domain/reverse proxy yet, use the SSM
   port-forwarding instructions in Step 8 below to test it from your
   computer. Do not add a public inbound rule for port 8080.

### Step 7 — Deploy a branch to the isolated test instance service

1. Push the branch to GitHub so it appears in the branch picker.
2. Open **Actions → CI → Run workflow**.
3. Under **Use workflow from**, select the branch, then click **Run workflow**.
   This is GitHub's built-in dynamic branch selector, not a workflow input
   containing a fixed branch list.
4. Follow that run. It runs verification, then EC2 fetches the selected commit
   and builds the image locally for the `testing` environment.
5. The test service uses its own Compose project and defaults to EC2 loopback
   port `8081` in `/opt/repopulse-testing`. It does not replace the
   production project on port `8080`.

### Step 8 — Open the app through an SSM tunnel

To view the test deployment without making the port public:

1. On your Mac, install the AWS CLI and Session Manager plugin if needed:

   ```sh
   brew install awscli session-manager-plugin
   ```

2. Configure local AWS credentials/SSO for an identity allowed to call
   `ssm:StartSession` on this instance and use the
   `AWS-StartPortForwardingSession` document. This access is for your personal
   tunnel; it is separate from the GitHub deployment role.
3. Replace the instance ID and region, then run this in a terminal:

   ```sh
   aws ssm start-session \
     --target i-0123456789abcdef0 \
     --document-name AWS-StartPortForwardingSession \
     --parameters '{"portNumber":["8081"],"localPortNumber":["8081"]}' \
     --region us-west-2
   ```

4. Leave that terminal session open and browse to
   [http://localhost:8081](http://localhost:8081). Use `8080` in both port
   values to tunnel to production instead.
5. Press `Ctrl+C` in the terminal when finished.

If your AWS identity lacks permission, ask the account administrator to grant
`ssm:StartSession` on this EC2 instance and the
`AWS-StartPortForwardingSession` document, plus `ssm:TerminateSession` on the
session. Do not solve this by opening the app port in the instance security
group.

If you intend other people to use the service, configure an HTTPS reverse
proxy/load balancer with authentication and TLS, then deliberately route to
the loopback app port. Do not expose port 8080 or 8081 directly: RepoPulse
does not provide user authentication.

## Deployment behavior and runtime details

1. Installs the lockfile dependencies, runs `npm audit`, Jest, the production
   frontend build, and a Docker build.
2. On the default branch or manual dispatch, assumes the OIDC role.
3. Sends an SSM command that fetches the selected public GitHub commit on EC2,
   builds the Docker image there, and updates the production or isolated
   testing Compose project.
4. Waits for the SSM command to finish and fails the Actions job if the remote
   deploy command fails.

The workflow does not modify the EC2 `.env` file, so local runtime settings
and the optional `GITHUB_TOKEN` survive upgrades. Because the source repository
is public, EC2 can fetch it without a GitHub credential. Container cache and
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
