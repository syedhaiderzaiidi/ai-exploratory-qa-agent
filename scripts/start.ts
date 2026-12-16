/**
 * Start the demo store (port 4310) and the dashboard/API server (port 4300).
 * DEMO_DEFECTS (operator-only) seeds defects into the store, e.g. DEMO_DEFECTS=all.
 */
import { createDemoStore } from '../src/demo-store/server.ts';
import { parseDefects } from '../src/demo-store/defects.ts';
import { loadDotEnv, startServer } from '../src/server/main.ts';

loadDotEnv();
const defects = parseDefects(process.env.DEMO_DEFECTS);
const store = createDemoStore({ port: Number(process.env.DEMO_PORT || 4310), defects });
const storeUrl = await store.listen();
console.log(`Demo store on ${storeUrl} (${defects.size ? 'seeded configuration' : 'clean configuration'})`);
const app = await startServer();
const stop = async () => {
  await app.close();
  await store.close();
  process.exit(0);
};
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());
