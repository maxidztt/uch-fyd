import Fastify, { type FastifyReply } from 'fastify';
import cors from '@fastify/cors';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { requireAdmin, requireUser, type AuthUser } from './auth.js';
import { installHttpTracing } from '../../../packages/contracts/src/tracing.js';

type InventoryBody = { availableUnits: number; reason: string };
type OrderLineInput = { productId: string; quantity: number };
type CreateOrderBody = { items: OrderLineInput[] };

declare module 'fastify' {
  interface FastifyRequest {
    authUser: AuthUser | null;
  }
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL ?? 'postgresql://uchfyd:uchfyd_dev_only@localhost:5432/uchfyd',
  max: 10,
});
const app = Fastify({ logger: true });

function sendError(reply: FastifyReply, statusCode: number, code: string, message: string) {
  return reply.code(statusCode).send({ error: { code, message } });
}

await app.register(cors, {
  origin: process.env.WEB_ORIGIN ?? 'http://localhost:5173',
  methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  exposedHeaders: ['x-trace-id', 'traceparent'],
});
installHttpTracing(app, 'commerce');

app.get('/health/live', async () => ({ status: 'ok', service: 'commerce' }));
app.get('/health/ready', async (_request, reply) => {
  try {
    await pool.query('SELECT 1');
    return { status: 'ready', service: 'commerce' };
  } catch {
    return sendError(reply, 503, 'DATABASE_UNAVAILABLE', 'La base de datos no está disponible.');
  }
});

