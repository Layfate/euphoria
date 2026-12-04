import { app, BrowserWindow, dialog, ipcMain, net, protocol, safeStorage, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Account, AccountStatus, Settings, TabState, WfSessionSummary } from '../shared/types';
import { AGENTS, addAccount, commandExists, commandFor, detectExisting, identity, moveAccount, organizePlan, PALETTE } from './accounts';
import * as envs from './env';
import * as hub from './hub';
import * as lib from './library';
import { killAll, killTab, liveTabs, resizeTab, spawnTab, writeTab } from './pty';
import { ACCOUNTS, HOME, HUB, ROOT, getState, loadState, saveState, setCrypto, setSecret } from './store';
import { Watcher } from './watcher';

protocol.registerSchemesAsPrivileged([{ scheme: 'eu-asset', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);

if (!app.requestSingleInstanceLock()) app.quit();

let win: BrowserWindow | null = null;
const send = (channel: string, ...args: unknown[]) => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args);
};

const redactSummaries = (list: WfSessionSummary[]) =>
  getState()?.settings.envRedact ? list.map((x) => ({ ...x, title: envs.redact(x.title), lastPrompt: envs.redact(x.lastPrompt) })) : list;
const watcher = new Watcher((changed, summaries, activity) => send('wf:update', { changed, summaries: redactSummaries(summaries), activity }));

function createWindow() {
  const st = getState();
  const dark = st.settings.theme === 'dark';
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 980,
    minHeight: 600,
    title: 'Euphoria',
    backgroundColor: dark ? '#141416' : '#f6f5f2',
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#00000000', symbolColor: dark ? '#c9c9c9' : '#333333', height: 38 },
    icon: path.join(__dirname, '../../build/icon.ico'),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  win.once('ready-to-show', () => {
    if (!process.env.EUPHORIA_SHOTS) return win?.show();
    // scripted screenshots: don't steal focus and don't take clicks meant for other windows
    win?.showInactive();
    win?.setIgnoreMouseEvents(true);
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('http://localhost') && !url.startsWith('file:')) {
      e.preventDefault();
      if (/^https?:/i.test(url)) shell.openExternal(url);
    }
  });
  const dev = process.env.VITE_DEV_SERVER_URL;
  if (dev) win.loadURL(dev);
  else win.loadFile(path.join(__dirname, '../renderer/index.html'));
  win.on('closed', () => (win = null));
}

function statusOf(a: Account): AccountStatus {
  const id = identity(a);
  const u = watcher.usageToday(a.id);
  return {
    id: a.id,
    signedIn: id.signedIn,
    email: id.email,
    hasKey: id.hasKey,
    configExists: id.configExists,
    sessionsToday: u.sessions,
    tokensToday: u.tokens,
    commandFound: commandExists(commandFor(a)),
  };
}

function autoSync() {
  try {
    const rep = hub.syncAll();
    if (rep.linked || rep.unlinked || rep.mcpWritten || rep.errors.length) send('hub:report', rep);
    return rep;
  } catch (e: any) {
    const rep = { linked: 0, unlinked: 0, mcpWritten: 0, conflicts: [], errors: [e.message] };
    send('hub:report', rep);
    return rep;
  }
}

function refreshWatcher() {
  watcher.setAccounts(getState().accounts);
}

