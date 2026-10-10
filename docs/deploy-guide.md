# Deploy DocVault: step by step (free test server)

This deploys **everything** to one free Oracle Cloud server:
- the API and both workers (Node + Python);
- Postgres with pgvector, Redis and file storage;
- the Word converter;
- the AI models (Qwen3-4B for summaries/extraction/Ask, Qwen3-Embedding for search);
- HTTPS and a sign-in-code inbox.

At the end your Android app talks to it over the internet.

- **Cost:** £0 (Oracle Always Free). Production on AWS (`docs/plans/deployment-plan.md`) comes later and isn't covered here.
- **Time:** about 1 hour, most of it waiting.
- **What only you do:** create accounts and keys. Never paste keys or passwords into chat; they stay on your Mac and the server.

There are two ways to deploy the code in Part 4:
- **A. From your Mac** (works today, no GitHub needed).
- **B. Automatically from GitHub** (after the repositories are pushed).

---

## Part 1: Oracle Cloud account (10 min)

1. Go to **cloud.oracle.com** → *Sign up*.
2. **Home region:** choose carefully; it can't be changed, and free resources only exist there.
   - From Nigeria/UK, pick **UK South (London)** `uk-london-1` or **Germany Central (Frankfurt)** `eu-frankfurt-1`.
   - Popular regions sometimes run out of free ARM capacity, which is fixable later (Part 3, step 5).
3. Finish the card check. Always Free never charges; don't click *Upgrade to Pay As You Go*.
4. Wait for the "account ready" email, then sign in to the console.

## Part 2: keys on your Mac (10 min)

### 2.1 Oracle API key (lets Terraform create the server)

1. Console → top-right **profile icon** → **My profile** → **Tokens and keys** (or *API keys*) → **Add API key**.
2. Choose **Generate API key pair** → **Download private key** → **Add**.
3. Save the key and lock it down:
   ```bash
   mkdir -p ~/.oci && mv ~/Downloads/*.pem ~/.oci/oci_api_key.pem && chmod 600 ~/.oci/oci_api_key.pem
   ```
4. Oracle shows a **configuration file preview**. Keep that page open: you need `user`, `fingerprint`, `tenancy` and `region` in Part 3.

### 2.2 SSH keys

Your own login key: you probably have one already. Check:

```bash
ls ~/.ssh/id_ed25519.pub
```

If it says "No such file", create one:

```bash
ssh-keygen -t ed25519 -f ~/.ssh/id_ed25519
```

The deploy key, used only for deploying (by your Mac in path A, or GitHub in path B):

```bash
ssh-keygen -t ed25519 -C docvault-deploy -f ~/.ssh/docvault-deploy -N ""
```

## Part 3: create the server with Terraform (10 min + 3 min boot)

1. Go to the Terraform folder:
   ```bash
   cd /Users/mac/projects/doc-vault-backend/infra/terraform/test-oci
   ```
2. Create your settings file:
   ```bash
   cp terraform.tfvars.example terraform.tfvars
   ```
3. Open it:
   ```bash
   open -e terraform.tfvars
   ```
   Fill it in from the Oracle page in 2.1:
   - `tenancy_ocid` = `tenancy`, `user_ocid` = `user`, `fingerprint` = `fingerprint`, `region` = `region`.
   - `private_key_path = "~/.oci/oci_api_key.pem"`.
   - `compartment_ocid` = the **same value as `tenancy_ocid`** (the root compartment).
   - `admin_ssh_public_key` = the output of `cat ~/.ssh/id_ed25519.pub`.
   - `deploy_ssh_public_key` = the output of `cat ~/.ssh/docvault-deploy.pub`.

   This file is gitignored: it never goes to GitHub.
4. Create the server. When `apply` asks, check that the plan says "6 to add", then type `yes`:
   ```bash
   terraform init
   ```
   ```bash
   terraform apply
   ```
