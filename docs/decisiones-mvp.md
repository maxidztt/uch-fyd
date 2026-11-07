# Decisiones recomendadas para el MVP

Estas decisiones bajan a implementación los hitos y las indicaciones del profesor. El docente aclaró oralmente que se puede usar una sola base de datos durante el desarrollo; esta aclaración prevalece para el MVP sobre la restricción MongoDB del documento original y hay que reflejarla en la entrega actualizada.

## Stack

- **Monorepo TypeScript** con workspaces: permite compartir contratos y tipos sin mezclar responsabilidades.
- **Frontend:** React + Vite. Aplicación SPA responsive, consumiendo APIs REST.
- **Servicios backend:** Node.js + Fastify + TypeScript. Fastify mantiene las APIs livianas y el mismo lenguaje evita sumar otro stack al equipo.
- **Identidad:** servicio independiente; usuarios y refresh tokens en MongoDB (colecciones `users` y `refresh_tokens`) por el requisito R-02 del Hito 2, contraseñas con Argon2id y access token firmado con RS256 de vida corta. Renovación mediante refresh token aleatorio, persistido como hash y revocable.
- **Catálogo:** servicio REST independiente que administra artículos en PostgreSQL.
- **Pedidos e inventario:** servicio REST independiente. Es el único que modifica stock y pedidos.
- **Bases:** MongoDB solo para Identidad (R-02); el resto en PostgreSQL con esquemas y credenciales separados (`catalog`, `commerce`, `analytics`, `audit`). Lo permite el docente y reduce operación local y en nube. Separar servicios no exige separar motores de base. Los pedidos mantienen snapshots del cliente (nombre/correo congelados al confirmar), así que no dependen de leer MongoDB. Se mantienen JWT RS256 y los ids UUID, por lo que Catálogo y Comercio no cambian.
- **Mensajería:** RabbitMQ con exchange topic `orders.events`, mensajes persistentes y colas durables separadas para Notificaciones, Analítica IA y Auditoría Blockchain. Cada consumidor recibe confirmaciones y cancelaciones de forma independiente.
- **Notificaciones:** Mailpit captura correos en el MVP local. En nube se conecta un proveedor real mediante un adaptador y secretos de entorno.
- **IA:** servicio Python + FastAPI + scikit-learn que proyecta demanda diaria por artículo a 7 días y sugiere reposición. Usa eventos de pedidos para su proyección analítica; no cambia stock automáticamente. Si no hay historial suficiente, muestra ese estado y no inventa una predicción.
- **Blockchain:** worker consumidor de eventos de pedidos que calcula y registra en un contrato el hash del evento confirmado/cancelado. El hash se calcula sobre campos de auditoría no personales (`event_id`, `order_id`, tipo, fecha e ítems); no se escriben nombres, correos ni identificadores de usuario en cadena. Desarrollo local con red Hardhat; demo final en Sepolia, red de prueba recomendada para desarrollar aplicaciones Ethereum.
- **Nube final:** APIs y workers sin estado local, desplegados en contenedores; PostgreSQL y RabbitMQ persistentes, web con HTTPS y secretos fuera del repositorio. El proveedor concreto se elige al conocer presupuesto y cuentas disponibles.
- **Ejecución local:** Docker Compose para PostgreSQL, MongoDB, RabbitMQ y Jaeger; los servicios no guardan sesión o estado de negocio en memoria local.

La separación de Catálogo y Pedidos es de API y despliegue. Compartir PostgreSQL es una decisión aprobada por el docente: Pedidos lee el precio/nombre y bloquea stock dentro de una transacción local; solo Catálogo escribe los datos del artículo y solo Pedidos escribe pedidos/stock. Cada servicio tendrá permisos limitados a su esquema más las lecturas necesarias. Esto conserva una transacción ACID sin transacción distribuida; si el volumen futuro exige separar bases, habrá que reemplazar la lectura compartida por cotización versionada o proyección local.

## Confirmar y cancelar pedidos

La confirmación bloquea el inventario del artículo, valida existencia y cantidad, congela nombre y precio, descuenta stock y guarda pedido + evento outbox en una única transacción PostgreSQL. Si algo falla, se revierte todo.

El cliente envía una `Idempotency-Key` al confirmar. Se guarda con restricción única: si la respuesta se pierde y el cliente reintenta, recibe el resultado del mismo pedido sin duplicar la compra.

El cliente puede cancelar sus propios pedidos y un administrador puede cancelar cualquiera. Solo se cancela un pedido `CONFIRMADO`; como el sistema no modela preparación ni envío, puede cancelarse hasta que el usuario o administrador lo cancele. En una transacción se bloquean pedido e inventario, se repone stock, cambia el estado y se escribe el evento outbox. Repetir una cancelación no repone stock dos veces.

