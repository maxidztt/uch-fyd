import amqp, { type ConfirmChannel, type ConsumeMessage } from 'amqplib';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Contract, JsonRpcProvider, Wallet } from 'ethers';
import { Pool } from 'pg';
import { createId, endSpanClock, exportSpan, parseTraceparent, startSpanClock } from '../../../packages/contracts/src/tracing.js';

const envPath = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(envPath)) process.loadEnvFile(envPath);

const databaseUrl = process.env.DATABASE_URL ?? 'postgresql://uchfyd:uchfyd_dev_only@localhost:5432/uchfyd';
const rabbitUrl = process.env.RABBITMQ_URL
  ?? `amqp://${encodeURIComponent(process.env.RABBITMQ_USER ?? 'uchfyd')}:${encodeURIComponent(process.env.RABBITMQ_PASSWORD ?? 'uchfyd_dev_only')}@localhost:5672`;
const rpcUrl = process.env.BLOCKCHAIN_RPC_URL ?? 'http://127.0.0.1:8545';
const ordersExchange = 'orders.events';
const retryExchange = 'audit.blockchain.retry';
const queueName = 'audit.blockchain';
const retryQueueName = 'audit.blockchain.retry.5s';
const failedQueueName = 'audit.blockchain.failed';
const maxRetries = 5;
const hardhatLocalKey = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
const pool = new Pool({ connectionString: databaseUrl, max: 3 });

type AuditItem = {
  productId: string;
  code: string;
  name: string;
  quantity: number;
  unitPrice: string;
  lineTotal: string;
};
type OrderEvent = {
  eventId: string;
  orderId: string;
  eventType: 'ORDER_CONFIRMED' | 'ORDER_CANCELLED';
  occurredAt: string;
  traceId?: string;
  parentSpanId?: string;
  clientSessionId?: string;
  items: AuditItem[];
};

const contractAbi = [
  'function anchor(bytes32 eventId, bytes32 eventHash) external',
  'function getHash(bytes32 eventId) external view returns (bytes32)',
];
const emptyHash = `0x${'0'.repeat(64)}`;
const sleep = (durationMs: number) => new Promise(resolve => setTimeout(resolve, durationMs));

function parseEvent(message: ConsumeMessage): OrderEvent {
  const event = JSON.parse(message.content.toString()) as OrderEvent;
  if (!event || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(event.eventId ?? '')
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(event.orderId ?? '')
    || !['ORDER_CONFIRMED', 'ORDER_CANCELLED'].includes(event.eventType)
    || typeof event.occurredAt !== 'string'
    || !Array.isArray(event.items)
    || event.items.some(item => !item || typeof item.productId !== 'string' || !Number.isInteger(item.quantity))) {
    throw new Error('El evento de pedido no tiene el formato esperado para auditoría.');
  }
  return event;
}

function canonicalize(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  if (value && typeof value === 'object') {
    const fields = Object.entries(value as Record<string, unknown>)
      .filter(([, child]) => child !== undefined)
      .sort(([left], [right]) => left.localeCompare(right));
    return `{${fields.map(([key, child]) => `${JSON.stringify(key)}:${canonicalize(child)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function createAuditHash(event: OrderEvent): string {
  const canonicalEvent = {
    event_id: event.eventId.toLowerCase(),
    order_id: event.orderId.toLowerCase(),
    event_type: event.eventType,
    occurred_at: new Date(event.occurredAt).toISOString(),
    items: event.items.map(item => ({
      product_id: item.productId.toLowerCase(),
      code: item.code,
      name: item.name,
      quantity: item.quantity,
      unit_price: item.unitPrice,
      line_total: item.lineTotal,
    })).sort((left, right) => left.product_id.localeCompare(right.product_id)),
  };
  return createHash('sha256').update(canonicalize(canonicalEvent)).digest('hex');
}

function eventIdBytes32(eventId: string): string {
  // UUIDs carry 16 bytes; the contract indexes events with a full bytes32.
  return `0x${eventId.replaceAll('-', '').toLowerCase().padStart(64, '0')}`;
}

async function anchorEvent(event: OrderEvent, contract: Contract, chainId: bigint): Promise<string | null> {
  const eventHash = createAuditHash(event);
  const eventId = eventIdBytes32(event.eventId);
  await pool.query(
    `INSERT INTO audit.blockchain_anchors (event_id, event_type, event_hash, chain_id, status)
     VALUES ($1, $2, $3, $4, 'PENDING') ON CONFLICT (event_id) DO NOTHING`,
    [event.eventId, event.eventType, eventHash, chainId.toString()],
  );
  const stored = await pool.query<{ event_hash: string; status: string }>(
    'SELECT event_hash, status FROM audit.blockchain_anchors WHERE event_id = $1', [event.eventId],
  );
  if (stored.rows[0].event_hash.trim() !== eventHash) {
    throw new Error(`El evento ${event.eventId} ya tiene otro hash guardado.`);
  }

  const onChainHash = String(await contract.getHash(eventId)).toLowerCase();
  if (onChainHash !== emptyHash) {
    if (onChainHash !== `0x${eventHash}`) throw new Error(`El hash on-chain no coincide para ${event.eventId}.`);
    await pool.query(
      `UPDATE audit.blockchain_anchors
       SET status = 'ANCHORED', chain_id = $2, anchored_at = COALESCE(anchored_at, now())
       WHERE event_id = $1`,
      [event.eventId, chainId.toString()],
    );
    return null;
  }

  await pool.query(
    `UPDATE audit.blockchain_anchors
     SET status = 'PENDING', chain_id = $2, attempts = attempts + 1
     WHERE event_id = $1`,
    [event.eventId, chainId.toString()],
  );
  const transaction = await contract.anchor(eventId, `0x${eventHash}`);
  const receipt = await transaction.wait();
  await pool.query(
    `UPDATE audit.blockchain_anchors
     SET status = 'ANCHORED', transaction_hash = $2, chain_id = $3, anchored_at = now()
     WHERE event_id = $1`,
    [event.eventId, transaction.hash, chainId.toString()],
  );
  return receipt?.hash ?? transaction.hash;
}

async function confirmPublish(channel: ConfirmChannel, exchange: string, routingKey: string, message: ConsumeMessage, retryCount: number): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    channel.publish(exchange, routingKey, message.content, {
      persistent: true,
      contentType: message.properties.contentType ?? 'application/json',
      type: message.properties.type,
      messageId: message.properties.messageId,
      headers: { ...message.properties.headers, 'x-blockchain-retry': retryCount },
    }, error => error ? reject(error) : resolve());
  });
}

