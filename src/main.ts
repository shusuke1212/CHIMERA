import { LabApp } from './ui/app';

const app = new LabApp(document.getElementById('viewport')!, document.getElementById('panel')!);
// 自動テストとデバッグ用 (読み取り専用で使うこと)
(window as unknown as { chimera: LabApp }).chimera = app;
