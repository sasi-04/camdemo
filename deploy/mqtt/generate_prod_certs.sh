#!/usr/bin/env bash
set -euo pipefail

CERT_DIR="/opt/camera-control/mqtt/prod/certs"
mkdir -p "$CERT_DIR"
chmod 700 /opt/camera-control/mqtt /opt/camera-control/mqtt/prod "$CERT_DIR"

# 1. Production Certificate Authority (independent from local CA)
openssl genrsa -out "${CERT_DIR}/ca.key" 4096
openssl req -x509 -new -nodes -key "${CERT_DIR}/ca.key" -sha256 -days 1825 \
  -subj "/CN=CameraControl-Prod-CA/O=CameraControl-Prod/C=IN" \
  -out "${CERT_DIR}/ca.crt"

# 2. Production Broker Server Certificate with IP & DNS SANs
cat > "${CERT_DIR}/server.ext" << 'EOF'
authorityKeyIdentifier=keyid,issuer
basicConstraints=CA:FALSE
keyUsage = digitalSignature, keyEncipherment
extendedKeyUsage = serverAuth
subjectAltName = @alt_names

[alt_names]
DNS.1 = mqtt-broker
DNS.2 = emqx-edge
DNS.3 = localhost
IP.1 = 13.60.166.237
IP.2 = 127.0.0.1
EOF

openssl genrsa -out "${CERT_DIR}/server.key" 2048
openssl req -new -key "${CERT_DIR}/server.key" -subj "/CN=mqtt-broker/O=CameraControl-Prod/C=IN" -out "${CERT_DIR}/server.csr"
openssl x509 -req -in "${CERT_DIR}/server.csr" -CA "${CERT_DIR}/ca.crt" -CAkey "${CERT_DIR}/ca.key" -CAcreateserial \
  -out "${CERT_DIR}/server.crt" -days 825 -sha256 -extfile "${CERT_DIR}/server.ext"

rm -f "${CERT_DIR}/server.csr" "${CERT_DIR}/server.ext" "${CERT_DIR}/ca.srl"
chmod 600 "${CERT_DIR}/ca.key" "${CERT_DIR}/server.key"
chmod 644 "${CERT_DIR}/ca.crt" "${CERT_DIR}/server.crt"
sudo chown 1883:1883 "${CERT_DIR}/server.key" 2>/dev/null || chown 1883:1883 "${CERT_DIR}/server.key" 2>/dev/null || true

echo "=== PRODUCTION CA DETAILS ==="
openssl x509 -in "${CERT_DIR}/ca.crt" -noout -subject -dates -fingerprint -sha256
echo "=== PRODUCTION SERVER CERT DETAILS ==="
openssl x509 -in "${CERT_DIR}/server.crt" -noout -subject -issuer -dates -ext subjectAltName -fingerprint -sha256
echo "=== PRODUCTION CHAIN VERIFY ==="
openssl verify -CAfile "${CERT_DIR}/ca.crt" "${CERT_DIR}/server.crt"
