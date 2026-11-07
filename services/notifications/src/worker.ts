import amqp, { type ConfirmChannel, type ConsumeMessage } from 'amqplib';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { createId, endSpanClock, exportSpan, parseTraceparent, startSpanClock } from '../../../packages/contracts/src/tracing.js';
import { sendOrderEmail } from './mailpit.js';

const envPath = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(envPath)) process.loadEnvFile(envPath);

const databaseUrl = process.env.DATABASE_URL ?? 'postgresql://uchfyd:uchfyd_dev_only@localhost:5432/uchfyd';
const rabbitUrl = process.env.RABBITMQ_URL
  ?? `amqp://${encodeURIComponent(process.env.RABBITMQ_USER ?? 'uchfyd')}:${encodeURIComponent(process.env.RABBITMQ_PASSWORD ?? 'uchfyd_dev_only')}@localhost:5672`;
const ordersExchange = 'orders.events';
const retryExchange = 'notifications.retry';
const queueName = 'notifications.orders';
const retryQueueName = 'notifications.retry.5s';
const failedQueueName = 'notifications.failed';
const maxRetries = 5;
const pool = new Pool({ connectionString: databaseUrl, max: 3 });

type OrderEvent = {
  eventId: string;
  orderId: string;
  eventType: 'ORDER_CONFIRMED' | 'ORDER_CANCELLED';
  traceId?: string;
  customer: { name: string; email: string };
  totalAmount: string;
  currency: string;
  items: Array<{ name: string; quantity: number; unitPrice: string; lineTotal: string }>;
};

function parseEvent(message: ConsumeMessage): OrderEvent {
  const event = JSON.parse(message.content.toString()) as OrderEvent;
  if (!event || !/^[0-9a-f-]{36}$/i.test(event.eventId ?? '')
    || !/^[0-9a-f-]{36}$/i.test(event.orderId ?? '')
    || !['ORDER_CONFIRMED', 'ORDER_CANCELLED'].includes(event.eventType)
    || typeof event.customer?.email !== 'string'
    || !Array.isArray(event.items)) {
    throw new Error('El evento de pedido no tiene el formato esperado.');
  }
  return event;
}

async function confirmPublish(channel: ConfirmChannel, exchange: string, routingKey: string, message: ConsumeMessage, retryCount: number): Promise<void> {
  const headers = { ...message.properties.headers, 'x-notification-retry': retryCount };
  await new Promise<void>((resolve, reject) => {
    channel.publish(exchange, routingKey, message.content, {
      persistent: true,
      contentType: message.properties.contentType ?? 'application/json',
      type: message.properties.type,
      messageId: message.properties.messageId,
      correlationId: message.properties.correlationId,
      timestamp: message.properties.timestamp,
      headers,
    }, error => error ? reject(error) : resolve());
  });
}

