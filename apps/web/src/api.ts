const apiBase = import.meta.env.VITE_IDENTITY_API_URL ?? 'http://localhost:3001';
const catalogBase = import.meta.env.VITE_CATALOG_API_URL ?? 'http://localhost:3002';
const commerceBase = import.meta.env.VITE_COMMERCE_API_URL ?? 'http://localhost:3003';
const analyticsBase = import.meta.env.VITE_ANALYTICS_API_URL ?? 'http://localhost:3004';

export function randomId(): string {
  return typeof crypto?.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export type User = {
  id: string;
  displayName: string;
  email: string;
  role: 'ADMIN' | 'CUSTOMER';
  status?: 'PENDING_ACTIVATION' | 'ACTIVE' | 'DISABLED';
  createdAt?: string;
};

export type Session = {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  user: User;
};

export type Product = {
  id: string;
  code: string;
  name: string;
  description: string;
  unitPrice: string;
  availableUnits: number;
  isActive?: boolean;
};
export type AssistantProduct = Product & { reason: string };

export type Order = {
  id: string;
  status: 'CONFIRMED' | 'CANCELLED';
  totalAmount: string;
  currency: string;
  createdAt: string;
  cancelledAt: string | null;
  items: Array<{ productId: string; code: string; name: string; quantity: number; unitPrice: string; lineTotal: string }>;
};

export type DemandForecast = {
  productId: string;
  code: string;
  name: string;
  availableUnits: number;
  status: 'ready' | 'insufficient_data';
  observedDays: number;
  realObservedDays: number;
  dataSource: 'real' | 'synthetic';
  forecastUnits: number | null;
  recommendedUnits: number | null;
  mae: number | null;
};

export type ActivityEvent = {
  type: 'ORDER_CONFIRMED' | 'ORDER_CANCELLED';
  eventId: string;
  email: { status: 'PENDING' | 'SENT' | 'FAILED' | null; attempts: number | null; lastError: string | null; sentAt: string | null };
  blockchain: { status: 'PENDING' | 'ANCHORED' | 'FAILED' | null; transactionHash: string | null; chainId: number | null; anchoredAt: string | null };
};

export type ActivityOrder = {
  id: string;
  status: 'CONFIRMED' | 'CANCELLED';
  customerName: string;
  customerEmail: string;
  totalAmount: string;
  currency: string;
  createdAt: string;
  cancelledAt: string | null;
  traceId: string | null;
  items: Array<{ name: string; quantity: number; unitPrice: string; lineTotal: string }>;
  events: ActivityEvent[];
};

type ApiError = { error?: { code?: string; message?: string }; detail?: string };

function getClientSessionId(): string {
  const key = 'uch-fyd.client-session.v1';
  let value = sessionStorage.getItem(key);
  if (!value) { value = randomId(); sessionStorage.setItem(key, value); }
  return value;
}

async function request<T>(base: string, path: string, options: RequestInit = {}, accessToken?: string): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body) headers.set('Content-Type', 'application/json');
  if (accessToken) headers.set('Authorization', `Bearer ${accessToken}`);
  const traceId = headers.get('X-Trace-Id') ?? randomId().replaceAll('-', '');
  headers.set('X-Trace-Id', traceId);
  headers.set('X-Client-Session-Id', headers.get('X-Client-Session-Id') ?? getClientSessionId());

  let response: Response;
  try {
    response = await fetch(`${base}${path}`, { ...options, headers });
  } catch {
    throw new Error(`No se pudo conectar con el sistema. Revisá que la API esté iniciada. Seguimiento: ${traceId}`);
  }

  if (response.status === 204) return undefined as T;
  const data = (await response.json().catch(() => ({}))) as T & ApiError;
  if (!response.ok) {
    const message = data.error?.message ?? data.detail ?? 'Ocurrió un error. Volvé a intentar.';
    throw new Error(message.includes('Seguimiento:')
      ? message
      : `${message} Seguimiento: ${response.headers.get('x-trace-id') ?? traceId}`);
  }
  return data;
}

export const identityApi = {
  register: (body: { displayName: string; email: string; password: string }) =>
    request<{ user: User }>(apiBase, '/api/v1/auth/register', { method: 'POST', body: JSON.stringify(body) }),

  login: (body: { email: string; password: string }) =>
    request<Session>(apiBase, '/api/v1/auth/login', { method: 'POST', body: JSON.stringify(body) }),

  logout: (refreshToken: string) =>
    request<void>(apiBase, '/api/v1/auth/logout', { method: 'POST', body: JSON.stringify({ refreshToken }) }),

  pendingUsers: (accessToken: string) =>
    request<{ users: User[] }>(apiBase, '/api/v1/admin/users?status=PENDING_ACTIVATION', {}, accessToken),

  activate: (userId: string, accessToken: string) =>
    request<{ user: User }>(apiBase, `/api/v1/admin/users/${userId}/activate`, { method: 'POST' }, accessToken),
};

export const catalogApi = {
  list: (accessToken?: string) => request<{ products: Product[] }>(
    catalogBase,
    accessToken ? '/api/v1/admin/catalog/products' : '/api/v1/catalog/products',
    {},
    accessToken,
  ),
  create: (body: Pick<Product, 'code' | 'name' | 'description' | 'unitPrice'>, accessToken: string) =>
    request<{ product: Product }>(catalogBase, '/api/v1/admin/catalog/products', { method: 'POST', body: JSON.stringify(body) }, accessToken),
  assistant: (query: string) => request<{ products: AssistantProduct[]; source: 'gemini' | 'fallback' | 'catalog' }>(catalogBase, '/api/v1/catalog/assistant', { method: 'POST', body: JSON.stringify({ query }) }),
};

export const inventoryApi = {
  set: (productId: string, availableUnits: number, reason: string, accessToken: string) =>
    request<{ productId: string; previousUnits: number; availableUnits: number }>(
      commerceBase,
      `/api/v1/admin/inventory/${productId}`,
      { method: 'PUT', body: JSON.stringify({ availableUnits, reason }) },
      accessToken,
    ),
};

export const ordersApi = {
  list: (accessToken: string) => request<{ orders: Order[] }>(commerceBase, '/api/v1/orders', {}, accessToken),
  create: (items: Array<{ productId: string; quantity: number }>, accessToken: string, idempotencyKey: string, clientSessionId: string, traceId: string) =>
    request<{ order: Order; traceId: string }>(commerceBase, '/api/v1/orders', {
      method: 'POST', headers: { 'Idempotency-Key': idempotencyKey, 'X-Client-Session-Id': clientSessionId, 'X-Trace-Id': traceId },
      body: JSON.stringify({ items }),
    }, accessToken),
  cancel: (orderId: string, accessToken: string) =>
    request<{ order: Order; traceId: string }>(commerceBase, `/api/v1/orders/${orderId}/cancel`, { method: 'POST' }, accessToken),
};

export const adminOrdersApi = {
  activity: (accessToken: string, limit = 100) =>
    request<{ orders: ActivityOrder[] }>(commerceBase, `/api/v1/admin/orders?limit=${limit}`, {}, accessToken),
};

export const analyticsApi = {
  forecasts: (accessToken: string) => request<{
    generatedAt: string;
    horizonDays: number;
    modelVersion: string;
    syntheticDemoEnabled: boolean;
    products: DemandForecast[];
  }>(analyticsBase, '/api/v1/admin/analytics/forecasts', {}, accessToken),
};
