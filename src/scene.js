// Renderer, camera rig, lighting and the picking helpers the input layer uses.

import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { CAMERA, RENDER, WHITE } from './config.js';

const ORBIT_LERP = 0.14;

export class Stage {
  /** Cheap capability probe: try to get a raw WebGL context on a throwaway
   *  canvas. Returns false on machines where WebGL is disabled (hardware
   *  acceleration off, blocked/blacklisted GPU driver, some RDP/VM setups). */
  static isWebGLAvailable() {
    try {
      const c = document.createElement('canvas');
      return !!(c.getContext('webgl2') || c.getContext('webgl'));
    } catch (e) {
      return false;
    }
  }

  constructor(canvas) {
    this.canvas = canvas;

    // Some machines (remote-desktop / VM GPUs, blocked or blacklisted drivers,
    // "Disable hardware acceleration" flag) cannot create a WebGL context at
    // all; others only refuse the expensive variants. Probe once up front so
    // we can show a friendly message instead of letting THREE.WebGLRenderer
    // throw (and spam the console), then try progressively cheaper configs.
    if (!Stage.isWebGLAvailable()) {
      throw new Error('webgl-unavailable');
    }

    const attempts = [
      { antialias: RENDER.antialias, alpha: true, powerPreference: 'high-performance' },
      { antialias: false, alpha: true, powerPreference: 'default' },
      {},
    ];

    this.renderer = null;
    for (const opts of attempts) {
      try {
        this.renderer = new THREE.WebGLRenderer({ canvas, ...opts });
        break;
      } catch (e) {
        this.renderer = null;
      }
    }
    if (!this.renderer) {
      throw new Error('webgl-unavailable');
    }
    /** True when the renderer came up on a fallback config (no AA/HW hints). */
    this.degraded = this.renderer.capabilities.isWebGL2 === false;
    this.renderer.setPixelRatio(this._pixelRatio());
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;

    this.scene = new THREE.Scene();
    // Matches the CSS backdrop so the table fades into the page instead of
    // ending in a hard disc edge.
    this.scene.fog = new THREE.Fog(0x10151f, 21, 52);

    this.camera = new THREE.PerspectiveCamera(CAMERA.fov, 1, 0.1, 200);

    this.target = new THREE.Vector3(0, CAMERA.targetY, 0);
    this.orbit = { theta: 0, phi: CAMERA.phi, radius: CAMERA.radius };
    this.goal = { ...this.orbit };

    this.shakeAmount = 0;
    this.roll = 0;
    this._shakeOffset = new THREE.Vector3();

    this.raycaster = new THREE.Raycaster();
    this._ndc = new THREE.Vector2();
    this._hit = new THREE.Vector3();

    this._setupEnvironment();
    this._setupLights();
    this.resize();

    this._onResize = () => this.resize();
    window.addEventListener('resize', this._onResize);
  }

  _setupEnvironment() {
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const room = new RoomEnvironment();
    this.envMap = pmrem.fromScene(room, 0.04).texture;
    this.scene.environment = this.envMap;
    this.scene.environmentIntensity = 0.5;
    room.dispose();
    pmrem.dispose();
  }

  _setupLights() {
    this.scene.add(new THREE.HemisphereLight(0x9db4d8, 0x2a2018, 0.55));

    const key = new THREE.DirectionalLight(0xfff1de, 2.5);
    key.position.set(5.5, 9.5, 6.5);
    key.castShadow = true;
    key.shadow.mapSize.set(RENDER.shadowMapSize, RENDER.shadowMapSize);
    key.shadow.camera.near = 1;
    key.shadow.camera.far = 32;
    key.shadow.camera.left = -RENDER.shadowExtent;
    key.shadow.camera.right = RENDER.shadowExtent;
    key.shadow.camera.top = RENDER.shadowExtent;
    key.shadow.camera.bottom = -RENDER.shadowExtent;
    key.shadow.bias = -0.0006;
    key.shadow.normalBias = 0.022;
    this.scene.add(key);
    this.keyLight = key;

    const fill = new THREE.DirectionalLight(0x86a9ff, 0.6);
    fill.position.set(-7.5, 5, -6.5);
    this.scene.add(fill);

    const rim = new THREE.DirectionalLight(0xffcf9a, 0.9);
    rim.position.set(-2, 4.5, -10);
    this.scene.add(rim);
  }

