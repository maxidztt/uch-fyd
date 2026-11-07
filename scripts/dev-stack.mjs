import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const envPath = fileURLToPath(new URL('../.env', import.meta.url));
if (existsSync(envPath)) process.loadEnvFile(envPath);
const mode = process.argv[2] ?? 'backend';
const includeWeb = mode === 'all';
const isWindows = process.platform === 'win32';
const npmCommand = isWindows ? 'npm.cmd' : 'npm';
const children = new Set();
let stopping = false;
let shutdownCode = 0;

if (!['backend', 'all'].includes(mode)) {
  console.error('Uso: node scripts/dev-stack.mjs [backend|all]');
  process.exit(2);
}

async function findBusyApplicationPorts() {
  const ports = [
    ['Identidad', Number(process.env.IDENTITY_PORT ?? 3001)],
    ['Catálogo', Number(process.env.CATALOG_PORT ?? 3002)],
    ['Comercio', Number(process.env.COMMERCE_PORT ?? 3003)],
    ['Analítica e IA', 3004],
    ['Hardhat', 8545],
    ...(includeWeb ? [['Web', 5173]] : []),
  ];
  const busy = [];
  for (const [name, port] of ports) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
    const available = await new Promise(resolve => {
      const server = createServer();
      server.once('error', () => resolve(false));
      server.listen(port, '0.0.0.0', () => server.close(() => resolve(true)));
    });
    if (!available) busy.push({ name, port });
  }
  return busy;
}

function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  shutdownCode = code;
  process.exitCode = code;
  for (const child of children) {
    if (!child.pid) continue;
    try {
      if (isWindows) {
        spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      } else {
        process.kill(-child.pid, 'SIGTERM');
      }
    } catch { /* The process may have exited already. */ }
  }
  const forceExit = setTimeout(() => {
    for (const child of children) {
      if (!child.pid) continue;
      try {
        if (isWindows) {
          spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
        } else {
          process.kill(-child.pid, 'SIGKILL');
        }
      } catch { /* The process group may already have exited. */ }
    }
    setTimeout(() => process.exit(shutdownCode || 1), 250).unref();
  }, 5000);
  forceExit.unref();
  if (children.size === 0) process.exit(code);
}

process.once('SIGINT', () => stop(130));
process.once('SIGTERM', () => stop(143));

function start(name, script, readyPattern) {
  const child = spawn(npmCommand, ['run', script], {
    cwd: projectRoot,
    env: process.env,
    detached: !isWindows,
    shell: isWindows,
    stdio: ['inherit', 'pipe', 'pipe'],
    windowsHide: true,
  });
  children.add(child);

  let readyResolve;
  let readyReject;
  const ready = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
  let readySeen = false;
  let buffers = { stdout: '', stderr: '' };

  for (const [streamName, stream] of [['stdout', child.stdout], ['stderr', child.stderr]]) {
    stream.setEncoding('utf8');
    stream.on('data', chunk => {
      buffers[streamName] += chunk;
      const lines = buffers[streamName].split(/\r?\n/);
      buffers[streamName] = lines.pop() ?? '';
      for (const line of lines) {
        if (line) console.log(`[${name}] ${line}`);
        if (!readySeen && readyPattern.test(line)) {
          readySeen = true;
          readyResolve();
        }
      }
    });
  }

  child.once('error', error => {
    readyReject(error);
    console.error(`[${name}] No se pudo iniciar: ${error.message}`);
    stop(1);
  });
  child.once('close', (code, signal) => {
    children.delete(child);
    const trailing = buffers.stdout + buffers.stderr;
    if (trailing.trim()) console.log(`[${name}] ${trailing.trim()}`);
    if (!readySeen) readyReject(new Error(`${name} terminó antes de quedar listo (${signal ?? code}).`));
    if (!stopping) {
      console.error(`[${name}] Se detuvo inesperadamente (${signal ?? code}).`);
      stop(code && code !== 0 ? code : 1);
    } else if (children.size === 0) {
      process.exit(shutdownCode);
    }
  });
  return ready;
}

try {
  const busyPorts = await findBusyApplicationPorts();
  if (busyPorts.length) {
    console.error('No se inicia el stack porque estos puertos de aplicación ya están ocupados:');
    for (const { name, port } of busyPorts) console.error(`  ${name}: ${port}`);
    console.error('Detené el proceso anterior que los usa y volvé a ejecutar este comando. Para identificarlo: ss -lptn');
    process.exitCode = 1;
    process.exit(1);
  }

  console.log('Iniciando PostgreSQL, MongoDB, RabbitMQ, Mailpit y Jaeger…');
  execFileSync('docker', ['compose', 'up', '-d', '--wait'], { cwd: projectRoot, stdio: 'inherit' });

  console.log('Compilando y desplegando el contrato local…');
  execFileSync(npmCommand, ['run', 'contract:compile'], { cwd: projectRoot, stdio: 'inherit', shell: isWindows });
  await start('hardhat', 'chain:local', /Started HTTP and WebSocket JSON-RPC server at/);
  const deploymentOutput = execFileSync(npmCommand, ['run', 'contract:deploy:local'], {
    cwd: projectRoot, encoding: 'utf8', shell: isWindows,
  });
  console.log(deploymentOutput.trim());
  const deployedAddress = /BLOCKCHAIN_CONTRACT_ADDRESS=(0x[0-9a-f]{40})/i.exec(deploymentOutput)?.[1];
  if (!deployedAddress) throw new Error('El despliegue local no devolvió la dirección del contrato.');
  process.env.BLOCKCHAIN_CONTRACT_ADDRESS = deployedAddress;

  const readiness = [
    start('identity', 'dev:identity', /Server listening at http/),
    start('catalog', 'dev:catalog', /Server listening at http/),
    start('commerce', 'dev:commerce', /Server listening at http/),
    start('notifications', 'dev:notifications', /Consumidor de notificaciones conectado/),
    start('ai-analytics', 'dev:ai-analytics', /Uvicorn running on/),
    start('blockchain-audit', 'dev:blockchain-audit', /Consumidor blockchain conectado/),
  ];
  await Promise.all(readiness);
  if (stopping) process.exit(shutdownCode);

  const finalReadiness = [start('outbox', 'dev:outbox', /Publicador outbox conectado a RabbitMQ/)];
  if (includeWeb) finalReadiness.push(start('web', 'dev:web', /Local:.*http:\/\//));
  await Promise.all(finalReadiness);
  if (stopping) process.exit(shutdownCode);

  console.log(includeWeb
    ? 'Sistema local listo: http://localhost:5173'
    : 'Backend local listo. Iniciá la web con `mise exec -- npm run dev:web`.');
} catch (error) {
  console.error(`No se pudo iniciar el sistema local: ${error instanceof Error ? error.message : error}`);
  stop(1);
}
