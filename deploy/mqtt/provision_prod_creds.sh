#!/usr/bin/env bash
set -euo pipefail

PROD_DIR="/opt/camera-control"
MQTT_DIR="${PROD_DIR}/mqtt/prod"
CRED_FILE="${MQTT_DIR}/.credentials.env"
PASSWD_FILE="${MQTT_DIR}/passwd"
ENV_FILE="${PROD_DIR}/.env.prod"

[ -f "$ENV_FILE" ] || { echo "ERROR: Missing $ENV_FILE" >&2; exit 1; }
mkdir -p "$MQTT_DIR"
chmod 700 "$MQTT_DIR"

gen_pw() {
  # 36-char URL/shell-safe strong random password (alphanumeric + safe symbols)
  python3 -c 'import secrets, string; chars=string.ascii_letters+string.digits+"@#%_-+="; print("".join(secrets.choice(chars) for _ in range(36)))'
}

API_PW="$(gen_pw)"
VAL_PW="$(gen_pw)"
VAL101_PW="$(gen_pw)"
VAL102_PW="$(gen_pw)"
MON_PW="$(gen_pw)"
TST_PW="$(gen_pw)"

umask 077
cat > "$CRED_FILE" << EOF
# Production MQTT Credentials (EC2 ONLY - chmod 600 - DO NOT COMMIT)
MQTT_API_USER=mqtt_api_prod
MQTT_API_PASSWORD=${API_PW}
MQTT_API_CLIENT_ID=cam-api-prod
MQTT_VALIDATOR_USER=mqtt_validator_prod
MQTT_VALIDATOR_PASSWORD=${VAL_PW}
MQTT_VALIDATOR_CLIENT_ID=cam-validator-prod-001
MQTT_VALIDATOR_101_USER=mqtt_validator_101
MQTT_VALIDATOR_101_PASSWORD=${VAL101_PW}
MQTT_VALIDATOR_101_CLIENT_ID=cam-device-validator-101
MQTT_VALIDATOR_102_USER=mqtt_validator_102
MQTT_VALIDATOR_102_PASSWORD=${VAL102_PW}
MQTT_VALIDATOR_102_CLIENT_ID=cam-device-validator-102
MQTT_MONITOR_USER=mqtt_monitor_prod
MQTT_MONITOR_PASSWORD=${MON_PW}
MQTT_MONITOR_CLIENT_ID=cam-monitor-prod
MQTT_TEST_USER=mqtt_test_prod
MQTT_TEST_PASSWORD=${TST_PW}
MQTT_TEST_CLIENT_ID=cam-test-publisher-prod
EOF
chmod 600 "$CRED_FILE"

touch "$PASSWD_FILE"
chmod 600 "$PASSWD_FILE"

docker run --rm -i --entrypoint sh -v "${MQTT_DIR}:/work" eclipse-mosquitto:2.0.20 -s << 'EOS'
set -euo pipefail
. /work/.credentials.env
mosquitto_passwd -b -c /work/passwd "$MQTT_API_USER" "$MQTT_API_PASSWORD"
mosquitto_passwd -b /work/passwd "$MQTT_VALIDATOR_USER" "$MQTT_VALIDATOR_PASSWORD"
mosquitto_passwd -b /work/passwd "$MQTT_VALIDATOR_101_USER" "$MQTT_VALIDATOR_101_PASSWORD"
mosquitto_passwd -b /work/passwd "$MQTT_VALIDATOR_102_USER" "$MQTT_VALIDATOR_102_PASSWORD"
mosquitto_passwd -b /work/passwd "$MQTT_MONITOR_USER" "$MQTT_MONITOR_PASSWORD"
mosquitto_passwd -b /work/passwd "$MQTT_TEST_USER" "$MQTT_TEST_PASSWORD"
chmod 600 /work/passwd
chown 1883:1883 /work/passwd 2>/dev/null || true
if [ -f /work/acl ]; then chmod 600 /work/acl; chown 1883:1883 /work/acl 2>/dev/null || true; fi
echo "Provisioned production Mosquitto accounts:"
cut -d: -f1 /work/passwd
EOS

# Safely update ONLY MQTT_* values in .env.prod while preserving POSTGRES/JWT/CORS/Redis
python3 - << 'PY'
from pathlib import Path

env_path = Path("/opt/camera-control/.env.prod")
cred_path = Path("/opt/camera-control/mqtt/prod/.credentials.env")

creds = {}
for line in cred_path.read_text().splitlines():
    if "=" in line and not line.startswith("#"):
        k, v = line.split("=", 1)
        creds[k] = v

updates = {
    "MQTT_BROKER_HOST": "mqtt-broker",
    "MQTT_BROKER_PORT": "8883",
    "MQTT_TLS_ENABLED": "true",
    "MQTT_CA_CERTS": "/etc/mqtt/ca.crt",
    "MQTT_TLS_INSECURE": "false",
    "MQTT_USERNAME": creds["MQTT_API_USER"],
    "MQTT_PASSWORD": creds["MQTT_API_PASSWORD"],
    "MQTT_TOPIC": "bus/+/passenger/validation",
    "MQTT_CLIENT_ID": creds["MQTT_API_CLIENT_ID"],
    "MQTT_QOS": "1",
}

lines = env_path.read_text().splitlines()
seen = set()
out = []
for line in lines:
    if "=" in line and not line.lstrip().startswith("#"):
        k = line.split("=", 1)[0]
        if k in updates:
            out.append(f"{k}={updates[k]}")
            seen.add(k)
            continue
    out.append(line)

for k, v in updates.items():
    if k not in seen:
        out.append(f"{k}={v}")

env_path.write_text("\n".join(out) + "\n")
print("Updated MQTT_* keys in .env.prod cleanly (all other keys preserved).")
PY
chmod 600 "$ENV_FILE"
