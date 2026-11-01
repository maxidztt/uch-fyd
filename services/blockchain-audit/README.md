# Auditoría blockchain

Worker independiente que consume confirmaciones y cancelaciones desde RabbitMQ. Canonicaliza los campos no personales del evento (`event_id`, `order_id`, tipo, fecha e ítems), calcula SHA-256 y registra en el contrato solo `event_id` + hash; nunca envía nombres, correos, IDs de usuario ni datos de pago a la cadena.

La transacción blockchain ocurre después de confirmar el pedido y no forma parte de la transacción de compra. Si la red está caída, el evento queda reintentable y el pedido sigue operativo. Desarrollo local usa una red Hardhat; la demo final usa Sepolia.
