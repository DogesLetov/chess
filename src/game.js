// Headless game state machine.
//
// Knows nothing about Three.js. It owns the simulation world, the turn order
// and the win conditions, and reports everything through an event stream. The
// renderer, the input handler and the HUD are all consumers of that stream,
// which is also what a future p2p transport would sit on: send `fire()`'s
// arguments over the wire and both peers run the identical deterministic sim.

import { MODES, MODE_INFO, WHITE, BLACK, SIM, SHOT, SETTLE } from './config.js';
import {
  createWorld,
  makePiece,
  addPiece,
  step,
  isAtRest,
  applyShot,
  speedForDistance,
  distanceForSpeed,
  computeSnapTargets,
  squareOf,
  squareCenter,
  serializeWorld,
  deserializeWorld,
} from './sim.js';
import { positionFromPieces, flickTargets, squareOf as chessSquareOf } from './rules.js';

export const PHASE = {
  AIM: 'aim',
  RESOLVE: 'resolve',
  SETTLE: 'settle',
  OVER: 'over',
};

const BACK_RANK = ['rook', 'knight', 'bishop', 'queen', 'king', 'bishop', 'knight', 'rook'];
const RANK_OF = { [WHITE]: { back: 0, pawn: 1 }, [BLACK]: { back: 7, pawn: 6 } };

const lerp = (a, b, t) => a + (b - a) * t;
const clamp01 = (t) => (t < 0 ? 0 : t > 1 ? 1 : t);
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
/** Explicit product rather than `** 2`: exponentiation is implementation
 *  approximated, and networked peers must agree bit for bit. */
const sq = (v) => v * v;

const gcd = (a, b) => (b === 0 ? a : gcd(b, a % b));

/** Reduces a square delta to the unit step of the ray it belongs to, so that
 *  d2/d3/d4 all collapse onto one key while a knight's jumps stay distinct. */
function rayKey(dFile, dRank) {
  const g = gcd(Math.abs(dFile), Math.abs(dRank));
  return g === 0 ? `${dFile},${dRank}` : `${dFile / g},${dRank / g}`;
}

export class Game {
  constructor({ mode = MODES.CHAPAEV, onEvent = () => {}, setup = true } = {}) {
    this.mode = mode;
    this.onEvent = onEvent;
    // `setup: false` is for rehydrating a serialized game, which overwrites
    // every field straight after and must not broadcast a spurious reset.
    this.reset({ silent: !setup });
  }

  emit(event) {
    this.onEvent({ ...event, game: this });
  }

  get rules() {
    return MODE_INFO[this.mode];
  }

  reset({ silent = false } = {}) {
    this.world = createWorld();
    this.turn = WHITE;
    this.phase = PHASE.AIM;
    this.winner = null;
    this.endReason = null;
    this.shots = { [WHITE]: 0, [BLACK]: 0 };
    this.knockouts = { [WHITE]: 0, [BLACK]: 0 };
    this.captured = { [WHITE]: [], [BLACK]: [] };

    this._resolveTime = 0;
    this._accumulator = 0;
    this._settleTime = 0;
    this._snap = null;
    this._shotKnockouts = 0;

    let id = 0;
    for (const color of [WHITE, BLACK]) {
      const { back, pawn } = RANK_OF[color];
      BACK_RANK.forEach((type, file) => {
        const c = squareCenter(file, back);
        addPiece(this.world, makePiece({ id: id++, color, type, x: c.x, z: c.z }));
      });
      for (let file = 0; file < 8; file++) {
        const c = squareCenter(file, pawn);
        addPiece(this.world, makePiece({ id: id++, color, type: 'pawn', x: c.x, z: c.z }));
      }
    }

    if (silent) return;
    this.emit({ type: 'reset' });
    this.emit({ type: 'phase', phase: this.phase });
    this.emit({ type: 'turn', color: this.turn });
  }

  // --- queries -------------------------------------------------------------

