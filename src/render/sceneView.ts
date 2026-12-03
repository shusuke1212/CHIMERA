import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { Agent } from '../agent/agent';
import type { Simulation } from '../sim/simulation';
import { AfBrain } from '../mind/afBrain';
import { createAgentMesh, type AgentMesh } from './agentMesh';
import { buildVisionFan } from './visionFan';

/** 表示レイヤー。真の世界情報と動物の認識を別々に ON/OFF できる。 */
export interface Layers {
  /** 真のターゲット位置 (動物は参照できない) */
  truth: boolean;
  /** 動物の認識: 視認中 (推定位置) と記憶 (最後に確認した位置) */
  perceived: boolean;
  vision: boolean;
  trail: boolean;
  follow: boolean;
  /** (C2a) 動物の認識: 空間の推定 (通過可能性と、見えた面) */
  space: boolean;
}

/**
 * (C2a) 空間の推定の表示用スナップショット (動物の認識)。画面側 (src/ui/app.ts) が個体の信念と評価から作る。
 * cls: 0 通過可能と推定 / 1 負荷・危険あり / 2 通過不能と推定 / 3 判断できない
 * surface: 面の証拠がある区画の推定の高さ (無ければ 0)。lowSurface: 目の高さより低い (見通せる) 面か
 */
export interface SpaceSnapshot {
  /** 表示する範囲の列・行の数と、記憶の格子の中での始まりの列・行 (dev.20。施設の格子では 0) */
  cols: number;
  rows: number;
  c0: number;
  r0: number;
  cellSize: number;
  ox: number;
  oz: number;
  cls: Uint8Array;
  surface: Float32Array;
  lowSurface: Uint8Array;
}

/** 空間の推定の色 (動物の認識の系統: 水色・黄・青)。真の世界の橙とは混ぜない */
export const SPACE_COLORS = ['#4fd8ff', '#ffd84f', '#3a5bff', ''] as const;

const COLOR_SEEN = 0x4fd8ff;
const COLOR_REMEMBERED = 0xffd84f;
const MAX_MARKERS = 32;

/**
 * Three.js による描画。シミュレーションの状態を読むだけで、書き換えない。
 * シミュレーション座標 (x, z) はそのまま Three の (x, 0, z) に対応する。
 */
export class SceneView {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  private staticGroup = new THREE.Group();
  private foodMeshes: THREE.Mesh[] = [];
  private agentMeshes = new Map<string, AgentMesh>();
  private visionCone: THREE.Mesh;
  private visionKey = '';
  private visionWorld: unknown = null;
  private targetMarker: THREE.Mesh;
  private selectionRing: THREE.Mesh;
  private gaitPhase = new Map<string, number>();
  private seenMarkers: THREE.Mesh[] = [];
  private rememberedMarkers: THREE.Mesh[] = [];
  private sightLines: THREE.LineSegments;
  private trail: THREE.Line;
  private lastFollow: THREE.Vector3 | null = null;
  private spaceTiles: THREE.InstancedMesh | null = null;
  private spaceBars: THREE.InstancedMesh | null = null;
  private spaceShown: SpaceSnapshot | null = null;
  /** (AF-3) 行動の候補の向きの扇 (動物の認識) */
  private afFan: THREE.LineSegments;
  private afShown: unknown = null;
  private afPos: unknown = null;

