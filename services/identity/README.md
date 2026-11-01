# Identidad

API Node.js independiente; registro con activación pendiente, acceso, renovación/cierre de sesión y administración de usuarios. Usa el esquema `identity` de PostgreSQL por la simplificación aprobada por el docente. Firma access tokens RS256 y permite su verificación local con clave pública.

Para preparar las claves y el primer usuario administrador, seguir [`../../STACK.md`](../../STACK.md). No reutilizar las claves locales en nube.

Las rutas administrativas requieren `Authorization: Bearer <accessToken>` con rol `ADMIN`. El registro público crea la cuenta como `PENDING_ACTIVATION`; una cuenta pendiente o deshabilitada no puede iniciar sesión.