app.put<{ Params: { productId: string }; Body: InventoryBody }>(
  '/api/v1/admin/inventory/:productId',
  { preHandler: requireAdmin },
  async (request, reply) => {
    const { productId } = request.params;
    const { availableUnits, reason } = request.body ?? {};
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(productId)) {
      return sendError(reply, 400, 'INVALID_PRODUCT_ID', 'El identificador del artículo no es válido.');
    }
    if (!Number.isInteger(availableUnits) || availableUnits < 0 || availableUnits > 1000000) {
      return sendError(reply, 400, 'INVALID_STOCK', 'El stock debe ser un entero entre 0 y 1.000.000.');
    }
    if (typeof reason !== 'string' || reason.trim().length < 4 || reason.trim().length > 500) {
      return sendError(reply, 400, 'INVALID_REASON', 'Indicá un motivo de entre 4 y 500 caracteres.');
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const productResult = await client.query<{ id: string }>(
        'SELECT id FROM catalog.products WHERE id = $1 AND is_active = true FOR SHARE',
        [productId],
      );
      if (productResult.rowCount === 0) {
        await client.query('ROLLBACK');
        return sendError(reply, 404, 'PRODUCT_NOT_FOUND', 'No se encontró un artículo activo.');
      }

      await client.query(
        'INSERT INTO commerce.inventory (product_id, available_units) VALUES ($1, 0) ON CONFLICT (product_id) DO NOTHING',
        [productId],
      );
      const inventoryResult = await client.query<{ available_units: number }>(
        'SELECT available_units FROM commerce.inventory WHERE product_id = $1 FOR UPDATE',
        [productId],
      );
      const previousUnits = inventoryResult.rows[0].available_units;
      await client.query(
        'UPDATE commerce.inventory SET available_units = $2, updated_at = now() WHERE product_id = $1',
        [productId, availableUnits],
      );
      await client.query(
        `INSERT INTO commerce.inventory_adjustments
           (id, product_id, actor_user_id, previous_units, new_units, reason, trace_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [randomUUID(), productId, request.authUser!.id, previousUnits, availableUnits, reason.trim(), request.traceContext?.traceId ?? null],
      );
      await client.query('COMMIT');
      return { productId, previousUnits, availableUnits };
    } catch (error) {
      await client.query('ROLLBACK');
      request.log.error({ err: error }, 'No se pudo ajustar el stock');
      return sendError(reply, 500, 'INTERNAL_ERROR', 'No se pudo ajustar el stock.');
    } finally {
      client.release();
    }
  },
);

type OrderSummary = {
  id: string;
  status: 'CONFIRMED' | 'CANCELLED';
  totalAmount: string;
  currency: string;
  createdAt: Date;
  cancelledAt: Date | null;
  items: Array<{ productId: string; code: string; name: string; quantity: number; unitPrice: string; lineTotal: string }>;
};
type OrderRow = Omit<OrderSummary, 'items'>;

async function readOrder(client: { query: (text: string, values?: unknown[]) => Promise<any> }, orderId: string): Promise<OrderSummary | null> {
  const orderResult = await client.query(
    `SELECT id, status, total_amount::text AS "totalAmount", currency,
            created_at AS "createdAt", cancelled_at AS "cancelledAt"
     FROM commerce.orders WHERE id = $1`, [orderId],
  );
  if (orderResult.rowCount === 0) return null;
  const itemsResult = await client.query(
    `SELECT product_id AS "productId", product_code_snapshot AS code,
            product_name_snapshot AS name, quantity,
            unit_price_snapshot::text AS "unitPrice", line_total::text AS "lineTotal"
     FROM commerce.order_items WHERE order_id = $1 ORDER BY product_code_snapshot`, [orderId],
  );
  return { ...orderResult.rows[0], items: itemsResult.rows } as OrderSummary;
}

async function readOrderList(userId: string | null): Promise<OrderSummary[]> {
  const result = userId
    ? await pool.query<OrderRow>(
      `SELECT id, status, total_amount::text AS "totalAmount", currency,
              created_at AS "createdAt", cancelled_at AS "cancelledAt"
       FROM commerce.orders WHERE user_id = $1 ORDER BY created_at DESC LIMIT 100`, [userId],
    )
    : await pool.query<OrderRow>(
      `SELECT id, status, total_amount::text AS "totalAmount", currency,
              created_at AS "createdAt", cancelled_at AS "cancelledAt"
       FROM commerce.orders ORDER BY created_at DESC LIMIT 200`,
    );
  const orderIds = result.rows.map(order => order.id);
  if (orderIds.length === 0) return [];
  const itemsResult = await pool.query<{ order_id: string; productId: string; code: string; name: string; quantity: number; unitPrice: string; lineTotal: string }>(
    `SELECT order_id, product_id AS "productId", product_code_snapshot AS code,
            product_name_snapshot AS name, quantity,
            unit_price_snapshot::text AS "unitPrice", line_total::text AS "lineTotal"
     FROM commerce.order_items WHERE order_id = ANY($1::uuid[]) ORDER BY product_code_snapshot`, [orderIds],
  );
  const itemsByOrder = new Map<string, OrderSummary['items']>();
  for (const item of itemsResult.rows) {
    const { order_id: orderId, ...summary } = item;
    const orderItems = itemsByOrder.get(orderId) ?? [];
    orderItems.push(summary);
    itemsByOrder.set(orderId, orderItems);
  }
  return result.rows.map(order => ({ ...order, items: itemsByOrder.get(order.id) ?? [] }));
}

app.post<{ Body: CreateOrderBody }>(
  '/api/v1/orders', { preHandler: requireUser }, async (request, reply) => {
    if (request.authUser?.role !== 'CUSTOMER') {
      return sendError(reply, 403, 'CUSTOMER_REQUIRED', 'Solo una cuenta de cliente puede confirmar pedidos.');
    }
    const key = request.headers['idempotency-key'];
    if (typeof key !== 'string' || key.length < 8 || key.length > 128) {
      return sendError(reply, 400, 'IDEMPOTENCY_KEY_REQUIRED', 'Falta una clave de idempotencia válida.');
    }
    const items = request.body?.items;
    if (!Array.isArray(items) || items.length < 1 || items.length > 50) {
      return sendError(reply, 400, 'INVALID_ITEMS', 'El pedido debe incluir entre 1 y 50 artículos.');
    }
    const quantities = new Map<string, number>();
    for (const item of items) {
      if (!item || typeof item.productId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(item.productId)
        || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 10000) {
        return sendError(reply, 400, 'INVALID_ITEMS', 'Revisá los artículos y sus cantidades.');
      }
      quantities.set(item.productId, (quantities.get(item.productId) ?? 0) + item.quantity);
    }
    if ([...quantities.values()].some(quantity => quantity > 10000)) {
      return sendError(reply, 400, 'INVALID_ITEMS', 'La cantidad por artículo no puede superar 10.000.');
    }
    const traceId = request.traceContext!.traceId;
    const parentSpanId = request.traceContext!.spanId;
    const clientSessionId = request.traceContext!.clientSessionId ?? null;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // Los datos del cliente vienen del JWT (P-01): Identidad vive en MongoDB y Comercio no la consulta.
      // Identidad solo emite tokens a cuentas ACTIVE; un usuario deshabilitado queda acotado por la expiración (15 min).
      const customer = { display_name: request.authUser.name, email: request.authUser.email };
      if (!customer.email) {
        await client.query('ROLLBACK');
        return sendError(reply, 401, 'INVALID_TOKEN', 'La sesión no es válida. Volvé a iniciar sesión.');
      }
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`${request.authUser.id}:${key}`]);
      const prior = await client.query<{ id: string }>(
        'SELECT id FROM commerce.orders WHERE user_id = $1 AND idempotency_key = $2', [request.authUser.id, key],
      );
      if (prior.rowCount) {
        await client.query('COMMIT');
        return { order: await readOrder(client, prior.rows[0].id), traceId };
      }
      const ids = [...quantities.keys()];
      const products = await client.query<{ id: string; code: string; name: string; unit_price: string }>(
        `SELECT id, code, name, unit_price::text FROM catalog.products
         WHERE id = ANY($1::uuid[]) AND is_active = true ORDER BY code FOR SHARE`, [ids],
      );
      if (products.rowCount !== ids.length) {
        await client.query('ROLLBACK');
        return sendError(reply, 400, 'PRODUCT_UNAVAILABLE', 'Uno o más artículos ya no están disponibles.');
      }
      const prepared = [] as Array<{ id: string; code: string; name: string; unitPrice: string; quantity: number; lineTotal: string }>;
      let totalCents = 0;
      for (const product of products.rows) {
        const stockResult = await client.query<{ available_units: number }>(
          'SELECT available_units FROM commerce.inventory WHERE product_id = $1 FOR UPDATE', [product.id],
        );
        const quantity = quantities.get(product.id)!;
        const available = stockResult.rows[0]?.available_units ?? 0;
        if (available < quantity) {
          await client.query('ROLLBACK');
          return sendError(reply, 409, 'INSUFFICIENT_STOCK', `Stock insuficiente para ${product.name}; hay ${available} unidades.`);
        }
        const [whole, fraction = ''] = product.unit_price.split('.');
        const priceCents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
        const lineCents = priceCents * quantity;
        if (!Number.isSafeInteger(lineCents) || !Number.isSafeInteger(totalCents + lineCents) || totalCents + lineCents > 999999999999) {
          await client.query('ROLLBACK');
          return sendError(reply, 400, 'ORDER_TOTAL_TOO_LARGE', 'El total del pedido supera el máximo permitido.');
        }
        totalCents += lineCents;
        prepared.push({ id: product.id, code: product.code, name: product.name, unitPrice: product.unit_price, quantity, lineTotal: `${Math.floor(lineCents / 100)}.${String(lineCents % 100).padStart(2, '0')}` });
        await client.query('UPDATE commerce.inventory SET available_units = available_units - $2, updated_at = now() WHERE product_id = $1', [product.id, quantity]);
      }
      const orderId = randomUUID();
      const totalAmount = `${Math.floor(totalCents / 100)}.${String(totalCents % 100).padStart(2, '0')}`;
      await client.query(
        `INSERT INTO commerce.orders
          (id, user_id, customer_name_snapshot, customer_email_snapshot, status, total_amount, idempotency_key, client_session_id, trace_id)
         VALUES ($1, $2, $3, $4, 'CONFIRMED', $5, $6, $7, $8)`,
        [orderId, request.authUser.id, customer.display_name, customer.email, totalAmount, key, clientSessionId, traceId],
      );
      for (const item of prepared) {
        await client.query(
          `INSERT INTO commerce.order_items
            (id, order_id, product_id, product_code_snapshot, product_name_snapshot, quantity, unit_price_snapshot, line_total)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [randomUUID(), orderId, item.id, item.code, item.name, item.quantity, item.unitPrice, item.lineTotal],
        );
      }
      const eventId = randomUUID();
      const payload = { eventId, orderId, eventType: 'ORDER_CONFIRMED', occurredAt: new Date().toISOString(), traceId, parentSpanId, clientSessionId, customer: { name: customer.display_name, email: customer.email }, totalAmount, currency: 'ARS', items: prepared.map(({ id, ...item }) => ({ productId: id, ...item })) };
      await client.query(
        `INSERT INTO commerce.outbox_events (id, aggregate_id, event_type, routing_key, payload, trace_id, client_session_id)
         VALUES ($1, $2, 'ORDER_CONFIRMED', 'orders.confirmed', $3::jsonb, $4, $5)`,
        [eventId, orderId, JSON.stringify(payload), traceId, clientSessionId],
      );
      await client.query('COMMIT');
      return reply.code(201).send({ order: await readOrder(client, orderId), traceId });
    } catch (error) {
      await client.query('ROLLBACK');
      request.log.error({ err: error, traceId }, 'No se pudo confirmar el pedido');
      return sendError(reply, 500, 'INTERNAL_ERROR', `No se pudo confirmar el pedido. Seguimiento: ${traceId}`);
    } finally { client.release(); }
  },
);

