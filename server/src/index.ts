import { buildApp } from "./app.ts";
import { loadConfig } from "./config.ts";

const config = loadConfig();
const app = await buildApp({ config });
await app.listen({ port: config.PORT, host: config.HOST });
console.log(`Listening on port ${config.PORT}; public address is ${config.APP_URL}`);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => void app.close().then(() => process.exit(0)));
}
