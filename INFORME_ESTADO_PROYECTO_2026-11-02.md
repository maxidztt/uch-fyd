# Informe de estado del proyecto UCH-FyD

**Fecha:** 2 de noviembre de 2026  
**Estado:** MVP funcional en local; despliegue en nube pendiente.

## Resumen

UCH-FyD cuenta con una aplicación web y servicios separados para identidad, catálogo, comercio, notificaciones, analítica e integración blockchain. El flujo de pedidos, correo local y auditoría blockchain se verificó manualmente. La nueva vista administrativa de pronóstico también funciona con datos sintéticos identificados para la demo.

El sistema todavía no está desplegado. Además, queda por resolver el cierre de los procesos locales: tras detener `dev:local` con `Ctrl+C`, algunos servicios mantienen sus puertos ocupados y el siguiente inicio falla en la verificación previa.

## Implementado y verificado

- **Interfaz web:** React, Vite y TypeScript, con acceso para clientes y administradores.
- **Identidad:** registro, inicio de sesión, activación administrativa y autorización por roles.
- **Catálogo e inventario:** alta de artículos y ajustes auditables de stock.
- **Comercio:** pedidos con varios artículos, descuento de stock transaccional, historial y cancelación con reposición de stock.
- **Mensajería:** outbox transaccional en PostgreSQL y publicación de eventos mediante RabbitMQ.
- **Notificaciones locales:** consumidor para confirmaciones y cancelaciones; los correos se capturan en Mailpit.
- **Trazabilidad:** trace ID propagado por los servicios y workers, visible en Jaeger.
- **Blockchain local:** contrato `EventAnchor` y worker sobre Hardhat. Se verificó el anclaje de eventos de pedidos en la cadena local `31337`.
- **Analítica e IA:** API FastAPI con un consumidor idempotente de eventos de pedidos. La administración muestra el pronóstico de demanda a 7 días y una sugerencia de reposición basada en la demanda estimada menos el stock actual. La sugerencia no modifica el inventario.
- **Datos insuficientes:** con menos de 28 días distintos con ventas reales se informa que falta historial. Para la demo, la serie sintética aparece identificada como tal.
- **Documentación local:** instrucciones de inicio en [`INICIAR_LOCAL.md`](INICIAR_LOCAL.md), además de documentación de arquitectura y servicios.

### Prueba manual reciente

Se confirmó un pedido y se lo canceló. La consulta de PostgreSQL mostró eventos pendientes en outbox mientras el publicador no estaba activo. Al iniciar `mise exec -- npm run dev:outbox` manualmente, se publicaron los eventos y llegaron las notificaciones. Luego se confirmó que Jaeger mostraba los servicios Comercio, Notificaciones y Blockchain para el flujo probado.

## Estado del inicio local y puertos

El comando `mise exec -- npm run dev:backend` está diseñado para iniciar Identidad, Catálogo, Comercio, Analítica, Notificaciones, Auditoría blockchain y, al final, el publicador outbox. `mise exec -- npm run dev:local` también inicia la interfaz web.

Se agregó una verificación previa de puertos y se mejoró el cierre de procesos del launcher. Sin embargo, **el cierre todavía no está resuelto**: después de iniciar `dev:local`, detenerlo con `Ctrl+C` y volver a iniciarlo, los puertos `3001`, `3002`, `3003`, `3004` y `5173` seguían ocupados. El preflight impidió el segundo inicio. La salida de `ss` identificó procesos Node/Vite y Python que permanecían escuchando; falta corregir el apagado del supervisor y volver a verificarlo.

Hasta corregirlo, no iniciar otra instancia encima de los procesos anteriores. La ejecución manual de `dev:outbox` sirvió para recuperar las notificaciones, pero el flujo normal debe iniciar el outbox desde el launcher.

## Integración de seguimiento en la administración

Mailpit y Jaeger siguen siendo herramientas locales separadas. Se propuso agregar en el panel administrativo una sección de actividad con el estado del pedido, entrega de correo, anclaje blockchain y acceso a la traza. **Esta vista unificada aún no está implementada.** Mailpit debe quedar como herramienta de desarrollo; en producción se necesita un proveedor real de correo y el panel debería mostrar el estado de entrega.

## Pendientes

1. Corregir el ciclo de vida del launcher para que `Ctrl+C` termine los procesos y libere los puertos. Probar inicio, detención y segundo inicio de `dev:local` sin intervención manual.
2. Asegurar que el arranque completo incluya el publicador outbox y comprobar en los logs sus mensajes de conexión y publicación.
3. Integrar en administración el estado de correo, blockchain y trazas, reduciendo la necesidad de abrir Mailpit y Jaeger durante una demo.
4. Elegir proveedor de nube según las cuentas y el presupuesto disponibles; desplegar web, APIs, worker de IA, workers de notificaciones y blockchain, PostgreSQL y RabbitMQ.
5. Configurar secretos y dominios por entorno, y reemplazar Mailpit por un proveedor de correo real para producción.
6. Desplegar el contrato en Sepolia para la demo final y configurar una URL RPC y una clave de firma válidas para esa red.
7. Revisar reintentos e idempotencia en workers con fallos controlados, y completar la revisión de autorización y límites.
8. Actualizar la documentación académica y preparar una demo desplegada desde la laptop.

## Verificaciones realizadas

- `npm run typecheck` pasó para backend y frontend.
- La sintaxis de los scripts de inicio y del servicio Python se verificó.
- `git diff --check` pasó.
- Los flujos de pedido, cancelación, notificación y trazas se probaron manualmente en local.

No se han hecho pruebas automatizadas de carga ni un despliegue en nube.
