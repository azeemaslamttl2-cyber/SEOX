// The rendering service: takes one queued page at a time and runs it. It runs apart from the web application, so a
// browser crash or memory spike cannot take the site down. Start with: node render-service/worker.js
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import * as mysql from '../functions/_lib/mysql.js';
import { recordHeartbeat } from '../functions/_lib/rate-limit.js';
import { tuneOutboundNetworking } from '../functions/_lib/google-fetch.js';
import * as store from '../functions/_lib/render-store.js';
import { startSafeProxy } from './safe-proxy.js';
import { processJob } from './render.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
for (const name of ['.env.local', '.env']) {
  const file = path.join(root, name);
  if (!fs.existsSync(file)) continue;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const IDLE_POLL_MS = 10_000;
const CLOSE_BROWSER_AFTER_MS = 60_000;
const BEAT_MS = 60_000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

mysql.getPool(process.env);
await tuneOutboundNetworking();
const proxy = await startSafeProxy();
let browser = null;
let lastUsed = 0;
let lastBeat = 0;

async function getBrowser() {
  if (browser?.isConnected()) return browser;
  const options = {
    // RENDER_BROWSER_CHANNEL lets a development machine use an installed browser (e.g. msedge).
    ...(process.env.RENDER_BROWSER_CHANNEL ? { channel: process.env.RENDER_BROWSER_CHANNEL } : {}),
    proxy: { server: proxy.url, bypass: '<-loopback>' },
    args: ['--force-webrtc-ip-handling-policy=disable_non_proxied_udp', '--disable-quic', '--disable-dev-shm-usage'],
  };
  try {
    browser = await chromium.launch({ ...options, chromiumSandbox: true });
  } catch (error) {
    console.warn('Chromium sandbox is not available on this system; starting without it.', String(error.message).split('\n')[0]);
    browser = await chromium.launch(options);
  }
  return browser;
}

let stopping = false;
async function stop() {
  stopping = true;
  await browser?.close().catch(() => {});
  await proxy.close();
  await mysql.getPool().end().catch(() => {});
  process.exit(0);
}
process.on('SIGTERM', stop);
process.on('SIGINT', stop);

await store.recoverInterrupted(store.defaultDb);
console.log('Render worker started.');

while (!stopping) {
  try {
    if (Date.now() - lastBeat > BEAT_MS) {
      await recordHeartbeat('render');
      lastBeat = Date.now();
    }
    const job = await store.claimNext(store.defaultDb);
    if (!job) {
      if (browser && Date.now() - lastUsed > CLOSE_BROWSER_AFTER_MS) { await browser.close().catch(() => {}); browser = null; }
      await sleep(IDLE_POLL_MS);
      continue;
    }
    const started = Date.now();
    const result = await processJob(job.url, { getBrowser });
    await store.finish(store.defaultDb, job, result);
    lastUsed = Date.now();
    console.log(`${result.status} in ${Date.now() - started}ms: ${job.url}`);
    await sleep(500);
  } catch (error) {
    console.error('Render worker error:', error?.message || error);
    await sleep(IDLE_POLL_MS);
  }
}
