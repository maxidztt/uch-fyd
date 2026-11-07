import Fastify, { type FastifyReply, type FastifyRequest, type preHandlerHookHandler } from 'fastify';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import argon2 from 'argon2';
import jwt, { type JwtPayload } from 'jsonwebtoken';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { installHttpTracing } from '../../../packages/contracts/src/tracing.js';

const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));
const envPath = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(envPath)) process.loadEnvFile(envPath);

type Role = 'ADMIN' | 'CUSTOMER';
type UserStatus = 'PENDING_ACTIVATION' | 'ACTIVE' | 'DISABLED';
type AuthUser = { id: string; role: Role };
type UserRecord = {
  id: string;
  display_name: string;
  email: string;
  password_hash: string;
  role: Role;
  status: UserStatus;
  created_at: Date;
  activated_at: Date | null;
};
type PublicUser = {
  id: string;
  displayName: string;
  email: string;
  role: Role;
  status: UserStatus;
  createdAt: Date;
  activatedAt: Date | null;
};
type RegisterBody = { displayName: string; email: string; password: string };
type LoginBody = { email: string; password: string };
type RefreshBody = { refreshToken: string };

declare module 'fastify' {
  interface FastifyRequest {
    authUser: AuthUser | null;
  }
}

const databaseUrl = process.env.DATABASE_URL ?? 'postgresql://uchfyd:uchfyd_dev_only@localhost:5432/uchfyd';
const issuer = process.env.JWT_ISSUER ?? 'uch-fyd-identity';
const audience = 'uch-fyd-api';
const accessTokenTtl = Number(process.env.ACCESS_TOKEN_TTL_SECONDS ?? 900);
const configuredPrivateKeyPath = process.env.JWT_PRIVATE_KEY_PATH ?? '.dev-keys/private.pem';
const configuredPublicKeyPath = process.env.JWT_PUBLIC_KEY_PATH ?? '.dev-keys/public.pem';
const privateKeyPath = isAbsolute(configuredPrivateKeyPath)
  ? configuredPrivateKeyPath
  : resolve(projectRoot, configuredPrivateKeyPath);
const publicKeyPath = isAbsolute(configuredPublicKeyPath)
  ? configuredPublicKeyPath
  : resolve(projectRoot, configuredPublicKeyPath);

const pool = new Pool({ connectionString: databaseUrl, max: 10 });
const app = Fastify({ logger: true });
app.decorateRequest('authUser', null);

const privateKey = process.env.JWT_PRIVATE_KEY?.replace(/\\n/g, '\n') ?? readFileSync(privateKeyPath, 'utf8');
// En producción la clave llega como PEM en JWT_PUBLIC_KEY (con \n escapados); si no, se lee del archivo.
const publicKey = process.env.JWT_PUBLIC_KEY?.replace(/\\n/g, '\n') ?? readFileSync(publicKeyPath, 'utf8');

function hashRefreshToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function issueAccessToken(user: AuthUser): string {
  return jwt.sign(
    { role: user.role, token_type: 'access' },
    privateKey,
    { algorithm: 'RS256', audience, expiresIn: accessTokenTtl, issuer, subject: user.id },
  );
}

function createRefreshToken(): string {
  return randomBytes(32).toString('base64url');
}

function isEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && value.length <= 254;
}

function sendError(reply: FastifyReply, statusCode: number, code: string, message: string) {
  return reply.code(statusCode).send({ error: { code, message } });
}

async function authenticateRequest(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const authorization = request.headers.authorization;
  const token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : undefined;
  if (!token) {
    sendError(reply, 401, 'UNAUTHENTICATED', 'Iniciá sesión para continuar.');
    return;
  }

  try {
    const payload = jwt.verify(token, publicKey, { algorithms: ['RS256'], audience, issuer });
    if (typeof payload === 'string' || !payload.sub || payload.token_type !== 'access') {
      sendError(reply, 401, 'INVALID_TOKEN', 'La sesión no es válida.');
      return;
    }
    const claims = payload as JwtPayload & { role?: string };
    const userId = claims.sub;
    if (claims.role !== 'ADMIN' && claims.role !== 'CUSTOMER') {
      sendError(reply, 401, 'INVALID_TOKEN', 'La sesión no es válida.');
      return;
    }
    if (!userId) {
      sendError(reply, 401, 'INVALID_TOKEN', 'La sesión no es válida.');
      return;
    }
    request.authUser = { id: userId, role: claims.role };
  } catch {
    sendError(reply, 401, 'INVALID_TOKEN', 'La sesión venció o no es válida.');
  }
}

