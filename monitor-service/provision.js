// One-time setup of a new Uptime Kuma: creates the account the application uses, with a random password that is only
// ever stored encrypted in the database, and switches the integration on. Safe to run again: it changes nothing once
// a sign-in is stored. Usage: node monitor-service/provision.js [http://127.0.0.1:3001]
import { randomBytes } from 'node:crypto';
import { io } from 'socket.io-client';
import * as mysql from '../functions/_lib/mysql.js';
import * as store from '../functions/_lib/monitor-store.js';
import { withKuma } from '../functions/_lib/kuma-client.js';
import { sealSecret } from '../functions/_lib/ai-secrets.js';
import { loadEnv } from './env.js';

loadEnv();
mysql.getPool(process.env);
const url = process.argv[2] || 'http://127.0.0.1:3001';
const username = 'seox-app';

const settings = await store.getSettings();
if (settings.passwordCipher) {
  await withKuma(await store.credentials(settings, process.env), async (client) => console.log(`Already set up; Uptime Kuma ${client.version()} answers.`));
  process.exit(0);
}

// Make sure the password can be stored before creating an account with it.
const password = `${randomBytes(24).toString('base64url')}aA1!`;
await sealSecret(password, process.env);

const socket = io(url, { transports: ['websocket'], reconnection: false, timeout: 15_000 });
await new Promise((resolve, reject) => { socket.once('info', resolve); socket.once('connect_error', reject); });
const reply = await new Promise((resolve) => socket.timeout(15_000).emit('setup', username, password, (error, r) => resolve(error ? { ok: false, msg: 'no answer' } : r)));
socket.close();
if (!reply.ok) {
  console.error(`Uptime Kuma already has an account or refused setup (${reply.msg}). Enter its sign-in under Website Monitoring > Connection.`);
  process.exit(1);
}
await store.saveSettings(store.defaultDb, { serverUrl: url, username, password, enabled: true, status: 'connected' }, process.env);
await withKuma({ url, username, password }, async (client) => {
  await store.recordConnection(store.defaultDb, { ok: true, version: client.version() });
  console.log(`Uptime Kuma ${client.version()} set up and connected.`);
});
process.exit(0);
