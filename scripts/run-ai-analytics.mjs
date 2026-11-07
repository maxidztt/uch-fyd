import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const isWindows = process.platform === 'win32';
const python = join(projectRoot, '.venv', isWindows ? 'Scripts/python.exe' : 'bin/python');
const envFile = join(projectRoot, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);
if (!existsSync(python)) {
  console.error('No se encontró el entorno Python. Crealo e instalá dependencias:');
  console.error(isWindows
    ? '  py -m venv .venv && .venv\\Scripts\\python -m pip install -r services/ai-analytics/requirements.txt'
    : '  python3 -m venv .venv && .venv/bin/python -m pip install -r services/ai-analytics/requirements.txt');
  process.exit(1);
}

const child = spawn(python, ['-m', 'uvicorn', 'main:app', '--app-dir', 'services/ai-analytics', '--host', '0.0.0.0', '--port', '3004', '--reload'], {
  cwd: projectRoot,
  stdio: 'inherit',
  env: { ...process.env, AI_DEMO_SYNTHETIC_DATA: process.env.AI_DEMO_SYNTHETIC_DATA ?? 'true' },
});
child.on('error', error => { console.error(`No se pudo iniciar Analítica e IA: ${error.message}`); process.exitCode = 1; });
child.on('exit', (code, signal) => { process.exitCode = signal ? 1 : code ?? 1; });
function stopChild(signal) {
  if (!child.pid) return;
  try {
    child.kill(signal);
  } catch { /* The child process may already have exited. */ }
}
process.once('SIGINT', () => stopChild('SIGINT'));
process.once('SIGTERM', () => stopChild('SIGTERM'));
