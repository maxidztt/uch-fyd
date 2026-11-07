import Fastify, { type FastifyReply, type FastifyRequest, type preHandlerHookHandler } from 'fastify';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import argon2 from 'argon2';
import jwt, { type JwtPayload } from 'jsonwebtoken';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connectMongo, ensureIndexes, getCollections, isDuplicateKeyError, type Role, type UserDoc, type UserStatus } from './mongo.js';
import { installHttpTracing } from '../../../packages/contracts/src/tracing.js';

const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));
const envPath = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(envPath)) process.loadEnvFile(envPath);

type AuthUser = { id: string; role: Role; name: string; email: string };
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

const refreshTokenTtlMs = 30 * 24 * 60 * 60 * 1000;
const { client: mongoClient, db } = connectMongo();
const { users, refreshTokens } = getCollections(db);
await ensureIndexes(db);
const app = Fastify({ logger: true });
app.decorateRequest('authUser', null);

const privateKey = process.env.JWT_PRIVATE_KEY?.replace(/\\n/g, '\n') ?? readFileSync(privateKeyPath, 'utf8');
// En producción la clave llega como PEM en JWT_PUBLIC_KEY (con \n escapados); si no, se lee del archivo.
const publicKey = process.env.JWT_PUBLIC_KEY?.replace(/\\n/g, '\n') ?? readFileSync(publicKeyPath, 'utf8');

function hashRefreshToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

// El token lleva nombre y correo para que Comercio congele el snapshot del cliente sin consultar a Identidad.
function issueAccessToken(user: { id: string; role: Role; displayName: string; email: string }): string {
  return jwt.sign(
    { role: user.role, name: user.displayName, email: user.email, token_type: 'access' },
    privateKey,
    { algorithm: 'RS256', audience, expiresIn: accessTokenTtl, issuer, subject: user.id },
  );
}

function toPublicUser(user: UserDoc): PublicUser {
  return {
    id: user._id,
    displayName: user.displayName,
    email: user.email,
    role: user.role,
    status: user.status,
    createdAt: user.createdAt,
    activatedAt: user.activatedAt,
  };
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
    const claims = payload as JwtPayload & { role?: string; name?: string; email?: string };
    const userId = claims.sub;
    if (claims.role !== 'ADMIN' && claims.role !== 'CUSTOMER') {
      sendError(reply, 401, 'INVALID_TOKEN', 'La sesión no es válida.');
      return;
    }
    if (!userId) {
      sendError(reply, 401, 'INVALID_TOKEN', 'La sesión no es válida.');
      return;
    }
    request.authUser = { id: userId, role: claims.role, name: claims.name ?? '', email: claims.email ?? '' };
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
    await db.command({ ping: 1 });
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
      // El índice único por emailLower evita duplicados aunque lleguen dos registros a la vez.
      const user: UserDoc = {
        _id: randomUUID(),
        displayName,
        email,
        emailLower: email,
        passwordHash,
        role: 'CUSTOMER',
        status: 'PENDING_ACTIVATION',
        createdAt: new Date(),
        activatedAt: null,
      };
      await users.insertOne(user);
      return reply.code(201).send({ user: toPublicUser(user) });
    } catch (error) {
      if (isDuplicateKeyError(error)) {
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

    const user = await users.findOne({ emailLower: email });
    if (!user || !(await argon2.verify(user.passwordHash, password))) {
      return sendError(reply, 401, 'INVALID_CREDENTIALS', 'El correo o la contraseña no coinciden.');
    }
    if (user.status !== 'ACTIVE') {
      return sendError(reply, 403, 'ACCOUNT_NOT_ACTIVE', 'La cuenta todavía no está habilitada.');
    }

    const refreshToken = createRefreshToken();
    const now = new Date();
    await refreshTokens.insertOne({
      _id: randomUUID(),
      userId: user._id,
      tokenHash: hashRefreshToken(refreshToken),
      expiresAt: new Date(now.getTime() + refreshTokenTtlMs),
      createdAt: now,
      revokedAt: null,
    });
    return {
      accessToken: issueAccessToken({ id: user._id, role: user.role, displayName: user.displayName, email: user.email }),
      refreshToken,
      tokenType: 'Bearer',
      expiresIn: accessTokenTtl,
      user: { id: user._id, displayName: user.displayName, email: user.email, role: user.role },
    };
  },
);

