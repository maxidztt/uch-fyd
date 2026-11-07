"""Demand forecasting API and idempotent RabbitMQ consumer."""

from __future__ import annotations

import json
import logging
import os
import threading
import time
import uuid
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import jwt
import pika
import psycopg
from dotenv import dotenv_values, load_dotenv
from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from psycopg.rows import dict_row
from sklearn.ensemble import RandomForestRegressor

logging.basicConfig(level=os.getenv("LOG_LEVEL", "INFO"))
log = logging.getLogger("ai-analytics")

PROJECT_ROOT = Path(__file__).resolve().parents[2]
load_dotenv(PROJECT_ROOT / ".env")
DATABASE_URL = os.getenv("DATABASE_URL", "postgresql://uchfyd:uchfyd_dev_only@localhost:5432/uchfyd")
RABBITMQ_URL = os.getenv("RABBITMQ_URL", "amqp://uchfyd:uchfyd_dev_only@localhost:5672")
local_env = dotenv_values(PROJECT_ROOT / ".env")
demo_setting = local_env.get("AI_DEMO_SYNTHETIC_DATA", os.getenv("AI_DEMO_SYNTHETIC_DATA"))
DEMO_SYNTHETIC_DATA = demo_setting.lower() == "true" if demo_setting is not None else True
# En producción la clave llega como PEM en JWT_PUBLIC_KEY (con \n escapados); si no, se lee del archivo.
PUBLIC_KEY_PATH = Path(os.getenv("JWT_PUBLIC_KEY_PATH", ".dev-keys/public.pem"))
if not PUBLIC_KEY_PATH.is_absolute():
    PUBLIC_KEY_PATH = PROJECT_ROOT / PUBLIC_KEY_PATH
JWT_PUBLIC_KEY = os.getenv("JWT_PUBLIC_KEY", "").replace("\\n", "\n") or PUBLIC_KEY_PATH.read_text()
JWT_ISSUER = os.getenv("JWT_ISSUER", "uch-fyd-identity")
MODEL_VERSION = "random-forest-daily-v1"
MIN_HISTORY_DAYS = 28

app = FastAPI(title="UCH-FyD AI Analytics", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=[os.getenv("WEB_ORIGIN", "http://localhost:5173")],
    allow_credentials=False,
    allow_methods=["GET", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "X-Trace-Id", "X-Client-Session-Id"],
)


def admin_claims(authorization: str | None = Header(default=None)) -> dict:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Iniciá sesión para continuar.")
    token = authorization[7:]
    try:
        claims = jwt.decode(token, JWT_PUBLIC_KEY, algorithms=["RS256"], audience="uch-fyd-api", issuer=JWT_ISSUER)
    except jwt.PyJWTError as error:
        raise HTTPException(status_code=401, detail="La sesión venció o no es válida.") from error
    if claims.get("token_type") != "access" or claims.get("role") != "ADMIN":
        raise HTTPException(status_code=403, detail="Esta acción requiere permisos de administrador.")
    return claims


def db_connection():
    return psycopg.connect(DATABASE_URL, row_factory=dict_row)


@app.get("/health/live")
def health():
    return {"status": "ok", "service": "ai-analytics"}