function handle(channel: string, fn: (...args: any[]) => unknown) {
  ipcMain.handle(channel, async (_e, ...args) => {
    try {
      return { ok: true, value: await fn(...args) };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  });
}

function registerIpc() {
  /* state & settings */
  handle('state:get', () => ({
    state: getState(),
    agents: AGENTS,
    palette: PALETTE,
    home: HOME,
    root: ROOT,
    hub: HUB,
    accountsRoot: ACCOUNTS,
    secureStorage: safeStorage.isEncryptionAvailable(),
  }));
  handle('settings:set', (patch: Partial<Settings>) => {
    const st = getState();
    st.settings = { ...st.settings, ...patch };
    saveState();
    return st.settings;
  });
  handle('window:titlebar', (c: { color: string; symbolColor: string }) => {
    try {
      win?.setTitleBarOverlay({ color: c.color, symbolColor: c.symbolColor, height: 38 });
      win?.setBackgroundColor(c.color);
    } catch {}
  });

  /* accounts */
  handle('accounts:detect', () => detectExisting());
  handle('accounts:import', (list: { agent: Account['agent']; configDir: string; isDefault: boolean; name: string }[]) => {
    for (const d of list) addAccount({ name: d.name, agent: d.agent, configDir: d.configDir, isDefault: d.isDefault });
    getState().importedOnce = true;
    saveState();
    refreshWatcher();
    autoSync();
    return getState().accounts;
  });
  handle('accounts:skipImport', () => {
    getState().importedOnce = true;
    saveState();
  });
  handle('accounts:add', (input: Parameters<typeof addAccount>[0] & { apiKey?: string }) => {
    const acc = addAccount(input);
    if (input.apiKey) setSecret(`key:${acc.id}`, input.apiKey);
    refreshWatcher();
    autoSync();
    return acc;
  });
  handle('accounts:update', (id: string, patch: Partial<Account>) => {
    const st = getState();
    const a = st.accounts.find((x) => x.id === id);
    if (!a) throw new Error('Account not found');
    const { id: _id, agent: _agent, configDir: _dir, isDefault: _def, ...safe } = patch;
    const shareChanged = ('shareSkills' in safe && safe.shareSkills !== a.shareSkills) || ('shareMcp' in safe && safe.shareMcp !== a.shareMcp);
    Object.assign(a, safe);
    saveState();
    if (shareChanged) autoSync();
    return a;
  });
  handle('accounts:reorder', (ids: string[]) => {
    const st = getState();
    st.accounts.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
    saveState();
  });
  handle('accounts:remove', (id: string) => {
    const st = getState();
    // Unlink hub skills / managed MCP from this account first, so nothing dangles. Folders stay on disk.
    const a = st.accounts.find((x) => x.id === id);
    if (a) {
      a.shareSkills = false;
      a.shareMcp = false;
      autoSync();
    }
    for (const s of st.secretVars.filter((x) => x.scope === id)) {
      try {
        setSecret(`env:${id}:${s.key}`, null);
      } catch {}
    }
    st.secretVars = st.secretVars.filter((x) => x.scope !== id);
    st.accounts = st.accounts.filter((x) => x.id !== id);
    st.tabs = st.tabs.filter((t) => t.accountId !== id);
    delete st.managedMcp[id];
    try {
      setSecret(`key:${id}`, null);
    } catch {}
    saveState();
    refreshWatcher();
  });
  handle('accounts:status', () => getState().accounts.map(statusOf));
  handle('accounts:organizePlan', () => ({ root: ACCOUNTS, items: organizePlan() }));
  handle('accounts:organize', async (ids: string[]) => {
    // Euphoria's own log watcher keeps a handle open on each account's logs folder; let go of the ones
    // being moved first (Windows releases watch handles asynchronously, hence the short wait).
    watcher.setAccounts(getState().accounts.filter((a) => !ids.includes(a.id)));
    await new Promise((r) => setTimeout(r, 400));
    const busy = (id: string) => liveTabs().some((t) => t.accountId === id);
    const results: { id: string; ok: boolean; to?: string; error?: string }[] = [];
    for (const id of ids) {
      try {
        results.push({ id, ok: true, to: moveAccount(id, busy) });
      } catch (e: any) {
        results.push({ id, ok: false, error: e?.message ?? String(e) });
      }
    }
    refreshWatcher();
    autoSync();
    return results;
  });
  handle('accounts:setKey', (id: string, key: string) => setSecret(`key:${id}`, key || null));

  /* tabs */
  handle('tabs:save', (tabs: TabState[], activeTab?: string) => {
    const st = getState();
    st.tabs = tabs;
    st.activeTab = activeTab;
    saveState();
  });
  handle('recent:add', (dir: string) => {
    const st = getState();
    st.recentDirs = [dir, ...st.recentDirs.filter((d) => d.toLowerCase() !== dir.toLowerCase())].slice(0, 12);
    saveState();
    return st.recentDirs;
  });

  /* pty */
  handle('pty:spawn', (opts: Parameters<typeof spawnTab>[1]) => spawnTab(send, opts));
  ipcMain.on('pty:write', (_e, id: string, data: string) => writeTab(id, data));
  ipcMain.on('pty:resize', (_e, id: string, cols: number, rows: number) => resizeTab(id, cols, rows));
  handle('pty:kill', (id: string) => killTab(id));

  /* dialogs & shell */
  handle('dialog:pickDir', async (start?: string) => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory'], defaultPath: start || HOME });
    return r.canceled ? null : r.filePaths[0];
  });
  handle('dialog:pickImages', async () => {
    const r = await dialog.showOpenDialog(win!, {
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg', 'bmp'] }],
    });
    return r.canceled ? [] : r.filePaths;
  });
  handle('shell:openExternal', (url: string) => {
    if (/^https?:\/\//i.test(url)) return shell.openExternal(url);
  });
  handle('shell:openPath', (p: string) => {
    if (fs.existsSync(p)) return shell.openPath(p);
  });

  /* hub */
  handle('hub:skills', () => ({ hub: hub.listHubSkills(), loose: hub.looseSkills() }));
  handle('hub:collectSkills', (items: { accountId: string; name: string }[]) => {
    const rep = hub.collectSkills(items);
    const s = autoSync();
    rep.linked += s.linked;
    rep.conflicts.push(...s.conflicts);
    rep.errors.push(...s.errors);
    return rep;
  });
  handle('hub:sync', () => hub.syncAll());
  handle('hub:skillMeta', (name: string, patch: any) => {
    hub.setSkillMeta(name, patch);
    return autoSync();
  });
  handle('hub:createSkill', (name: string, description: string, body: string) => {
    const n = hub.createSkill(name, description, body);
    autoSync();
    return n;
  });
  handle('hub:removeSkill', (name: string) => {
    hub.removeHubSkill(name);
    autoSync();
  });
  handle('hub:mcp', () => ({ hub: hub.listHubMcp(), loose: hub.looseMcp() }));
  handle('hub:collectMcp', (items: { accountId: string; name: string }[]) => {
    const rep = hub.collectMcp(items);
    const s = autoSync();
    rep.conflicts.push(...s.conflicts);
    rep.errors.push(...s.errors);
    return rep;
  });
  handle('hub:putMcp', (name: string, config: Record<string, unknown>, oldName?: string) => {
    if (!name.trim()) throw new Error('Give the server a name.');
    if (!config || typeof config !== 'object' || (!config.command && !config.url)) throw new Error('A server needs a "command" (stdio) or a "url" (http).');
    hub.putHubMcp(name.trim(), config, oldName);
    return autoSync();
  });
  handle('hub:deleteMcp', (name: string) => {
    hub.deleteHubMcp(name);
    return autoSync();
  });
  handle('hub:mcpMeta', (name: string, patch: any) => {
    hub.setMcpMeta(name, patch);
    return autoSync();
  });
  handle('hub:plugins', () => hub.listPlugins());
  handle('hub:sharePlugin', (key: string, targets?: string[]) => hub.sharePlugin(key, targets));
  handle('hub:pluginEnabled', (key: string, accountId: string, on: boolean) => hub.setPluginEnabled(key, accountId, on));
  handle('hub:env:get', () => hub.readEnvText());
  handle('hub:env:set', (text: string) => {
    hub.writeEnvText(text);
    return envs.plaintextSecrets();
  });
  handle('env:list', () => ({ vars: envs.listVars(), plaintextSecrets: envs.plaintextSecrets(), secureStorage: safeStorage.isEncryptionAvailable() }));
  handle('env:reveal', (key: string, scope: string, secret: boolean) => envs.revealVar(key, scope, secret));
  handle('env:put', (input: Parameters<typeof envs.putVar>[0]) => envs.putVar(input));
  handle('env:delete', (key: string, scope: string, secret: boolean) => envs.deleteVar(key, scope, secret));
  handle('env:moveToSecure', (keys: string[]) => envs.moveToSecure(keys));
  handle('env:looksSecret', (key: string) => envs.looksSecret(key));
  handle('env:import', async (scope: string, secretMode: 'auto' | 'all' | 'none') => {
    const r = await dialog.showOpenDialog(win!, { title: 'Import .env', properties: ['openFile', 'showHiddenFiles'], filters: [{ name: '.env files', extensions: ['env', 'txt', '*'] }] });
    if (r.canceled || !r.filePaths[0]) return null;
    return envs.importText(fs.readFileSync(r.filePaths[0], 'utf8'), scope, secretMode);
  });
  handle('env:export', async (scope: string, includeSecrets: boolean) => {
    const r = await dialog.showSaveDialog(win!, { title: 'Export .env', defaultPath: path.join(HOME, 'Downloads', scope === 'global' ? 'euphoria.env' : 'euphoria-account.env'), properties: ['showHiddenFiles'] });
    if (r.canceled || !r.filePath) return null;
    fs.writeFileSync(r.filePath, envs.exportText(scope, includeSecrets));
    return r.filePath;
  });

  /* workflow */
  handle('wf:summaries', () => redactSummaries(watcher.summaries()));
  handle('wf:session', (key: string) => {
    const s = watcher.session(key);
    if (!s || !getState().settings.envRedact) return s;
    return {
      ...s,
      turns: s.turns.map((t) => ({ ...t, prompt: envs.redact(t.prompt), nodes: t.nodes.map((n) => ({ ...n, label: envs.redact(n.label), detail: envs.redact(n.detail), result: envs.redact(n.result) })) })),
    };
  });
  handle('wf:activity', () => watcher.activityLog());

  /* library */
  handle('lib:get', () => lib.getLibrary());
  handle('lib:addCollection', (name: string, description?: string) => lib.addCollection(name, description));
  handle('lib:updateCollection', (id: string, patch: any) => {
    lib.updateCollection(id, patch);
    autoSync();
  });
  handle('lib:deleteCollection', (id: string) => {
    lib.deleteCollection(id);
    autoSync();
  });
  handle('lib:addImages', (id: string, files: string[]) => lib.addImages(id, files));
  handle('lib:addImageData', (id: string, data: string, title?: string) => lib.addImageData(id, data, title));
  handle('lib:addItem', (id: string, item: any) => lib.addItem(id, item));
  handle('lib:updateItem', (id: string, itemId: string, patch: any) => lib.updateItem(id, itemId, patch));
  handle('lib:deleteItem', (id: string, itemId: string) => lib.deleteItem(id, itemId));
  handle('lib:moveItem', (from: string, to: string, itemId: string) => lib.moveItem(from, to, itemId));
  handle('lib:setRef', (id: string, on: boolean) => {
    lib.setClaudeRef(id, on);
    return autoSync();
  });

  handle('lib:refPaths', (id: string) => {
    const c = lib.getLibrary().collections.find((x) => x.id === id);
    return c ? lib.refPaths(c) : [];
  });
}

app.whenReady().then(() => {
  app.setAppUserModelId('app.euphoria.desktop');
  setCrypto({
    available: () => safeStorage.isEncryptionAvailable(),
    encrypt: (s) => safeStorage.encryptString(s),
    decrypt: (b) => safeStorage.decryptString(b),
  });
  loadState();
  lib.loadLibrary();
  protocol.handle('eu-asset', (req) => {
    const u = new URL(req.url);
    const file = decodeURIComponent(u.pathname.replace(/^\/+/, ''));
    return net.fetch(pathToFileURL(lib.assetPath(file)).toString());
  });
  registerIpc();
  createWindow();
  refreshWatcher();
  setTimeout(autoSync, 1500);
  // a running CLI can rewrite its .claude.json from memory; quietly re-apply the Hub every 10 min
  setInterval(autoSync, 10 * 60_000);
  if (process.env.EUPHORIA_SHOTS) runShots(process.env.EUPHORIA_SHOTS);
});

/** Dev-only: scripted screenshots of every panel (EUPHORIA_SHOTS=<dir>, optional EUPHORIA_SHOT_STEPS=<json file>). */
function runShots(dir: string) {
  fs.mkdirSync(dir, { recursive: true });
  const nav = (label: string) => `[...document.querySelectorAll('.nav')].find(b => b.title === ${JSON.stringify(label)})?.click()`;
  const defaults: [string, string, number?][] = [
    ['01-welcome', '1'],
    ['02-agents', `document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));${nav('AI Agents')}`],
    ['03-terminals-empty', nav('Terminals')],
    ['04-newtab', `[...document.querySelectorAll('.ql')].pop()?.click()`],
    ['05-terminal', `[...document.querySelectorAll('.modal-foot .btn-primary')].pop()?.click()`, 3500],
    ['06-workflow', nav('Workflow'), 1500],
    ['07-skills', nav('Skills')],
    ['08-plugins', nav('Plugins')],
    ['09-mcp', nav('MCP')],
    ['10-env', nav('Env & Secrets')],
    ['11-library', nav('UI Library'), 1500],
    ['12-settings', nav('Settings')],
  ];
  let steps = defaults;
  if (process.env.EUPHORIA_SHOT_STEPS) steps = JSON.parse(fs.readFileSync(process.env.EUPHORIA_SHOT_STEPS, 'utf8'));
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  win!.webContents.once('did-finish-load', async () => {
    await sleep(2500);
    for (const [name, js, wait] of steps) {
      try {
        await win!.webContents.executeJavaScript(js);
      } catch (e: any) {
        console.error('shot step failed', name, e.message);
      }
      await sleep(wait ?? 900);
      const img = await win!.webContents.capturePage();
      fs.writeFileSync(path.join(dir, `${name}.png`), img.toPNG());
    }
    app.quit();
  });
}

app.on('second-instance', () => {
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});

app.on('before-quit', () => {
  saveState(true);
  watcher.stop();
  killAll();
});

app.on('window-all-closed', () => app.quit());
