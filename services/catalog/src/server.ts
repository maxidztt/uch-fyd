import Fastify, { type FastifyReply } from 'fastify';
import cors from '@fastify/cors';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { requireAdmin } from './auth.js';
import { installHttpTracing } from '../../../packages/contracts/src/tracing.js';

type Product = {
  id: string;
  code: string;
  name: string;
  description: string;
  unitPrice: string;
  availableUnits: number;
  isActive?: boolean;
  createdAt?: Date;
};
type ProductBody = { code: string; name: string; description?: string; unitPrice: string };
type AssistantMatch = { productId: string; reason: string };

const pool = new Pool({
  connectionString: process.env.DATABASE_URL ?? 'postgresql://uchfyd:uchfyd_dev_only@localhost:5432/uchfyd',
  max: 10,
});
const app = Fastify({ logger: true });

function sendError(reply: FastifyReply, statusCode: number, code: string, message: string) {
  return reply.code(statusCode).send({ error: { code, message } });
}

function validateProduct(body: ProductBody): { code: string; name: string; description: string; unitPrice: string } | null {
  const code = typeof body?.code === 'string' ? body.code.trim().toUpperCase() : '';
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  const description = typeof body?.description === 'string' ? body.description.trim() : '';
  const unitPrice = typeof body?.unitPrice === 'string' ? body.unitPrice.trim() : '';
  if (!/^[A-Z0-9][A-Z0-9._-]{0,39}$/.test(code)) return null;
  if (!name || name.length > 150 || description.length > 1000) return null;
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(unitPrice)) return null;
  return { code, name, description, unitPrice };
}

const selectProduct = `
  SELECT p.id, p.code, p.name, p.description, p.unit_price::text AS "unitPrice",
         COALESCE(i.available_units, 0)::integer AS "availableUnits",
         p.is_active AS "isActive", p.created_at AS "createdAt"
  FROM catalog.products p
  LEFT JOIN commerce.inventory i ON i.product_id = p.id`;

await app.register(cors, {
  origin: process.env.WEB_ORIGIN ?? 'http://localhost:5173',
  methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  exposedHeaders: ['x-trace-id', 'traceparent'],
});
installHttpTracing(app, 'catalog');

app.get('/health/live', async () => ({ status: 'ok', service: 'catalog' }));
app.get('/health/ready', async (_request, reply) => {
  try {
    await pool.query('SELECT 1');
    return { status: 'ready', service: 'catalog' };
  } catch {
    return sendError(reply, 503, 'DATABASE_UNAVAILABLE', 'La base de datos no está disponible.');
  }
});

app.get('/api/v1/catalog/products', async () => {
  const result = await pool.query<Product>(
    `${selectProduct} WHERE p.is_active = true ORDER BY p.name ASC`,
  );
  return { products: result.rows };
});

app.post<{ Body: { query?: string } }>('/api/v1/catalog/assistant', async (request, reply) => {
  const query = typeof request.body?.query === 'string' ? request.body.query.trim() : '';
  if (!query || query.length > 500) return sendError(reply, 400, 'INVALID_QUERY', 'Describí qué necesitás en hasta 500 caracteres.');
  const result = await pool.query<Product>(`${selectProduct} WHERE p.is_active = true AND COALESCE(i.available_units, 0) > 0 ORDER BY p.name ASC`);
  const products = result.rows;
  if (products.length === 0) return { products: [], source: 'catalog' };
  const fallback = () => {
    const terms = query.toLocaleLowerCase('es').split(/[^\p{L}\p{N}]+/u).filter(term => term.length >= 3);
    const matches = products.map(product => {
      const text = `${product.name} ${product.description} ${product.code}`.toLocaleLowerCase('es');
      const score = terms.reduce((total, term) => total + (text.includes(term) ? 1 : 0), 0);
      return { product, score };
    }).filter(item => item.score > 0).sort((a, b) => b.score - a.score || a.product.name.localeCompare(b.product.name, 'es')).slice(0, 3);
    return { products: matches.map(item => ({ ...item.product, reason: 'Coincide con los términos de tu consulta.' })), source: 'fallback' };
  };
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return fallback();
  try {
    const model = process.env.GEMINI_MODEL?.trim() || 'gemini-3.5-flash-lite';
    const prompt = [
      'Sos un asistente de catálogo. Interpretá la necesidad del usuario y elegí únicamente productos disponibles de la lista.',
      'No inventes productos. Respondé SOLO JSON válido con esta forma: {"matches":[{"productId":"...","reason":"..."}]}. Máximo 3 coincidencias.',
      `Necesidad del usuario: ${query}`,
      `Productos disponibles: ${JSON.stringify(products.map(product => ({ productId: product.id, name: product.name, description: product.description, code: product.code })))}`,
    ].join('\n');
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0.1, responseMimeType: 'application/json' } }),
    });
    if (!response.ok) throw new Error(`Gemini HTTP ${response.status}`);
    const payload = await response.json() as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
    const parsed = JSON.parse(payload.candidates?.[0]?.content?.parts?.[0]?.text ?? '') as { matches?: AssistantMatch[] };
    const byId = new Map(products.map(product => [product.id, product]));
    const matches = (parsed.matches ?? []).filter(match => byId.has(match.productId)).slice(0, 3).map(match => ({ ...byId.get(match.productId)!, reason: match.reason || 'Podría servir para lo que necesitás.' }));
    return { products: matches, source: 'gemini' };
  } catch (error) {
    request.log.warn({ err: error }, 'Gemini no disponible; usando búsqueda local');
    return fallback();
  }
});

