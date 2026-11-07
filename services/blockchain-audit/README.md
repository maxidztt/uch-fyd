# Auditoría blockchain

Worker independiente que consume confirmaciones y cancelaciones desde RabbitMQ. Canonicaliza los campos de auditoría del evento (`event_id`, `order_id`, tipo, fecha y datos de artículos), calcula SHA-256 y registra en el contrato solo `event_id` + hash; nunca envía nombres o correos de clientes, IDs de usuario ni datos de pago a la cadena.

El contrato `EventAnchor` permite anclar un único hash inmutable por evento y solo acepta escrituras de la wallet que lo desplegó. El consumidor es idempotente: reconcilia la base con la cadena, espera la confirmación de la transacción y recién entonces confirma el mensaje RabbitMQ. La transacción blockchain ocurre después del pedido y no forma parte de la compra. Si la red está caída, el evento se reintenta y el pedido sigue operativo; tras cinco fallos queda en `audit.blockchain.failed`.

En local, `mise exec -- npm run dev:backend` inicia Hardhat 3, compila y despliega el contrato automáticamente y levanta el consumidor junto con el resto del backend. El chain id local es `31337`; se usa la primera cuenta de desarrollo de Hardhat. No reutilizar esa clave en una red pública. Para Sepolia se deben configurar una RPC y una clave dedicadas antes del despliegue final.