El publicador de outbox entrega los eventos a RabbitMQ después del commit. Así, una caída del broker no deja un pedido confirmado sin eventos pendientes. Cada evento tiene `event_id`; los consumidores procesan idempotentemente, confirman el mensaje solo después de persistir su resultado y reintentan fallas transitorias. Notificaciones, IA y Blockchain tienen colas propias enlazadas al exchange, así una caída de Blockchain no bloquea un correo ni una compra. Para el MVP, Notificaciones ya consume confirmaciones/cancelaciones y guarda la entrega idempotente antes de confirmar el mensaje; la API HTTP local de Mailpit captura los correos.

## Trazabilidad

- Al iniciar la app, el navegador crea un `client_session_id` aleatorio y lo conserva durante esa sesión. No contiene identidad ni datos personales.
- Cada operación iniciada desde la web crea un `trace_id` nuevo; se propaga en `x-trace-id`. El backend agrega `span_id` y `service_name` a los logs y devuelve `traceparent` W3C para depuración. Los mensajes asíncronos continúan el trace de la operación que los generó.
- El evento outbox guarda el `trace_id` y el span HTTP padre; el publicador crea un span productor y copia el contexto W3C a los headers RabbitMQ. Notificaciones crea un span consumidor enlazado al mismo recorrido.
- Los errores se registran con `trace_id`, `client_session_id`, servicio, operación y resultado. La UI muestra un mensaje simple y el identificador de seguimiento, sin exponer detalles internos.
- Exportación de spans en formato OTLP/HTTP compatible con OpenTelemetry. Para desarrollo se envían trazas a Jaeger local; la aplicación no depende de que Jaeger esté disponible para operar.
- Los workers propagan el contexto de trazabilidad del evento a sus spans. El worker Blockchain registra el `event_id` junto con la referencia de transacción; la cadena guarda solo el hash calculado.

El `client_session_id` identifica la sesión de la app; el `trace_id` identifica una operación completa. No se reutiliza un único trace id para toda la sesión.

## Base preparada para crecer

- Servicios sin estado local: cualquier instancia puede atender cualquier solicitud.
- APIs REST versionadas (`/api/v1/...`) y configuración por entorno.
- PostgreSQL y RabbitMQ quedan fuera de los procesos de aplicación; usar pool de conexiones acotado y persistencia administrada en nube.
- Identidad, Catálogo, Pedidos/Inventario, Notificaciones, IA y Blockchain pueden desplegarse por separado; escalar APIs y consumidores no requiere sesión local.
- El MVP no promete 500 usuarios ni auto-scaling medido. La versión final se despliega en nube; la prueba de carga queda como validación posterior si el tiempo lo permite.

## Supuestos para implementar

- Un pedido puede contener varios artículos. Se bloquean filas de stock en orden ascendente de código para evitar interbloqueos; precio y nombre se congelan por línea.
- Solo un usuario activado puede comprar. Los administradores pueden activar cuentas, gestionar artículos y consultar todos los pedidos. Un cliente consulta y cancela los propios mientras estén confirmados.
- No hay pagos ni preparación/envío de pedidos en alcance. Por eso, cancelar un pedido confirmado repone stock.
- Se usa ARS con dos decimales para este caso argentino; la moneda queda configurable por entorno. Los importes se almacenan como decimal exacto, nunca `float`.
- El primer administrador se crea mediante una tarea de bootstrap documentada, no mediante registro público.
- Las notificaciones por correo son evidencia de la integración asíncrona; Mailpit sustituye al proveedor externo durante el MVP. En la entrega cloud se requiere configurar un proveedor real.
- Blockchain aporta evidencia de integridad del historial: cualquier auditor puede comparar el hash on-chain con el evento conservado por el sistema. No se usa para pagos ni para guardar información personal.
- IA aporta una recomendación operativa concreta: pronóstico de demanda y reposición; la decisión de comprar stock sigue siendo del administrador.

## Pendiente para el despliegue final

1. Elegir proveedor de nube, dominio y proveedor de correo según presupuesto/cuentas disponibles.
2. Actualizar el documento académico: usuarios en MongoDB (R-02) y resto en PostgreSQL.
3. Cargar datos históricos de demostración para que el pronóstico IA tenga suficientes observaciones; separar claramente datos sintéticos de ventas reales.
4. Crear contrato de auditoría y desplegarlo primero en Hardhat local; después publicar el contrato en Sepolia para la demo final.

## Orden sugerido de entrega

1. Flujo vertical: registro/activación/login, catálogo, pedido multiartículo atómico y cancelación.
2. Outbox, RabbitMQ y notificaciones Mailpit para confirmación/cancelación.
3. Trazabilidad HTTP y asíncrona visible en Jaeger; blockchain local y primera versión de pronóstico con datos de demo.
4. Despliegue cloud, correo real, publicación del contrato en Sepolia, pulido responsive y documentación. Auto-scaling y validación de 500 usuarios quedan como trabajo posterior.
