# 07 — Server, Network & Deployment Plan

**Phase:** 0 (Design). Step-by-step install scripts follow in Phase 10 (`deploy/`).

---

## 1. Server baseline

| Item | Recommendation |
|---|---|
| OS | Windows Server 2022 / 2025 Standard, fully patched |
| CPU / RAM | ≥ 8 cores, ≥ 32 GB RAM (ONLYOFFICE VM 8 GB / 4 vCPU; MySQL 4 GB; Node + ClamAV 3 GB; OS headroom) |
| Disks | `C:` OS + apps. **`D:` dedicated data volume** (RAID 1/10, NTFS) for `D:\CompanyWorkspace` and MySQL data. Separate backup target (NAS or `E:` USB rotation) |
| Roles/features | Hyper-V (for the ONLYOFFICE VM), Windows Defender, Windows Firewall |
| Hyper-V caveat | If this server is itself a VM, nested virtualisation must be enabled on its host. Otherwise use a separate small Linux box/VM for ONLYOFFICE |
| UPS | Recommended. MySQL and the version-write path are crash-safe, but a UPS avoids unclean RAID rebuilds |

## 2. Component placement

| Component | Where | Runs as | Listens on |
|---|---|---|---|
| Caddy 2 (with DNS-provider plugin) | Windows | Windows service (via `sc.exe`/NSSM) | `10.10.0.10:443`, `10.66.0.1:443` (WG interface), `:80` → redirect |
| Node.js 22 LTS API | Windows | Windows service (NSSM), dedicated low-privilege local account `svc-dmcs` | `127.0.0.1:4000` + `10.10.0.10:4000` (internal ONLYOFFICE routes only, firewalled to VM IP) |
| React SPA | Windows | Static files served by Caddy | — |
| MySQL 8.0 / 8.4 LTS | Windows | MySQL service | `127.0.0.1:3306` |
| ClamAV (clamd + freshclam) | Windows | Windows services | `127.0.0.1:3310` |
| ONLYOFFICE Docs Community | Hyper-V VM, Ubuntu 24.04, Docker | `docker compose` with `restart: always` | `10.10.0.11:80`. Reachable only from the Windows host |
| WireGuard | Windows (WireGuard for Windows, tunnel service) **or** the edge firewall if it supports WG (preferred: keeps VPN off the app server) | service | UDP 51820 |

### File system ACLs
- `D:\CompanyWorkspace`: Full control for `SYSTEM`, `Administrators`, `svc-dmcs`. **No** inherited `Users` access. **Not** shared over SMB.
- The `svc-dmcs` account has no interactive logon right.

## 3. Storage layout

```
D:\CompanyWorkspace\
├── Documents\                 # immutable version blobs, grouped by owning department
│   ├── HR\<doc-uuid>\v0001-<rand>.docx
│   ├── FIN\…  ADM\…  IT\…  OPS\…  PRC\…  MGT\…
│   ├── COMPANY\…              # company-wide library
│   └── PERSONAL\<user-id>\…   # "My Documents"
├── Temporary\
│   ├── uploads\               # multer target (in-flight)
│   ├── quarantine\            # awaiting/failed ClamAV scan
│   └── onlyoffice\            # edited files downloaded from DS before commit
├── Backups\                   # local staging for dumps (pushed offsite by restic)
│   └── mysql\
└── Logs\
    ├── api\  caddy\  backup\
```

**On the brief's `Versions\` folder:** every version, including the current one, is a write-once file under `Documents\<DEPT>\<doc-uuid>\` (ADR-7). A separate `Versions\` tree would mean moving live files on every save, which can lose data if the server crashes mid-move. With this layout, the newest `vNNNN` in a document folder is the current version, and older ones are its history.

**Safe naming:** the on-disk name is generated server-side as `v{NNNN}-{12 random hex}.{allowlisted-ext}`. The folder is the document UUID and the department code comes from an allow-list. The original filename lives only in MySQL.

## 4. Network design

