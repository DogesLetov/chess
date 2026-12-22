// Pointer and keyboard input.
//
// One gesture, two meanings: press on one of your own pieces and you are
// pulling a slingshot; press anywhere else and you are orbiting the camera.
// Two fingers always win and switch to pinch-zoom plus pan.

import { SHOT } from './config.js';

const ORBIT_X = 0.0062;
const ORBIT_Y = 0.005;
/** Wheel ticks while pulling nudge the power by this much per delta unit. */
const POWER_WHEEL = 0.0012;

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

export class Input {
  constructor(canvas, stage, hooks) {
    this.canvas = canvas;
    this.stage = stage;
    this.hooks = hooks;
    this.pointers = new Map();
    this.mode = null;
    this.origin = null;
    this.grabbed = null;
    this.last = { x: 0, y: 0 };
    this.lastDrag = null;
    this.powerBias = 0;
    this.pinchDist = 0;
    this.pinchMid = { x: 0, y: 0 };

    this._onDown = (e) => this._pointerDown(e);
    this._onMove = (e) => this._pointerMove(e);
    this._onUp = (e) => this._pointerUp(e);
    this._onWheel = (e) => {
      e.preventDefault();
      // While a pull is held the wheel fine-tunes its power instead of zooming.
      if (this.mode === 'aim') {
        const step = e.deltaMode === 1 ? 16 : 1; // line-mode wheels send ticks, not pixels
        this.powerBias = Math.max(-1, Math.min(1, this.powerBias - e.deltaY * POWER_WHEEL * step));
        this._reemitDrag();
        return;
      }
      this.stage.zoomBy(e.deltaY);
    };
    this._onKey = (e) => this._key(e);
    this._onBlur = () => this.cancel();
    this._onContext = (e) => e.preventDefault();

    canvas.addEventListener('pointerdown', this._onDown);
    canvas.addEventListener('pointermove', this._onMove);
    canvas.addEventListener('pointerup', this._onUp);
    canvas.addEventListener('pointercancel', this._onUp);
    canvas.addEventListener('wheel', this._onWheel, { passive: false });
    canvas.addEventListener('contextmenu', this._onContext);
    window.addEventListener('keydown', this._onKey);
    window.addEventListener('blur', this._onBlur);
  }

  _pointerDown(e) {
    // The right button never grabs and never orbits: it only drops a pull.
    if (e.button === 2) {
      if (this.mode === 'aim') this._cancelAim();
      return;
    }

    this.canvas.setPointerCapture?.(e.pointerId);
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (this.pointers.size === 2) {
      this._beginPinch();
      return;
    }
    if (this.pointers.size > 2) return;

    const piece = this.hooks.pickPiece(e.clientX, e.clientY);
    if (piece) {
      this.mode = 'aim';
      this.grabbed = piece;
      this.powerBias = 0;
      this.lastDrag = null;
      this.origin = this.stage.boardPoint(e.clientX, e.clientY, 0) ?? { x: piece.x, z: piece.z };
      this.canvas.classList.add('is-aiming');
      this.hooks.onGrab?.(piece);
    } else {
      this.mode = 'orbit';
      this.last = { x: e.clientX, y: e.clientY };
      this.canvas.classList.add('is-grabbing');
    }
  }

  _pointerMove(e) {
    const tracked = this.pointers.get(e.pointerId);
    if (tracked) {
      tracked.x = e.clientX;
      tracked.y = e.clientY;
    }

    if (this.mode === 'pinch') {
      this._updatePinch();
      return;
    }

    if (this.mode === 'orbit') {
      this.stage.orbitBy((e.clientX - this.last.x) * ORBIT_X, -(e.clientY - this.last.y) * ORBIT_Y);
      this.last = { x: e.clientX, y: e.clientY };
      return;
    }

    if (this.mode === 'aim') {
      const current = this.stage.boardPoint(e.clientX, e.clientY, 0);
      if (!current || !this.origin) return;
      const dx = current.x - this.origin.x;
      const dz = current.z - this.origin.z;
      const pull = Math.hypot(dx, dz);
      this.lastDrag = { dirX: -dx, dirZ: -dz, pull };
      this.hooks.onDrag?.({
        dirX: -dx,
        dirZ: -dz,
        pull,
        power: clamp01(Math.min(1, pull / SHOT.maxPull) + this.powerBias),
      });
      return;
    }

    // Idle hover: only worth raycasting when nothing is being dragged.
    if (e.pointerType === 'mouse' && this.pointers.size === 0) {
      this.canvas.style.cursor = this.hooks.pickPiece(e.clientX, e.clientY) ? 'pointer' : '';
    }
  }

