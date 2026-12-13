import { app, ensureReady } from './app.js';
import { getDbStatus } from './store.js';

const PORT = Number(process.env.PORT || 4000);

await ensureReady();

app.listen(PORT, async () => {
  const status = await getDbStatus();
  console.log(`Meridian India Core Bank running on http://localhost:${PORT} [${status.modeLabel}]`);
});
