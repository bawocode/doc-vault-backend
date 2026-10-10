# Free test environment (Oracle Cloud Always Free)

One ARM server (4 cores, 24 GB RAM, 200 GB disk) runs the whole stack for testing, at no cost:
- Postgres with pgvector, Redis, S3-compatible storage (SeaweedFS), the Word converter (Gotenberg);
- the API and both workers;
- the small Qwen3 models on CPU (as slow as on the dev Mac);
- a sign-in-code inbox (Mailpit).

Caddy provides HTTPS through `sslip.io` hostnames, so no domain is needed. GitHub Actions deploys `main` after the tests pass.

Decisions (2026-10-09): Oracle Cloud Always Free; CI builds the images on the server (no registry).
- **Production settings:** the server runs a production build (`NODE_ENV=production`) with `DEPLOY_ENV=test`. The only relaxation is the fake purchase verifier, so the debug app's "simulate purchase" works.
- **Not for real documents:** this is a test server, with one VM, nightly database dumps on the same disk, and no redundancy. Production is planned in `docs/plans/deployment-plan.md`.

## What's where

| Path | What |
|---|---|
| `infra/terraform/test-oci/` | Terraform: network, firewall (22 keys-only, 80, 443), the VM, cloud-init (Docker, deploy user, swap, nightly backup, Oracle's iptables fix) |
| `infra/test/compose.yml` | the stack (production build, `DEPLOY_ENV=test`) |
| `infra/test/Caddyfile` | HTTPS for `api.`, `s3.` (presigned uploads/downloads) and `mail.` (password-protected inbox) |
| `infra/test/deploy.sh` | build → first-run secrets → model download → migrate → restart → wait until healthy |
| `infra/test/init-server.sh` | first run only: generates every secret into `/opt/docvault/.env` on the server |
| `.github/workflows/deploy-test.yml` | after the `api` workflow passes on `main` (or by hand): copy code over SSH, run `deploy.sh` |
| `.github/workflows/images.yml` | PRs: the Docker images build and the compose file is valid |
| mobile `.github/workflows/test-apk.yml` | builds a debug APK pointed at the test server (download from the run) |

## Set it up (about 30 minutes, once)

The full walkthrough, including deploying from your Mac without GitHub, is in **`docs/deploy-guide.md`**. In short:

Secrets stay with you: you create the keys; I never need to see them.

1. **Oracle Cloud account.** Sign up at cloud.oracle.com; choose your home region carefully, because Always Free resources must live there (e.g. `uk-london-1`). A card is checked but not charged on the Always Free tier. Stay on the free tier: don't upgrade to Pay As You Go unless you mean to.
2. **API key for Terraform.** In the console: Profile → API keys → Add API key → download the private key to `~/.oci/oci_api_key.pem` (`chmod 600`). Copy the shown config values (tenancy, user, fingerprint, region).
3. **Two SSH keys:**
   - your own login: your existing `~/.ssh/id_ed25519.pub`;
   - a deploy key (your Mac or GitHub uses it to deploy):
     ```bash
     ssh-keygen -t ed25519 -C docvault-deploy -f ~/.ssh/docvault-deploy -N ""
     ```
4. **Terraform:**
   ```bash
   cd infra/terraform/test-oci
   cp terraform.tfvars.example terraform.tfvars   # fill in; it's gitignored
   terraform init
   terraform apply
   ```
   If Oracle says *Out of host capacity* (free ARM servers are popular), set `availability_domain_index = 1` (or 2) and apply again, or retry later. Note the outputs `public_ip` and `api_url`.
5. **GitHub secrets** (backend repository → Settings → Secrets and variables → Actions):
   - `TEST_HOST` = the public IP;
   - `TEST_SSH_KEY` = the contents of `~/.ssh/docvault-deploy` (the private half);
   - `TEST_SSH_KNOWN_HOSTS` = the output of the command below (wait ~3 minutes after apply for cloud-init to finish):
     ```bash
     ssh-keyscan <public_ip>
     ```
   - Also create an Environment named `test` (optional: require your approval for deploys).
6. **First deploy:** push to `main`, or Actions → deploy-test → Run workflow. The first run takes 20–30 minutes:
   - builds the images on ARM;
   - downloads the models (≈3 GB);
   - generates secrets;
   - gets HTTPS certificates.
7. **Inbox login.** Sign-in codes go to the test inbox (unless you set a Resend key, below). Read the generated login once, then keep it in your password manager:
   ```bash
   ssh ubuntu@<ip> sudo cat /opt/docvault/mail-login.txt
   ```
8. **Test app:**
   - mobile repository → Settings → Variables → `TEST_API_URL` = the `api_url` output;
   - run the **test-apk** workflow and install the APK from the run's artifacts.

## Day to day

- **Deploys:** every push to `main` that passes the `api` workflow deploys; you can also deploy by hand from Actions.
- **Logs:**
  ```bash
  ssh ubuntu@<ip>
  sudo -u deploy docker compose -f /home/deploy/docvault/infra/test/compose.yml --env-file /opt/docvault/.env logs -f api worker
  ```
- **Backups:** `/opt/docvault/backups/` (nightly `pg_dump`, 7 days). They're on the same disk, so copy one off the server before risky changes.
- **Real email** (optional): put `MAIL_TRANSPORT=resend`, `RESEND_API_KEY=…` and `MAIL_FROM=…` in `/opt/docvault/.env` **on the server yourself**, then redeploy. Resend's free tier sends 3,000 emails a month.
- **Reset everything:** stop the stack and delete its volumes and `/opt/docvault/.env`. The next deploy starts empty with new secrets.

## Limits

- The Qwen3-4B model runs on 3 ARM cores: a summary takes about a minute, extraction a few minutes, and Ask answers about 30–60 s. It's fine for testing features, not for speed.
- Passkeys and Sign in with Google/Apple need a real domain, so they're off here. Email codes work.
- Ads use Google's test ids; purchases use the debug "simulate purchase".
- Oracle may reclaim Always Free instances that sit idle (CPU under ≈20 % for 7 days). The models and workers usually keep it busy enough; if it's reclaimed, run `terraform apply` again and redeploy.
