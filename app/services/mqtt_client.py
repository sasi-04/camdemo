
import logging

import paho.mqtt.client as mqtt

from app.core.config import settings
from app.db.database import SessionLocal
from app.models.user import User
from app.models.passenger_validation import PassengerValidation


logger = logging.getLogger(__name__)

mqtt_client = None


def process_passenger_message(payload: str):
    """
    Expected format:
    201001#Arun Kumar#user01

    201 = Validation request
    301 = Not validated
    001 = Bus ID
    Arun Kumar = Passenger name
    user01 = Passenger username

    Only valid passengers are stored in PostgreSQL.
    """

    db = SessionLocal()

    try:
        parts = payload.strip().split("#")

        if len(parts) != 3:
            logger.warning("INVALID MESSAGE - Incorrect format")
            return

        header = parts[0].strip()
        passenger_name = parts[1].strip()
        username = parts[2].strip()

        if len(header) != 6:
            logger.warning("INVALID MESSAGE - Incorrect header")
            return

        status_code = header[:3]
        bus_id = header[3:]

        if not passenger_name or not username:
            logger.warning("INVALID MESSAGE - Missing passenger details")
            return

        # Only status 201 is eligible for database validation.
        if status_code != "201":
            logger.warning(
                "PASSENGER REJECTED - Bus: %s, Username: %s, Status: %s",
                bus_id,
                username,
                status_code,
            )
            return

        # Find passenger in existing users table.
        user = (
            db.query(User)
            .filter(User.username == username)
            .first()
        )

        if user is None:
            logger.warning(
                "PASSENGER REJECTED - Username not found: %s",
                username,
            )
            return

        # Compare passenger name with database name.
        database_name = (user.full_name or "").strip()

        if database_name.casefold() != passenger_name.casefold():
            logger.warning(
                "PASSENGER REJECTED - Name mismatch for username: %s",
                username,
            )
            return

        # Passenger is valid. Store only this record.
        record = PassengerValidation(
            bus_id=bus_id,
            username=username,
            passenger_name=passenger_name,
            status_code=status_code,
            is_valid=True,
            validation_reason="Passenger verified successfully",
            raw_payload=payload,
        )

        db.add(record)
        db.commit()

        logger.info(
            "VALID PASSENGER STORED - Bus: %s, Username: %s",
            bus_id,
            username,
        )

    except Exception:
        db.rollback()
        logger.exception("Passenger validation processing failed")

    finally:
        db.close()


def on_connect(client, userdata, flags, reason_code, properties):
    if reason_code == 0:
        logger.info("Connected to EMQX MQTT broker")

        client.subscribe(settings.MQTT_TOPIC)

        logger.info(
            "Subscribed to MQTT topic: %s",
            settings.MQTT_TOPIC,
        )
    else:
        logger.error(
            "MQTT connection failed. Reason code: %s",
            reason_code,
        )


def on_message(client, userdata, message):
    try:
        payload = message.payload.decode("utf-8")

        logger.info(
            "MQTT message received on topic %s",
            message.topic,
        )

        process_passenger_message(payload)

    except UnicodeDecodeError:
        logger.exception("Received MQTT message is not valid UTF-8")

    except Exception:
        logger.exception("Error handling MQTT message")


def start_mqtt():
    global mqtt_client

    if mqtt_client is not None:
        logger.warning("MQTT client is already initialized")
        return

    client = mqtt.Client(
        callback_api_version=mqtt.CallbackAPIVersion.VERSION2,
        client_id=settings.MQTT_CLIENT_ID,
        protocol=mqtt.MQTTv311,
    )

    if settings.MQTT_USERNAME:
        client.username_pw_set(
            settings.MQTT_USERNAME,
            settings.MQTT_PASSWORD,
        )

    client.on_connect = on_connect
    client.on_message = on_message

    try:
        client.connect_async(
            settings.MQTT_BROKER_HOST,
            settings.MQTT_BROKER_PORT,
            keepalive=60,
        )

        client.loop_start()
        mqtt_client = client

        logger.info("MQTT subscriber started")

    except Exception:
        logger.exception("Unable to start MQTT subscriber")


def stop_mqtt():
    global mqtt_client

    if mqtt_client is not None:
        try:
            mqtt_client.disconnect()
            mqtt_client.loop_stop()

            logger.info("MQTT subscriber stopped")

        except Exception:
            logger.exception("Error stopping MQTT subscriber")

        finally:
            mqtt_client = None
