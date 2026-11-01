# Notificaciones

Consumidor independiente de RabbitMQ. Procesa los eventos de pedido confirmado/cancelado de forma idempotente y envía correo. Mailpit captura los correos en local; nube usa un proveedor real mediante configuración.
