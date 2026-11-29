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

declare const __CHIMERA_BUILD__: Omit<BuildInfo, 'name'> | undefined;

export const APP_VERSION = '0.2.0-dev.1';

export const BUILD_INFO: BuildInfo =
  typeof __CHIMERA_BUILD__ !== 'undefined'
    ? { name: 'CHIMERA', ...__CHIMERA_BUILD__ }
    : { name: 'CHIMERA', version: APP_VERSION, commit: 'unknown', builtAt: null };

export const shortCommit = (c: string) => (/^[0-9a-f]{7,}$/i.test(c) ? c.slice(0, 7) : c);
