// Adding, changing and removing monitors: what may be monitored, and keeping Uptime Kuma in step with our tables.
import { createHash } from 'node:crypto';
import net from 'node:net';
import { lookup } from 'node:dns/promises';
import * as realStore from './monitor-store.js';
import * as realKuma from './kuma-client.js';
import * as realAlerts from './alerts-core.js';
import { isPublicAddress } from './sync-crawl-fetch.js';
import { readContacts } from './contact-emails.js';

export { readContacts };

export const INTERVALS = [60, 120, 300, 600, 1800, 3600];
export const MAX_PER_PROJECT = 20;
const HOSTNAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/i;

const bad = (message) => Object.assign(new Error(message), { status: 400 });
const between = (value, low, high, fallback) => {
  const n = Math.round(Number(value));
  return Number.isFinite(n) && n >= low && n <= high ? n : fallback;
};

/** Loopback and link-local (where cloud metadata lives) are refused for everyone. */
const alwaysBlocked = (ip) => /^(127\.|0\.|169\.254\.|::1$|::$|fe80:)/i.test(ip) || /^::ffff:(127\.|169\.254\.)/i.test(ip);

/**
 * Uptime Kuma fetches the target from our server, so an ordinary user may only name public addresses.
 * Administrators may also monitor hosts on the office network.
 */
export async function assertTargetAllowed(host, { admin = false, resolver = (h) => lookup(h, { all: true }) } = {}) {
  const name = String(host).replace(/^\[|\]$/g, '');
  let addresses = net.isIP(name) ? [name] : [];
  if (!addresses.length) {
    if (!HOSTNAME.test(name)) throw bad('Enter a full host name such as example.com.');
    try { addresses = (await resolver(name)).map((a) => a.address); } catch { throw bad(`${name} could not be found in DNS.`); }
  }
  if (!addresses.length) throw bad(`${name} could not be found in DNS.`);
  if (addresses.some(alwaysBlocked)) throw bad('That address points back at the monitoring server itself and cannot be monitored.');
  if (!admin && addresses.some((a) => !isPublicAddress(a))) throw bad('That address is on a private network. Only an administrator can monitor it.');
}

