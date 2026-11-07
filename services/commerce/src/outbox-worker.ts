import amqp, { type ConfirmChannel } from 'amqplib';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { createId, endSpanClock, exportSpan, startSpanClock } from '../../../packages/contracts/src/tracing.js';

const envPath = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(envPath)) process.loadEnvFile(envPath);

const databaseUrl = process.env.DATABASE_URL ?? 'postgresql://uchfyd:uchfyd_dev_only@localhost:5432/uchfyd';
const rabbitUrl = process.env.RABBITMQ_URL
  ?? `amqp://${encodeURIComponent(process.env.RABBITMQ_USER ?? 'uchfyd')}:${encodeURIComponent(process.env.RABBITMQ_PASSWORD ?? 'uchfyd_dev_only')}@localhost:5672`;
const exchange = 'orders.events';
const pool = new Pool({ connectionString: databaseUrl, max: 2 });

type OutboxEvent = {
  id: string;
  event_type: string;
  routing_key: string;
  payload: Record<string, unknown>;
  trace_id: string | null;
  client_session_id: string | null;
};

const sleep = (durationMs: number) => new Promise(resolve => setTimeout(resolve, durationMs));

async function publish(channel: ConfirmChannel, event: OutboxEvent): Promise<void> {
  const payloadTraceId = event.payload.traceId;
  const traceId = typeof payloadTraceId === 'string' && /^[0-9a-f]{32}$/i.test(payloadTraceId)
    ? payloadTraceId.toLowerCase()
    : event.trace_id?.trim() || createId(16);
  const parentSpanId = typeof event.payload.parentSpanId === 'string'
    && /^[0-9a-f]{16}$/i.test(event.payload.parentSpanId)
    ? event.payload.parentSpanId.toLowerCase()
    : undefined;
  const spanId = createId(8);
  const clock = startSpanClock();
  try {
    await new Promise<void>((resolve, reject) => {
      channel.publish(exchange, event.routing_key, Buffer.from(JSON.stringify(event.payload)), {
        persistent: true,
        contentType: 'application/json',
        type: event.event_type,
        messageId: event.id,
        timestamp: Math.floor(Date.now() / 1000),
        headers: {
          'x-trace-id': traceId,
          'x-client-session-id': event.client_session_id ?? '',
          traceparent: `00-${traceId}-${spanId}-01`,
        },
      }, error => error ? reject(error) : resolve());
    });
    await exportSpan({
      serviceName: 'commerce-outbox', traceId, spanId, parentSpanId,
      name: `publish ${event.routing_key}`, kind: 3, startedAtNs: clock.startedAtNs,
      endedAtNs: endSpanClock(clock), status: 1,
      attributes: { 'messaging.system': 'rabbitmq', 'messaging.destination.name': exchange, 'messaging.message.id': event.id },
    });
  } catch (error) {
    await exportSpan({
      serviceName: 'commerce-outbox', traceId, spanId, parentSpanId,
      name: `publish ${event.routing_key}`, kind: 3, startedAtNs: clock.startedAtNs,
      endedAtNs: endSpanClock(clock), status: 2,
      statusMessage: error instanceof Error ? error.message : 'publish failed',
      attributes: { 'messaging.system': 'rabbitmq', 'messaging.destination.name': exchange, 'messaging.message.id': event.id },
    });
    throw error;
  }
}

async function retryEvents(events: OutboxEvent[], error: unknown): Promise<void> {
  for (const event of events) {
    await pool.query(
      `UPDATE commerce.outbox_events
       SET attempts = attempts + 1,
           next_attempt_at = now() + make_interval(secs => LEAST(300, power(2, LEAST(attempts, 8))::integer))
       WHERE id = $1 AND published_at IS NULL`,
      [event.id],
    ).catch(updateError => console.error('No se pudo programar el reintento de outbox', event.id, updateError));
  }
  console.error('Falló la publicación del outbox; se reintentará', error);
}

async function runBatch(channel: ConfirmChannel): Promise<void> {
  const client = await pool.connect();
  let events: OutboxEvent[] = [];
  try {
    await client.query('BEGIN');
    const result = await client.query<OutboxEvent>(
      `SELECT id, event_type, routing_key, payload, trace_id, client_session_id
       FROM commerce.outbox_events
       WHERE published_at IS NULL AND next_attempt_at <= now()
       ORDER BY created_at
       FOR UPDATE SKIP LOCKED
       LIMIT 25`,
    );
    events = result.rows;
    if (events.length === 0) {
      await client.query('COMMIT');
      return;
    }
    for (const event of events) await publish(channel, event);
    await client.query(
      'UPDATE commerce.outbox_events SET published_at = now() WHERE id = ANY($1::uuid[])',
      [events.map(event => event.id)],
    );
    await client.query('COMMIT');
    console.info(`Publicados ${events.length} evento(s) del outbox`);
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    if (events.length) await retryEvents(events, error);
    else console.error('Falló la lectura del outbox', error);
    throw error;
  } finally {
    client.release();
  }
}

async function run(): Promise<void> {
  while (true) {
    let connection: Awaited<ReturnType<typeof amqp.connect>> | undefined;
    try {
      connection = await amqp.connect(rabbitUrl);
      const channel = await connection.createConfirmChannel();
      await channel.assertExchange(exchange, 'topic', { durable: true });
      console.info('Publicador outbox conectado a RabbitMQ');
      while (true) {
        await runBatch(channel);
        await sleep(1000);
      }
    } catch (error) {
      console.error('Publicador outbox desconectado; reintentando en 3 segundos', error);
      await connection?.close().catch(() => undefined);
      await sleep(3000);
    }
  }
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void pool.end().finally(() => process.exit(0));
  });
}

void run();
