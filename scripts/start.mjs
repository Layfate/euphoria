// Start the built app without a console window: npm start (after npm run build).
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const exe = ['src-tauri/target/release/Euphoria.exe', 'src-tauri/target/release/euphoria.exe'].find((p) => fs.existsSync(p));
if (!exe) throw new Error('Build first: npm run build');
spawn(exe, [], { detached: true, stdio: 'ignore' }).unref();
