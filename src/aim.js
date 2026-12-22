// Everything drawn while the player is pulling back: the grabbed-piece halo,
// legal destination squares (hybrid mode), the direction arrow and the dotted
// predicted trajectory.

import * as THREE from 'three';
import { predictPath } from './sim.js';
import { sparkTexture } from './effects.js';

const MAX_DOTS = 46;
const MAX_LEGAL = 32;

const COLOR_QUIET = new THREE.Color(0x7fd6a2);
const COLOR_CAPTURE = new THREE.Color(0xff9d76);
const COLOR_ARROW = new THREE.Color(0xffd79a);
const COLOR_DANGER = new THREE.Color(0xff7a5c);

export class Aim {
  constructor(scene) {
    this.scene = scene;
    this.group = new THREE.Group();
    this.group.visible = false;
    scene.add(this.group);
    this.disposables = [];

    // --- selection halo -----------------------------------------------------
    const haloGeo = new THREE.RingGeometry(0.33, 0.42, 44);
    haloGeo.rotateX(-Math.PI / 2);
    const haloMat = new THREE.MeshBasicMaterial({
      color: 0xffd79a,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.halo = new THREE.Mesh(haloGeo, haloMat);
    this.halo.position.y = 0.018;
    this.halo.renderOrder = 5;
    this.group.add(this.halo);
    this.disposables.push(haloGeo, haloMat);

    // --- direction arrow ----------------------------------------------------
    const shaftGeo = new THREE.BoxGeometry(0.062, 0.016, 1);
    const headGeo = new THREE.ConeGeometry(0.125, 0.3, 16);
    headGeo.rotateX(Math.PI / 2);
    const arrowMat = new THREE.MeshBasicMaterial({
      color: COLOR_ARROW,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.arrow = new THREE.Group();
    this.shaft = new THREE.Mesh(shaftGeo, arrowMat);
    this.head = new THREE.Mesh(headGeo, arrowMat);
    this.shaft.renderOrder = 5;
    this.head.renderOrder = 5;
    this.arrow.add(this.shaft, this.head);
    this.arrow.position.y = 0.03;
    this.group.add(this.arrow);
    this.disposables.push(shaftGeo, headGeo, arrowMat);

    // --- predicted trajectory ----------------------------------------------
    const dotGeo = new THREE.BufferGeometry();
    this.dotPositions = new Float32Array(MAX_DOTS * 3);
    this.dotColors = new Float32Array(MAX_DOTS * 3);
    dotGeo.setAttribute('position', new THREE.BufferAttribute(this.dotPositions, 3));
    dotGeo.setAttribute('color', new THREE.BufferAttribute(this.dotColors, 3));
    const dotTex = sparkTexture();
    const dotMat = new THREE.PointsMaterial({
      size: 0.13,
      map: dotTex,
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      sizeAttenuation: true,
    });
    this.dots = new THREE.Points(dotGeo, dotMat);
    this.dots.frustumCulled = false;
    this.dots.renderOrder = 5;
    this.dots.visible = false;
    this.group.add(this.dots);
    this.disposables.push(dotGeo, dotTex, dotMat);

    // --- legal destination squares (hybrid) ---------------------------------
    const tileGeo = new THREE.PlaneGeometry(0.88, 0.88);
    tileGeo.rotateX(-Math.PI / 2);
    const tileMat = new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.tiles = new THREE.InstancedMesh(tileGeo, tileMat, MAX_LEGAL);
    this.tiles.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.tiles.count = 0;
    this.tiles.renderOrder = 4;
    this.tiles.frustumCulled = false;
    this.group.add(this.tiles);
    this.disposables.push(tileGeo, tileMat);

    this._matrix = new THREE.Matrix4();
    this._color = new THREE.Color();
    this._time = 0;
    this._active = false;
  }

  /** Highlight every square the grabbed piece may legally be flicked toward. */
  showLegal(targets) {
    const n = Math.min(targets.length, MAX_LEGAL);
    for (let i = 0; i < n; i++) {
      const t = targets[i];
      this._matrix.makeTranslation(t.x, 0.012, t.z);
      this.tiles.setMatrixAt(i, this._matrix);
      this.tiles.setColorAt(i, t.capture ? COLOR_CAPTURE : COLOR_QUIET);
    }
    this.tiles.count = n;
    this.tiles.instanceMatrix.needsUpdate = true;
    if (this.tiles.instanceColor) this.tiles.instanceColor.needsUpdate = true;
  }

  hideLegal() {
    this.tiles.count = 0;
    this.tiles.instanceMatrix.needsUpdate = true;
  }

  /**
   * Draw the pull. `shot` is whatever `game.planShot()` returned; when it is
   * not ok we still show the halo but drop the arrow and the trajectory.
   */
  update(piece, shot, power) {
    this.group.visible = true;
    this._active = true;

    this.halo.position.set(piece.x, 0.018, piece.z);
    const pulse = 1 + Math.sin(this._time * 7) * 0.045;
    this.halo.scale.set(pulse, 1, pulse);

    if (!shot || !shot.ok) {
      this.arrow.visible = false;
      this.dots.visible = false;
      return;
    }

    this.arrow.visible = true;
    this.arrow.position.set(piece.x, 0.03, piece.z);
    this.arrow.rotation.y = Math.atan2(shot.dirX, shot.dirZ);

    const length = 0.42 + power * 1.5;
    this.shaft.scale.z = length;
    this.shaft.position.z = length / 2 + 0.18;
    this.head.position.z = length + 0.18 + 0.13;

    const danger = power > 0.86;
    this.shaft.material.color.copy(danger ? COLOR_DANGER : COLOR_ARROW);
    this.head.material.color.copy(danger ? COLOR_DANGER : COLOR_ARROW);

    const { points, offBoard } = predictPath(piece.x, piece.z, shot.dirX, shot.dirZ, shot.speed, MAX_DOTS);
    for (let i = 0; i < points.length; i++) {
      const p = points[i];
      const i3 = i * 3;
      this.dotPositions[i3] = p.x;
      this.dotPositions[i3 + 1] = 0.035;
      this.dotPositions[i3 + 2] = p.z;
      const fade = 1 - i / points.length;
      const c = p.offBoard || (offBoard && i === points.length - 1) ? COLOR_DANGER : COLOR_ARROW;
      this.dotColors[i3] = c.r * fade;
      this.dotColors[i3 + 1] = c.g * fade;
      this.dotColors[i3 + 2] = c.b * fade;
    }
    this.dots.geometry.setDrawRange(0, points.length);
    this.dots.geometry.attributes.position.needsUpdate = true;
    this.dots.geometry.attributes.color.needsUpdate = true;
    this.dots.visible = points.length > 1;
  }

  /** Advance the halo pulse; call every frame whether aiming or not. */
  tick(dt) {
    this._time += dt;
  }

  clear() {
    this.group.visible = false;
    this._active = false;
    this.arrow.visible = false;
    this.dots.visible = false;
    this.tiles.count = 0;
  }

  get active() {
    return this._active;
  }

  dispose() {
    for (const d of this.disposables) d.dispose();
    this.tiles.dispose();
    this.scene.remove(this.group);
  }
}
