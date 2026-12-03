# Running the relay on DigitalOcean

The relay is the indexer plus Redis, with Caddy in front of it for HTTPS. It serves
`https://relay.mingomart.nakamingos.io`. All three run with Docker Compose on one droplet,
which is DigitalOcean's name for a virtual server.

Run only one mainnet indexer against the production database at a time. Don't run
`yarn start:mainnet` locally against prod while the server is running.

## 1. Create the droplet

In the DigitalOcean dashboard, go to **Create → Droplets** and choose:

- **Image:** Ubuntu 24.04 LTS.
- **Size:** Basic, Regular, 1 GB RAM ($6/mo) is enough. GitHub Actions builds the image, so the
  server only runs it. Step 3 still adds swap, for the rare build on the server itself.
- **Region:** anywhere near you. The relay talks mostly to Supabase and the RPC.
- **Authentication:** SSH key. Paste your public key (`cat ~/.ssh/id_ed25519.pub`). If you don't
  have one, create it with `ssh-keygen -t ed25519`.

Note the droplet's public IPv4 address.

## 2. Point the relay hostname at it

In Cloudflare, open **nakamingos.io → DNS → Add record**:

- **Type:** A
- **Name:** `relay.mingomart`
- **IPv4 address:** the droplet's IP
- **Proxy status:** DNS only (grey cloud)

The record must be **DNS only**. Caddy gets the HTTPS certificate itself. Cloudflare's free
certificate doesn't cover a second-level name like `relay.mingomart.nakamingos.io`, so a proxied
(orange) record would break HTTPS.

## 3. Set up the server (once)

```bash
ssh root@<droplet-ip>

# Docker
curl -fsSL https://get.docker.com | sh

# Firewall: SSH and web only
ufw allow OpenSSH && ufw allow 80 && ufw allow 443 && ufw --force enable

# 2 GB swap (skip on a 2 GB droplet)
fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
echo '/swapfile none swap sw 0 0' >> /etc/fstab

# The code
git clone --branch development https://github.com/nakamingos/mingoMart.git /opt/mingomart
```

## 4. Send the settings

On **your machine**, from the repo root:

```bash
python3 indexer/deploy/make-server-env.py
scp indexer/deploy/.env.server root@<droplet-ip>:/opt/mingomart/indexer/deploy/.env.server
```

`.env.server` holds the production database key, the RPC URLs and the bot tokens. It is
gitignored and stays only on your machine and the server. Rerun both commands whenever you change
your local `.env` or `.env.mainnet`.

## 5. Start it

This starts live indexing into the production database.

The image comes from GitHub Actions (see [Automatic deploys](#automatic-deploys)), so it must
have run at least once.

```bash
cd /opt/mingomart/indexer/deploy
./deploy.sh
docker compose logs -f indexer        # Ctrl-C stops following; the indexer keeps running
```

The indexer catches up from the last block in the
database at about a block a second. Live blocks come from the free public RPC. Older blocks,
which that RPC no longer keeps receipts for, come from `RPC_URL_BACKUP_L1`.

To check it from anywhere:

```bash
curl "https://relay.mingomart.nakamingos.io/socket.io/?EIO=4&transport=polling"
# → 0{"sid":...}
```

## Everyday commands

Run these from `/opt/mingomart/indexer/deploy`:

| What | Command |
| --- | --- |
| Update to the latest image | `./deploy.sh` (GitHub Actions does this on each push) |
| Restart | `docker compose restart indexer` |
| Stop everything | `docker compose down` |
| Logs | `docker compose logs -f --tail 200 indexer` |
| Status | `docker compose ps` |

Containers restart on their own after a crash or a reboot. Redis data and Caddy's certificates
are kept in Docker volumes when containers are recreated.

## Automatic deploys

Pushing to `development` deploys the relay when the push changes anything under `indexer/`. The
**Deploy indexer** workflow (`.github/workflows/deploy-indexer.yml`) does it in two steps:

1. It builds the image from `indexer/Dockerfile` and pushes it to
   `ghcr.io/nakamingos/mingomart-indexer`, tagged `latest` and with the commit hash.
2. It connects to the server over SSH and runs `deploy.sh`. The script pulls the repo, pulls the
   new image, restarts the indexer, and reloads Caddy.

Progress shows in the repo's **Actions** tab, which also has **Run workflow** for running it by
hand. Sales that happen during the restart aren't lost, because the indexer resumes from the last
block in the database.

### Setup (once)

1. **Deploy key.** On your machine, create a key with no passphrase that is used only for this:

   ```bash
   ssh-keygen -t ed25519 -N '' -C mingomart-deploy -f /tmp/mingomart-deploy
   gh secret set DEPLOY_SSH_KEY --repo nakamingos/mingoMart < /tmp/mingomart-deploy
   cat /tmp/mingomart-deploy.pub     # needed for the next step
   rm /tmp/mingomart-deploy
   ```

2. **Allow it on the server, for `deploy.sh` only.** On the server, add this line to
   `/root/.ssh/authorized_keys`, with the `.pub` contents at the end:

   ```
   command="/opt/mingomart/indexer/deploy/deploy.sh",restrict ssh-ed25519 AAAA... mingomart-deploy
   ```

   `restrict` blocks a terminal and port forwarding. `command=` runs `deploy.sh` whatever the
   connection asks for, so the key can't open a shell.

3. **Make the image public, after the first build.** GitHub creates the package as private, and
   the server pulls it without logging in. In the **nakamingos** organization, open
   **Packages → mingomart-indexer → Package settings → Change visibility → Public**. The image
   holds the same code as this public repo. `.env` files are never in it, because settings come
   from `.env.server` when it runs. Then use **Re-run failed jobs** on that first run.

If the server's host key ever changes (for example on a new droplet), update the `known_hosts`
line in the workflow. It must match `ssh-keyscan -t ed25519 relay.mingomart.nakamingos.io`.

### Building on the server instead

If GitHub Actions is unavailable, build the image on the server. This takes a few minutes and
uses swap:

```bash
cd /opt/mingomart/indexer/deploy
git -C /opt/mingomart pull
docker build -f /opt/mingomart/indexer/Dockerfile -t ghcr.io/nakamingos/mingomart-indexer:latest /opt/mingomart
docker compose up -d
```