5. **If you see "Out of host capacity":** free ARM servers are sold out in that zone for now.
   - Set `availability_domain_index = 1` in `terraform.tfvars` and run `terraform apply` again (then try `2`).
   - Or retry in an hour, or late at night.
   - Last resort: `ocpus = 2` and `memory_gb = 12` (slower, still enough).
6. Note the outputs: `public_ip` (e.g. `140.238.10.20`) and `api_url` (e.g. `https://api.140-238-10-20.sslip.io`).
7. Set a shortcut. From your Mac, **always use the sslip.io name, not the raw IP**: your network is IPv6-only, and the name routes through its IPv4 gateway.
   ```bash
   export DV=$(terraform output -raw public_ip | tr . -).sslip.io; echo $DV
   ```
8. Wait for first boot to finish, about 3 minutes, until it prints `status: done`:
   ```bash
   ssh -o StrictHostKeyChecking=accept-new ubuntu@$DV 'cloud-init status --wait'
   ```

## Part 4: deploy the stack

### Path A: from your Mac (recommended for the first deploy)

Run from the backend repository root.

1. Copy the code to the server:
   ```bash
   cd /Users/mac/projects/doc-vault-backend
   ```
   ```bash
   rsync -az --delete -e "ssh -i ~/.ssh/docvault-deploy -o StrictHostKeyChecking=accept-new" --exclude .git --exclude node_modules --exclude .venv --exclude '**/dist' --exclude infra/terraform --exclude '.env*' ./ deploy@$DV:/home/deploy/docvault/
   ```
2. Start the deploy in the background on the server, so it survives a dropped connection:
   ```bash
   ssh -i ~/.ssh/docvault-deploy deploy@$DV 'nohup bash /home/deploy/docvault/infra/test/deploy.sh > /home/deploy/deploy.log 2>&1 &'
   ```
3. Watch it (Ctrl-C stops watching, not the deploy):
   ```bash
   ssh -i ~/.ssh/docvault-deploy deploy@$DV 'tail -f /home/deploy/deploy.log'
   ```
   The first deploy takes **20–40 minutes**:
   - building images on ARM;
   - generating every secret into `/opt/docvault/.env` (on the server only);
   - downloading the models (≈3 GB);
   - starting Postgres and creating database roles;
   - running migrations;
   - getting HTTPS certificates.

   It's finished when you see `ready: https://api.<…>.sslip.io`.

To redeploy later (after code changes), repeat steps 1–3. Later deploys take 2–5 minutes.

### Path B: automatically from GitHub (after the repositories are pushed)

1. Backend repo on GitHub → **Settings → Secrets and variables → Actions → New repository secret**:
   - `TEST_HOST` = the sslip name (`echo $DV`). Use the name, not the IP, so it also works over IPv6.
   - `TEST_SSH_KEY` = the private deploy key. Copy it to your clipboard with the command below, paste, then clear the clipboard:
     ```bash
     pbcopy < ~/.ssh/docvault-deploy
     ```
   - `TEST_SSH_KNOWN_HOSTS` = the output of:
     ```bash
     ssh-keyscan $DV 2>/dev/null
     ```
2. **Settings → Environments → New environment** → `test` (optional: *Required reviewers* = you, so every deploy waits for your click).
3. Every push to `main` that passes the tests now deploys. To deploy by hand: **Actions → deploy-test → Run workflow**.

## Part 5: check it's working (5 min)

1. The API answers (`{"status":"ready",…}`):
   ```bash
   curl -s https://api.$DV/health/ready
   ```
2. All containers are up (each shows `running` or `healthy`; `migrate` and `storage-init` show `exited (0)`, which is correct):
   ```bash
   ssh ubuntu@$DV 'sudo docker compose -p docvault-test ps --format "table {{.Service}}\t{{.State}}\t{{.Status}}"'
   ```
