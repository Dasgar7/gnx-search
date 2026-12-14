import { buildServer } from './server.js';

const port = Number.parseInt(process.env.PORT ?? '8080', 10);
const app = buildServer();

try {
  await app.listen({ port, host: '0.0.0.0' });
  console.log(`GNX Search 1.0 listening on ${port}`);
} catch (err) {
  console.error(err);
  process.exit(1);
}