async function handleMessage(channel: ConfirmChannel, message: ConsumeMessage, contract: Contract, chainId: bigint): Promise<void> {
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
    const transactionHash = await anchorEvent(event, contract, chainId);
    void exportSpan({
      serviceName: 'blockchain-audit', traceId, spanId, parentSpanId: remoteTrace?.spanId,
      name: `anchor ${message.fields.routingKey}`, kind: 4, startedAtNs: clock.startedAtNs,
      endedAtNs: endSpanClock(clock), status: 1,
      attributes: {
        'messaging.system': 'rabbitmq', 'messaging.destination.name': queueName,
        'messaging.operation.type': 'process', 'messaging.message.id': event.eventId,
        'uchfyd.order_id': event.orderId, 'blockchain.chain_id': Number(chainId),
        ...(transactionHash ? { 'blockchain.transaction_hash': transactionHash } : {}),
      },
    });
    channel.ack(message);
    console.info('Evento anclado o ya verificado', { eventId: event.eventId, orderId: event.orderId, transactionHash, traceId });
  } catch (error) {
    if (event) {
      await pool.query(
        `UPDATE audit.blockchain_anchors SET status = 'FAILED'
         WHERE event_id = $1 AND status <> 'ANCHORED'`, [event.eventId],
      ).catch(() => undefined);
    }
    void exportSpan({
      serviceName: 'blockchain-audit', traceId, spanId, parentSpanId: remoteTrace?.spanId,
      name: `anchor ${message.fields.routingKey}`, kind: 4, startedAtNs: clock.startedAtNs,
      endedAtNs: endSpanClock(clock), status: 2,
      statusMessage: error instanceof Error ? error.message : 'blockchain audit failed',
      attributes: {
        'messaging.system': 'rabbitmq', 'messaging.destination.name': queueName,
        'messaging.operation.type': 'process', ...(event ? { 'messaging.message.id': event.eventId, 'uchfyd.order_id': event.orderId } : {}),
      },
    });
    const retries = Number(message.properties.headers?.['x-blockchain-retry'] ?? 0);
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
      console.error('Evento enviado a la cola blockchain.failed', event?.eventId ?? message.properties.messageId, error);
      return;
    }
    await confirmPublish(channel, retryExchange, message.fields.routingKey, message, retries + 1);
    channel.ack(message);
    console.error(`Falló el anclaje; reintento ${retries + 1}/${maxRetries}`, event?.eventId, error);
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

      const contractAddress = process.env.BLOCKCHAIN_CONTRACT_ADDRESS;
      if (!contractAddress || !/^0x[0-9a-f]{40}$/i.test(contractAddress)) {
        console.info('Cola blockchain lista; falta BLOCKCHAIN_CONTRACT_ADDRESS, no se consumirán eventos todavía.');
        await new Promise<void>(resolve => connection!.once('close', resolve));
        continue;
      }
      const provider = new JsonRpcProvider(rpcUrl);
      const network = await provider.getNetwork();
      const privateKey = process.env.BLOCKCHAIN_PRIVATE_KEY
        ?? (network.chainId === 31337n ? hardhatLocalKey : undefined);
      if (!privateKey) throw new Error('Definí BLOCKCHAIN_PRIVATE_KEY para firmar transacciones en esta red.');
      const wallet = new Wallet(privateKey, provider);
      const contract = new Contract(contractAddress, contractAbi, wallet);
      await provider.getBlockNumber();
      await channel.prefetch(1);
      await channel.consume(queueName, message => {
        if (message) void handleMessage(channel, message, contract, network.chainId).catch(error => {
          console.error('No se pudo procesar el evento blockchain; se cierra el canal para reentrega', error);
          void channel.close();
        });
      }, { noAck: false });
      console.info(`Consumidor blockchain conectado; cola ${queueName}; chain ${network.chainId}`);
      await new Promise<void>(resolve => connection!.once('close', resolve));
      await channel.close().catch(() => undefined);
      await provider.destroy();
    } catch (error) {
      console.error('Consumidor blockchain desconectado; reintentando en 3 segundos', error);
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
