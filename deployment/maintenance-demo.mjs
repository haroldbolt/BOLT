import { createServer } from 'node:http';

if (process.env.RAILWAY_ENVIRONMENT_NAME !== 'demo' || process.env.RAILWAY_SERVICE_NAME !== 'bolt-demo') {
  throw new Error('Este arranque está limitado a bolt-demo en el entorno demo.');
}

const server = createServer((req, res) => {
  const health = req.url === '/__demo/health' && ['GET', 'HEAD'].includes(req.method);
  res.writeHead(health ? 200 : 503, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    ...(health ? {} : { 'Retry-After': '120' }),
  });
  res.end(health ? 'demo-maintenance' : 'BOLT Demo está en mantenimiento temporal.');
});
server.listen(Number(process.env.PORT || 8080), '0.0.0.0');
process.on('SIGTERM', () => server.close());
