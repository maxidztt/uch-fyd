import { MongoClient, type Collection, type Db } from 'mongodb';

// Tipos de los documentos. El id es un UUID en string guardado en _id (así el `sub` del JWT no cambia).
export type Role = 'ADMIN' | 'CUSTOMER';
export type UserStatus = 'PENDING_ACTIVATION' | 'ACTIVE' | 'DISABLED';
export type UserDoc = {
  _id: string;
  displayName: string;
  email: string;
  emailLower: string;
  passwordHash: string;
  role: Role;
  status: UserStatus;
  createdAt: Date;
  activatedAt: Date | null;
};
export type RefreshTokenDoc = {
  _id: string;
  userId: string;
  tokenHash: string;
  expiresAt: Date;
  createdAt: Date;
  revokedAt: Date | null;
};

const defaultDbName = 'uchfyd_identity';

// Toma la base de la URL; si no la trae (ej. MONGO_URL de Railway) usa la base por defecto.
// No se modifica la URL para no alterar el authSource de las credenciales.
function resolveDbName(url: string): string {
  const match = /^mongodb(?:\+srv)?:\/\/[^/?]+\/([^?]+)/.exec(url);
  return match?.[1] ? decodeURIComponent(match[1]) : defaultDbName;
}

export function connectMongo(): { client: MongoClient; db: Db } {
  // Se lee al conectar (no al importar) para respetar el .env cargado por el entrypoint.
  const mongoUrl = process.env.MONGODB_URL ?? `mongodb://localhost:27017/${defaultDbName}`;
  const client = new MongoClient(mongoUrl, { maxPoolSize: 10, serverSelectionTimeoutMS: 10_000 });
  return { client, db: client.db(resolveDbName(mongoUrl)) };
}

export function getCollections(db: Db): { users: Collection<UserDoc>; refreshTokens: Collection<RefreshTokenDoc> } {
  return {
    users: db.collection<UserDoc>('users'),
    refreshTokens: db.collection<RefreshTokenDoc>('refresh_tokens'),
  };
}

// Índices idempotentes: crear uno que ya existe con las mismas opciones no falla.
export async function ensureIndexes(db: Db): Promise<void> {
  const { users, refreshTokens } = getCollections(db);
  await users.createIndex({ emailLower: 1 }, { unique: true, name: 'users_email_lower_unique' });
  await users.createIndex({ status: 1, createdAt: 1 }, { name: 'users_status_created_at' });
  await refreshTokens.createIndex({ tokenHash: 1 }, { unique: true, name: 'refresh_tokens_token_hash_unique' });
  // TTL: Mongo borra el documento cuando vence expiresAt.
  await refreshTokens.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0, name: 'refresh_tokens_expires_at_ttl' });
}

export function isDuplicateKeyError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
}