app.get('/api/v1/orders', { preHandler: requireUser }, async (request, reply) => {
  if (!request.authUser) return sendError(reply, 401, 'UNAUTHENTICATED', 'Iniciá sesión.');
  return { orders: await readOrderList(request.authUser.role === 'ADMIN' ? null : request.authUser.id) };
});

app.post<{ Params: { orderId: string } }>(
  '/api/v1/orders/:orderId/cancel', { preHandler: requireUser }, async (request, reply) => {
    if (!request.authUser) return sendError(reply, 401, 'UNAUTHENTICATED', 'Iniciá sesión.');
    const { orderId } = request.params;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(orderId)) {
      return sendError(reply, 400, 'INVALID_ORDER_ID', 'El identificador del pedido no es válido.');
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const orderResult = await client.query<{ user_id: string; status: string; trace_id: string | null; client_session_id: string | null }>(
        'SELECT user_id, status, trace_id, client_session_id FROM commerce.orders WHERE id = $1 FOR UPDATE', [orderId],
      );
      if (!orderResult.rowCount) { await client.query('ROLLBACK'); return sendError(reply, 404, 'ORDER_NOT_FOUND', 'No se encontró el pedido.'); }
      const order = orderResult.rows[0];
      if (request.authUser.role !== 'ADMIN' && order.user_id !== request.authUser.id) {
        await client.query('ROLLBACK'); return sendError(reply, 403, 'FORBIDDEN', 'Solo podés cancelar tus propios pedidos.');
      }
      if (order.status === 'CANCELLED') {
        await client.query('COMMIT'); return { order: await readOrder(client, orderId), traceId: request.traceContext!.traceId };
      }
      const lines = await client.query<{ product_id: string; product_code_snapshot: string; product_name_snapshot: string; quantity: number; unit_price_snapshot: string; line_total: string }>(
        `SELECT product_id, product_code_snapshot, product_name_snapshot, quantity,
                unit_price_snapshot::text, line_total::text
         FROM commerce.order_items WHERE order_id = $1 ORDER BY product_code_snapshot`, [orderId],
      );
      for (const line of lines.rows) {
        await client.query('SELECT product_id FROM commerce.inventory WHERE product_id = $1 FOR UPDATE', [line.product_id]);
        await client.query('UPDATE commerce.inventory SET available_units = available_units + $2, updated_at = now() WHERE product_id = $1', [line.product_id, line.quantity]);
      }
      const traceId = request.traceContext!.traceId;
      const parentSpanId = request.traceContext!.spanId;
      await client.query('UPDATE commerce.orders SET status = \'CANCELLED\', cancelled_at = now(), cancelled_by = $2 WHERE id = $1', [orderId, request.authUser.id]);
      const eventId = randomUUID();
      const snapshot = await client.query<{ customer_name_snapshot: string; customer_email_snapshot: string; total_amount: string; currency: string }>(
        'SELECT customer_name_snapshot, customer_email_snapshot, total_amount::text, currency FROM commerce.orders WHERE id = $1', [orderId],
      );
      const customer = snapshot.rows[0];
      const payload = { eventId, orderId, eventType: 'ORDER_CANCELLED', occurredAt: new Date().toISOString(), traceId, parentSpanId, clientSessionId: order.client_session_id, customer: { name: customer.customer_name_snapshot, email: customer.customer_email_snapshot }, totalAmount: customer.total_amount, currency: customer.currency, items: lines.rows.map(line => ({ productId: line.product_id, code: line.product_code_snapshot, name: line.product_name_snapshot, quantity: line.quantity, unitPrice: line.unit_price_snapshot, lineTotal: line.line_total })) };
      await client.query(
        `INSERT INTO commerce.outbox_events (id, aggregate_id, event_type, routing_key, payload, trace_id, client_session_id)
         VALUES ($1, $2, 'ORDER_CANCELLED', 'orders.cancelled', $3::jsonb, $4, $5)`,
        [eventId, orderId, JSON.stringify(payload), traceId, order.client_session_id],
      );
      await client.query('COMMIT');
      return { order: await readOrder(client, orderId), traceId };
    } catch (error) {
      await client.query('ROLLBACK');
      request.log.error({ err: error }, 'No se pudo cancelar el pedido');
      return sendError(reply, 500, 'INTERNAL_ERROR', 'No se pudo cancelar el pedido.');
    } finally { client.release(); }
  },
);

