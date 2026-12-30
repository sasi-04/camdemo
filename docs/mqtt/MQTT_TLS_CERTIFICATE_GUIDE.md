# MQTT TLS Certificate Guide

## 1. Strict Environment Separation

Local and production CAs are **completely independent**. Never copy production private keys (`ca.key`, `server.key`) to Windows, and never overwrite local CA with production CA.

| Environment | CA Common Name | Server CN & SANs | SHA-256 Fingerprints | Validity |
|---|---|---|---|---|
| **Local Development** | `CameraControl-Local-CA` | `CN=mqtt-broker`; SANs: `DNS:mqtt-broker`, `DNS:emqx-edge`, `DNS:localhost`, `IP:127.0.0.1` | CA: `A1:26:1F:18:A3:7A:43:1E:65:48:20:54:BC:09:0C:CF:2F:62:FC:AE:74:20:C8:7A:8C:E6:27:66:00:4E:43:70`<br>Server: `A1:4C:D6:93:A1:59:BA:76:2B:5E:08:66:56:71:39:2B:79:A8:6D:54:7B:25:41:E9:6A:B3:99:35:7F:34:EB:8B` | CA: 5 yrs (to Dec 2031)<br>Server: 825 days (to Mar 2029) |
| **Production EC2** | `CameraControl-Prod-CA` | `CN=mqtt-broker`; SANs: `DNS:mqtt-broker`, `DNS:emqx-edge`, `DNS:localhost`, `IP:13.60.166.237`, `IP:127.0.0.1` | CA: `CC:5E:69:0B:CA:35:6E:5D:10:1D:93:91:62:BF:9D:C2:EF:D0:03:72:EA:F9:63:70:97:6C:25:94:C8:C9:A8:05`<br>Server: `0C:7A:8C:AD:97:D6:BE:74:40:6A:11:CA:2D:E3:8D:95:C2:6C:1B:AD:D9:56:61:1C:38:4D:2A:21:5E:E3:99:8F` | CA: 5 yrs (to Dec 2031)<br>Server: 825 days (to Mar 2029) |

## 2. Certificate Paths & Permissions

- **Local (`D:\login docker demo`):**
  - `mqtt/local/certs/{ca.crt, ca.key, server.crt, server.key}` (broker mounts `ca.crt`, `server.crt`, `server.key` `:ro`; API & Worker mount `ca.crt` -> `/etc/mqtt/ca.crt:ro`)
  - Windows public CA copy for MQTT Explorer: `%USERPROFILE%\cam-mqtt-certs\cam-local-ca.crt`
- **Production (`/opt/camera-control`):**
  - `/opt/camera-control/mqtt/prod/certs/{ca.crt, ca.key, server.crt, server.key}` (`server.key` `0600` owned by `1883:1883`, `ca.key` `0600` `ubuntu`, public certs `0644`)
  - Windows public CA copy for MQTT Explorer: `%USERPROFILE%\cam-mqtt-certs\cam-prod-ca.crt`

## 3. Verification Commands

**Windows PowerShell (Public CA file hash & TLS test):**
```powershell
Get-FileHash "$HOME\cam-mqtt-certs\cam-prod-ca.crt" -Algorithm SHA256
# Expected hash: 2968D0A49EFF1910D104AE076D6DE8FBB1D1CB90CD6D118F0723A2836984824D
```

**Linux / EC2 OpenSSL Verification:**
```bash
openssl verify -CAfile /opt/camera-control/mqtt/prod/certs/ca.crt /opt/camera-control/mqtt/prod/certs/server.crt
openssl x509 -in /opt/camera-control/mqtt/prod/certs/ca.crt -noout -subject -dates -fingerprint -sha256
openssl s_client -connect 127.0.0.1:8883 -CAfile /opt/camera-control/mqtt/prod/certs/ca.crt </dev/null
```

## 4. Rotation / Renewal

- **Server Cert (every <=825 days):** Re-run [generate_local_certs.ps1](file:///D:/login%20docker%20demo/scripts/mqtt/generate_local_certs.ps1) or [generate_prod_certs.sh](file:///D:/login%20docker%20demo/deploy/mqtt/generate_prod_certs.sh) (if keeping existing CA, only sign a new CSR against existing `ca.key`/`ca.crt` so devices/explorers do not need CA updates), then restart `mqtt-broker`.
- **Mutual TLS Note:** Client certificates (`require_certificate false`) are disabled because physical validators authenticate via per-device PBKDF2-SHA512 MQTT credentials over TLS; mTLS is not required.
