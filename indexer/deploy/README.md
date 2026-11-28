# Running the relay on DigitalOcean

The relay is the indexer plus Redis, with Caddy in front of it for HTTPS. It serves
`https://relay.mingomart.nakamingos.io`. All three run with Docker Compose on one droplet,
which is DigitalOcean's name for a virtual server.

Run only one mainnet indexer against the production database at a time. Don't run
`yarn start:mainnet` locally against prod while the server is running.

## 1. Create the droplet

In the DigitalOcean dashboard, go to **Create → Droplets** and choose:

- **Image:** Ubuntu 24.04 LTS.
- **Size:** Basic, Regular, 1 GB RAM ($6/mo) is enough to run it. Building the image needs more
  memory, and step 3 adds swap for that. For headroom, pick 2 GB ($12/mo) and skip the swap.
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

```bash
cd /opt/mingomart/indexer/deploy
docker compose up -d --build
docker compose logs -f indexer        # Ctrl-C stops following; the indexer keeps running
```

The first build takes a few minutes. The indexer then catches up from the last block in the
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
| Update to the latest code | `git -C /opt/mingomart pull && docker compose up -d --build` |
| Restart | `docker compose restart indexer` |
| Stop everything | `docker compose down` |
| Logs | `docker compose logs -f --tail 200 indexer` |
| Status | `docker compose ps` |

Containers restart on their own after a crash or a reboot. Redis data and Caddy's certificates
are kept in Docker volumes when containers are recreated.
