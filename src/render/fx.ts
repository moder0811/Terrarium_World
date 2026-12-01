import * as THREE from 'three';
import { CELL_SIZE, RADIUS } from '../sim/types.ts';

const DISC_R = RADIUS * CELL_SIZE; // 地面圓盤半徑（世界單位）
import { GLOBE_CY, GLOBE_R } from './props.ts';

// Rain：球內的雨絲。只是畫面效果，雨量由模擬決定。
export class Rain {
  mesh: THREE.LineSegments;
  private pos: Float32Array;
  private n = 1400;
  intensity = 0;

  constructor() {
    this.pos = new Float32Array(this.n * 6);
    for (let k = 0; k < this.n; k++) this.respawn(k, true);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    this.mesh = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: '#b8c8d8', transparent: true, opacity: 0.45 }));
    this.mesh.frustumCulled = false;
  }

  private respawn(k: number, anyY: boolean) {
    const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * (DISC_R - 1);
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    const top = GLOBE_CY + Math.sqrt(Math.max(0, GLOBE_R * GLOBE_R - x * x - z * z)) - 1;
    const y = anyY ? Math.random() * top : top;
    this.pos.set([x, y, z, x + 0.05, y + 0.6, z], k * 6);
  }

  update(dt: number): void {
    this.mesh.visible = this.intensity > 0;
    if (!this.mesh.visible) return;
    const active = Math.floor(this.n * Math.min(1, this.intensity / 15));
    this.mesh.geometry.setDrawRange(0, active * 2);
    for (let k = 0; k < active; k++) {
      const o = k * 6;
      this.pos[o + 1] -= dt * 38; this.pos[o + 4] -= dt * 38;
      if (this.pos[o + 1] < -1) this.respawn(k, false);
    }
    this.mesh.geometry.attributes.position.needsUpdate = true;
  }
}

// Snow：雪花玻璃球的雪。平常靜靜鋪在地上；搖晃時被捲起來在球裡打轉，再慢慢落下。
export class Snow {
  points: THREE.Points;
  private n = 900;
  private pos: Float32Array;
  private vel: Float32Array;
  private rest: Float32Array;      // 每片雪的落地高度
  private groundY: (x: number, z: number) => number;

  constructor(groundY: (x: number, z: number) => number) {
    this.groundY = groundY;
    this.pos = new Float32Array(this.n * 3); this.vel = new Float32Array(this.n * 3); this.rest = new Float32Array(this.n);
    for (let k = 0; k < this.n; k++) {
      const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * (DISC_R - 0.5);
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      this.rest[k] = groundY(x, z) + 0.03;
      this.pos.set([x, this.rest[k], z], k * 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    this.points = new THREE.Points(g, new THREE.PointsMaterial({ color: '#ffffff', size: 0.16, sizeAttenuation: true, transparent: true, opacity: 0.9, map: flakeTexture(), depthWrite: false }));
    this.points.frustumCulled = false;
  }

  // shake：把雪捲起來。力道向上、帶一點旋轉。
  shake(): void {
    for (let k = 0; k < this.n; k++) {
      const x = this.pos[k * 3], z = this.pos[k * 3 + 2];
      this.vel[k * 3] = -z * 0.35 + (Math.random() - 0.5) * 4;
      this.vel[k * 3 + 1] = 10 + Math.random() * 22;
      this.vel[k * 3 + 2] = x * 0.35 + (Math.random() - 0.5) * 4;
    }
  }

  update(dt: number): void {
    const p = this.pos, v = this.vel;
    let moving = false;
    for (let k = 0; k < this.n; k++) {
      const o = k * 3;
      if (v[o] === 0 && v[o + 1] === 0 && v[o + 2] === 0) continue;
      moving = true;
      // 在水裡一樣的阻力：速度每秒衰減，最後以很慢的終端速度飄落
      const drag = Math.exp(-dt * 1.6);
      v[o] *= drag; v[o + 2] *= drag;
      v[o + 1] = v[o + 1] * drag - dt * 1.2;
      if (v[o + 1] < -0.9) v[o + 1] = -0.9;
      p[o] += v[o] * dt; p[o + 1] += v[o + 1] * dt; p[o + 2] += v[o + 2] * dt;
      // 碰到玻璃就推回球內
      const dx = p[o], dy = p[o + 1] - GLOBE_CY, dz = p[o + 2];
      const d = Math.hypot(dx, dy, dz), lim = GLOBE_R - 0.6;
      if (d > lim) { const s = lim / d; p[o] = dx * s; p[o + 1] = GLOBE_CY + dy * s; p[o + 2] = dz * s; }
      const rr = Math.hypot(p[o], p[o + 2]);
      if (rr > DISC_R - 0.5) { const s = (DISC_R - 0.5) / rr; p[o] *= s; p[o + 2] *= s; }
      const gy = this.groundY(p[o], p[o + 2]) + 0.03;
      if (p[o + 1] <= gy && v[o + 1] < 0) { p[o + 1] = gy; v[o] = v[o + 1] = v[o + 2] = 0; this.rest[k] = gy; }
    }
    if (moving) this.points.geometry.attributes.position.needsUpdate = true;
  }
}

function flakeTexture(): THREE.Texture {
  const cv = document.createElement('canvas'); cv.width = cv.height = 32;
  const g = cv.getContext('2d')!;
  const gr = g.createRadialGradient(16, 16, 0, 16, 16, 16);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.5, 'rgba(255,255,255,0.6)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 32, 32);
  return new THREE.CanvasTexture(cv);
}