/** Checks the form and returns the monitor to store. */
export async function readMonitor(input, { admin, resolver } = {}) {
  const type = String(input?.type || 'http');
  if (!realKuma.MONITOR_TYPES.includes(type)) throw bad('Choose a supported monitor type.');
  let target = String(input?.target || '').trim();
  if (!target || target.length > 500) throw bad('Enter the address to monitor.');
  let host = target;
  let port = null;
  if (type === 'http') {
    let url;
    try { url = new URL(/^https?:\/\//i.test(target) ? target : `https://${target}`); } catch { throw bad('Enter a web address such as https://example.com.'); }
    if (!['http:', 'https:'].includes(url.protocol)) throw bad('Only http and https addresses can be monitored.');
    if (url.username || url.password) throw bad('Remove the username and password from the address.');
    url.hash = '';
    target = url.toString();
    host = url.hostname;
  } else {
    target = target.toLowerCase().replace(/\.$/, '');
    host = target;
    if (type === 'port') {
      port = between(input.port, 1, 65535, null);
      if (!port) throw bad('Enter a port between 1 and 65535.');
    }
  }
  const dnsType = type === 'dns' ? String(input.dnsType || 'A').toUpperCase() : null;
  if (dnsType && !realKuma.DNS_RECORD_TYPES.includes(dnsType)) throw bad('Choose a supported DNS record type.');
  // A DNS monitor asks a public resolver about the name; nothing connects to the name itself.
  if (type === 'dns') { if (!HOSTNAME.test(host)) throw bad('Enter a domain name such as example.com.'); }
  else await assertTargetAllowed(host, { admin, resolver });
  return {
    type, target, port, dnsType,
    // Different kinds of check on one host must not get the same default name.
    name: String(input.name || '').trim().slice(0, 150) || { http: host, port: `${host}:${port}`, dns: `${host} (DNS ${dnsType})`, ping: `${host} (ping)` }[type],
    interval: INTERVALS.includes(Number(input.interval)) ? Number(input.interval) : 60,
    retries: between(input.retries, 0, 5, 1),
    responseLimit: between(input.responseLimit, 50, 120_000, null),
    notify: input.notify !== false,
    enabled: input.enabled !== false,
    contactEmail: readContacts(input.contactEmail),
    notifyMode: input.notifyMode === 'manual' ? 'manual' : 'auto',
  };
}

export const dedupeKey = (userId, projectId, m) => createHash('sha1').update([userId, projectId, m.type, m.target.toLowerCase(), m.port || '', m.dnsType || ''].join('|')).digest('hex');

const forKuma = (id, m) => ({ ...m, name: `seox#${id} ${m.name}`.slice(0, 150) });

async function kumaSession({ db, store, kuma, env }, work) {
  const settings = await store.getSettings(db);
  if (!settings.enabled || !settings.passwordCipher) throw Object.assign(new Error('Website monitoring is not connected yet. An administrator sets it up under Connection.'), { status: 409 });
  return kuma.withKuma(await store.credentials(settings, env), work);
}

const context = (deps) => ({ db: realStore.defaultDb, store: realStore, kuma: realKuma, ...deps });

export async function createMonitor({ user, projectId, input, env }, deps = {}) {
  const ctx = context({ ...deps, env });
  const monitor = await readMonitor(input, { admin: user.admin, resolver: deps.resolver });
  if ((await ctx.store.listMonitors(ctx.db, user.uid, projectId)).length >= MAX_PER_PROJECT) throw bad(`A project can have up to ${MAX_PER_PROJECT} monitors.`);
  const id = await ctx.store.insertMonitor(ctx.db, { ...monitor, userId: user.uid, projectId, dedupeKey: input.allowDuplicate ? null : dedupeKey(user.uid, projectId, monitor) });
  try {
    const externalId = await kumaSession(ctx, (client) => client.add(forKuma(id, { ...monitor, enabled: true })));
    await ctx.store.setExternalId(ctx.db, id, externalId);
  } catch (error) {
    await ctx.store.discardMonitor(ctx.db, id);
    throw error;
  }
  return id;
}

export async function changeMonitor({ user, projectId, id, input, env }, deps = {}) {
  const ctx = context({ ...deps, env });
  const current = await ctx.store.getMonitor(ctx.db, user.uid, projectId, id);
  if (!current) throw Object.assign(new Error('Monitor not found'), { status: 404 });
  const monitor = await readMonitor({ ...current, ...input }, { admin: user.admin, resolver: deps.resolver });
  await kumaSession(ctx, async (client) => {
    if (current.externalId && client.monitors[current.externalId]) {
      await client.edit(current.externalId, forKuma(current.id, monitor));
      if (current.enabled !== monitor.enabled) await client[monitor.enabled ? 'resume' : 'pause'](current.externalId);
    } else {
      await ctx.store.setExternalId(ctx.db, current.id, await client.add(forKuma(current.id, monitor)));
    }
  });
  await ctx.store.updateMonitor(ctx.db, current.id, { ...monitor, dedupeKey: input.allowDuplicate ? null : dedupeKey(user.uid, projectId, monitor) });
}

export async function deleteMonitor({ user, projectId, id, env }, deps = {}) {
  const ctx = context({ ...deps, env });
  const current = await ctx.store.getMonitor(ctx.db, user.uid, projectId, id);
  if (!current) throw Object.assign(new Error('Monitor not found'), { status: 404 });
  if (current.externalId) {
    await kumaSession(ctx, async (client) => { if (client.monitors[current.externalId]) await client.remove(current.externalId); });
  }
  const open = await ctx.store.openIncident(ctx.db, current.id);
  await ctx.store.removeMonitor(ctx.db, current.id);
  if (open?.alertIssueId) await (deps.alerts || realAlerts).setStatus(open.alertIssueId, 'Resolved', { reason: 'The monitor was removed.' }).catch(() => {});
}
