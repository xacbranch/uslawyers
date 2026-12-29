import http from 'node:http';
import https from 'node:https';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import path from 'node:path';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.csv': 'text/csv' };

export function createHandler({ lookup, read, hasEbay, webDir, dataDir }) {
  const scansFile = path.join(dataDir, 'scans.json');
  const json = (res, status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  };

  // Requiring a JSON content type stops other websites from posting here through your browser.
  async function readJson(req) {
    if (req.headers['content-type'] !== 'application/json') return null;
    let body = '';
    for await (const chunk of req) if ((body += chunk).length > 8e6) return null;
    return JSON.parse(body);
  }

  return async function handler(req, res) {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname === '/api/status') return json(res, 200, { app: 'media-scanner', ebay: hasEbay });
      if (url.pathname === '/api/lookup') {
        const { q, title, creator = '', kind = 'other' } = Object.fromEntries(url.searchParams);
        if (!q && !title) return json(res, 400, { error: 'Missing q or title' });
        return json(res, 200, await lookup(q || { title, creator, kind }));
      }
      if (url.pathname === '/api/read' && req.method === 'POST') {
        const view = await readJson(req);
        if (!view?.image || !(view.width > 0) || !(view.height > 0)) return json(res, 400, { error: 'Expected an image' });
        try { return json(res, 200, { items: await read(view) }); }
        catch (e) { return json(res, 502, { error: e.message, stop: Boolean(e.stop) }); }
      }
      if (url.pathname === '/api/scans') {
        if (req.method === 'GET') return json(res, 200, existsSync(scansFile) ? JSON.parse(readFileSync(scansFile, 'utf8')) : []);
        if (req.method === 'PUT') {
          const scans = await readJson(req);
          if (!Array.isArray(scans)) return json(res, 400, { error: 'Expected a JSON list' });
          writeFileSync(scansFile + '.tmp', JSON.stringify(scans, null, 1));
          renameSync(scansFile + '.tmp', scansFile);
          return json(res, 200, { saved: scans.length });
        }
        return json(res, 405, { error: 'Use GET or PUT' });
      }
      const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
      const file = rel === 'library.csv' ? path.join(dataDir, 'library.csv') : path.resolve(webDir, rel);
      const allowed = rel === 'library.csv' || file.startsWith(path.resolve(webDir) + path.sep);
      if (!allowed || !TYPES[path.extname(file)] || !existsSync(file)) return json(res, 404, { error: 'Not found' });
      res.writeHead(200, { 'Content-Type': `${TYPES[path.extname(file)]}; charset=utf-8`, 'Cache-Control': 'no-cache' });
      res.end(readFileSync(file));
    } catch (e) {
      console.error(e);
      json(res, 500, { error: 'Something went wrong; see the server log' });
    }
  };
}

export const lanAddresses = () => Object.values(networkInterfaces()).flat()
  .filter((a) => a.family === 'IPv4' && !a.internal).map((a) => a.address);

/** Phones only give a page the live camera over HTTPS, so make a self-signed certificate once. */
export function certificate(dataDir) {
  const key = path.join(dataDir, 'key.pem'), cert = path.join(dataDir, 'cert.pem');
  if (!existsSync(cert)) {
    const names = ['DNS:localhost', 'IP:127.0.0.1', ...lanAddresses().map((ip) => `IP:${ip}`)].join(',');
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '825', '-subj', '/CN=media-scanner',
      '-addext', `subjectAltName=${names}`, '-keyout', key, '-out', cert], { stdio: 'ignore' });
  }
  return { key: readFileSync(key), cert: readFileSync(cert) };
}

export function serve({ port = 8443, plainHttp = false, dataDir, ...rest }) {
  const handler = createHandler({ dataDir, ...rest });
  const server = plainHttp ? http.createServer(handler) : https.createServer(certificate(dataDir), handler);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, plainHttp ? '127.0.0.1' : '0.0.0.0', () => resolve(server));
  });
}
