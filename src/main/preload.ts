import { contextBridge, ipcRenderer, webUtils } from 'electron';

type Result<T> = { ok: true; value: T } | { ok: false; error: string };

contextBridge.exposeInMainWorld('eu', {
  invoke: async (channel: string, ...args: unknown[]) => {
    const r = (await ipcRenderer.invoke(channel, ...args)) as Result<unknown>;
    if (!r.ok) throw new Error(r.error);
    return r.value;
  },
  send: (channel: string, ...args: unknown[]) => ipcRenderer.send(channel, ...args),
  on: (channel: string, cb: (...args: any[]) => void) => {
    const fn = (_e: unknown, ...args: any[]) => cb(...args);
    ipcRenderer.on(channel, fn);
    return () => ipcRenderer.removeListener(channel, fn);
  },
  pathForFile: (f: File) => webUtils.getPathForFile(f),
});