```mermaid
flowchart TB
  INET((Internet))
  FW[Edge firewall / router<br/>static public IP<br/>forward UDP 51820 only]
  subgraph HQ["HQ LAN 10.10.0.0/24"]
    SRV[Windows Server 10.10.0.10<br/>DHCP reservation + static config]
    VM[ONLYOFFICE VM 10.10.0.11]
    DNS[Internal DNS<br/>AD DNS or router DNS]
    PCs[Office PCs]
  end
  BR[Branch LAN 10.20.0.0/24<br/>site-to-site WireGuard]
  HOME[Remote users<br/>WG client 10.66.0.x/32]

  INET --- FW
  FW --- HQ
  BR -. WG tunnel .- FW
  HOME -. WG tunnel .- FW
```

### 4.1 Split DNS
| Resolver | `documents.companydomain.com` → |
|---|---|
| Public DNS (registrar) | **No A record** (VPN-only). Only the `_acme-challenge` TXT records are managed here, by Caddy, through the DNS API |
| Office internal DNS | `10.10.0.10` |
| WireGuard clients | `DNS = 10.10.0.10` (or internal DNS IP) in the client config → same answer |
| Branch DNS | Conditional forwarder for `companydomain.com` → HQ DNS |

### 4.2 TLS
Caddy obtains a Let's Encrypt certificate using the **DNS-01** challenge (Caddy built with the plugin for the company's DNS provider, e.g. Cloudflare). This needs no inbound port 80/443 from the internet. HSTS is enabled. TLS 1.2+ only.

### 4.3 WireGuard
- Server/tunnel network `10.66.0.0/24`. Each employee gets their own peer/key pair. Revoking a user's access means removing their peer.
- Client `AllowedIPs = 10.10.0.10/32` (split tunnel: only DMCS traffic goes through the VPN). Optionally `10.10.0.0/24` for IT staff.
- Branches: site-to-site peers with `AllowedIPs` set to the branch subnet.
- Key generation and the per-user config are produced by the IT admin. Configs are delivered via QR code / an encrypted channel, never by email in plain text.

### 4.4 Windows Firewall rules (inbound)

| Rule | Port | Source | Allow |
|---|---|---|---|
| HTTPS | TCP 443 | `10.10.0.0/24`, `10.20.0.0/24`, `10.66.0.0/24` | ✅ |
| HTTP→HTTPS redirect | TCP 80 | same | ✅ |
| ONLYOFFICE → API internal | TCP 4000 | `10.10.0.11/32` only | ✅ |
| WireGuard | UDP 51820 | any (if WG terminates on the server) | ✅ |
| MySQL | TCP 3306 | — | ❌ (bound to loopback anyway) |
| RDP | TCP 3389 | IT admin subnet / VPN admin peers only | ✅ restricted |
| SMB | 445 | — | ❌ for `D:\CompanyWorkspace` |

On the ONLYOFFICE VM, `ufw` allows port 80 from `10.10.0.10` only, and SSH from the admin subnet only.

## 5. Caddyfile (target shape)

```caddyfile
{
    email it@companydomain.com
}

documents.companydomain.com {
    tls {
        dns cloudflare {env.CF_API_TOKEN}
    }
    encode zstd gzip
    header {
        Strict-Transport-Security "max-age=31536000; includeSubDomains"
        X-Content-Type-Options nosniff
        Referrer-Policy strict-origin-when-cross-origin
        -Server
    }

    handle /api/* {
        reverse_proxy 127.0.0.1:4000
    }
    handle /socket.io/* {
        reverse_proxy 127.0.0.1:4000
    }
    handle_path /office/* {
        reverse_proxy 10.10.0.11:80 {
            header_up X-Forwarded-Host {host}
            header_up X-Forwarded-Proto https
            header_up X-Forwarded-Prefix /office
        }
    }
    handle {
        root * C:\dmcs\web\dist
        try_files {path} /index.html
        file_server
    }

    request_body {
        max_size 200MB
    }
    log {
        output file D:\CompanyWorkspace\Logs\caddy\access.log {
            roll_size 50MiB
            roll_keep 30
        }
    }
}
```

