import argon2 from 'argon2';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';

const envPath = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(envPath)) process.loadEnvFile(envPath);

const displayName = process.env.BOOTSTRAP_ADMIN_NAME?.trim();
const email = process.env.BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase();
const password = process.env.BOOTSTRAP_ADMIN_PASSWORD;
if (!displayName || !email || !password || password.length < 12) {
  console.error('Faltan datos de bootstrap o la contraseña tiene menos de 12 caracteres.');
  process.exit(1);
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL ?? 'postgresql://uchfyd:uchfyd_dev_only@localhost:5432/uchfyd',
});

try {
  const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
  await pool.query(
    `INSERT INTO identity.users (id, display_name, email, password_hash, role, status, activated_at)
     VALUES ($1, $2, $3, $4, 'ADMIN', 'ACTIVE', now())`,
    [randomUUID(), displayName, email, passwordHash],
  );
  console.log(`Administrador creado: ${email}`);
} catch (error) {
  if (typeof error === 'object' && error !== null && 'code' in error && error.code === '23505') {
    console.error('Ya existe una cuenta con ese correo; no se modificó.');
  } else {
    console.error('No se pudo crear el administrador.', error);
  }
  process.exitCode = 1;
} finally {
  await pool.end();
}
