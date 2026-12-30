$ErrorActionPreference = "Stop"

$Root = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$CertDir = Join-Path $Root "mqtt\local\certs"
$ExportDir = Join-Path $HOME "cam-mqtt-certs"

New-Item -ItemType Directory -Force -Path $CertDir | Out-Null
New-Item -ItemType Directory -Force -Path $ExportDir | Out-Null

$opensslScript = @'
set -euo pipefail
apk add --no-cache openssl >/dev/null

# 1. Local Certificate Authority (CameraControl-Local-CA)
openssl genrsa -out /certs/ca.key 4096
openssl req -x509 -new -nodes -key /certs/ca.key -sha256 -days 1825 \
  -subj "/CN=CameraControl-Local-CA/O=CameraControl-Local/C=IN" \
  -out /certs/ca.crt

# 2. Local Broker Server Certificate with SANs
cat > /certs/server.ext << 'EOF'
authorityKeyIdentifier=keyid,issuer
basicConstraints=CA:FALSE
keyUsage = digitalSignature, keyEncipherment
extendedKeyUsage = serverAuth
subjectAltName = @alt_names

[alt_names]
DNS.1 = mqtt-broker
DNS.2 = emqx-edge
DNS.3 = localhost
IP.1 = 127.0.0.1
EOF

openssl genrsa -out /certs/server.key 2048
openssl req -new -key /certs/server.key -subj "/CN=mqtt-broker/O=CameraControl-Local/C=IN" -out /certs/server.csr
openssl x509 -req -in /certs/server.csr -CA /certs/ca.crt -CAkey /certs/ca.key -CAcreateserial \
  -out /certs/server.crt -days 825 -sha256 -extfile /certs/server.ext

rm -f /certs/server.csr /certs/server.ext /certs/ca.srl
chmod 600 /certs/ca.key /certs/server.key
chown 1883:1883 /certs/server.key
chmod 644 /certs/ca.crt /certs/server.crt

echo "=== LOCAL CA DETAILS ==="
openssl x509 -in /certs/ca.crt -noout -subject -dates -fingerprint -sha256
echo "=== LOCAL SERVER CERT DETAILS ==="
openssl x509 -in /certs/server.crt -noout -subject -issuer -dates -ext subjectAltName -fingerprint -sha256
echo "=== LOCAL CHAIN VERIFY ==="
openssl verify -CAfile /certs/ca.crt /certs/server.crt
'@

$b64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes(($opensslScript -replace "`r", "")))
docker run --rm --entrypoint sh -v "${CertDir}:/certs" eclipse-mosquitto:2.0.20 -c "printf '%s' '$b64' | base64 -d | sh -eu"
if ($LASTEXITCODE -ne 0) { throw "Certificate generation failed" }

# Copy public CA certificate ONLY (never .key) to Desktop cert folder for MQTT Explorer
Copy-Item -Path (Join-Path $CertDir "ca.crt") -Destination (Join-Path $ExportDir "cam-local-ca.crt") -Force
Write-Output "Exported public local CA for MQTT Explorer to: $ExportDir\cam-local-ca.crt"