  _pointerUp(e) {
    this.pointers.delete(e.pointerId);
    this.canvas.releasePointerCapture?.(e.pointerId);

    if (this.mode === 'aim') {
      this.hooks.onRelease?.();
      this.canvas.classList.remove('is-aiming');
      this.lastDrag = null;
      this.powerBias = 0;
    }
    if (this.mode === 'orbit') this.canvas.classList.remove('is-grabbing');

    if (this.pointers.size === 0) {
      this.mode = null;
      this.grabbed = null;
      this.origin = null;
    } else if (this.pointers.size === 1) {
      // One finger left after a pinch: fall back to orbiting from there.
      const [p] = this.pointers.values();
      this.mode = 'orbit';
      this.last = { x: p.x, y: p.y };
    }
  }

  _beginPinch() {
    if (this.mode === 'aim') {
      this.hooks.onCancel?.();
      this.canvas.classList.remove('is-aiming');
    }
    this.mode = 'pinch';
    const [a, b] = this.pointers.values();
    this.pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
    this.pinchMid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  }

  _updatePinch() {
    if (this.pointers.size < 2) return;
    const [a, b] = this.pointers.values();
    const dist = Math.hypot(a.x - b.x, a.y - b.y);
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    if (this.pinchDist > 0) this.stage.zoomBy((this.pinchDist - dist) * 2.6);
    this.stage.orbitBy((mid.x - this.pinchMid.x) * ORBIT_X, -(mid.y - this.pinchMid.y) * ORBIT_Y);
    this.pinchDist = dist;
    this.pinchMid = mid;
  }

  /** Re-send the held direction with the wheel-adjusted power. */
  _reemitDrag() {
    if (!this.lastDrag) return;
    const { dirX, dirZ, pull } = this.lastDrag;
    this.hooks.onDrag?.({
      dirX,
      dirZ,
      pull,
      power: clamp01(Math.min(1, pull / SHOT.maxPull) + this.powerBias),
    });
  }

  _cancelAim() {
    this.hooks.onCancel?.();
    this.canvas.classList.remove('is-aiming');
    this.grabbed = null;
    this.origin = null;
    this.lastDrag = null;
    this.powerBias = 0;
    if (this.pointers.size === 0) this.mode = null;
  }

  /** Drop an in-progress pull without firing (second finger, window blur…). */
  cancel() {
    if (this.mode === 'aim') this._cancelAim();
    this.canvas.classList.remove('is-grabbing');
    this.pointers.clear();
    this.mode = null;
    this.grabbed = null;
    this.origin = null;
    this.lastDrag = null;
    this.powerBias = 0;
  }

  _key(e) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const handlers = {
      Escape: this.hooks.onEscape,
      KeyR: this.hooks.onRestart,
      KeyH: this.hooks.onHelp,
      KeyC: this.hooks.onFlipCamera,
      KeyM: this.hooks.onToggleSound,
    };
    const fn = handlers[e.code];
    if (fn) {
      e.preventDefault();
      fn();
    }
  }

  dispose() {
    this.canvas.removeEventListener('pointerdown', this._onDown);
    this.canvas.removeEventListener('pointermove', this._onMove);
    this.canvas.removeEventListener('pointerup', this._onUp);
    this.canvas.removeEventListener('pointercancel', this._onUp);
    this.canvas.removeEventListener('wheel', this._onWheel);
    this.canvas.removeEventListener('contextmenu', this._onContext);
    window.removeEventListener('keydown', this._onKey);
    window.removeEventListener('blur', this._onBlur);
  }
}