  /** Device pixel ratio clamped to the configured ceiling. On a HiDPI panel
   *  this is the single biggest GPU-memory lever we have. */
  _pixelRatio() {
    return Math.min(window.devicePixelRatio || 1, RENDER.maxPixelRatio);
  }

  resize() {
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    this.renderer.setPixelRatio(this._pixelRatio());
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / Math.max(1, h);
    // Pull back a little on tall/narrow screens so the whole board stays in view.
    const narrow = Math.min(1.35, Math.max(1, 1.55 / Math.max(0.6, this.camera.aspect)));
    this.camera.fov = CAMERA.fov * narrow;
    this.camera.updateProjectionMatrix();
    this.width = w;
    this.height = h;
  }

  // --- camera ---------------------------------------------------------------

  /** Snap straight to a side: white looks down -Z, black looks down +Z. */
  faceSide(color, instant = false) {
    this.goal.theta = color === WHITE ? 0 : Math.PI;
    if (instant) {
      this.orbit.theta = this.goal.theta;
      this.orbit.phi = this.goal.phi;
      this.orbit.radius = this.goal.radius;
    }
  }

  orbitBy(dTheta, dPhi) {
    this.goal.theta -= dTheta;
    this.goal.phi = THREE.MathUtils.clamp(this.goal.phi + dPhi, CAMERA.minPhi, CAMERA.maxPhi);
  }

  zoomBy(delta) {
    const factor = Math.exp(delta * 0.0012);
    this.goal.radius = THREE.MathUtils.clamp(this.goal.radius * factor, CAMERA.minRadius, CAMERA.maxRadius);
  }

  resetView() {
    this.goal.phi = CAMERA.phi;
    this.goal.radius = CAMERA.radius;
  }

  shake(amount) {
    this.shakeAmount = Math.min(1, this.shakeAmount + amount);
  }

  _updateCamera() {
    // Shortest-way-around interpolation so a white->black flip never spins
    // the long way through a full circle.
    const dTheta = ((this.goal.theta - this.orbit.theta + Math.PI) % (Math.PI * 2)) - Math.PI;
    this.orbit.theta += dTheta * ORBIT_LERP;
    this.orbit.phi += (this.goal.phi - this.orbit.phi) * ORBIT_LERP;
    this.orbit.radius += (this.goal.radius - this.orbit.radius) * ORBIT_LERP;

    const { theta, phi, radius } = this.orbit;
    const sinPhi = Math.sin(phi);
    this.camera.position.set(
      this.target.x + radius * sinPhi * Math.sin(theta),
      this.target.y + radius * Math.cos(phi),
      this.target.z + radius * sinPhi * Math.cos(theta),
    );

    if (this.shakeAmount > 0.001) {
      const s = this.shakeAmount * 0.22;
      this._shakeOffset.set(
        (Math.random() - 0.5) * s,
        (Math.random() - 0.5) * s,
        (Math.random() - 0.5) * s,
      );
      this.camera.position.add(this._shakeOffset);
      this.roll = (Math.random() - 0.5) * this.shakeAmount * 0.03;
      this.shakeAmount *= 0.86;
    } else {
      this.shakeAmount = 0;
      this.roll = 0;
    }

    this.camera.lookAt(this.target);
    // lookAt() overwrites the whole orientation, so the shake roll has to be
    // applied on top of it rather than before.
    if (this.roll) this.camera.rotateZ(this.roll);
  }

  render() {
    this._updateCamera();
    this.renderer.render(this.scene, this.camera);
  }

  // --- picking --------------------------------------------------------------

  _pointerNdc(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    this._ndc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    return this._ndc;
  }

  /** World point where the pointer ray crosses a horizontal plane. */
  boardPoint(clientX, clientY, planeY = 0) {
    this.raycaster.setFromCamera(this._pointerNdc(clientX, clientY), this.camera);
    const { origin, direction } = this.raycaster.ray;
    if (Math.abs(direction.y) < 1e-5) return null;
    const t = (planeY - origin.y) / direction.y;
    if (t <= 0) return null;
    this.raycaster.ray.at(t, this._hit);
    return { x: this._hit.x, z: this._hit.z };
  }

  pick(objects, clientX, clientY) {
    this.raycaster.setFromCamera(this._pointerNdc(clientX, clientY), this.camera);
    const hits = this.raycaster.intersectObjects(objects, false);
    return hits.length ? hits[0] : null;
  }

  dispose() {
    window.removeEventListener('resize', this._onResize);
    this.envMap?.dispose();
    this.renderer.dispose();
  }
}
