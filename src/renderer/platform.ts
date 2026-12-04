// Which OS the app is running on, from the webview's user agent
// (WebView2 on Windows, WKWebView on macOS, WebKitGTK on Linux).
const ua = navigator.userAgent;
export const OS: 'windows' | 'mac' | 'linux' = /Windows/.test(ua) ? 'windows' : /Macintosh|Mac OS X/.test(ua) ? 'mac' : 'linux';
export const SEP = OS === 'windows' ? '\\' : '/';

/** Joins path parts with the platform separator. */
export const joinPath = (...parts: string[]) => parts.filter(Boolean).join(SEP).replace(/[\\/]{2,}/g, SEP);

/** Where secret values are protected, for UI copy. */
export const SECURE_STORE = OS === 'windows' ? 'Windows DPAPI' : OS === 'mac' ? 'the macOS Keychain' : 'your Secret Service keyring';

export const DEFAULT_SHELL = OS === 'windows' ? 'powershell.exe' : '';

document.documentElement.dataset.os = OS;
