/**
 * アプリのビルド情報。値はビルド時に vite.config.ts の define で埋め込まれる。
 * Vite を通らない実行 (tsx でのヘッドレス実験など) では開発版として扱う。
 */
export interface BuildInfo {
  name: 'CHIMERA';
  version: string;
  /** Git コミット ID (不明なら 'unknown') */
  commit: string;
  /** ビルド日時 (ISO 8601)。開発サーバー・テストでは null */
  builtAt: string | null;
}

/**
 * どの実験場で動いているか (v0.2.0-dev.2 で追加)。ビルドには埋め込まず、URL から判定する。
 * stable = 正式な実験場 (/stable/ と /versions/vX.Y.Z/)、main = 承認済みの最新、preview = 未承認の開発版、dev = それ以外
 */
export type Channel = 'stable' | 'main' | 'preview' | 'dev';

export function channelFromPath(pathname: string): Channel {
  if (/\/(stable|versions\/v\d+\.\d+\.\d+)\//.test(pathname)) return 'stable';
  if (/\/main\//.test(pathname)) return 'main';
  if (/\/preview\//.test(pathname)) return 'preview';
  return 'dev';
}

declare const __CHIMERA_BUILD__: Omit<BuildInfo, 'name'> | undefined;

export const APP_VERSION = '0.2.0-dev.24';

export const BUILD_INFO: BuildInfo =
  typeof __CHIMERA_BUILD__ !== 'undefined'
    ? { name: 'CHIMERA', ...__CHIMERA_BUILD__ }
    : { name: 'CHIMERA', version: APP_VERSION, commit: 'unknown', builtAt: null };

export const CHANNEL_LABELS: Record<Channel, string> = {
  stable: '正式な実験場',
  main: '承認済みの最新版 (未リリース)',
  preview: '未承認の開発版',
  dev: '開発環境',
};

export const shortCommit = (c: string) => (/^[0-9a-f]{7,}$/i.test(c) ? c.slice(0, 7) : c);
