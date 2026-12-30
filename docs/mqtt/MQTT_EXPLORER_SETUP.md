# MQTT Explorer Setup Guide (Windows)

Create **4 separate connection profiles** in MQTT Explorer so you never mix local vs production CAs or monitoring vs publishing credentials.

> **Golden Rules:**
> 1. **Validate certificate** must stay **ON** (never disable).
> 2. **Never publish to `bus/+/passenger/validation` (`+` is a subscribe wildcard).** Publishing to `+` violates MQTT and causes Mosquitto to immediately disconnect the session (`Disconnected from server`).
> 3. **Remove `#` and `$SYS/#`** from Advanced Subscriptions on all profiles.

---

## Profile 1 — Local MQTT Monitoring (Read-Only)
- **Name:** `CAM Local Monitor`
- **Protocol / Host / Port:** `mqtt://` with **TLS = ON**, Host `127.0.0.1` (or `localhost`), Port `8883`
- **Validate Certificate:** **ON**
- **Advanced → Certificates → Server Certificate (CA):** `C:\Users\DELL\cam-mqtt-certs\cam-local-ca.crt`
- **Client Certificate / Client Key:** *(Leave empty)*
- **Username:** `mqtt_monitor_local`
- **Password:** Retrieve from local `D:\login docker demo\mqtt\local\.credentials.env` (`MQTT_MONITOR_PASSWORD`)
- **Advanced → Client ID:** `cam-monitor-local`
- **MQTT Version / Keep Alive:** `3.1.1` / `60`
- **Advanced → Subscriptions:** **Only** `bus/#` (`QoS 1`) — delete `#` and `$SYS/#`
- **Publish:** Do **not** publish from this profile.

## Profile 2 — Local MQTT Publisher (Validator Testing)
- **Name:** `CAM Local Test Publisher`
- **Protocol / Host / Port:** `mqtt://` with **TLS = ON**, Host `127.0.0.1`, Port `8883`
- **Validate Certificate:** **ON**
- **Server Certificate (CA):** `C:\Users\DELL\cam-mqtt-certs\cam-local-ca.crt`
- **Username:** `mqtt_test_local` *(use `mqtt_validator_local` if testing other bus IDs)*
- **Password:** From `mqtt\local\.credentials.env` (`MQTT_TEST_PASSWORD` or `MQTT_VALIDATOR_PASSWORD`)
- **Advanced → Client ID:** `cam-test-publisher-local` *(must differ from Profile 1!)*
- **Advanced → Subscriptions:** Leave empty *(subscribe is denied for publisher accounts)*
- **Publish Topic:** `bus/999/passenger/validation` | **QoS:** `1` | **Retain:** **OFF**

## Profile 3 — Production MQTT Monitoring (Read-Only)
- **Name:** `CAM Production Monitor`
- **Protocol / Host / Port:** `mqtt://` with **TLS = ON**, Host `13.60.166.237`, Port `8883`
- **Validate Certificate:** **ON**
- **Server Certificate (CA):** `C:\Users\DELL\cam-mqtt-certs\cam-prod-ca.crt`
- **Username:** `mqtt_monitor_prod`
- **Password:** From EC2 `/opt/camera-control/mqtt/prod/.credentials.env` (`MQTT_MONITOR_PASSWORD`)
- **Advanced → Client ID:** `cam-monitor-prod`
- **MQTT Version / Keep Alive:** `3.1.1` / `60`
- **Advanced → Subscriptions:** **Only** `bus/#` (`QoS 1`) — remove `#` and `$SYS/#`
- **Publish:** **Disabled by ACL (read-only)**.

## Profile 4 — Production Test Publisher (Isolated Synthetic Probes)
- **Name:** `CAM Production Test Publisher`
- **Protocol / Host / Port:** `mqtt://` with **TLS = ON**, Host `13.60.166.237`, Port `8883`
- **Validate Certificate:** **ON**
- **Server Certificate (CA):** `C:\Users\DELL\cam-mqtt-certs\cam-prod-ca.crt`
- **Username:** `mqtt_test_prod` *(scoped strictly to `bus/999/passenger/validation`)*
- **Password:** From EC2 `/opt/camera-control/mqtt/prod/.credentials.env` (`MQTT_TEST_PASSWORD`)
- **Advanced → Client ID:** `cam-test-publisher-prod`
- **Advanced → Subscriptions:** Empty
- **Publish Topic:** `bus/999/passenger/validation` | **QoS:** `1` | **Retain:** **OFF**
- **Safe Non-Inserting Probe Payload:** `301999#Prod Test Probe#__nonexistent_probe__`

## Troubleshooting Quick Reference
- **`Unable to verify the first certificate`:** Wrong CA selected (`cam-local-ca.crt` vs `cam-prod-ca.crt`).
- **`Connection refused: Not authorized`:** Wrong username/password, or check `.credentials.env`.
- **Disconnects immediately upon pressing Publish:** You typed `+` or `#` in the Publish Topic, or exceeded packet size. Change Publish Topic to `bus/999/passenger/validation`.
- **Publish succeeds in UI without disconnect, but nothing appears in Monitor:** Connected as `mqtt_monitor_*` (read-only ACL drops unauthorized publishes) or `mqtt_test_*` publishing to a non-`999` bus.
