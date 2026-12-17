import process from 'node:process';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { MongoClient } from 'mongodb';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

if (process.env.NODE_ENV === 'production') throw new Error('Local demo only');
const origin = 'http://127.0.0.1:5174';
const frontend = fileURLToPath(new URL('../../../frontend/', import.meta.url));
const mongo = 'mongodb://127.0.0.1:27184/';
const direct = () =>
  MongoClient.connect(mongo + '?directConnection=true', { serverSelectionTimeoutMS: 1200 });
let client;
try {
  client = await direct();
} catch (error) {
  if (process.platform !== 'win32') throw error;
  const dir = join(process.env.LOCALAPPDATA, 'ExamBundleDemo');
  mkdirSync(dir, { recursive: true });
  const server = spawn(
    join(process.env.ProgramFiles, 'MongoDB', 'Server', '9.0', 'bin', 'mongod.exe'),
    [
      '--dbpath',
      dir,
      '--logpath',
      join(dir, 'server.log'),
      '--bind_ip',
      '127.0.0.1',
      '--port',
      '27184',
      '--replSet',
      'bundleDemo',
    ],
    { windowsHide: true, stdio: 'ignore', detached: true },
  );
  server.unref();
  for (let i = 0; i < 10 && !client; i++) client = await direct().catch(() => null);
  if (!client) throw new Error('Start the local bundleDemo replica set on port 27184');
}
try {
  const db = client.db('admin');
  const hello = await db.command({ hello: 1 });
  if (hello.isreplicaset && !hello.setName)
    await db.command({
      replSetInitiate: { _id: 'bundleDemo', members: [{ _id: 0, host: '127.0.0.1:27184' }] },
    });
  else if (hello.setName !== 'bundleDemo') throw new Error('Unexpected database on port 27184');
} finally {
  await client.close();
}

const backendEnv = {
  ...process.env,
  NODE_ENV: 'development',
  PORT: '4102',
  MONGO_URI: mongo + 'exam_bundle_demo?replicaSet=bundleDemo',
  REDIS_KEY_PREFIX: 'ems:bundle-demo:',
  INDIVIDUAL_DEV_FIXED_OTP: 'true',
  CORS_ORIGINS: origin,
  FRONTEND_URL: origin,
  JWT_ACCESS_SECRET: randomBytes(32).toString('hex'),
  JWT_REFRESH_SECRET: randomBytes(32).toString('hex'),
};
const children = [];
function launch(args, cwd, env) {
  const child = spawn(process.execPath, args, { cwd, env, windowsHide: true, stdio: 'inherit' });
  children.push(child);
  child.once('exit', (code) => {
    process.exitCode = code ?? 1;
    stop();
  });
}
function stop() {
  for (const child of children) if (child.exitCode === null && !child.killed) child.kill();
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
launch(['src/scripts/bundle-demo.js'], process.cwd(), backendEnv);
launch(['src/jobs/worker.js'], process.cwd(), backendEnv);
launch(
  ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '5174', '--strictPort'],
  frontend,
  { ...process.env, VITE_API_BASE_URL: 'http://127.0.0.1:4102/api/v1', VITE_BUNDLE_DEMO: 'true' },
);