  constructor(private readonly container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    container.appendChild(this.renderer.domElement);

    this.scene.background = new THREE.Color(0x14181d);
    this.scene.fog = new THREE.Fog(0x14181d, 45, 90);
    this.camera = new THREE.PerspectiveCamera(50, 1, 0.1, 200);
    this.camera.position.set(0, 26, 24);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.set(0, 0, 0);
    this.controls.maxPolarAngle = Math.PI * 0.48;
    this.controls.enableDamping = true;

    this.scene.add(new THREE.HemisphereLight(0xdde8ff, 0x303028, 1.1));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(12, 25, 8);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    const sc = sun.shadow.camera;
    sc.left = sc.bottom = -25;
    sc.right = sc.top = 25;
    this.scene.add(sun);
    this.scene.add(this.staticGroup);

    this.visionCone = new THREE.Mesh(
      new THREE.BufferGeometry(),
      new THREE.MeshBasicMaterial({ color: 0x7fd4ff, transparent: true, opacity: 0.12, depthWrite: false, side: THREE.DoubleSide }),
    );
    this.scene.add(this.visionCone);
    this.targetMarker = new THREE.Mesh(
      new THREE.RingGeometry(0.25, 0.35, 24).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0xff6bd6 }),
    );
    this.scene.add(this.targetMarker);
    this.selectionRing = new THREE.Mesh(
      new THREE.RingGeometry(0.55, 0.65, 32).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0x7fd4ff }),
    );
    this.scene.add(this.selectionRing);

    const ring = (color: number, inner: number, outer: number, opacity: number) =>
      new THREE.Mesh(
        new THREE.RingGeometry(inner, outer, 28).rotateX(-Math.PI / 2),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false }),
      );
    for (let i = 0; i < MAX_MARKERS; i++) {
      const a = ring(COLOR_SEEN, 0.32, 0.44, 0.95);
      const b = ring(COLOR_REMEMBERED, 0.3, 0.4, 0.75);
      a.visible = b.visible = false;
      this.scene.add(a, b);
      this.seenMarkers.push(a);
      this.rememberedMarkers.push(b);
    }
    this.sightLines = new THREE.LineSegments(
      new THREE.BufferGeometry(),
      new THREE.LineBasicMaterial({ color: COLOR_SEEN, transparent: true, opacity: 0.6 }),
    );
    this.scene.add(this.sightLines);
    this.afFan = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.9 }));
    this.afFan.visible = false;
    this.scene.add(this.afFan);
    this.trail = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.45 }));
    this.scene.add(this.trail);
    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
  }

  resize(): void {
    const w = this.container.clientWidth || 1;
    const h = this.container.clientHeight || 1;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  /** シナリオが変わったら静的なオブジェクトを作り直す */
  build(sim: Simulation): void {
    this.disposeGroup(this.staticGroup);
    for (const m of this.agentMeshes.values()) this.scene.remove(m.root);
    this.agentMeshes.clear();
    for (const f of this.foodMeshes) this.scene.remove(f);
    this.foodMeshes = [];

    const { width, depth } = sim.world.cfg;
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(width, depth).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: 0x2b3540, roughness: 1 }),
    );
    floor.receiveShadow = true;
    this.staticGroup.add(floor);
    const grid = new THREE.GridHelper(Math.max(width, depth), Math.max(width, depth), 0x3d4b59, 0x33404c);
    grid.position.y = 0.01;
    grid.scale.set(width / Math.max(width, depth), 1, depth / Math.max(width, depth));
    this.staticGroup.add(grid);

    const wallMat = new THREE.MeshStandardMaterial({ color: 0x46525e });
    const wall = (cx: number, cz: number, w: number, d: number) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, 0.8, d), wallMat);
      m.position.set(cx, 0.4, cz);
      m.receiveShadow = true;
      this.staticGroup.add(m);
    };
    wall(0, -depth / 2 - 0.15, width + 0.6, 0.3);
    wall(0, depth / 2 + 0.15, width + 0.6, 0.3);
    wall(-width / 2 - 0.15, 0, 0.3, depth);
    wall(width / 2 + 0.15, 0, 0.3, depth);

    const obsMat = new THREE.MeshStandardMaterial({ color: 0x5d6d7e, roughness: 0.9 });
    for (const o of sim.world.obstacles) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(o.maxX - o.minX, o.height, o.maxZ - o.minZ), obsMat);
      m.position.set((o.minX + o.maxX) / 2, o.height / 2, (o.minZ + o.maxZ) / 2);
      m.castShadow = m.receiveShadow = true;
      this.staticGroup.add(m);
    }

    for (const l of sim.world.landmarks) {
      const g = new THREE.Group();
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 2.4), new THREE.MeshStandardMaterial({ color: 0xcccccc }));
      pole.position.y = 1.2;
      const flag = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.45, 0.04), new THREE.MeshStandardMaterial({ color: l.color }));
      flag.position.set(0.38, 2.1, 0);
      g.add(pole, flag);
      g.position.set(l.pos.x, 0, l.pos.z);
      this.staticGroup.add(g);
    }

    const foodGeo = new THREE.SphereGeometry(0.18, 16, 12);
    const foodMat = new THREE.MeshStandardMaterial({ color: 0xff8a3d, emissive: 0x552200, roughness: 0.5 });
    for (let i = 0; i < sim.world.food.length; i++) {
      const m = new THREE.Mesh(foodGeo, foodMat);
      m.castShadow = true;
      this.scene.add(m);
      this.foodMeshes.push(m);
    }

    for (const a of sim.agents) {
      const mesh = createAgentMesh(a.species);
      this.scene.add(mesh.root);
      this.agentMeshes.set(a.id, mesh);
    }
  }

  /**
   * (C2a) 空間の推定を床面に描く (通過可能性の色と、見えた面の柱)。snapshot が変わったときだけ描き直す。
   * すべて動物の認識で、真の地形ではない。
   */
  setSpace(snap: SpaceSnapshot | null, visible: boolean): void {
    const show = !!snap && visible;
    if (this.spaceTiles) this.spaceTiles.visible = show;
    if (this.spaceBars) this.spaceBars.visible = show;
    if (!snap || !show || snap === this.spaceShown) return;
    this.spaceShown = snap;
    const n = snap.cols * snap.rows;
    if (!this.spaceTiles || this.spaceTiles.instanceMatrix.count !== n) {
      for (const m of [this.spaceTiles, this.spaceBars]) {
        if (m) {
          this.scene.remove(m);
          m.geometry.dispose();
        }
      }
      const tileGeo = new THREE.PlaneGeometry(snap.cellSize * 0.92, snap.cellSize * 0.92).rotateX(-Math.PI / 2);
      this.spaceTiles = new THREE.InstancedMesh(tileGeo, new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.32, depthWrite: false }), n);
      const barGeo = new THREE.BoxGeometry(snap.cellSize * 0.35, 1, snap.cellSize * 0.35).translate(0, 0.5, 0);
      this.spaceBars = new THREE.InstancedMesh(barGeo, new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.7 }), n);
      this.scene.add(this.spaceTiles, this.spaceBars);
    }
    const m = new THREE.Matrix4();
    const color = new THREE.Color();
    // 描く区画だけを前から詰めて並べ、描く数 (count) を絞る (判断できない区画・面の無い区画は描かない)
    let nt = 0;
    let nb = 0;
    for (let i = 0; i < n; i++) {
      const x = snap.ox + ((i % snap.cols) + 0.5) * snap.cellSize;
      const z = snap.oz + (Math.floor(i / snap.cols) + 0.5) * snap.cellSize;
      const k = snap.cls[i];
      if (k !== 3) {
        this.spaceTiles!.setMatrixAt(nt, m.makeTranslation(x, 0.025, z));
        this.spaceTiles!.setColorAt(nt, color.set(SPACE_COLORS[k]));
        nt++;
      }
      const h = snap.surface[i];
      if (h > 0) {
        // 柱の高さ = 推定した面の高さ (外壁などは 1.2m で打ち切る)。見通せる低い面は黄、見通せない面は水色
        this.spaceBars!.setMatrixAt(nb, m.makeScale(1, Math.min(h, 1.2), 1).setPosition(x, 0, z));
        this.spaceBars!.setColorAt(nb, color.set(snap.lowSurface[i] ? '#ffd84f' : '#9fe6ff'));
        nb++;
      }
    }
    this.spaceTiles!.count = nt;
    this.spaceBars!.count = nb;
    for (const mesh of [this.spaceTiles!, this.spaceBars!]) {
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }

  resetCamera(): void {
    this.camera.position.set(0, 26, 24);
    this.controls.target.set(0, 0, 0);
    this.lastFollow = null;
  }

  sync(sim: Simulation, layers: Layers, realDt: number): void {
    // ---- 真の世界 ----
    sim.world.food.forEach((f, i) => {
      const m = this.foodMeshes[i];
      m.visible = layers.truth && f.active;
      m.position.set(f.pos.x, 0.18 + Math.sin(sim.time * 2 + i) * 0.03, f.pos.z);
    });

    for (const a of sim.agents) {
      const mesh = this.agentMeshes.get(a.id);
      if (!mesh) continue;
      mesh.root.position.set(a.body.pos.x, 0, a.body.pos.z);
      mesh.root.rotation.y = -a.body.heading;
      // (B1) 実際の頭の向き (身体の状態) をそのまま表示する
      mesh.head.rotation.y = -a.body.headAngle;
      mesh.setDimmed(!a.alive);
      // 歩行アニメーション (見た目のみ)
      const phase = (this.gaitPhase.get(a.id) ?? 0) + a.body.speed * realDt * 6;
      this.gaitPhase.set(a.id, phase);
      // 脚の順は [左前, 右前, 左後, 右後]。対角の脚を同位相で振る
      const swing = Math.min(0.6, a.body.speed * 0.25);
      mesh.legs.forEach((l, i) => (l.rotation.z = Math.sin(phase + (i === 0 || i === 3 ? 0 : Math.PI)) * swing));
      mesh.tail.rotation.x = Math.sin(sim.time * 1.5 + phase * 0.2) * 0.25;
    }

    const subject = sim.agents[0];
    this.syncPerception(subject, layers);
    this.syncAffordance(subject, layers);

    if (subject && layers.vision && subject.alive) {
      const s = subject.profile.senses;
      // 位置・向き・施設が前の描画と同じなら作り直さない (一時停止中やスマートフォンでの負荷を抑える)
      const key = `${subject.id}|${subject.body.pos.x}|${subject.body.pos.z}|${subject.body.gaze}|${s.fovDeg}|${s.visionRange}|${s.eyeHeight}`;
      if (key !== this.visionKey || sim.world !== this.visionWorld) {
        this.visionCone.geometry.dispose();
        this.visionCone.geometry = this.visionFan(sim, subject, (s.fovDeg * Math.PI) / 180, s.visionRange);
        this.visionKey = key;
        this.visionWorld = sim.world;
      }
      this.visionCone.position.set(0, 0.03, 0);
      this.visionCone.visible = true;
    } else {
      this.visionCone.visible = false;
    }

    if (subject) {
      this.selectionRing.position.set(subject.body.pos.x, 0.04, subject.body.pos.z);
      this.selectionRing.visible = true;
      const t = subject.brain.current?.target;
      this.targetMarker.visible = layers.perceived && !!t && subject.alive;
      if (t) this.targetMarker.position.set(t.x, 0.05, t.z);
    }

    const tr = subject ? sim.trajectories.get(subject.id) : undefined;
    this.trail.visible = layers.trail && !!tr;
    if (tr && layers.trail) {
      const pts = tr.map(([, x, z]) => new THREE.Vector3(x, 0.06, z));
      pts.push(new THREE.Vector3(subject.body.pos.x, 0.06, subject.body.pos.z));
      this.trail.geometry.dispose();
      this.trail.geometry = new THREE.BufferGeometry().setFromPoints(pts);
    }

    if (subject && layers.follow) {
      const p = new THREE.Vector3(subject.body.pos.x, 0, subject.body.pos.z);
      if (this.lastFollow) {
        const d = p.clone().sub(this.lastFollow);
        this.camera.position.add(d);
        this.controls.target.add(d);
      } else {
        this.controls.target.copy(p);
      }
      this.lastFollow = p;
    } else {
      this.lastFollow = null;
    }

    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  /**
   * (AF-3) 行動の候補の向きの扇 (動物の認識)。向きごとに、個体の信念で「確かに空いている」と分かっている距離 (最大 8m) を水色の線で、
   * 線の明るさでその向きの最も良い候補の価値を、選んだ行動の向きを黄色の線で描く。真の地形ではない。
   */
  private syncAffordance(a: Agent | undefined, layers: Layers): void {
    const b = a?.brain;
    if (!a || !a.alive || !layers.perceived || !(b instanceof AfBrain) || !b.lastPercept || b.lastCandidates.length === 0) {
      this.afFan.visible = false;
      return;
    }
    this.afFan.visible = true;
    if (this.afShown === b.lastCandidates && a.body.pos === this.afPos) return;
    this.afShown = b.lastCandidates;
    this.afPos = a.body.pos;
    const p = b.lastPercept.pos;
    const best = new Map<number, { value: number; knownFree: number }>();
    let lo = Infinity;
    let hi = -Infinity;
    for (const c of b.lastCandidates) {
      lo = Math.min(lo, c.value);
      hi = Math.max(hi, c.value);
      if (c.kind !== 'move') continue;
      const k = Math.round(c.direction * 1000);
      const e = best.get(k);
      if (!e || c.value > e.value) best.set(k, { value: c.value, knownFree: c.knownFree });
    }
    const pos: number[] = [];
    const col: number[] = [];
    const cyan = new THREE.Color(COLOR_SEEN);
    const yellow = new THREE.Color(COLOR_REMEMBERED);
    for (const [k, e] of best) {
      const dir = k / 1000;
      const len = Math.max(0.3, Math.min(8, e.knownFree));
      const w = hi > lo ? 0.25 + (0.75 * (e.value - lo)) / (hi - lo) : 1;
      pos.push(p.x, 0.12, p.z, p.x + Math.cos(dir) * len, 0.12, p.z + Math.sin(dir) * len);
      col.push(cyan.r * w, cyan.g * w, cyan.b * w, cyan.r * w, cyan.g * w, cyan.b * w);
    }
    const act = b.afAction;
    if (act && (act.kind === 'move' || act.kind === 'back' || act.kind === 'turn')) {
      const dir = act.kind === 'back' ? act.direction + Math.PI : act.direction;
      pos.push(p.x, 0.16, p.z, p.x + Math.cos(dir) * 2.5, 0.16, p.z + Math.sin(dir) * 2.5);
      col.push(yellow.r, yellow.g, yellow.b, yellow.r, yellow.g, yellow.b);
    }
    this.afFan.geometry.dispose();
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    this.afFan.geometry = g;
  }

  /** 動物の認識を描く。位置はすべて知覚・記憶上の推定値で、真の位置ではない。 */
  private syncPerception(a: Agent | undefined, layers: Layers): void {
    const hideFrom = (arr: THREE.Mesh[], n: number) => {
      for (let i = n; i < arr.length; i++) arr[i].visible = false;
    };
    const percept = a?.brain.lastPercept;
    if (!a || !percept || !layers.perceived) {
      hideFrom(this.seenMarkers, 0);
      hideFrom(this.rememberedMarkers, 0);
      this.sightLines.visible = false;
      return;
    }
    const seen = percept.visible.filter((o) => o.kind === 'food').slice(0, MAX_MARKERS);
    const seenIds = new Set(seen.map((o) => o.id));
    const line: number[] = [];
    seen.forEach((o, i) => {
      const m = this.seenMarkers[i];
      m.position.set(o.pos.x, 0.07, o.pos.z);
      m.visible = true;
      line.push(a.body.pos.x, 0.5, a.body.pos.z, o.pos.x, 0.1, o.pos.z);
    });
    hideFrom(this.seenMarkers, seen.length);
    this.sightLines.geometry.dispose();
    this.sightLines.geometry = new THREE.BufferGeometry();
    this.sightLines.geometry.setAttribute('position', new THREE.Float32BufferAttribute(line, 3));
    this.sightLines.visible = line.length > 0;

    let n = 0;
    for (const e of a.brain.memory.working.values()) {
      if (e.kind !== 'food' || seenIds.has(e.id) || n >= MAX_MARKERS) continue;
      const m = this.rememberedMarkers[n++];
      m.position.set(e.pos.x, 0.065, e.pos.z);
      m.visible = true;
    }
    hideFrom(this.rememberedMarkers, n);
  }

  /** 遮蔽を反映した視野の扇形 (ワールド座標)。実際の知覚と同じ判定で、見える区間だけを塗る (死角は塗らない)。 */
  private visionFan(sim: Simulation, a: Agent, fov: number, range: number): THREE.BufferGeometry {
    // (B1) 視野は視線 (体の向き + 頭の向き) を中心にする
    const shape = buildVisionFan(sim.world, a.body.pos, a.body.gaze, fov, range, a.profile.senses.eyeHeight);
    const pts: number[] = [];
    for (let i = 0; i < shape.points.length; i += 2) pts.push(shape.points[i], 0, shape.points[i + 1]);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    g.setIndex(shape.triangles);
    return g;
  }

  private disposeGroup(g: THREE.Group): void {
    g.traverse((o) => {
      if (o instanceof THREE.Mesh) o.geometry.dispose();
    });
    g.clear();
  }
}