@app.get("/api/v1/admin/analytics/forecasts")
def forecasts(_: dict = Depends(admin_claims)):
    with db_connection() as connection:
        products = connection.execute(
            """SELECT p.id, p.code, p.name, COALESCE(i.available_units, 0)::integer AS stock
               FROM catalog.products p LEFT JOIN commerce.inventory i ON i.product_id = p.id
               WHERE p.is_active = true ORDER BY p.name"""
        ).fetchall()
        output = []
        today = date.today()
        for product in products:
            rows = connection.execute(
                """SELECT demand_date, SUM(units)::integer AS units
                   FROM analytics.order_demand WHERE product_id = %s AND cancelled = false
                   GROUP BY demand_date ORDER BY demand_date""",
                (product["id"],),
            ).fetchall()
            series = {row["demand_date"]: row["units"] for row in rows}
            observed_days = len(series)
            data_source = "real"
            real_observed_days = observed_days
            if observed_days < MIN_HISTORY_DAYS and DEMO_SYNTHETIC_DATA:
                seed = sum(ord(character) for character in product["code"])
                synthetic_start = today - timedelta(days=42)
                series = {}
                for day_index in range(42):
                    sample_day = synthetic_start + timedelta(days=day_index)
                    series[sample_day] = 0 if sample_day.weekday() >= 5 else 1 + ((day_index * 3 + seed) % 5)
                data_source = "synthetic"
                observed_days = len(series)
            if observed_days < MIN_HISTORY_DAYS:
                output.append({
                    "productId": str(product["id"]), "code": product["code"], "name": product["name"],
                    "availableUnits": product["stock"], "status": "insufficient_data", "observedDays": observed_days,
                    "realObservedDays": real_observed_days, "dataSource": data_source,
                    "forecastUnits": None, "recommendedUnits": None, "mae": None,
                })
                continue

            first_day = min(series)
            last_day = min(today - timedelta(days=1), max(series))
            daily = []
            current = first_day
            while current <= last_day:
                daily.append((current, series.get(current, 0)))
                current += timedelta(days=1)
            if len(daily) < MIN_HISTORY_DAYS:
                output.append({
                    "productId": str(product["id"]), "code": product["code"], "name": product["name"],
                    "availableUnits": product["stock"], "status": "insufficient_data", "observedDays": observed_days,
                    "realObservedDays": real_observed_days, "dataSource": data_source,
                    "forecastUnits": None, "recommendedUnits": None, "mae": None,
                })
                continue

            def features(day: date, index: int) -> list[int]:
                return [index, day.weekday(), day.month, int(day.weekday() >= 5)]

            split = max(21, len(daily) - 7)
            train_x = [features(day, index) for index, (day, _) in enumerate(daily[:split])]
            train_y = [units for _, units in daily[:split]]
            validation_x = [features(day, index) for index, (day, _) in enumerate(daily[split:], start=split)]
            validation_y = [units for _, units in daily[split:]]
            validation_model = RandomForestRegressor(n_estimators=120, max_depth=5, min_samples_leaf=2, random_state=42, n_jobs=1)
            validation_model.fit(train_x, train_y)
            validation_predictions = validation_model.predict(validation_x) if validation_x else []
            mae = (sum(abs(actual - predicted) for actual, predicted in zip(validation_y, validation_predictions)) / len(validation_y)) if validation_y else None

            model = RandomForestRegressor(n_estimators=120, max_depth=5, min_samples_leaf=2, random_state=42, n_jobs=1)
            model.fit([features(day, index) for index, (day, _) in enumerate(daily)], [units for _, units in daily])
            predictions = []
            for offset in range(7):
                forecast_day = today + timedelta(days=offset)
                prediction = max(0.0, float(model.predict([features(forecast_day, len(daily) + offset)])[0]))
                predictions.append(prediction)
            forecast_total = round(sum(predictions), 1)
            recommended = max(0, int(forecast_total + 0.999999) - product["stock"])
            output.append({
                "productId": str(product["id"]), "code": product["code"], "name": product["name"],
                "availableUnits": product["stock"], "status": "ready", "observedDays": observed_days,
                "realObservedDays": real_observed_days, "dataSource": data_source,
                "forecastUnits": forecast_total, "recommendedUnits": recommended,
                "mae": round(float(mae), 2) if mae is not None else None,
            })
        return {
            "generatedAt": datetime.now(timezone.utc).isoformat(), "horizonDays": 7,
            "modelVersion": MODEL_VERSION, "syntheticDemoEnabled": DEMO_SYNTHETIC_DATA, "products": output,
        }


def process_message(channel, method, properties, body: bytes):
    try:
        payload = json.loads(body)
        event_id = uuid.UUID(str(properties.message_id or payload["eventId"]))
        order_id = uuid.UUID(str(payload["orderId"]))
        event_type = payload.get("eventType")
        items = payload.get("items", [])
        with db_connection() as connection:
            with connection.transaction():
                inserted = connection.execute(
                    "INSERT INTO analytics.processed_events (event_id) VALUES (%s) ON CONFLICT DO NOTHING RETURNING event_id",
                    (event_id,),
                ).fetchone()
                if inserted:
                    if event_type == "ORDER_CONFIRMED":
                        try:
                            demand_day = datetime.fromisoformat(payload["occurredAt"].replace("Z", "+00:00")).date()
                        except (KeyError, ValueError):
                            demand_day = date.today()
                        for item in items:
                            connection.execute(
                                """INSERT INTO analytics.order_demand (order_id, product_id, demand_date, units)
                                   VALUES (%s, %s, %s, %s) ON CONFLICT (order_id, product_id) DO NOTHING""",
                                (order_id, uuid.UUID(item["productId"]), demand_day, int(item["quantity"])),
                            )
                    elif event_type == "ORDER_CANCELLED":
                        connection.execute("UPDATE analytics.order_demand SET cancelled = true WHERE order_id = %s", (order_id,))
        channel.basic_ack(delivery_tag=method.delivery_tag)
    except Exception:
        log.exception("No se pudo procesar evento de demanda; se reintentará")
        channel.basic_nack(delivery_tag=method.delivery_tag, requeue=True)


def consume_events():
    while True:
        connection = None
        try:
            params = pika.URLParameters(RABBITMQ_URL)
            connection = pika.BlockingConnection(params)
            channel = connection.channel()
            channel.exchange_declare(exchange="orders.events", exchange_type="topic", durable=True)
            channel.queue_declare(queue="ai-analytics.orders", durable=True)
            channel.queue_bind(queue="ai-analytics.orders", exchange="orders.events", routing_key="orders.confirmed")
            channel.queue_bind(queue="ai-analytics.orders", exchange="orders.events", routing_key="orders.cancelled")
            channel.basic_qos(prefetch_count=10)
            channel.basic_consume(queue="ai-analytics.orders", on_message_callback=process_message)
            log.info("Consumidor de analítica conectado a RabbitMQ")
            channel.start_consuming()
        except Exception:
            log.exception("Consumidor IA desconectado; reintenta en 3 segundos")
            time.sleep(3)
        finally:
            if connection and connection.is_open:
                connection.close()


@app.on_event("startup")
def startup_consumer():
    threading.Thread(target=consume_events, name="analytics-consumer", daemon=True).start()