3. The models answer (a short JSON reply means the LLM works):
   ```bash
   ssh ubuntu@$DV 'sudo docker exec docvault-test-api-1 node -e "fetch(\"http://llm:8080/health\").then(r=>r.text()).then(console.log)"'
   ```
4. Your sign-in inbox login, generated on the server and never printed in logs. Read it once, save it in your password manager, then open `https://mail.<your sslip name>` in a browser:
   ```bash
   ssh ubuntu@$DV 'sudo cat /opt/docvault/mail-login.txt'
   ```

## Part 6: put the app on your phone (10 min)

1. Build an APK pointed at your server:
   ```bash
   cd /Users/mac/projects/doc-vault-mobile
   ```
   ```bash
   JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home" ANDROID_HOME=$HOME/Library/Android/sdk JAVA_TOOL_OPTIONS=-Djava.net.preferIPv6Addresses=true ./gradlew :androidApp:assembleDebug -Pdocvault.apiBaseUrl=https://api.$DV
   ```
2. Send `androidApp/build/outputs/apk/debug/androidApp-debug.apk` to your phone and install it. Allow "install unknown apps" for your file manager or browser.
3. Open the app → **Continue with email** → your email → open `https://mail.<your sslip name>` → copy the 6-digit code into the app.
4. Upload a PDF. It's readable in seconds. The summary takes ≈1–2 minutes, and the details (dates, amounts…) a few more, because the models run on the server's CPU.

Or use GitHub (after the push): mobile repo → Settings → Variables → `TEST_API_URL` = `https://api.<your sslip name>` → Actions → **test-apk** → Run → download the APK from the run.

## Part 7: day to day

| Task | Command |
|---|---|
| Logs (API + workers) | `ssh ubuntu@$DV 'sudo docker compose -p docvault-test logs -f --tail 100 api worker pyworker'` |
| Restart everything | `ssh ubuntu@$DV 'sudo docker compose -p docvault-test restart'` |
| Database backups | nightly, 7 kept: `ssh ubuntu@$DV 'ls -lh /opt/docvault/backups'` |
| Copy a backup to your Mac | `scp ubuntu@$DV:/opt/docvault/backups/<file>.dump .` |
| Disk space | `ssh ubuntu@$DV 'df -h / && sudo docker system df'` |
| Real email instead of the inbox (optional) | add `MAIL_TRANSPORT=resend`, `RESEND_API_KEY=…` and `MAIL_FROM=…` to `/opt/docvault/.env` **yourself on the server** (`sudo -u deploy nano /opt/docvault/.env`), then redeploy |
| Stop paying attention / delete everything | `cd infra/terraform/test-oci && terraform destroy` (removes the server and all data) |

## Troubleshooting

| Symptom | Fix |
|---|---|
| `Out of host capacity` | Part 3, step 5 |
| `ssh: connect … timed out` | Use `$DV` (the sslip name), not the IP. Wait for `cloud-init status --wait`. |
| Deploy stuck at "waiting for the API" | The log prints the failing service. Common: the first certificate needs port 80 reachable. Check with `curl -I http://api.$DV` (Caddy should answer). |
| `API not ready after 5 minutes` on the first deploy | The models are still loading. Run the deploy again; it's safe. |
| Upload works but files won't open on the phone | `https://s3.<sslip name>` must load (an XML error page is fine): it carries the signed download links. |
| Summary never appears | `ssh ubuntu@$DV 'sudo docker compose -p docvault-test logs --tail 50 worker llm'`. A model timeout is retried automatically (the reaper). |
| Oracle stopped the server ("idle reclaim") | Run `terraform apply` again, then deploy (Path A or B). The data is lost if the boot volume was deleted, so keep a backup on your Mac. |

## What's next

- **Push the repositories** (finish `gh auth login`), so Path B and the CI checks run on every change.
- **Production on AWS**, per `docs/plans/deployment-plan.md` (GPU models, a managed database, backups, scaling). That needs your AWS account and budget approval first.