  /** Alive pieces; omit `color` to get both armies. */
  alive(color) {
    return this.world.pieces.filter((p) => !p.dead && (color === undefined || p.color === color));
  }

  counts() {
    return { [WHITE]: this.alive(WHITE).length, [BLACK]: this.alive(BLACK).length };
  }

  canAct() {
    return this.phase === PHASE.AIM && this.selectable().length > 0;
  }

  /** Pieces the current player is allowed to grab right now. */
  selectable() {
    if (this.phase !== PHASE.AIM) return [];
    const mine = this.alive(this.turn);
    if (!this.rules.snapToSquares) return mine;
    const pos = this.chessPosition();
    return mine.filter((p) => this.targetsFor(p, pos).length > 0);
  }

  chessPosition() {
    return positionFromPieces(this.alive(), this.turn);
  }

  /** Legal flick destinations for one piece, with world-space details. */
  targetsFor(piece, pos = this.chessPosition()) {
    if (!this.rules.snapToSquares) return [];
    const square = squareOf(piece.x, piece.z);
    if (!square) return [];
    const from = chessSquareOf(square.file, square.rank);
    const here = { x: piece.x, z: piece.z };
    return flickTargets(pos, from).map((t) => {
      const c = squareCenter(t.file, t.rank);
      return {
        file: t.file,
        rank: t.rank,
        x: c.x,
        z: c.z,
        capture: t.capture,
        distance: Math.hypot(c.x - here.x, c.z - here.z),
      };
    });
  }

  stats() {
    return {
      turn: this.turn,
      phase: this.phase,
      counts: this.counts(),
      shots: { ...this.shots },
      knockouts: { ...this.knockouts },
      captured: { [WHITE]: [...this.captured[WHITE]], [BLACK]: [...this.captured[BLACK]] },
      winner: this.winner,
      endReason: this.endReason,
    };
  }

  // --- shooting ------------------------------------------------------------

  /**
   * Turns a raw drag into a legal shot. `dirX/dirZ` is the direction the piece
   * should travel (the input layer already flipped the pull-back).
   *
   * Chapaev mode maps the pull straight onto speed. Hybrid mode splits the
   * gesture in two: the drag *direction* selects one of the piece's legal
   * rays, and the pull *length* selects which square along that ray to stop
   * on — otherwise every square on a ray shares one direction and the far
   * ones would be unreachable.
   */
  planShot(pieceId, dirX, dirZ, power) {
    if (!this.canAct()) return { ok: false, reason: 'not-ready' };
    const piece = this.world.pieces[pieceId];
    if (!piece || piece.dead || piece.color !== this.turn) return { ok: false, reason: 'not-yours' };

    const len = Math.hypot(dirX, dirZ);
    if (len < 1e-5) return { ok: false, reason: 'no-direction' };
    const ux = dirX / len;
    const uz = dirZ / len;
    const pull = clamp01(power);

    if (!this.rules.snapToSquares) {
      const { minSpeed, maxSpeed } = SHOT.chapaev;
      return { ok: true, piece, dirX: ux, dirZ: uz, speed: lerp(minSpeed, maxSpeed, pull), target: null };
    }

    const targets = this.targetsFor(piece);
    if (!targets.length) return { ok: false, reason: 'no-moves' };

    const origin = squareOf(piece.x, piece.z);
    const rays = new Map();
    for (const t of targets) {
      const key = rayKey(t.file - origin.file, t.rank - origin.rank);
      if (!rays.has(key)) rays.set(key, []);
      rays.get(key).push(t);
    }

    let best = null;
    for (const ray of rays.values()) {
      // Every square on a ray shares one direction, so the first is enough.
      const dx = ray[0].x - piece.x;
      const dz = ray[0].z - piece.z;
      const d = Math.hypot(dx, dz) || 1;
      const alignment = (dx / d) * ux + (dz / d) * uz;
      if (!best || alignment > best.alignment) best = { ray, alignment };
    }
    if (best.alignment < SHOT.hybrid.minAlignment) return { ok: false, reason: 'illegal-direction' };

    const ray = best.ray.slice().sort((a, b) => a.distance - b.distance);
    const dx = ray[0].x - piece.x;
    const dz = ray[0].z - piece.z;
    const d = Math.hypot(dx, dz) || 1;
    const rx = dx / d;
    const rz = dz / d;

    const near = ray[0].distance;
    const far = ray[ray.length - 1].distance;
    const speed = lerp(speedForDistance(near), speedForDistance(far) * SHOT.hybrid.smash, pull);

    // Where this speed actually leaves the piece, ignoring collisions — the
    // same assumption the dotted trajectory draws, so the label and the dots
    // never disagree. Null means "off the board".
    const stop = distanceForSpeed(speed);
    const landing = squareOf(piece.x + rx * stop, piece.z + rz * stop);
    const target = landing
      ? { ...squareCenter(landing.file, landing.rank), file: landing.file, rank: landing.rank, capture: false, distance: stop }
      : null;

    return { ok: true, piece, dirX: rx, dirZ: rz, speed, target, ray };
  }

