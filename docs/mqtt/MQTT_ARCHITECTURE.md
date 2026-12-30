# CAM MQTT Architecture

## 1. Selected Broker & Rationale

**Selected Broker:** `eclipse-mosquitto:2.0.20` (replaces `emqx/emqx-edge:1.5.0`).

| Criterion | Previous (`emqx/emqx-edge:1.5.0`) | Rebuilt (`eclipse-mosquitto:2.0.20`) |
|---|---|---|
| Concurrent Connection Limit | Trial cap `lc:10` (blocked >8 validators) | Unlimited (bounded only by OS/RAM) |
| Plaintext Port `1883` | Required container loopback `127.0.0.1:1883` | **No `1883` listener** — TLS-only port `8883` |
| Password Storage | Plaintext/obfuscated in `nanomq.conf` | PBKDF2-SHA512 salted hashes (`mosquitto_passwd`) |
| ACL Management | Nested HOCON rules | Standalone `acl` file with default-deny semantics |
| RAM Footprint | ~5–15 MB | ~5–20 MB (leaves EC2 RAM for PG/FastAPI/Redis) |
| License | Proprietary trial limit | EPL / EDL Open Source |

## 2. End-to-End Architecture

```text
Physical Validator Devices (mqtt_validator_101 / mqtt_validator_102 / mqtt_validator_prod)
          |
          | MQTT over TLS (port 8883, TLSv1.2+, CA verified)
          v
Eclipse Mosquitto 2.0.20 (mqtt_broker / prod_mqtt_broker)
  - TLS-only 0.0.0.0:8883
  - Persistence enabled (/mosquitto/data)
  - Default-deny ACL & PBKDF2-SHA512 passwd
          |
          |---(Read-Only Sub: bus/#)---> MQTT Explorer (mqtt_monitor_local / mqtt_monitor_prod)
          |
          | Docker network: mqtt-broker:8883 (TLS, CA=/etc/mqtt/ca.crt)
          | Paho Client: clean_session=False, manual_ack=True, QoS 1
          v
FastAPI MQTT Subscriber (app/services/mqtt_client.py)
  - Enqueues to Redis Streams; withholds QoS 1 PUBACK if Redis is down
  - Recovery thread cycles reconnect() when Redis recovers for broker redelivery
          |
          | Redis XADD camera:messages
          v
Redis 7 (login_redis / prod_login_redis, AOF + RDB + noeviction)
          |
          | Consumer Group: camera:processors
          v
Background Worker (app/services/message_worker.py)
  - Recovers pending (id="0" + XAUTOCLAIM), exponential backoff retry, DLQ
          |
          | SQLAlchemy (pool_pre_ping=True)
          v
PostgreSQL 18 (passenger_validations, ix_passenger_validations_message_id)
          |
          | Redis Pub/Sub channel: camera:events
          v
FastAPI WebSocket (/api/v1/ws, JWT + role filtering)
          |
          v
React + Vite Monitoring Dashboard
```

## 3. Message Delivery Guarantee & Trade-offs

- **QoS 1 + `manual_ack=True` + `clean_session=False`:** `mqtt_client.py` calls `client.ack(mid, qos)` **only after** `redis_queue.enqueue_mqtt_message(...)` succeeds. If Redis is unavailable, `PUBACK` is withheld, `_mqtt_enqueue_failures` increments, and the Paho network thread continues running without crashing.
- **Automatic Recovery:** When Redis recovers, `_redelivery_recovery_loop()` triggers `mqtt_client.reconnect()` on the persistent session, prompting Mosquitto (`persistence true`, `max_inflight_messages 40`, `max_queued_messages 2000/5000`) to immediately redeliver unacknowledged QoS 1 messages (`DUP=1`).
- **Delivery Boundary:** Up to `max_inflight_messages` unacked messages remain in flight during an outage before Mosquitto pauses further delivery and spools queued QoS 1 traffic to `/mosquitto/data` disk persistence. Messages lost *before* reaching Mosquitto (e.g., if a validator disconnects mid-flight without local device buffering) still require device-side QoS 1 buffering.

## 4. Related Documentation

- [MQTT_USER_CREDENTIAL_INVENTORY.md](file:///D:/login%20docker%20demo/docs/mqtt/MQTT_USER_CREDENTIAL_INVENTORY.md)
- [MQTT_CLIENT_ID_REFERENCE.md](file:///D:/login%20docker%20demo/docs/mqtt/MQTT_CLIENT_ID_REFERENCE.md)
- [MQTT_TOPIC_AND_ACL_GUIDE.md](file:///D:/login%20docker%20demo/docs/mqtt/MQTT_TOPIC_AND_ACL_GUIDE.md)
- [MQTT_TLS_CERTIFICATE_GUIDE.md](file:///D:/login%20docker%20demo/docs/mqtt/MQTT_TLS_CERTIFICATE_GUIDE.md)
- [MQTT_EXPLORER_SETUP.md](file:///D:/login%20docker%20demo/docs/mqtt/MQTT_EXPLORER_SETUP.md)
- [MQTT_LOCAL_SETUP.md](file:///D:/login%20docker%20demo/docs/mqtt/MQTT_LOCAL_SETUP.md)
- [MQTT_PRODUCTION_SETUP.md](file:///D:/login%20docker%20demo/docs/mqtt/MQTT_PRODUCTION_SETUP.md)
- [MQTT_TROUBLESHOOTING.md](file:///D:/login%20docker%20demo/docs/mqtt/MQTT_TROUBLESHOOTING.md)
- [MQTT_ROLLBACK_GUIDE.md](file:///D:/login%20docker%20demo/docs/mqtt/MQTT_ROLLBACK_GUIDE.md)
- [MQTT_DEVICE_CONFIGURATION.md](file:///D:/login%20docker%20demo/docs/mqtt/MQTT_DEVICE_CONFIGURATION.md)
