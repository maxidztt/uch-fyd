import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';

export type TraceContext = {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  clientSessionId?: string;
  startedAtNs: bigint;
  startedMonotonicNs: bigint;
};
export type SpanClock = { startedAtNs: bigint; startedMonotonicNs: bigint };

type SpanKind = 1 | 2 | 3 | 4 | 5;
type SpanStatus = 0 | 1 | 2;
type SpanAttributeValue = string | number | boolean;

declare module 'fastify' {
  interface FastifyRequest {
    traceContext: TraceContext | null;
  }
}

let lastExportWarningAt = 0;

export function createId(bytes: number): string {
  return randomBytes(bytes).toString('hex');
}

export function startSpanClock(): SpanClock {
  return { startedAtNs: BigInt(Date.now()) * 1_000_000n, startedMonotonicNs: process.hrtime.bigint() };
}

export function endSpanClock(clock: SpanClock): bigint {
  return clock.startedAtNs + (process.hrtime.bigint() - clock.startedMonotonicNs);
}

function validTraceId(value: string | undefined): value is string {
  return Boolean(value && /^[0-9a-f]{32}$/i.test(value) && !/^0{32}$/i.test(value));
}

function validSpanId(value: string | undefined): value is string {
  return Boolean(value && /^[0-9a-f]{16}$/i.test(value) && !/^0{16}$/i.test(value));
}

export function parseTraceparent(value: string | undefined): { traceId: string; spanId: string } | null {
  if (!value) return null;
  const match = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/i.exec(value.trim());
  if (!match || !validTraceId(match[1]) || !validSpanId(match[2])) return null;
  return { traceId: match[1].toLowerCase(), spanId: match[2].toLowerCase() };
}

export function installHttpTracing(app: FastifyInstance, serviceName: string): void {
  app.decorateRequest('traceContext', null);
  app.addHook('onRequest', async (request, reply) => {
    const traceparentHeader = request.headers.traceparent;
    const remoteContext = parseTraceparent(typeof traceparentHeader === 'string' ? traceparentHeader : undefined);
    const suppliedTraceId = typeof request.headers['x-trace-id'] === 'string'
      ? request.headers['x-trace-id']
      : undefined;
    const traceId = remoteContext?.traceId ?? (validTraceId(suppliedTraceId) ? suppliedTraceId.toLowerCase() : createId(16));
    const sessionHeader = request.headers['x-client-session-id'];
    const clientSessionId = typeof sessionHeader === 'string'
      && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(sessionHeader)
      ? sessionHeader.toLowerCase()
      : undefined;
    const spanId = createId(8);
    const clock = startSpanClock();
    request.traceContext = {
      traceId,
      spanId,
      ...(remoteContext ? { parentSpanId: remoteContext.spanId } : {}),
      ...(clientSessionId ? { clientSessionId } : {}),
      ...clock,
    };
    reply.header('x-trace-id', traceId);
    reply.header('traceparent', `00-${traceId}-${spanId}-01`);
  });

  app.addHook('onResponse', async (request, reply) => {
    const context = request.traceContext;
    if (!context) return;
    const route = request.routeOptions.url ?? request.url.split('?')[0];
    const attributes: Record<string, SpanAttributeValue> = {
      'http.request.method': request.method,
      'http.route': route,
      'http.response.status_code': reply.statusCode,
    };
    if (context.clientSessionId) attributes['uchfyd.client_session_id'] = context.clientSessionId;
    request.log.info({
      service_name: serviceName,
      trace_id: context.traceId,
      span_id: context.spanId,
      client_session_id: context.clientSessionId,
      status_code: reply.statusCode,
    }, 'request trace');
    void exportSpan({
      serviceName,
      traceId: context.traceId,
      spanId: context.spanId,
      parentSpanId: context.parentSpanId,
      name: `${request.method} ${route}`,
      kind: 2,
      startedAtNs: context.startedAtNs,
      endedAtNs: endSpanClock(context),
      status: reply.statusCode >= 500 ? 2 : 1,
      attributes,
    });
  });
}

export async function exportSpan(input: {
  serviceName: string;
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: SpanKind;
  startedAtNs: bigint;
  endedAtNs: bigint;
  status: SpanStatus;
  statusMessage?: string;
  attributes?: Record<string, SpanAttributeValue>;
}): Promise<void> {
  if (process.env.OTEL_TRACES_ENABLED === 'false') return;
  const traceEndpoint = process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT
    ?? 'http://localhost:4318/v1/traces';
  const toAttribute = (key: string, value: SpanAttributeValue) => ({
    key,
    value: typeof value === 'string' ? { stringValue: value }
      : typeof value === 'number' ? { intValue: value }
        : { boolValue: value },
  });
  const span = {
    traceId: input.traceId,
    spanId: input.spanId,
    ...(input.parentSpanId ? { parentSpanId: input.parentSpanId } : {}),
    name: input.name,
    kind: input.kind,
    startTimeUnixNano: input.startedAtNs.toString(),
    endTimeUnixNano: input.endedAtNs.toString(),
    attributes: Object.entries(input.attributes ?? {}).map(([key, value]) => toAttribute(key, value)),
    status: { code: input.status, ...(input.statusMessage ? { message: input.statusMessage } : {}) },
  };
  try {
    const response = await fetch(traceEndpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        resourceSpans: [{
          resource: { attributes: [toAttribute('service.name', input.serviceName)] },
          scopeSpans: [{ scope: { name: 'uch-fyd-tracing', version: '1.0.0' }, spans: [span] }],
        }],
      }),
      signal: AbortSignal.timeout(750),
    });
    if (!response.ok) throw new Error(`Jaeger respondió ${response.status}`);
  } catch (error) {
    const now = Date.now();
    if (now - lastExportWarningAt > 30_000) {
      lastExportWarningAt = now;
      console.warn('No se pudo exportar una traza a Jaeger; la operación de negocio continúa.', error);
    }
  }
}