const authenticate: preHandlerHookHandler = (request, reply) => authenticateRequest(request, reply);

const requireAdmin: preHandlerHookHandler = async (request, reply) => {
  await authenticateRequest(request, reply);
  if (reply.sent) return;
  if (request.authUser?.role !== 'ADMIN') {
    sendError(reply, 403, 'FORBIDDEN', 'Esta acción requiere permisos de administrador.');
  }
};

await app.register(cors, {
  origin: process.env.WEB_ORIGIN ?? 'http://localhost:5173',
  exposedHeaders: ['x-trace-id', 'traceparent'],
});
await app.register(rateLimit, { global: false });
installHttpTracing(app, 'identity');

app.get('/health/live', async () => ({ status: 'ok', service: 'identity' }));
app.get('/health/ready', async (_request, reply) => {
  try {
    await pool.query('SELECT 1');
    return { status: 'ready', service: 'identity' };
  } catch {
    return sendError(reply, 503, 'DATABASE_UNAVAILABLE', 'La base de datos no está disponible.');
  }
});

app.post<{ Body: RegisterBody }>(
  '/api/v1/auth/register',
  { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } },
  async (request, reply) => {
    const rawDisplayName = request.body?.displayName;
    const rawEmail = request.body?.email;
    const displayName = typeof rawDisplayName === 'string' ? rawDisplayName.trim() : '';
    const email = typeof rawEmail === 'string' ? rawEmail.trim().toLowerCase() : '';
    const password = request.body?.password;
    if (!displayName || displayName.length > 100 || !email || !isEmail(email)) {
      return sendError(reply, 400, 'INVALID_INPUT', 'Revisá el nombre y el correo ingresados.');
    }
    if (typeof password !== 'string' || password.length < 12 || password.length > 128) {
      return sendError(reply, 400, 'INVALID_PASSWORD', 'La contraseña debe tener entre 12 y 128 caracteres.');
    }

    try {
      const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
      const result = await pool.query<PublicUser>(
        `INSERT INTO identity.users (id, display_name, email, password_hash)
         VALUES ($1, $2, $3, $4)
         RETURNING id, display_name AS "displayName", email, role, status,
                   created_at AS "createdAt", activated_at AS "activatedAt"`,
        [randomUUID(), displayName, email, passwordHash],
      );
      return reply.code(201).send({ user: result.rows[0] });
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === '23505') {
        return sendError(reply, 409, 'EMAIL_ALREADY_REGISTERED', 'Ya existe una cuenta con ese correo.');
      }
      request.log.error({ err: error }, 'No se pudo registrar el usuario');
      return sendError(reply, 500, 'INTERNAL_ERROR', 'No se pudo completar el registro.');
    }
  },
);

app.post<{ Body: LoginBody }>(
  '/api/v1/auth/login',
  { config: { rateLimit: { max: 8, timeWindow: '1 minute' } } },
  async (request, reply) => {
    const rawEmail = request.body?.email;
    const email = typeof rawEmail === 'string' ? rawEmail.trim().toLowerCase() : '';
    const password = request.body?.password;
    if (!email || !isEmail(email) || typeof password !== 'string') {
      return sendError(reply, 400, 'INVALID_INPUT', 'Ingresá un correo y una contraseña válidos.');
    }

    const result = await pool.query<UserRecord>(
      `SELECT id, display_name, email, password_hash, role, status, created_at, activated_at
       FROM identity.users WHERE lower(email) = $1`,
      [email],
    );
    const user = result.rows[0];
    if (!user || !(await argon2.verify(user.password_hash, password))) {
      return sendError(reply, 401, 'INVALID_CREDENTIALS', 'El correo o la contraseña no coinciden.');
    }
    if (user.status !== 'ACTIVE') {
      return sendError(reply, 403, 'ACCOUNT_NOT_ACTIVE', 'La cuenta todavía no está habilitada.');
    }

    const refreshToken = createRefreshToken();
    await pool.query(
      `INSERT INTO identity.refresh_tokens (id, user_id, token_hash, expires_at)
       VALUES ($1, $2, $3, now() + interval '30 days')`,
      [randomUUID(), user.id, hashRefreshToken(refreshToken)],
    );
    return {
      accessToken: issueAccessToken({ id: user.id, role: user.role }),
      refreshToken,
      tokenType: 'Bearer',
      expiresIn: accessTokenTtl,
      user: { id: user.id, displayName: user.display_name, email: user.email, role: user.role },
    };
  },
);

