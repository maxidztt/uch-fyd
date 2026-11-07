# Analítica e IA

Servicio Python independiente. Consume eventos de confirmación y cancelación desde RabbitMQ, registra las líneas de pedido de manera idempotente y expone al panel de administración un pronóstico de demanda a 7 días y sugerencias de reposición. No modifica el stock. Requiere la migración `003_analytics_order_demand.sql`.

El panel informa falta de historial cuando hay menos de 28 días con ventas. En desarrollo, `AI_DEMO_SYNTHETIC_DATA=true` permite mostrar una serie artificial de 42 días mientras el historial real es insuficiente; la interfaz la etiqueta como sintética y también indica cuántos días reales hay. Desactivá esta opción para operar solo con datos reales. Con datos suficientes, el servicio entrena un Random Forest reproducible con día de semana, mes y tendencia; reserva los últimos siete días para validación temporal y muestra el error absoluto medio. La sugerencia es la demanda total estimada para los próximos siete días menos el stock actual, con mínimo cero. Es una referencia para la persona administradora, no una orden de compra.

Para desarrollo, crear `.venv` en la raíz e instalar `requirements.txt`; `npm run dev:backend` inicia el servicio junto con el resto del stack. El endpoint `/api/v1/admin/analytics/forecasts` verifica el JWT RS256 y requiere rol `ADMIN`.