  fire(shot) {
    if (!shot || !shot.ok) return false;
    applyShot(shot.piece, shot.dirX, shot.dirZ, shot.speed);
    this._shotKnockouts = 0;
    this._resolveTime = 0;
    this._accumulator = 0;
    this.shots[this.turn]++;
    this.phase = PHASE.RESOLVE;
    this.emit({
      type: 'shot',
      pieceId: shot.piece.id,
      color: this.turn,
      dirX: shot.dirX,
      dirZ: shot.dirZ,
      speed: shot.speed,
    });
    this.emit({ type: 'phase', phase: this.phase });
    return true;
  }

  /** Convenience wrapper: plan and fire in one call. */
  shoot(pieceId, dirX, dirZ, power) {
    return this.fire(this.planShot(pieceId, dirX, dirZ, power));
  }

  // --- ticking -------------------------------------------------------------

  update(dt) {
    if (this.phase === PHASE.RESOLVE) this._updateResolve(dt);
    else if (this.phase === PHASE.SETTLE) this._updateSettle(dt);
  }

  _updateResolve(dt) {
    this._resolveTime += dt;
    this._accumulator += dt;

    const events = [];
    let guard = 0;
    while (this._accumulator >= SIM.fixedDt && guard < 64) {
      this._accumulator -= SIM.fixedDt;
      guard++;
      step(this.world, SIM.fixedDt, events);
    }
    if (guard >= 64) this._accumulator = 0;

    for (const e of events) this._handleSimEvent(e);

    if (isAtRest(this.world) || this._resolveTime >= SIM.maxResolveSeconds) {
      this._accumulator = 0;
      this._beginSettle();
    }
  }

  _handleSimEvent(e) {
    if (e.type === 'impact') {
      this.emit({ type: 'impact', x: e.x, z: e.z, impulse: e.impulse, a: e.a, b: e.b });
      return;
    }
    if (e.type === 'falloff') {
      const shooter = this.turn;
      const victim = e.piece.color;
      this.emit({ type: 'falloff', piece: e.piece });
      if (victim !== shooter) {
        this.knockouts[shooter]++;
        this.captured[shooter].push(e.piece.type);
        this._shotKnockouts++;
        this.emit({ type: 'knockout', piece: e.piece, by: shooter });
      }
      return;
    }
    if (e.type === 'removed') {
      this.emit({ type: 'removed', piece: e.piece });
    }
  }