app.post<{ Body: RefreshBody }>('/api/v1/auth/refresh', async (request, reply) => {
  const oldToken = request.body?.refreshToken;
  if (typeof oldToken !== 'string' || oldToken.length < 32) {
    return sendError(reply, 401, 'INVALID_REFRESH_TOKEN', 'La sesión de renovación no es válida.');
  }

  const nextToken = createRefreshToken();
  const oldHash = hashRefreshToken(oldToken);
  try {
    const now = new Date();
    const current = await refreshTokens.findOne({ tokenHash: oldHash, revokedAt: null, expiresAt: { $gt: now } });
    const owner = current ? await users.findOne({ _id: current.userId }) : null;
    if (!current || !owner || owner.status !== 'ACTIVE') {
      return sendError(reply, 401, 'INVALID_REFRESH_TOKEN', 'La sesión venció o fue revocada.');
    }

    // Revocación atómica: si dos pedidos usan el mismo token a la vez, solo uno lo revoca y sigue.
    const revoked = await refreshTokens.findOneAndUpdate(
      { _id: current._id, revokedAt: null },
      { $set: { revokedAt: now } },
    );
    if (!revoked) {
      return sendError(reply, 401, 'INVALID_REFRESH_TOKEN', 'La sesión venció o fue revocada.');
    }

    try {
      await refreshTokens.insertOne({
        _id: randomUUID(),
        userId: owner._id,
        tokenHash: hashRefreshToken(nextToken),
        expiresAt: new Date(now.getTime() + refreshTokenTtlMs),
        createdAt: now,
        revokedAt: null,
      });
    } catch (insertError) {
      // Sin transacción: si falla el alta del token nuevo, se des-revoca el viejo para no dejar al usuario sin sesión.
      await refreshTokens.updateOne({ _id: current._id }, { $set: { revokedAt: null } }).catch(() => undefined);
      throw insertError;
    }
    return {
      accessToken: issueAccessToken({ id: owner._id, role: owner.role, displayName: owner.displayName, email: owner.email }),
      refreshToken: nextToken,
      tokenType: 'Bearer',
      expiresIn: accessTokenTtl,
    };
  } catch (error) {
    request.log.error({ err: error }, 'No se pudo renovar la sesión');
    return sendError(reply, 500, 'INTERNAL_ERROR', 'No se pudo renovar la sesión.');
  }
});

app.post<{ Body: RefreshBody }>('/api/v1/auth/logout', async (request, reply) => {
  const refreshToken = request.body?.refreshToken;
  if (typeof refreshToken !== 'string') {
    return sendError(reply, 400, 'INVALID_INPUT', 'Falta el token de renovación.');
  }
  await refreshTokens.updateOne(
    { tokenHash: hashRefreshToken(refreshToken), revokedAt: null },
    { $set: { revokedAt: new Date() } },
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
    const found = await users
      .find({ status: status as UserStatus })
      .sort({ createdAt: 1 })
      .limit(100)
      .toArray();
    return { users: found.map(toPublicUser) };
  },
);

app.post<{ Params: { userId: string } }>(
  '/api/v1/admin/users/:userId/activate',
  { preHandler: requireAdmin },
  async (request, reply) => {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(request.params.userId)) {
      return sendError(reply, 400, 'INVALID_USER_ID', 'El identificador del usuario no es válido.');
    }
    const activated = await users.findOneAndUpdate(
      { _id: request.params.userId, status: 'PENDING_ACTIVATION' },
      { $set: { status: 'ACTIVE', activatedAt: new Date() } },
      { returnDocument: 'after' },
    );
    if (!activated) {
      return sendError(reply, 404, 'PENDING_USER_NOT_FOUND', 'No se encontró una cuenta pendiente para activar.');
    }
    return { user: toPublicUser(activated) };
  },
);

app.addHook('onClose', async () => mongoClient.close());

const port = Number(process.env.IDENTITY_PORT ?? process.env.PORT ?? 3001);
try {
  await app.listen({ host: '0.0.0.0', port });
} catch (error) {
  app.log.error(error);
  await app.close();
  process.exitCode = 1;
}
