# AWS EC2 deployment

RepoPulse's deployment path is **GitHub Actions self-hosted runner → EC2**.
The repository-scoped runner runs on EC2 and builds/starts the Compose
deployment locally. GitHub-hosted runners still run verification. Deployment
does not call AWS APIs, use ECR, or require inbound SSH; Systems Manager is
used only for interactive administration if permitted.

## Guided setup: do these steps in order

This walkthrough assumes an AWS account, the public GitHub repository
`Murshed1002/repo-pulse`, Ubuntu Server 24.04 LTS on an x86_64 EC2 instance.
The EC2 instance needs outbound HTTPS access to GitHub Actions and Docker Hub.
Systems Manager connectivity is needed to open an interactive administration
shell, but not by the deployment workflow. You can do the setup in the AWS
Console; the EC2 shell commands below are pasted into Launch Instance **User
data**, so SSH access is not needed.

Write these values down first:

```text
EC2 instance ID:  filled in after launch (i-...)
```

### Step 1 — Skip ECR

This deployment builds the Docker image directly on EC2, so you do not need to
create an ECR repository, grant ECR permissions, or configure `ECR_REPOSITORY`.

### Step 2 — Create the EC2 instance role (the instance's permissions)

This role lets EC2 register with Systems Manager for interactive
administration. It is not used by the deployment workflow.

1. Open **IAM → Roles → Create role**. Choose **AWS service → EC2 → Next**.
2. Attach the AWS managed policy `AmazonSSMManagedInstanceCore`.
3. Name the role `RepoPulseEc2Role` and create it. No ECR policy is needed.

### Step 3 — Launch EC2 with Docker already installed

1. Open **EC2 → Instances → Launch instances**.
2. Set a name such as `repopulse-ec2`.
3. Under **Application and OS Images**, choose **Ubuntu Server 24.04 LTS,
   64-bit x86**. Under **Instance type**, choose at least `t3.small` for a
   simple test deployment.
4. Under **Key pair**, choose **Proceed without a key pair**. Use Session
   Manager for interactive administration; the runner connects to GitHub
   outbound and does not need inbound SSH.
5. Under **Network settings**, create/select a security group with **no
   inbound rules**. Leave outbound HTTPS access available. A public IPv4
   address is optional; if used, the instance still has no inbound access.
   A private-only instance needs NAT or approved egress for GitHub Actions and
   Docker Hub, plus SSM VPC endpoints if you need Session Manager access.
6. Expand **Advanced details → IAM instance profile** and select
   `RepoPulseEc2Role`.
7. Expand **Advanced details → User data** and paste this bootstrap script.
   It installs SSM Agent, Git, and Docker Compose v2. The runner is installed
   in Step 4.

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

The instance must be **Online** in Systems Manager to install the runner
through an interactive Session Manager shell. The deploy workflow itself does
not use SSM.

### Step 4 — Install a repository-scoped self-hosted runner

1. In GitHub, open **Settings → Actions → Runners → New self-hosted runner**.
   Choose **Linux** and **x64**. Keep the page open; GitHub displays
   repository-specific setup commands and a short-lived registration token.
2. In the EC2 Session Manager shell, create a dedicated runner account and
   grant it Docker access:

   ```sh
   sudo useradd --create-home --shell /bin/bash actions-runner
   sudo usermod -aG docker actions-runner
   ```

   Membership in the `docker` group is effectively root access. Use this
   runner only for this repository's trusted deployment workflow.
3. Follow GitHub's displayed commands to download and extract the runner into
   `/home/actions-runner/actions-runner`. Run its configuration command as
   `actions-runner` and add the custom label `repopulse-ec2`. Do not save or
   share the registration token; it is temporary.
4. Install and start the runner service from that directory:

   ```sh
   sudo ./svc.sh install actions-runner
   sudo ./svc.sh start
   ```

5. In GitHub's runner settings, confirm the runner is **Online** and has the
   `repopulse-ec2` label. Restrict its access to this repository.
6. Make the deployment directories writable by the runner account while
   keeping `.env` private:

   ```sh
   sudo install -d -o actions-runner -g actions-runner -m 0750 \
     /opt/repopulse /opt/repopulse-testing
   for file in /opt/repopulse/.env /opt/repopulse-testing/.env; do
     if [ -f "$file" ]; then
       sudo chown actions-runner:actions-runner "$file"
       sudo chmod 600 "$file"
     fi
   done
   ```

### Step 5 — Configure trusted GitHub deployment environments

1. Create a `production` environment and restrict it to the repository's
   default branch. Add required reviewers if available.
2. Create a `testing` environment and restrict deployments to the default
   branch and `develop`. The workflow intentionally does not deploy arbitrary
   branches to the self-hosted runner.
3. Protect the default branch and `develop` with review requirements. Keep
   pull-request verification on GitHub-hosted runners; never run untrusted
   pull-request code on this self-hosted runner.
4. Optional repository variables `EC2_PRODUCTION_DEPLOY_DIR` and
   `EC2_TESTING_DEPLOY_DIR` can override `/opt/repopulse` and
   `/opt/repopulse-testing`. No AWS deployment role or AWS GitHub variables
   are needed.

### Step 6 — Deploy to the isolated testing service

1. Push the trusted `develop` branch to GitHub.
2. Open **Actions → CI → Run workflow**, select `develop`, then run it.
3. The workflow runs verification on GitHub's hosted runner. After it passes,
   the `repopulse-ec2` runner builds the checked-out commit and updates the
   testing Compose project on loopback port `8081`.
4. Verify the deployment through the SSM port-forwarding instructions in
   Step 8. The testing Compose project does not replace production on port
   `8080`.

### Step 7 — Deploy to production

Merge the reviewed changes into the default branch. A push to that branch
triggers verification, then the self-hosted runner builds and updates the
production Compose project on loopback port `8080`. The workflow preserves
`/opt/repopulse/.env`.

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
   frontend build, and a Docker build on a GitHub-hosted runner.
2. On the default branch or an allowed manual dispatch from `develop`, the
   self-hosted runner checks out the selected commit and builds the image on
   EC2.
3. The runner updates the production or isolated testing Compose project
   directly. It does not assume an AWS role or call SSM deployment APIs.

The workflow preserves the contents of the EC2 `.env` file and enforces
permissions of `600`, so local runtime settings and the optional
`GITHUB_TOKEN` survive upgrades. Container cache and comparison snapshots are
in memory and will be lost on container replacement or restart, as documented
in the project architecture.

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
