import * as THREE from 'three';
import { TICKS_PER_DAY, TICKS_PER_YEAR } from '../sim/types.ts';
import { GLOBE_CY } from './props.ts';

// Sky（第 6-3 段）：太陽與月亮的軌跡、季節日照。純畫面，不影響模擬（居民作息仍照時代表的固定時刻）。
// 雪花玻璃球裡的天空是一個小小的發光太陽與月亮，沿著玻璃罩內側的弧線從東邊升起、西邊落下，
// 燈光方向跟著它們走，所以影子的方向與長短和看到的太陽位置一致。
//
// 季節公式：s = sin(2π × (一年的進度 − 1/8))，夏至附近 s = +1、冬至附近 s = −1、春分秋分 s = 0。
// - 日出 = 6 − 1.2s 點、日落 = 18 + 1.2s 點：夏天約 4:48 到 19:12，冬天約 7:12 到 16:48。
// - 正午太陽高度 = 0.75 + 0.2s（以 sin 值表示）：夏天高、影子短；冬天低、影子長。
// 月亮：8 天一個圓缺循環（一年 24 天有 3 個月），晚上從東邊升起，月光是微弱的藍光，滿月最亮。
// 自學關鍵字：solar declination、day length、directional light。

export interface SkyState {
  up: number;       // 太陽高度（0 = 地平線以下，1 = 最高）
  night: number;    // 夜晚程度（0 白天、1 深夜），窗戶亮燈與天光用
  dir: THREE.Vector3; // 太陽光方向（從場景中心指向太陽，長度 1）
}

const ORBIT_R = 24;  // 太陽、月亮離玻璃球中心的距離（玻璃半徑 31，留在罩內）

export class Sky {
  group = new THREE.Group();
  moonLight = new THREE.DirectionalLight('#9fb6ff', 0);
  private sunBall: THREE.Mesh;
  private moonBall: THREE.Mesh;
  private state: SkyState = { up: 0, night: 0, dir: new THREE.Vector3() };

  constructor() {
    this.sunBall = new THREE.Mesh(new THREE.SphereGeometry(0.9, 16, 12), new THREE.MeshBasicMaterial({ color: '#ffe8a8' }));
    this.moonBall = new THREE.Mesh(new THREE.SphereGeometry(0.65, 16, 12), new THREE.MeshBasicMaterial({ color: '#dfe6f2', transparent: true }));
    this.group.add(this.sunBall, this.moonBall, this.moonLight, this.moonLight.target);
  }

  // season：一年的季節值 s（−1 冬 … +1 夏）。
  static season(tick: number): number {
    return Math.sin(2 * Math.PI * ((tick % TICKS_PER_YEAR) / TICKS_PER_YEAR - 0.125));
  }

  // update：依遊戲時刻與季節算出太陽、月亮位置，回傳給場景調燈光用的狀態。
  update(tick: number, minuteOfDay: number): SkyState {
    const s = Sky.season(tick);
    const hour = minuteOfDay / 60;
    const rise = 6 - 1.2 * s, set = 18 + 1.2 * s;
    const peak = 0.75 + 0.2 * s;
    // 白天：a 從 0（日出、東邊）走到 π（日落、西邊）；晚上太陽在地平線下繼續走半圈
    const dayLen = set - rise;
    let a: number, elev: number;
    if (hour >= rise && hour <= set) { a = Math.PI * (hour - rise) / dayLen; elev = Math.sin(a) * peak; }
    else {
      const t = ((hour - set + 24) % 24) / (24 - dayLen);
      a = Math.PI + Math.PI * t; elev = -Math.sin(Math.PI * t) * 0.6;
    }
    const up = Math.max(0, elev);
    // 方向：東 +x → 西 −x（和第 5 階段的太陽同一個方向，早上影子朝 −x）；冬天太陽偏南（往 +z，鏡頭那一側），影子拉長往北
    const dir = this.state.dir.set(Math.cos(a), Math.max(elev, -1), 0.35 + 0.25 * (1 - s)).normalize();
    this.place(this.sunBall, dir);
    this.sunBall.visible = elev > 0.02;
    (this.sunBall.material as THREE.MeshBasicMaterial).color.set('#fff2c8').lerp(new THREE.Color('#ff9a5a'), 1 - Math.min(1, up * 3));

    // 月亮：月相 0 = 新月、0.5 = 滿月；位置大約在太陽的對面，晚上掛在天上
    const day = Math.floor(tick / TICKS_PER_DAY);
    const phase = (day % 8 + minuteOfDay / 1440) / 8;
    const bright = 0.5 - 0.5 * Math.cos(phase * Math.PI * 2);
    const moonDir = new THREE.Vector3(-Math.cos(a), -Math.max(elev, -1) * 0.9 + 0.05, 0.3).normalize();
    this.place(this.moonBall, moonDir);
    this.moonBall.visible = moonDir.y > 0.05 && bright > 0.08;
    (this.moonBall.material as THREE.MeshBasicMaterial).opacity = 0.35 + bright * 0.65;
    this.moonLight.position.copy(moonDir).multiplyScalar(60);
    this.moonLight.intensity = moonDir.y > 0.05 ? bright * 0.45 * Math.min(1, moonDir.y * 4) : 0;

    this.state.up = up;
    this.state.night = 1 - Math.min(1, Math.max(0, (elev + 0.08) * 5));
    return this.state;
  }

  private place(ball: THREE.Mesh, dir: THREE.Vector3): void {
    ball.position.set(dir.x * ORBIT_R, GLOBE_CY + dir.y * ORBIT_R * 0.9, dir.z * ORBIT_R * 0.6);
  }
}
