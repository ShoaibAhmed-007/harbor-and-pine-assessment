// Maps Supabase-style /rest/v1/* paths onto a local PostgREST so supabase-js works unchanged.
import http from "node:http";
const target = new URL(process.env.POSTGREST_URL ?? "http://127.0.0.1:3002");
const port = Number(process.env.PROXY_PORT ?? 54399);
http.createServer((req, res) => {
  if (!req.url.startsWith("/rest/v1")) { res.writeHead(404).end(); return; }
  const path = req.url.slice("/rest/v1".length) || "/";
  const up = http.request({ host: target.hostname, port: target.port, path, method: req.method,
    headers: { ...req.headers, host: target.host } }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
  up.on("error", () => { res.writeHead(502).end(); });
  req.pipe(up);
}).listen(port, () => console.log(`proxy :${port} -> ${target.href}`));