// Panel de actividad (solo lectura): une pedidos con el estado del correo y del anclaje blockchain.
// Lee entre esquemas (notifications y audit), aprobado en docs/decisiones-mvp.md.
app.get<{ Querystring: { limit?: string } }>(
  '/api/v1/admin/orders',
  { preHandler: requireAdmin },
  async (request, reply) => {
    const rawLimit = request.query.limit;
    const limit = rawLimit === undefined ? 100 : Number(rawLimit);
    if (typeof rawLimit === 'string' && !/^\d+$/.test(rawLimit) || !Number.isInteger(limit) || limit < 1 || limit > 200) {
      return sendError(reply, 400, 'INVALID_LIMIT', 'El límite debe ser un entero entre 1 y 200.');
    }
    try {
      const ordersResult = await pool.query(
        `SELECT id, status, customer_name_snapshot AS "customerName", customer_email_snapshot AS "customerEmail",
                total_amount::text AS "totalAmount", currency::text AS currency,
                created_at AS "createdAt", cancelled_at AS "cancelledAt", trace_id::text AS "traceId"
         FROM commerce.orders ORDER BY created_at DESC LIMIT $1`, [limit],
      );
      const orderIds: string[] = ordersResult.rows.map(order => order.id);
      if (orderIds.length === 0) return { orders: [] };

      const itemsResult = await pool.query(
        `SELECT order_id, product_name_snapshot AS name, quantity,
                unit_price_snapshot::text AS "unitPrice", line_total::text AS "lineTotal"
         FROM commerce.order_items WHERE order_id = ANY($1::uuid[]) ORDER BY product_code_snapshot`, [orderIds],
      );
      // Un evento por fila; el email y el anclaje quedan en NULL si todavía no se procesaron.
      const eventsResult = await pool.query(
        `SELECT e.aggregate_id AS order_id, e.event_type AS type, e.id AS "eventId",
                d.status AS email_status, d.attempts AS email_attempts,
                left(d.last_error, 300) AS email_last_error, d.sent_at AS email_sent_at,
                a.status AS chain_status, a.transaction_hash AS chain_tx, a.chain_id::int AS chain_id,
                a.anchored_at AS chain_anchored_at
         FROM commerce.outbox_events e
         LEFT JOIN notifications.deliveries d ON d.event_id = e.id
         LEFT JOIN audit.blockchain_anchors a ON a.event_id = e.id
         WHERE e.aggregate_id = ANY($1::uuid[]) AND e.event_type IN ('ORDER_CONFIRMED', 'ORDER_CANCELLED')
         ORDER BY e.created_at`, [orderIds],
      );

      const itemsByOrder = new Map<string, unknown[]>();
      for (const { order_id: orderId, ...item } of itemsResult.rows) {
        itemsByOrder.set(orderId, [...(itemsByOrder.get(orderId) ?? []), item]);
      }
      const eventsByOrder = new Map<string, unknown[]>();
      for (const row of eventsResult.rows) {
        const event = {
          type: row.type,
          eventId: row.eventId,
          email: { status: row.email_status, attempts: row.email_attempts, lastError: row.email_last_error, sentAt: row.email_sent_at },
          blockchain: { status: row.chain_status, transactionHash: row.chain_tx, chainId: row.chain_id, anchoredAt: row.chain_anchored_at },
        };
        eventsByOrder.set(row.order_id, [...(eventsByOrder.get(row.order_id) ?? []), event]);
      }
      return {
        orders: ordersResult.rows.map(order => ({
          ...order,
          items: itemsByOrder.get(order.id) ?? [],
          events: eventsByOrder.get(order.id) ?? [],
        })),
      };
    } catch (error) {
      request.log.error({ err: error }, 'No se pudo leer el panel de actividad');
      return sendError(reply, 500, 'INTERNAL_ERROR', 'No se pudo leer el panel de actividad.');
    }
  },
);

app.addHook('onClose', async () => pool.end());

const port = Number(process.env.COMMERCE_PORT ?? process.env.PORT ?? 3003);
try {
  await app.listen({ host: '0.0.0.0', port });
} catch (error) {
  app.log.error(error);
  await app.close();
  process.exitCode = 1;
}
