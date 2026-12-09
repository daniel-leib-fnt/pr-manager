import { createChat } from './chat.ts';
import { config } from './config.ts';
import { openDb } from './db.ts';
import { createHttp } from './http.ts';
import { createPoller } from './poller.ts';
import { createRunner } from './runner.ts';
import { initSettings } from './settings.ts';

const db = openDb();
initSettings(db);

const poller = createPoller({ db });
const runner = createRunner({ db });
const chat = createChat({ db });

runner.recover();
const server = createHttp({ db, poller, runner, chat });
server.listen(config.port, '127.0.0.1', () => console.log(`pr-manager listening on ${config.dashboardUrl}`));
poller.start();
runner.start();

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    console.log(`${signal}: shutting down`);
    poller.stop();
    runner.stop();
    chat.stopAll();
    server.close();
    setTimeout(() => process.exit(0), 2_000).unref();
  });
}
