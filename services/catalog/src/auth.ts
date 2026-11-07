import jwt, { type JwtPayload } from 'jsonwebtoken';
import type { FastifyReply, FastifyRequest, preHandlerHookHandler } from 'fastify';
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export type Role = 'ADMIN' | 'CUSTOMER';
export type AuthUser = { id: string; role: Role; name: string; email: string };

declare module 'fastify' {
  interface FastifyRequest {
    authUser: AuthUser | null;
  }
}

const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));
const envPath = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(envPath)) process.loadEnvFile(envPath);

const configuredPublicKey = process.env.JWT_PUBLIC_KEY_PATH ?? '.dev-keys/public.pem';
const publicKeyPath = isAbsolute(configuredPublicKey)
  ? configuredPublicKey
  : resolve(projectRoot, configuredPublicKey);
// En producción la clave llega como PEM en JWT_PUBLIC_KEY (con \n escapados); si no, se lee del archivo.
const publicKey = process.env.JWT_PUBLIC_KEY?.replace(/\\n/g, '\n') ?? readFileSync(publicKeyPath, 'utf8');
const issuer = process.env.JWT_ISSUER ?? 'uch-fyd-identity';

async function authenticate(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const authorization = request.headers.authorization;
  const token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : undefined;
  if (!token) {
    reply.code(401).send({ error: { code: 'UNAUTHENTICATED', message: 'Iniciá sesión para continuar.' } });
    return;
  }

  try {
    const payload = jwt.verify(token, publicKey, {
      algorithms: ['RS256'],
      audience: 'uch-fyd-api',
      issuer,
    });
    if (typeof payload === 'string' || !payload.sub || payload.token_type !== 'access') {
      reply.code(401).send({ error: { code: 'INVALID_TOKEN', message: 'La sesión no es válida.' } });
      return;
    }
    const claims = payload as JwtPayload & { role?: string; name?: string; email?: string };
    if (claims.role !== 'ADMIN' && claims.role !== 'CUSTOMER') {
      reply.code(401).send({ error: { code: 'INVALID_TOKEN', message: 'La sesión no es válida.' } });
      return;
    }
    const userId = claims.sub;
    if (!userId) {
      reply.code(401).send({ error: { code: 'INVALID_TOKEN', message: 'La sesión no es válida.' } });
      return;
    }
    request.authUser = { id: userId, role: claims.role, name: claims.name ?? '', email: claims.email ?? '' };
  } catch {
    reply.code(401).send({ error: { code: 'INVALID_TOKEN', message: 'La sesión venció o no es válida.' } });
  }
}

export const requireUser: preHandlerHookHandler = (request, reply) => authenticate(request, reply);

export const requireAdmin: preHandlerHookHandler = async (request, reply) => {
  await authenticate(request, reply);
  if (reply.sent) return;
  if (request.authUser?.role !== 'ADMIN') {
    reply.code(403).send({ error: { code: 'FORBIDDEN', message: 'Esta acción requiere permisos de administrador.' } });
  }
};
