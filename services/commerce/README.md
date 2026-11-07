# Pedidos e inventario

API Node.js independiente; confirma/cancela pedidos multiartículo y modifica stock en transacciones PostgreSQL. La confirmación descuenta stock y la cancelación lo repone. Guarda `orders.confirmed` y `orders.cancelled` en outbox para publicación asíncrona. `npm run outbox --workspace=@uchfyd/commerce` publica eventos confirmados a RabbitMQ y reintenta fallos. Endpoints: `POST /api/v1/orders`, `GET /api/v1/orders`, `POST /api/v1/orders/:orderId/cancel`, y `PUT /api/v1/admin/inventory/:productId`. Confirmar pedido requiere el encabezado `Idempotency-Key`.
