// Impact feedback: expanding rings on the board plus an additive dust burst.
// Both are pooled — a shot can trigger a dozen collisions in quick succession
// and allocating per hit would stutter exactly when things get hectic.

import * as THREE from 'three';

const RING_POOL = 14;
const MAX_PARTICLES = 280;
const GRAVITY = -9.5;

export function sparkTexture() {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.35, 'rgba(255,236,200,0.75)');
  g.addColorStop(1, 'rgba(255,200,140,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class Effects {
  constructor(scene) {
    this.scene = scene;
    this.disposables = [];

    const ringGeo = new THREE.RingGeometry(0.66, 1, 44);
    ringGeo.rotateX(-Math.PI / 2);
    this.disposables.push(ringGeo);

    this.rings = [];
    for (let i = 0; i < RING_POOL; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xffd7a1,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      this.disposables.push(mat);
      const mesh = new THREE.Mesh(ringGeo, mat);
      mesh.visible = false;
      mesh.renderOrder = 3;
      mesh.position.y = 0.014;
      scene.add(mesh);
      this.rings.push({ mesh, life: 0, duration: 0.45, from: 0.1, to: 0.6 });
    }
    this.ringCursor = 0;

    this.positions = new Float32Array(MAX_PARTICLES * 3);
    this.colors = new Float32Array(MAX_PARTICLES * 3);
    this.velocities = new Float32Array(MAX_PARTICLES * 3);
    this.lives = new Float32Array(MAX_PARTICLES);
    this.maxLives = new Float32Array(MAX_PARTICLES);
    this.tints = new Float32Array(MAX_PARTICLES * 3);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(this.colors, 3));
    const tex = sparkTexture();
    const mat = new THREE.PointsMaterial({
      size: 0.085,
      map: tex,
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      sizeAttenuation: true,
    });
    this.disposables.push(geo, tex, mat);
    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 4;
    scene.add(this.points);
    this.particleCursor = 0;
  }

  _spawnRing(x, z, from, to, duration, color) {
    const r = this.rings[this.ringCursor];
    this.ringCursor = (this.ringCursor + 1) % this.rings.length;
    r.mesh.position.set(x, 0.014, z);
    r.mesh.material.color.set(color);
    r.mesh.visible = true;
    r.life = 0;
    r.duration = duration;
    r.from = from;
    r.to = to;
  }

  _spawnParticle(x, y, z, vx, vy, vz, life, tint) {
    const i = this.particleCursor;
    this.particleCursor = (this.particleCursor + 1) % MAX_PARTICLES;
    const i3 = i * 3;
    this.positions[i3] = x;
    this.positions[i3 + 1] = y;
    this.positions[i3 + 2] = z;
    this.velocities[i3] = vx;
    this.velocities[i3 + 1] = vy;
    this.velocities[i3 + 2] = vz;
    this.lives[i] = life;
    this.maxLives[i] = life;
    this.tints[i3] = tint[0];
    this.tints[i3 + 1] = tint[1];
    this.tints[i3 + 2] = tint[2];
  }

  burst(x, z, strength, tint = [1, 0.82, 0.6]) {
    const n = Math.round(6 + Math.min(16, strength * 3));
    const spread = 0.9 + Math.min(2.4, strength * 0.5);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + (i % 3) * 0.4;
      const s = spread * (0.35 + ((i * 37) % 10) / 14);
      this._spawnParticle(
        x,
        0.03,
        z,
        Math.cos(a) * s,
        0.7 + ((i * 53) % 10) / 12,
        Math.sin(a) * s,
        0.34 + ((i * 29) % 10) / 26,
        tint,
      );
    }
  }

  impact(x, z, impulse) {
    const strength = Math.min(3, impulse * 0.45);
    this._spawnRing(x, z, 0.12 + strength * 0.05, 0.55 + strength * 0.32, 0.42, 0xffd7a1);
    this.burst(x, z, strength);
  }

  falloff(x, z) {
    const cx = Math.max(-4.4, Math.min(4.4, x));
    const cz = Math.max(-4.4, Math.min(4.4, z));
    this._spawnRing(cx, cz, 0.2, 1.05, 0.55, 0xff9f7a);
    this.burst(cx, cz, 2.2, [1, 0.66, 0.45]);
  }

  sparkle(x, z, tint = [0.95, 0.78, 0.4]) {
    this._spawnRing(x, z, 0.1, 0.42, 0.36, 0xffe0a8);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      this._spawnParticle(x, 0.04, z, Math.cos(a) * 0.5, 0.9, Math.sin(a) * 0.5, 0.4, tint);
    }
  }

  update(dt) {
    for (const r of this.rings) {
      if (!r.mesh.visible) continue;
      r.life += dt;
      const t = r.life / r.duration;
      if (t >= 1) {
        r.mesh.visible = false;
        r.mesh.material.opacity = 0;
        continue;
      }
      const eased = 1 - (1 - t) ** 3;
      const s = r.from + (r.to - r.from) * eased;
      r.mesh.scale.set(s, 1, s);
      r.mesh.material.opacity = (1 - t) * 0.75;
    }

    let anyAlive = false;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      const i3 = i * 3;
      if (this.lives[i] <= 0) {
        if (this.colors[i3] !== 0) {
          this.colors[i3] = 0;
          this.colors[i3 + 1] = 0;
          this.colors[i3 + 2] = 0;
        }
        continue;
      }
      anyAlive = true;
      this.lives[i] -= dt;
      this.velocities[i3 + 1] += GRAVITY * dt;
      const drag = Math.max(0, 1 - 2.4 * dt);
      this.velocities[i3] *= drag;
      this.velocities[i3 + 2] *= drag;
      this.positions[i3] += this.velocities[i3] * dt;
      this.positions[i3 + 1] += this.velocities[i3 + 1] * dt;
      this.positions[i3 + 2] += this.velocities[i3 + 2] * dt;
      if (this.positions[i3 + 1] < 0.01) {
        this.positions[i3 + 1] = 0.01;
        this.velocities[i3 + 1] *= -0.28;
      }
      const f = Math.max(0, this.lives[i] / this.maxLives[i]);
      const fade = f * f;
      this.colors[i3] = this.tints[i3] * fade;
      this.colors[i3 + 1] = this.tints[i3 + 1] * fade;
      this.colors[i3 + 2] = this.tints[i3 + 2] * fade;
    }

    this.points.geometry.attributes.position.needsUpdate = true;
    this.points.geometry.attributes.color.needsUpdate = true;
    this.points.visible = anyAlive;
  }

  reset() {
    this.lives.fill(0);
    this.colors.fill(0);
    for (const r of this.rings) {
      r.mesh.visible = false;
      r.mesh.material.opacity = 0;
    }
    this.points.visible = false;
  }

  dispose() {
    for (const d of this.disposables) d.dispose();
    this.scene.remove(this.points);
    for (const r of this.rings) this.scene.remove(r.mesh);
  }
}
