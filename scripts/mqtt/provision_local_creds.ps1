$ErrorActionPreference = "Stop"

$Root = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$MqttDir = Join-Path $Root "mqtt\local"
$CredFile = Join-Path $MqttDir ".credentials.env"
$EnvFile = Join-Path $Root ".env"

New-Item -ItemType Directory -Force -Path $MqttDir | Out-Null

function New-StrongPassword {
    param([int]$Length = 36)
    $chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789@#%_-+="
    $bytes = New-Object byte[] $Length
    [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $out = -join ($bytes | ForEach-Object { $chars[$_ % $chars.Length] })
    return $out
}

$apiPass = New-StrongPassword 36
$valPass = New-StrongPassword 36
$monPass = New-StrongPassword 36
$tstPass = New-StrongPassword 36

# Store credential reference locally with Unix LF (gitignored; never print to console)
$credLines = @(
    "# Local Staging MQTT Credentials (DO NOT COMMIT)",
    "MQTT_API_USER=mqtt_api_local",
    "MQTT_API_PASSWORD=$apiPass",
    "MQTT_API_CLIENT_ID=cam-api-local",
    "MQTT_VALIDATOR_USER=mqtt_validator_local",
    "MQTT_VALIDATOR_PASSWORD=$valPass",
    "MQTT_VALIDATOR_CLIENT_ID=cam-validator-local-001",
    "MQTT_MONITOR_USER=mqtt_monitor_local",
    "MQTT_MONITOR_PASSWORD=$monPass",
    "MQTT_MONITOR_CLIENT_ID=cam-monitor-local",
    "MQTT_TEST_USER=mqtt_test_local",
    "MQTT_TEST_PASSWORD=$tstPass",
    "MQTT_TEST_CLIENT_ID=cam-test-publisher-local"
)
[System.IO.File]::WriteAllText($CredFile, ($credLines -join "`n") + "`n", [System.Text.UTF8Encoding]::new($false))

# Hash passwords into Mosquitto PBKDF2-SHA512 passwd file inside container without echoing secrets
$hashScript = @'
set -euo pipefail
while IFS='=' read -r k v; do
  case "$k" in
    ""|\#*) continue ;;
    *) export "$k=$v" ;;
  esac
done < /work/.credentials.env
touch /work/passwd
mosquitto_passwd -b -c /work/passwd "$MQTT_API_USER" "$MQTT_API_PASSWORD"
mosquitto_passwd -b /work/passwd "$MQTT_VALIDATOR_USER" "$MQTT_VALIDATOR_PASSWORD"
mosquitto_passwd -b /work/passwd "$MQTT_MONITOR_USER" "$MQTT_MONITOR_PASSWORD"
mosquitto_passwd -b /work/passwd "$MQTT_TEST_USER" "$MQTT_TEST_PASSWORD"
chmod 600 /work/passwd /work/acl
chown 1883:1883 /work/passwd /work/acl
echo "Generated hashed Mosquitto passwd entries:"
cut -d: -f1 /work/passwd
'@
$hashB64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes(($hashScript -replace "`r", "")))
docker run --rm --entrypoint sh -v "${MqttDir}:/work" eclipse-mosquitto:2.0.20 -c "printf '%s' '$hashB64' | base64 -d | sh -eu"
if ($LASTEXITCODE -ne 0) { throw "Mosquitto password generation failed" }

# Update ONLY MQTT_* keys in .env while preserving DB/JWT/CORS/Redis settings
if (Test-Path $EnvFile) {
    $existing = Get-Content $EnvFile
    $updates = @{
        "MQTT_BROKER_HOST"   = "mqtt-broker"
        "MQTT_BROKER_PORT"   = "8883"
        "MQTT_TLS_ENABLED"   = "true"
        "MQTT_CA_CERTS"      = "/etc/mqtt/ca.crt"
        "MQTT_TLS_INSECURE"  = "false"
        "MQTT_USERNAME"      = "mqtt_api_local"
        "MQTT_PASSWORD"      = $apiPass
        "MQTT_TOPIC"         = "bus/+/passenger/validation"
        "MQTT_CLIENT_ID"     = "cam-api-local"
        "MQTT_QOS"           = "1"
    }
    $seen = @{}
    $newLines = foreach ($line in $existing) {
        if ($line -match '^([A-Za-z0-9_]+)=') {
            $k = $Matches[1]
            if ($updates.ContainsKey($k)) {
                $seen[$k] = $true
                "$k=$($updates[$k])"
                continue
            }
        }
        $line
    }
    foreach ($k in $updates.Keys) {
        if (-not $seen.ContainsKey($k)) {
            $newLines += "$k=$($updates[$k])"
        }
    }
    [System.IO.File]::WriteAllText($EnvFile, ($newLines -join "`n") + "`n", [System.Text.UTF8Encoding]::new($false))
    Write-Output "Updated MQTT_* keys in .env cleanly (existing DB/JWT/Redis keys preserved)."
} else {
    Write-Error "Missing $EnvFile"
}
