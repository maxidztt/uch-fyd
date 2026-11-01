# Analítica e IA

Servicio Python independiente. Consume eventos de pedidos, mantiene agregados diarios por artículo y expone al panel de administración un pronóstico de demanda a 7 días y sugerencias de reposición. No modifica el stock.

Cuando falte historial suficiente, responde `insufficient_data` en vez de presentar una predicción como confiable. La evaluación del modelo usa separación temporal de entrenamiento y validación para no entrenar con datos futuros.