app.post<{ Body: RefreshBody }>('/api/v1/auth/refresh', async (request, reply) => {
  const oldToken = request.body?.refreshToken;
  if (typeof oldToken !== 'string' || oldToken.length < 32) {
    return sendError(reply, 401, 'INVALID_REFRESH_TOKEN', 'La sesión de renovación no es válida.');
  }

  const client = await pool.connect();
  const nextToken = createRefreshToken();
  try {
    await client.query('BEGIN');
    const result = await client.query<{ id: string; user_id: string; role: Role; status: UserStatus }>(
      `SELECT rt.id, rt.user_id, u.role, u.status
       FROM identity.refresh_tokens rt
       JOIN identity.users u ON u.id = rt.user_id
       WHERE rt.token_hash = $1 AND rt.revoked_at IS NULL AND rt.expires_at > now()
       FOR UPDATE OF rt`,
      [hashRefreshToken(oldToken)],
    );
    const session = result.rows[0];
    if (!session || session.status !== 'ACTIVE') {
      await client.query('ROLLBACK');
      return sendError(reply, 401, 'INVALID_REFRESH_TOKEN', 'La sesión venció o fue revocada.');
    }

    await client.query('UPDATE identity.refresh_tokens SET revoked_at = now() WHERE id = $1', [session.id]);
    await client.query(
      `INSERT INTO identity.refresh_tokens (id, user_id, token_hash, expires_at)
       VALUES ($1, $2, $3, now() + interval '30 days')`,
      [randomUUID(), session.user_id, hashRefreshToken(nextToken)],
    );
    await client.query('COMMIT');
    return {
      accessToken: issueAccessToken({ id: session.user_id, role: session.role }),
      refreshToken: nextToken,
      tokenType: 'Bearer',
      expiresIn: accessTokenTtl,
    };
  } catch (error) {
    await client.query('ROLLBACK');
    request.log.error({ err: error }, 'No se pudo renovar la sesión');
    return sendError(reply, 500, 'INTERNAL_ERROR', 'No se pudo renovar la sesión.');
  } finally {
    client.release();
  }
});

app.post<{ Body: RefreshBody }>('/api/v1/auth/logout', async (request, reply) => {
  const refreshToken = request.body?.refreshToken;
  if (typeof refreshToken !== 'string') {
    return sendError(reply, 400, 'INVALID_INPUT', 'Falta el token de renovación.');
  }
  await pool.query(
    'UPDATE identity.refresh_tokens SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL',
    [hashRefreshToken(refreshToken)],
  );
  return reply.code(204).send();
});

app.get<{ Querystring: { status?: string } }>(
  '/api/v1/admin/users',
  { preHandler: requireAdmin },
  async (request, reply) => {
    const status = request.query.status ?? 'PENDING_ACTIVATION';
    if (!['PENDING_ACTIVATION', 'ACTIVE', 'DISABLED'].includes(status)) {
      return sendError(reply, 400, 'INVALID_STATUS', 'El estado solicitado no es válido.');
    }
    const result = await pool.query<PublicUser>(
      `SELECT id, display_name AS "displayName", email, role, status,
              created_at AS "createdAt", activated_at AS "activatedAt"
       FROM identity.users WHERE status = $1 ORDER BY created_at ASC LIMIT 100`,
      [status],
    );
    return { users: result.rows };
  },
);

app.post<{ Params: { userId: string } }>(
  '/api/v1/admin/users/:userId/activate',
  { preHandler: requireAdmin },
  async (request, reply) => {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(request.params.userId)) {
      return sendError(reply, 400, 'INVALID_USER_ID', 'El identificador del usuario no es válido.');
    }
    const result = await pool.query<PublicUser>(
      `UPDATE identity.users SET status = 'ACTIVE', activated_at = now()
       WHERE id = $1 AND status = 'PENDING_ACTIVATION'
       RETURNING id, display_name AS "displayName", email, role, status,
                 created_at AS "createdAt", activated_at AS "activatedAt"`,
      [request.params.userId],
    );
    if (result.rowCount === 0) {
      return sendError(reply, 404, 'PENDING_USER_NOT_FOUND', 'No se encontró una cuenta pendiente para activar.');
    }
    return { user: result.rows[0] };
  },
);

app.addHook('onClose', async () => pool.end());

const port = Number(process.env.IDENTITY_PORT ?? process.env.PORT ?? 3001);
try {
  await app.listen({ host: '0.0.0.0', port });
} catch (error) {
  app.log.error(error);
  await app.close();
  process.exitCode = 1;
}
