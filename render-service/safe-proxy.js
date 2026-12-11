// A forward proxy on 127.0.0.1 that Chromium is forced to use. Every request a rendered page makes (documents,
// scripts, XHR, redirects, WebSockets) passes here, where the name is resolved and internal addresses are refused at
// the moment of connecting. Without it, a page could ask the browser to reach this server's own network.
import http from 'node:http';
import net from 'node:net';
import { makeSafeLookup, isNonPublicIpLiteral, stripBrackets } from '../functions/_lib/sync-crawl-fetch.js';
import { isBlockedFetchHostname } from '../functions/_lib/url-security.js';

const PORTS = new Set([80, 443]);
const allowed = (hostname, port) => PORTS.has(port) && !isBlockedFetchHostname(hostname) && !isNonPublicIpLiteral(hostname);

export function startSafeProxy({ resolver } = {}) {
  const lookup = makeSafeLookup(resolver);
  const sockets = new Set();

  const server = http.createServer((req, res) => {
    let target;
    try { target = new URL(req.url); } catch { res.writeHead(400).end(); return; }
    const port = Number(target.port || 80);
    if (target.protocol !== 'http:' || !allowed(target.hostname, port)) { res.writeHead(403).end(); return; }
    const headers = { ...req.headers };
    delete headers['proxy-connection'];
    const upstream = http.request(
      { host: stripBrackets(target.hostname), port, method: req.method, path: target.pathname + target.search, headers, lookup, timeout: 30_000 },
      (reply) => { res.writeHead(reply.statusCode, reply.headers); reply.pipe(res); }
    );
    upstream.on('timeout', () => upstream.destroy());
    upstream.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    req.pipe(upstream);
  });

  server.on('connect', (req, client, head) => {
    client.on('error', () => {});
    const match = /^(\[[^\]]+\]|[^:]+):(\d+)$/.exec(req.url || '');
    const hostname = match ? stripBrackets(match[1]) : '';
    const port = match ? Number(match[2]) : 0;
    const refuse = () => client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
    if (!hostname || !allowed(hostname, port)) return refuse();
    const upstream = net.connect({ host: hostname, port, lookup });
    upstream.setTimeout(30_000, () => upstream.destroy());
    let open = false;
    upstream.once('connect', () => {
      open = true;
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head?.length) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    upstream.on('error', () => (open ? client.destroy() : refuse()));
    client.on('close', () => upstream.destroy());
  });

  server.on('connection', (socket) => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      url: `http://127.0.0.1:${server.address().port}`,
      close: () => new Promise((done) => { sockets.forEach((s) => s.destroy()); server.close(done); }),
    }));
  });
}