app.get('/api/v1/admin/catalog/products', { preHandler: requireAdmin }, async () => {
  const result = await pool.query<Product>(`${selectProduct} ORDER BY p.created_at DESC`);
  return { products: result.rows };
});

app.post<{ Body: ProductBody }>(
  '/api/v1/admin/catalog/products',
  { preHandler: requireAdmin },
  async (request, reply) => {
    const product = validateProduct(request.body);
    if (!product) {
      return sendError(reply, 400, 'INVALID_PRODUCT', 'Revisá código, nombre y precio.');
    }
    try {
      const result = await pool.query<Product>(
        `INSERT INTO catalog.products (id, code, name, description, unit_price)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, code, name, description, unit_price::text AS "unitPrice",
                   0::integer AS "availableUnits", is_active AS "isActive", created_at AS "createdAt"`,
        [randomUUID(), product.code, product.name, product.description, product.unitPrice],
      );
      return reply.code(201).send({ product: result.rows[0] });
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === '23505') {
        return sendError(reply, 409, 'PRODUCT_CODE_EXISTS', 'Ya existe un artículo con ese código.');
      }
      request.log.error({ err: error }, 'No se pudo crear el artículo');
      return sendError(reply, 500, 'INTERNAL_ERROR', 'No se pudo crear el artículo.');
    }
  },
);

app.patch<{ Params: { productId: string }; Body: ProductBody }>(
  '/api/v1/admin/catalog/products/:productId',
  { preHandler: requireAdmin },
  async (request, reply) => {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(request.params.productId)) {
      return sendError(reply, 400, 'INVALID_PRODUCT_ID', 'El identificador del artículo no es válido.');
    }
    const product = validateProduct(request.body);
    if (!product) {
      return sendError(reply, 400, 'INVALID_PRODUCT', 'Revisá código, nombre y precio.');
    }
    try {
      const result = await pool.query<Product>(
        `UPDATE catalog.products
         SET code = $2, name = $3, description = $4, unit_price = $5, updated_at = now()
         WHERE id = $1
         RETURNING id, code, name, description, unit_price::text AS "unitPrice",
                   0::integer AS "availableUnits", is_active AS "isActive", created_at AS "createdAt"`,
        [request.params.productId, product.code, product.name, product.description, product.unitPrice],
      );
      if (result.rowCount === 0) return sendError(reply, 404, 'PRODUCT_NOT_FOUND', 'No se encontró el artículo.');
      return { product: result.rows[0] };
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === '23505') {
        return sendError(reply, 409, 'PRODUCT_CODE_EXISTS', 'Ya existe un artículo con ese código.');
      }
      request.log.error({ err: error }, 'No se pudo actualizar el artículo');
      return sendError(reply, 500, 'INTERNAL_ERROR', 'No se pudo actualizar el artículo.');
    }
  },
);

app.post<{ Params: { productId: string } }>(
  '/api/v1/admin/catalog/products/:productId/archive',
  { preHandler: requireAdmin },
  async (request, reply) => {
    const result = await pool.query(
      `UPDATE catalog.products SET is_active = false, updated_at = now()
       WHERE id = $1 AND is_active = true RETURNING id`,
      [request.params.productId],
    );
    if (result.rowCount === 0) return sendError(reply, 404, 'PRODUCT_NOT_FOUND', 'No se encontró el artículo activo.');
    return reply.code(204).send();
  },
);

app.addHook('onClose', async () => pool.end());

const port = Number(process.env.CATALOG_PORT ?? process.env.PORT ?? 3002);
try {
  await app.listen({ host: '0.0.0.0', port });
} catch (error) {
  app.log.error(error);
  await app.close();
  process.exitCode = 1;
}
