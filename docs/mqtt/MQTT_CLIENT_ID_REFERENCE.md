# MQTT Client ID Reference

## Rules & Broker Enforcement

1. **Every active connection MUST have a unique Client ID.** Connecting a second client with the same Client ID immediately disconnects the previous session (`Client <id> already connected, closing old connection`).
2. **Never confuse Username with Client ID:** Two laptops monitoring with `mqtt_monitor_prod` must use distinct Client IDs (`cam-monitor-prod-lead`, `cam-monitor-prod-ops`).
3. **Backend Persistent Sessions (`clean_session=False`):** `cam-api-local` and `cam-api-prod` use fixed Client IDs so Mosquitto holds QoS 1 messages during API restarts or Redis outages.

## Reserved Client IDs

| Environment | Client ID | Username | Session Type | Owner |
|---|---|---|---|---|
| Local | `cam-api-local` | `mqtt_api_local` | Persistent (`c0`) | Local `login_api` container |
| Local | `cam-validator-local-001` | `mqtt_validator_local` | Clean (`c1`) | Local MQTT Explorer / simulator |
| Local | `cam-monitor-local` | `mqtt_monitor_local` | Clean (`c1`) | Local MQTT Explorer Monitor |
| Local | `cam-test-publisher-local` | `mqtt_test_local` | Clean (`c1`) | Local automated/manual test script |
| Production | `cam-api-prod` | `mqtt_api_prod` | Persistent (`c0`) | EC2 `prod_login_api` container |
| Production | `cam-validator-prod-001` | `mqtt_validator_prod` | Clean (`c1`) | Shared/testing validator profile |
| Production | `cam-device-validator-101` | `mqtt_validator_101` | Persistent or Clean | Physical Validator Unit Bus 101 |
| Production | `cam-device-validator-102` | `mqtt_validator_102` | Persistent or Clean | Physical Validator Unit Bus 102 |
| Production | `cam-monitor-prod` | `mqtt_monitor_prod` | Clean (`c1`) | Production MQTT Explorer Monitor |
| Production | `cam-test-publisher-prod` | `mqtt_test_prod` | Clean (`c1`) | Production non-inserting probe |

**Adding future buses (`N = 103, 104, ...`):** Assign username `mqtt_validator_<N>` and Client ID `cam-device-validator-<N>`.
