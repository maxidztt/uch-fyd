# Notificaciones

Consumidor independiente de RabbitMQ. Procesa `orders.confirmed` y `orders.cancelled` de forma idempotente con `event_id`, persiste el resultado en `notifications.deliveries` y envía correos a Mailpit mediante su API HTTP local. Los fallos pasan por una cola de reintento con demora y, luego de cinco reintentos, terminan en `notifications.failed` para inspección.

La API de Mailpit se configura con `MAILPIT_SEND_URL`; el remitente usa `NOTIFICATION_FROM_EMAIL` y `NOTIFICATION_FROM_NAME`. El adaptador actual es para desarrollo local. Para la nube, se reemplaza por el proveedor de correo seleccionado sin cambiar el consumidor RabbitMQ.
