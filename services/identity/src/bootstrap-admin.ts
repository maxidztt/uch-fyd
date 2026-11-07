import argon2 from 'argon2';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { connectMongo, ensureIndexes, getCollections, isDuplicateKeyError } from './mongo.js';

const envPath = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(envPath)) process.loadEnvFile(envPath);

const displayName = process.env.BOOTSTRAP_ADMIN_NAME?.trim();
const email = process.env.BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase();
const password = process.env.BOOTSTRAP_ADMIN_PASSWORD;
if (!displayName || !email || !password || password.length < 12) {
  console.error('Faltan datos de bootstrap o la contraseña tiene menos de 12 caracteres.');
  process.exit(1);
}

const { client, db } = connectMongo();

try {
  await ensureIndexes(db);
  const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
  const now = new Date();
  await getCollections(db).users.insertOne({
    _id: randomUUID(),
    displayName,
    email,
    emailLower: email,
    passwordHash,
    role: 'ADMIN',
    status: 'ACTIVE',
    createdAt: now,
    activatedAt: now,
  });
  console.log(`Administrador creado: ${email}`);
} catch (error) {
  if (isDuplicateKeyError(error)) {
    console.error('Ya existe una cuenta con ese correo; no se modificó.');
  } else {
    console.error('No se pudo crear el administrador.', error);
  }
  process.exitCode = 1;
} finally {
  await client.close();
}
