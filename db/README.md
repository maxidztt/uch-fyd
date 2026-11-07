# Base de datos

Se usa una instancia PostgreSQL con un esquema por responsabilidad. La decisión sigue la aclaración del docente para reducir complejidad y se registra en [`../docs/decisiones-mvp.md`](../docs/decisiones-mvp.md).

La migración inicial define usuarios, productos, inventario, pedidos multiartículo, outbox, entregas de notificaciones, proyección de demanda y referencias a anclajes blockchain. Los usuarios y refresh tokens ya no están en PostgreSQL: desde la migración `004` viven en MongoDB (servicio identity), por eso `commerce` guarda los ids de usuario como `uuid` sin clave foránea. Los servicios deben usar credenciales con permisos limitados a su esquema y las lecturas explícitas que necesitan; no deben conectarse con el superusuario de PostgreSQL.

Las migraciones son versionadas y se aplican una sola vez por entorno. Ejecutá cada una en orden (`001`, luego `002`, etc.); no vuelvas a ejecutar una migración ya aplicada.