  _beginSettle() {
    this.phase = PHASE.SETTLE;
    this._settleTime = 0;
    if (this.rules.snapToSquares) {
      this._snap = computeSnapTargets(this.world).map((t) => ({
        piece: t.piece,
        x0: t.piece.x,
        z0: t.piece.z,
        x1: t.x,
        z1: t.z,
      }));
      // sqrt of an explicit product, not hypot and not `** 2`: this threshold
      // decides whether the snap runs at all, so it must agree bit for bit with
      // the peer's in a networked match.
      if (this._snap.every((s) => Math.sqrt(sq(s.x1 - s.x0) + sq(s.z1 - s.z0)) < 1e-6)) {
        this._snap = null;
      }
    } else {
      this._snap = null;
    }
    this.emit({ type: 'phase', phase: this.phase, snapping: Boolean(this._snap) });
  }

  _updateSettle(dt) {
    const duration = this._snap ? SETTLE.duration : SETTLE.pause;
    this._settleTime += dt;
    const t = clamp01(this._settleTime / duration);

    if (this._snap) {
      const k = easeInOut(t);
      for (const s of this._snap) {
        s.piece.x = lerp(s.x0, s.x1, k);
        s.piece.z = lerp(s.z0, s.z1, k);
      }
    }

    if (t < 1) return;

    if (this._snap) {
      for (const s of this._snap) {
        s.piece.x = s.x1;
        s.piece.z = s.z1;
      }
    }
    this._snap = null;
    this.emit({ type: 'settled' });
    this._endTurn();
  }

  _endTurn() {
    const counts = this.counts();
    const enemy = this.turn === WHITE ? BLACK : WHITE;

    const shooterKingDead = this._kingDead(this.turn);
    const enemyKingDead = this._kingDead(enemy);

    if (counts[WHITE] === 0 && counts[BLACK] === 0) return this._finish(null, 'both-wiped');
    if (this.rules.kingMatters && enemyKingDead) return this._finish(this.turn, 'king-down');
    if (this.rules.kingMatters && shooterKingDead) return this._finish(enemy, 'king-down');
    if (counts[enemy] === 0) return this._finish(this.turn, 'swept');
    if (counts[this.turn] === 0) return this._finish(enemy, 'swept');

    const extra = this._shotKnockouts > 0;
    if (extra) this.emit({ type: 'extraTurn', color: this.turn, count: this._shotKnockouts });
    else this.turn = enemy;

    this.phase = PHASE.AIM;
    this.emit({ type: 'phase', phase: this.phase });
    this.emit({ type: 'turn', color: this.turn, extra });

    // A player whose pieces can never be flicked (hybrid mode, everything
    // boxed in) has to pass; if both are stuck the game cannot progress.
    if (!this.rules.snapToSquares || this.selectable().length > 0) return;

    const stuck = this.turn;
    this.turn = stuck === WHITE ? BLACK : WHITE;
    this.emit({ type: 'pass', color: stuck });
    if (this.selectable().length === 0) return this._finish(null, 'stalemate');
    this.emit({ type: 'turn', color: this.turn });
  }

  _kingDead(color) {
    if (!this.rules.kingMatters) return false;
    return !this.world.pieces.some((p) => p.color === color && p.type === 'king' && !p.dead);
  }

  _finish(winner, reason) {
    this.winner = winner;
    this.endReason = reason;
    this.phase = PHASE.OVER;
    this._snap = null;
    this.emit({ type: 'phase', phase: this.phase });
    this.emit({ type: 'gameover', winner, reason });
  }

  // --- netcode seam --------------------------------------------------------

  serialize() {
    return {
      v: 1,
      mode: this.mode,
      turn: this.turn,
      phase: this.phase,
      winner: this.winner,
      endReason: this.endReason,
      shots: this.shots,
      knockouts: this.knockouts,
      captured: this.captured,
      world: serializeWorld(this.world),
    };
  }

  static deserialize(data, onEvent) {
    const game = new Game({ mode: data.mode, onEvent, setup: false });
    game.world = deserializeWorld(data.world);
    game.turn = data.turn;
    game.phase = data.phase;
    game.winner = data.winner;
    game.endReason = data.endReason;
    game.shots = data.shots;
    game.knockouts = data.knockouts;
    game.captured = data.captured;
    return game;
  }
}
