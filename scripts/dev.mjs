// Dev: vite dev server + esbuild watch + electron.
import { spawn } from 'node:child_process';
import { createServer } from 'vite';

const server = await createServer({ configFile: 'vite.config.ts' });
await server.listen(5199);
const url = 'http://localhost:5199/';
const main = spawn(process.execPath, ['scripts/build-main.mjs', '--watch'], { stdio: 'inherit' });
setTimeout(() => {
  const electron = spawn(process.execPath, ['node_modules/electron/cli.js', '.'], {
    stdio: 'inherit',
    env: { ...process.env, VITE_DEV_SERVER_URL: url },
  });
  electron.on('exit', () => {
    main.kill();
    server.close();
    process.exit(0);
  });
}, 1500);
