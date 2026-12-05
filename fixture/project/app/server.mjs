// Tiny deterministic app for the e2e fixture. No dependencies.
import { createServer } from 'node:http';

const page = (title, body) =>
  `<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`;

const routes = {
  '/': page('Home', '<h1>Fixture home</h1><a href="/login">Log in</a>'),
  '/login': page(
    'Login',
    '<form action="/dashboard"><label>Username <input name="u"></label><button>Sign in</button></form>',
  ),
  '/dashboard': page('Dashboard', '<h1>Dashboard</h1>'),
  '/slow': page('Slow', '<h1>Slow page</h1>'),
};

const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  const html = routes[path];
  if (!html) {
    res.writeHead(404).end('not found');
    return;
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html);
});

server.listen(Number(process.env.PORT ?? 3000), '127.0.0.1');