## 6. ONLYOFFICE VM (`/opt/onlyoffice/docker-compose.yml`, target shape)

```yaml
services:
  documentserver:
    image: onlyoffice/documentserver:<pinned-version>
    restart: always
    ports: ["80:80"]
    environment:
      JWT_ENABLED: "true"
      JWT_SECRET: ${ONLYOFFICE_JWT_SECRET}
      JWT_HEADER: AuthorizationJwt
      ALLOW_PRIVATE_IP_ADDRESS: "true"   # DS must fetch from 10.10.0.10
      WOPI_ENABLED: "false"
    volumes:
      - ./data:/var/www/onlyoffice/Data
      - ./logs:/var/log/onlyoffice
      - ./lib:/var/lib/onlyoffice
      - ./db:/var/lib/postgresql
```

Health check: `GET http://10.10.0.11/healthcheck` → `true`. The API's `/api/v1/health` reports DS reachability.

## 7. Backup & disaster recovery

| What | How | When | Retention |
|---|---|---|---|
| MySQL | `mysqldump --single-transaction --routines --triggers --events` → gzip → `Backups\mysql\` | Daily 01:00 | 14 local |
| Documents + dumps + config (`C:\dmcs\config`, Caddyfile, `.env` encrypted) | **restic** (encrypted, deduplicated, incremental) → NAS repo **and** offsite repo (cloud S3/B2 or rotated USB disk taken offsite) | Daily 02:00 | `--keep-daily 14 --keep-weekly 8 --keep-monthly 12 --keep-yearly 3` |
| ONLYOFFICE VM | Hyper-V export / checkpoint before upgrades | Before every upgrade | Last 2 |
| Integrity | `restic check --read-data-subset=5%` daily; full `check` weekly; SHA-256 of each version blob stored in DB and spot-verified | Daily/weekly | — |
| Restore drill | Script restores the latest dump into a scratch DB + random blob sample, then verifies the checksums | Monthly | Report stored |

- Scheduled with **Windows Task Scheduler** running PowerShell scripts under a backup service account.
- Each run POSTs a result JSON to `/internal/backups/report` (loopback). This feeds the **Admin → Backups** page and alerts admins on failure.
- Restore runbook (`docs/runbooks/restore.md`, Phase 10): full-server rebuild, single-document restore, point-in-time DB restore.

## 8. Process supervision & recovery after restart
- All services are set to **Automatic (Delayed Start)**. Order: MySQL → ClamAV → API → Caddy. The VM is set to "Always start automatically".
- The API retries DB/ClamAV/DS connections with backoff at boot and reports `degraded` on `/health` until all are healthy.
- Uploads are rejected (fail closed) while ClamAV is down. Reading and editing continue.
- Orphaned `Temporary\` files older than 24 h are cleaned by the job scheduler.

## 9. Deployment pipeline (manual, scripted)
1. Build on a workstation/CI: `npm ci && npm run build && npm test`.
2. Copy the release archive to `C:\dmcs\releases\<version>`.
3. `deploy\release.ps1`: stop the API service → run `knex migrate:latest` and `db grants dmcs_app` (migration user; per-table grants, `activity_logs` append-only) → switch the `C:\dmcs\current` junction → start the service → health check → roll back the junction on failure.
4. Migrations are forward-only and must be backward-compatible with the previous release (expand/contract).

## 10. Pre-production checklist
- [ ] ONLYOFFICE Community licence (AGPL v3) and its **20-connection limit** confirmed acceptable, or an Enterprise licence purchased
- [ ] Domain + DNS provider API token for DNS-01
- [ ] Static public IP confirmed; edge firewall forwards only UDP 51820
- [ ] SMTP relay for password reset and notification emails
- [ ] Offsite backup target chosen and first full backup + restore drill passed
- [ ] Pen-test style checks from a non-VPN network: nothing answers on 443/3306/3389
