import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { Agent } from '../agent/agent';
import type { Simulation } from '../sim/simulation';
import { createAgentMesh, type AgentMesh } from './agentMesh';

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
  private targetMarker: THREE.Mesh;
  private selectionRing: THREE.Mesh;
  private raycaster = new THREE.Raycaster();
  private gaitPhase = new Map<string, number>();
  onPick: (agentId: string) => void = () => {};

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
      new THREE.MeshBasicMaterial({ color: 0xffe066 }),
    );
    this.scene.add(this.targetMarker);
    this.selectionRing = new THREE.Mesh(
      new THREE.RingGeometry(0.55, 0.65, 32).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0x7fd4ff }),
    );
    this.scene.add(this.selectionRing);

    this.renderer.domElement.addEventListener('pointerup', (e) => this.pick(e));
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

  sync(sim: Simulation, selectedId: string | null, realDt: number): void {
    sim.world.food.forEach((f, i) => {
      const m = this.foodMeshes[i];
      m.visible = f.active;
      m.position.set(f.pos.x, 0.18 + Math.sin(sim.time * 2 + i) * 0.03, f.pos.z);
    });

    let selected: Agent | null = null;
    for (const a of sim.agents) {
      const mesh = this.agentMeshes.get(a.id);
      if (!mesh) continue;
      mesh.root.position.set(a.body.pos.x, 0, a.body.pos.z);
      mesh.root.rotation.y = -a.body.heading;
      mesh.setDimmed(!a.alive);
      // 歩行アニメーション (見た目のみ)
      const phase = (this.gaitPhase.get(a.id) ?? 0) + a.body.speed * realDt * 6;
      this.gaitPhase.set(a.id, phase);
      // 脚の順は [左前, 右前, 左後, 右後]。対角の脚を同位相で振る
      const swing = Math.min(0.6, a.body.speed * 0.25);
      mesh.legs.forEach((l, i) => (l.rotation.z = Math.sin(phase + (i === 0 || i === 3 ? 0 : Math.PI)) * swing));
      mesh.tail.rotation.x = Math.sin(sim.time * 1.5 + phase * 0.2) * 0.25;
      if (a.id === selectedId) selected = a;
    }

    if (selected) {
      const s = selected.profile.senses;
      const fov = (s.fovDeg * Math.PI) / 180;
      this.visionCone.geometry.dispose();
      this.visionCone.geometry = this.visionFan(sim, selected, fov, s.visionRange);
      this.visionCone.position.set(0, 0.03, 0);
      this.visionCone.rotation.y = 0;
      this.visionCone.visible = selected.alive;
      this.selectionRing.position.set(selected.body.pos.x, 0.04, selected.body.pos.z);
      this.selectionRing.visible = true;
      const t = selected.brain.current?.target;
      this.targetMarker.visible = !!t && selected.alive;
      if (t) this.targetMarker.position.set(t.x, 0.05, t.z);
    } else {
      this.visionCone.visible = this.selectionRing.visible = this.targetMarker.visible = false;
    }

    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  /** 遮蔽を反映した視野の扇形 (ワールド座標)。実際の知覚と同じ判定で切り取る。 */
  private visionFan(sim: Simulation, a: Agent, fov: number, range: number): THREE.BufferGeometry {
    const n = 64;
    const o = a.body.pos;
    const pts = [o.x, 0, o.z];
    for (let i = 0; i <= n; i++) {
      const ang = a.body.heading - fov / 2 + (fov * i) / n;
      const d = sim.world.rayDistance(o, ang, range);
      pts.push(o.x + Math.cos(ang) * d, 0, o.z + Math.sin(ang) * d);
    }
    const idx: number[] = [];
    for (let i = 1; i <= n; i++) idx.push(0, i, i + 1);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    g.setIndex(idx);
    return g;
  }

  private pick(e: PointerEvent): void {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    for (const [id, m] of this.agentMeshes) {
      if (this.raycaster.intersectObject(m.root, true).length > 0) {
        this.onPick(id);
        return;
      }
    }
  }

  private disposeGroup(g: THREE.Group): void {
    g.traverse((o) => {
      if (o instanceof THREE.Mesh) o.geometry.dispose();
    });
    g.clear();
  }
}
