/** What the program behind the window says and does. See `crates/desktop-core`. */

export interface Problem {
  path: string;
  text: string;
  /** Much is missing here, and nobody knows whether that was on purpose. */
  missing: boolean;
}
export interface Folder {
  /** The path on this computer. */
  id: string;
  called: string;
  server: string;
  user: string;
  kind: 'space' | 'share';
  place: string;
  device: string;
  since: string;
  keyRemembered: boolean;
  /** Files come only when somebody opens them. */
  onDemand: boolean;
  state: 'new' | 'working' | 'inStep' | 'attention' | 'offline' | 'paused' | 'stopped' | 'signedOut';
  why: string | null;
  waiting: number;
  /** Large files that wait until the line costs nothing. */
  later: number;
  problems: Problem[];
  passing: { path: string; sending: boolean; done: number; total: number; speed: number } | null;
  recent: Array<{ what: string; path: string; at: string }>;
  lastChange: string | null;
  pausedUntil: string | null;
}
export interface Place {
  kind: 'space' | 'share';
  id: string;
  name: string;
  own: boolean;
  here: boolean;
  by?: string;
  mayEdit?: boolean;
}
export interface SignIn {
  step: 'approve' | 'choose' | 'failed';
  code: string;
  address: string;
  why?: string;
  name?: string;
  places?: Place[];
}
export type Theme = 'system' | 'light' | 'dark';
export interface State {
  folders: Folder[];
  signIn: SignIn | null;
  theme: Theme;
  startsAlone: boolean;
  /** KB in a second. 0: as fast as it goes. */
  uploadLimit: number;
  spareMetered: boolean;
  /** The line costs money now, as far as the system knows. */
  metered: boolean;
  version: string;
  home: string;
  /** As `linux` or `windows`. */
  system: string;
}
export interface TreeFolder {
  id: string;
  parent: string | null;
  name: string;
  files: number;
  bytes: number;
  here: boolean;
}
export interface Tree {
  folders: TreeFolder[];
  looseBytes: number;
  /** Null: this system cannot do that. */
  onDemand: boolean | null;
  free: number;
  mostWatched: number | null;
}
export interface Row {
  id: string | null;
  name: string;
  folder: boolean;
  size: number;
  changed: string;
  status: 'same' | 'away' | 'passing' | 'two' | 'waits' | 'serverOnly' | 'hereOnly';
  /** Null: not on this computer. */
  path: string | null;
}
export interface Version {
  path: string;
  size: number;
  changed: string;
  mark: string;
}
export interface TwoVersions {
  id: string;
  name: string;
  device: string;
  thisComputer: boolean;
  copy: Version;
  original: Version;
}
export interface DesktopInfo {
  tray: boolean;
  display: string;
  name: string | null;
  package: string;
  /** A newer version is installed, but this one is still running. */
  updated: boolean;
}

interface Tauri {
  core: { invoke<T>(command: string, args?: object): Promise<T> };
  event: { listen<T>(name: string, heard: (e: { payload: T }) => void): Promise<() => void> };
}
declare global {
  interface Window {
    __TAURI__: Tauri;
  }
}

export const ask = <T = void>(name: string, args: object = {}): Promise<T> => window.__TAURI__.core.invoke<T>('call', { name, args });
export const pickFolder = (): Promise<string | null> => window.__TAURI__.core.invoke<string | null>('pick_folder');
export const desktopInfo = (): Promise<DesktopInfo> => window.__TAURI__.core.invoke<DesktopInfo>('desktop');
export const copy = (text: string): Promise<void> => window.__TAURI__.core.invoke('copy', { text });
export const quit = (): Promise<void> => window.__TAURI__.core.invoke('quit');
export const listen = <T>(name: string, heard: (what: T) => void): Promise<unknown> => window.__TAURI__.event.listen<T>(name, (e) => heard(e.payload));
