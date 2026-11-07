# UCH-FyD

Sistema web para administrar usuarios, catálogo, stock y pedidos de UCH-FyD.

## Estado

Proyecto inicializado a partir de los hitos 1 y 2 y del documento de arquitectura candidata. Las decisiones recomendadas para el MVP y los puntos que siguen abiertos están en [`docs/decisiones-mvp.md`](docs/decisiones-mvp.md).

## Alcance funcional del MVP

- Registro de clientes, activación por administrador e inicio/cierre de sesión.
- Alta y consulta de artículos.
- Confirmación de pedidos con precio congelado y descuento de stock atómico.
- Cancelación de pedidos confirmados con restitución de stock atómica.
- Historial para administración.
- Notificación asíncrona de confirmación y cancelación.
- Interfaz adaptable a notebook y celular.

Para la entrega final también se requiere una auditoría blockchain de los eventos de pedidos y un módulo de IA que pronostique demanda y recomiende reposición. El MVP se muestra local; la versión final tiene que desplegarse en nube.

El MVP no busca demostrar todavía el escenario de 500 usuarios ni auto-scaling real. La base se diseña sin estado local en los servicios, con datos externos a las instancias y contratos HTTP versionados para poder escalar después.

## Documentación fuente

Los documentos originales están en `~/Descargas/` y no se duplican dentro de este repositorio:

- `Hito1_UCH-FyD.pdf`
- `Hito2_UCH-FyD 2.pdf`
- `TP_UCH-FyD_Grupo14_arquitectura_candidata.docx`

## Infraestructura local

`compose.yaml` levanta PostgreSQL, MongoDB (usuarios del servicio de identidad), RabbitMQ, Mailpit y Jaeger. Para desarrollo, copiá `.env.example` a `.env`; los comandos de inicio también levantan esos contenedores. Las credenciales incluidas son solo locales.

El stack completo y los comandos de inicialización están en [`STACK.md`](STACK.md).

Después de la preparación inicial, iniciá todo con `mise exec -- npm run dev:local`, o usá `mise exec -- npm run dev:backend` y `mise exec -- npm run dev:web` en dos terminales.

Los comandos rápidos para el día a día están en [`INICIAR_LOCAL.md`](INICIAR_LOCAL.md).

- MongoDB: `mongodb://localhost:27017/uchfyd_identity`
- RabbitMQ Management: <http://localhost:15672>
- Jaeger: <http://localhost:16686>