async function deliver(event: OrderEvent): Promise<string | null> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO notifications.deliveries (event_id, recipient_email, status)
       VALUES ($1, $2, 'PENDING') ON CONFLICT (event_id) DO NOTHING`,
      [event.eventId, event.customer.email],
    );
    const result = await client.query<{ status: string }>(
      'SELECT status FROM notifications.deliveries WHERE event_id = $1 FOR UPDATE', [event.eventId],
    );
    if (result.rows[0]?.status === 'SENT') {
      await client.query('COMMIT');
      return null;
    }
    await client.query(
      `UPDATE notifications.deliveries
       SET recipient_email = $2, status = 'PENDING', attempts = attempts + 1, last_error = NULL
       WHERE event_id = $1`,
      [event.eventId, event.customer.email],
    );
    const providerId = await sendOrderEmail({
      eventId: event.eventId,
      eventType: event.eventType,
      orderId: event.orderId,
      recipientEmail: event.customer.email,
      recipientName: event.customer.name ?? '',
      totalAmount: event.totalAmount,
      currency: event.currency,
      items: event.items,
    });
    await client.query(
      `UPDATE notifications.deliveries
       SET status = 'SENT', provider_message_id = $2, sent_at = now(), last_error = NULL
       WHERE event_id = $1`,
      [event.eventId, providerId],
    );
    await client.query('COMMIT');
    return providerId;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function handleMessage(channel: ConfirmChannel, message: ConsumeMessage): Promise<void> {
  let event: OrderEvent | undefined;
  let traceId = createId(16);
  const remoteTrace = parseTraceparent(typeof message.properties.headers?.traceparent === 'string'
    ? message.properties.headers.traceparent
    : undefined);
  if (remoteTrace) traceId = remoteTrace.traceId;
  const spanId = createId(8);
  const clock = startSpanClock();
  try {
    event = parseEvent(message);
    if (!remoteTrace && typeof event.traceId === 'string' && /^[0-9a-f]{32}$/i.test(event.traceId)) {
      traceId = event.traceId.toLowerCase();
    }
    const providerId = await deliver(event);
    void exportSpan({
      serviceName: 'notifications', traceId, spanId, parentSpanId: remoteTrace?.spanId,
      name: `consume ${message.fields.routingKey}`, kind: 4, startedAtNs: clock.startedAtNs,
      endedAtNs: endSpanClock(clock), status: 1,
      attributes: {
        'messaging.system': 'rabbitmq', 'messaging.destination.name': queueName,
        'messaging.operation.type': 'process', 'messaging.message.id': event.eventId,
        'uchfyd.order_id': event.orderId,
      },
    });
    channel.ack(message);
    console.info('Notificación enviada o ya procesada', {
      eventId: event.eventId,
      orderId: event.orderId,
      eventType: event.eventType,
      traceId: event.traceId,
      providerId,
    });
  } catch (error) {
    void exportSpan({
      serviceName: 'notifications', traceId, spanId, parentSpanId: remoteTrace?.spanId,
      name: `consume ${message.fields.routingKey}`, kind: 4, startedAtNs: clock.startedAtNs,
      endedAtNs: endSpanClock(clock), status: 2,
      statusMessage: error instanceof Error ? error.message : 'notification failed',
      attributes: {
        'messaging.system': 'rabbitmq', 'messaging.destination.name': queueName,
        'messaging.operation.type': 'process',
        ...(event ? { 'messaging.message.id': event.eventId, 'uchfyd.order_id': event.orderId } : {}),
      },
    });
    const retries = Number(message.properties.headers?.['x-notification-retry'] ?? 0);
    if (retries >= maxRetries) {
      await new Promise<void>((resolve, reject) => {
        channel.sendToQueue(failedQueueName, message.content, {
          persistent: true,
          contentType: message.properties.contentType ?? 'application/json',
          messageId: message.properties.messageId,
          headers: { ...message.properties.headers, 'x-final-error': String(error).slice(0, 500) },
        }, publishError => publishError ? reject(publishError) : resolve());
      });
      channel.ack(message);
      console.error('Evento enviado a la cola de fallidos', event?.eventId ?? message.properties.messageId, error);
      return;
    }
    const routingKey = message.fields.routingKey;
    await confirmPublish(channel, retryExchange, routingKey, message, retries + 1);
    channel.ack(message);
    console.error(`Falló el envío de notificación; reintento ${retries + 1}/${maxRetries}`, event?.eventId, error);
  }
}

async function run(): Promise<void> {
  while (true) {
    let connection: Awaited<ReturnType<typeof amqp.connect>> | undefined;
    try {
      connection = await amqp.connect(rabbitUrl);
      const channel = await connection.createConfirmChannel();
      await channel.assertExchange(ordersExchange, 'topic', { durable: true });
      await channel.assertExchange(retryExchange, 'direct', { durable: true });
      await channel.assertQueue(queueName, { durable: true });
      await channel.bindQueue(queueName, ordersExchange, 'orders.confirmed');
      await channel.bindQueue(queueName, ordersExchange, 'orders.cancelled');
      await channel.assertQueue(retryQueueName, {
        durable: true,
        arguments: { 'x-message-ttl': 5000, 'x-dead-letter-exchange': ordersExchange },
      });
      await channel.bindQueue(retryQueueName, retryExchange, 'orders.confirmed');
      await channel.bindQueue(retryQueueName, retryExchange, 'orders.cancelled');
      await channel.assertQueue(failedQueueName, { durable: true });
      await channel.prefetch(1);
      await channel.consume(queueName, message => {
        if (message) void handleMessage(channel, message).catch(error => {
          console.error('No se pudo procesar el evento; se cierra el canal para reentrega', error);
          void channel.close();
        });
      }, { noAck: false });
      console.info(`Consumidor de notificaciones conectado; cola ${queueName}`);
      await new Promise<void>(resolve => connection!.once('close', resolve));
      await channel.close().catch(() => undefined);
    } catch (error) {
      console.error('Consumidor desconectado; reintentando en 3 segundos', error);
      await connection?.close().catch(() => undefined);
      await new Promise(resolve => setTimeout(resolve, 3000));
    }
  }
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void pool.end().finally(() => process.exit(0));
  });
}

void run();
