import * as THREE from 'three';
import type { Species } from '../core/types';

/** 簡素なプリミティブで組んだ個体モデル。ローカル +x が前方。 */
export interface AgentMesh {
  root: THREE.Group;
  legs: THREE.Object3D[];
  tail: THREE.Object3D;
  /** (B1) 頭部。首の位置を軸に、実際の頭の向きだけ回す (見た目の演出はしない) */
  head: THREE.Object3D;
  setDimmed(d: boolean): void;
}

const mat = (color: number) => new THREE.MeshStandardMaterial({ color, roughness: 0.8 });

function ellipsoid(rx: number, ry: number, rz: number, m: THREE.Material): THREE.Mesh {
  const g = new THREE.SphereGeometry(1, 20, 14);
  g.scale(rx, ry, rz);
  const mesh = new THREE.Mesh(g, m);
  mesh.castShadow = true;
  return mesh;
}

function leg(len: number, r: number, m: THREE.Material): THREE.Group {
  const pivot = new THREE.Group();
  const g = new THREE.CylinderGeometry(r, r * 0.8, len, 8);
  g.translate(0, -len / 2, 0);
  const mesh = new THREE.Mesh(g, m);
  mesh.castShadow = true;
  pivot.add(mesh);
  return pivot;
}

export function createAgentMesh(species: Species): AgentMesh {
  const root = new THREE.Group();
  const mats: THREE.MeshStandardMaterial[] = [];
  const m = (c: number) => {
    const x = mat(c);
    mats.push(x);
    return x;
  };
  const legs: THREE.Object3D[] = [];
  let tail: THREE.Object3D;
  // 首の位置 (体の前寄り) を軸に回る頭部。頭・顔・耳はこの中に置く
  const neck = new THREE.Group();
  root.add(neck);
  const onHead = (mesh: THREE.Object3D, x: number, y: number, z: number) => {
    mesh.position.set(x - neck.position.x, y, z);
    neck.add(mesh);
  };

  if (species === 'monkey') {
    const fur = m(0x8b5a2b);
    const skin = m(0xe0b890);
    const body = ellipsoid(0.32, 0.28, 0.22, fur);
    body.position.y = 0.55;
    root.add(body);
    neck.position.x = 0.24;
    onHead(ellipsoid(0.17, 0.16, 0.16, fur), 0.3, 0.82, 0);
    onHead(ellipsoid(0.06, 0.11, 0.12, skin), 0.43, 0.8, 0);
    for (const s of [-1, 1]) onHead(ellipsoid(0.03, 0.06, 0.05, skin), 0.28, 0.86, s * 0.17);
    // 前肢は長め、後肢は短め
    for (const [x, z, l] of [[0.18, 0.14, 0.5], [0.18, -0.14, 0.5], [-0.18, 0.14, 0.38], [-0.18, -0.14, 0.38]] as const) {
      const p = leg(l, 0.045, fur);
      p.position.set(x, 0.5, z);
      root.add(p);
      legs.push(p);
    }
    const tailPivot = new THREE.Group();
    const tg = new THREE.CylinderGeometry(0.025, 0.035, 0.7, 8);
    tg.translate(0, 0.35, 0);
    const tm = new THREE.Mesh(tg, fur);
    tailPivot.add(tm);
    tailPivot.position.set(-0.3, 0.55, 0);
    tailPivot.rotation.z = 1.0;
    root.add(tailPivot);
    tail = tailPivot;
  } else {
    const fur = m(0x7c7f8f);
    const light = m(0xd8d8e0);
    const body = ellipsoid(0.34, 0.16, 0.15, fur);
    body.position.y = 0.36;
    root.add(body);
    neck.position.x = 0.3;
    onHead(ellipsoid(0.13, 0.12, 0.13, fur), 0.38, 0.5, 0);
    onHead(ellipsoid(0.05, 0.04, 0.06, light), 0.5, 0.47, 0);
    for (const s of [-1, 1]) onHead(new THREE.Mesh(new THREE.ConeGeometry(0.045, 0.1, 4), fur), 0.36, 0.64, s * 0.07);
    for (const [x, z] of [[0.22, 0.09], [0.22, -0.09], [-0.22, 0.09], [-0.22, -0.09]] as const) {
      const p = leg(0.3, 0.035, fur);
      p.position.set(x, 0.32, z);
      root.add(p);
      legs.push(p);
    }
    const tailPivot = new THREE.Group();
    const tg = new THREE.CylinderGeometry(0.018, 0.025, 0.5, 8);
    tg.translate(0, 0.25, 0);
    tailPivot.add(new THREE.Mesh(tg, fur));
    tailPivot.position.set(-0.32, 0.4, 0);
    tailPivot.rotation.z = 0.5;
    root.add(tailPivot);
    tail = tailPivot;
  }

  return {
    root,
    legs,
    tail,
    head: neck,
    setDimmed(d: boolean) {
      for (const x of mats) {
        x.transparent = d;
        x.opacity = d ? 0.35 : 1;
      }
    },
  };
}
