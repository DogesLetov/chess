// Deterministic rigid-disc simulation for pieces sliding across the board.
//
// Deliberately free of any randomness and any renderer import: the same
// `step()` called with the same inputs always produces the same output, which
// is what makes a future lockstep p2p mode a matter of shipping one shot over
// the wire instead of the whole world state.

import { SIM, HALF_BOARD, PIECE_RADIUS, PIECE_MASS, BOARD_SIZE } from './config.js';

/** `Math.hypot` and `**` are implementation-approximated, so two engines may
 *  disagree in the last ulp — fatal for lockstep play over the network.
 *  `Math.sqrt` and an explicit product map onto hardware ops that match bit
 *  for bit. Keep the solver below free of hypot and exponentiation. */
const len = (x, y) => Math.sqrt(x * x + y * y);

export function createWorld() {
  return {
    pieces: [],
    stepIndex: 0,
    /** id pair -> step index until which duplicate impact events are muted. */
    hitCooldown: new Map(),
  };
}

export function makePiece({ id, color, type, x, z }) {
  const mass = PIECE_MASS[type] ?? 1;
  return {
    id,
    color,
    type,
    x,
    z,
    y: 0,
    vx: 0,
    vz: 0,
    vy: 0,
    angle: 0,
    spin: 0,
    tiltX: 0,
    tiltZ: 0,
    tiltRateX: 0,
    tiltRateZ: 0,
    radius: PIECE_RADIUS[type] ?? 0.25,
    mass,
    invMass: 1 / mass,
    falling: false,
    dead: false,
  };
}

export function addPiece(world, piece) {
  world.pieces.push(piece);
  return piece;
}

export function alivePieces(world, color) {
  return world.pieces.filter((p) => !p.dead && (color === undefined || p.color === color));
}

export function getPiece(world, id) {
  return world.pieces.find((p) => p.id === id);
}

/** Speed needed to slide exactly `distance` units before friction stops it. */
export function speedForDistance(distance) {
  return Math.sqrt(Math.max(0, 2 * SIM.friction * distance));
}

/** Distance a piece travels from `speed` before friction stops it. */
export function distanceForSpeed(speed) {
  return (speed * speed) / (2 * SIM.friction);
}

export function applyShot(piece, dirX, dirZ, speed) {
  const l = len(dirX, dirZ) || 1;
  piece.vx = (dirX / l) * speed;
  piece.vz = (dirZ / l) * speed;
  piece.falling = false;
}

/** One fixed-size simulation step. Mutates `world`, pushes events into `events`. */
export function step(world, dt, events) {
  world.stepIndex++;

  for (const p of world.pieces) {
    if (p.dead) continue;

    if (p.falling) {
      p.vy += SIM.gravity * dt;
      const drag = Math.max(0, 1 - SIM.airDrag * dt);
      p.vx *= drag;
      p.vz *= drag;
      p.x += p.vx * dt;
      p.z += p.vz * dt;
      p.y += p.vy * dt;
      p.spin *= Math.max(0, 1 - SIM.spinDamping * 0.4 * dt);
      p.angle += p.spin * dt;
      p.tiltX += p.tiltRateX * dt;
      p.tiltZ += p.tiltRateZ * dt;
      if (p.y < SIM.removeY) {
        p.dead = true;
        events.push({ type: 'removed', piece: p });
      }
      continue;
    }

    const speed = len(p.vx, p.vz);
    if (speed > 0) {
      const drop = SIM.friction * dt;
      if (speed <= drop || speed - drop < SIM.restSpeed) {
        p.vx = 0;
        p.vz = 0;
      } else {
        const k = (speed - drop) / speed;
        p.vx *= k;
        p.vz *= k;
      }
    }

    p.spin *= Math.max(0, 1 - SIM.spinDamping * dt);
    if (Math.abs(p.spin) < 1e-4) p.spin = 0;
    p.angle += p.spin * dt;

    p.x += p.vx * dt;
    p.z += p.vz * dt;
  }

  resolveCollisions(world, events);
  startFalling(world, events);
}

function resolveCollisions(world, events) {
  const ps = [];
  for (const p of world.pieces) if (!p.dead && !p.falling) ps.push(p);

  for (let iter = 0; iter < SIM.solverIterations; iter++) {
    for (let i = 0; i < ps.length; i++) {
      for (let j = i + 1; j < ps.length; j++) {
        const a = ps[i];
        const b = ps[j];
        let dx = b.x - a.x;
        let dz = b.z - a.z;
        const minDist = a.radius + b.radius;
        let d2 = dx * dx + dz * dz;
        if (d2 >= minDist * minDist) continue;

        let d = Math.sqrt(d2);
        if (d < 1e-6) {
          // Perfectly concentric: pick a stable axis so the result stays
          // reproducible instead of producing a NaN normal.
          dx = 1;
          dz = 0;
          d = 1;
        }
        const nx = dx / d;
        const nz = dz / d;
        const invSum = a.invMass + b.invMass;

        const corr = ((minDist - d) / invSum) * SIM.positionCorrection;
        a.x -= nx * corr * a.invMass;
        a.z -= nz * corr * a.invMass;
        b.x += nx * corr * b.invMass;
        b.z += nz * corr * b.invMass;

        const rvx = b.vx - a.vx;
        const rvz = b.vz - a.vz;
        const vn = rvx * nx + rvz * nz;
        if (vn >= 0) continue;

        const jn = (-(1 + SIM.restitution) * vn) / invSum;
        a.vx -= jn * nx * a.invMass;
        a.vz -= jn * nz * a.invMass;
        b.vx += jn * nx * b.invMass;
        b.vz += jn * nz * b.invMass;

        // Tangential component: scrubs a little speed and imparts spin.
        const tx = -nz;
        const tz = nx;
        const vt = rvx * tx + rvz * tz;
        const maxJt = jn * SIM.surfaceFriction;
        const jt = clamp((-vt * SIM.tangentFriction) / invSum, -maxJt, maxJt);
        a.vx -= jt * tx * a.invMass;
        a.vz -= jt * tz * a.invMass;
        b.vx += jt * tx * b.invMass;
        b.vz += jt * tz * b.invMass;
        a.spin -= (jt * SIM.spinResponse) / a.mass;
        b.spin += (jt * SIM.spinResponse) / b.mass;

        if (iter === 0 && jn >= SIM.minImpactForEvent) {
          const key = a.id < b.id ? `${a.id}:${b.id}` : `${b.id}:${a.id}`;
          if ((world.hitCooldown.get(key) ?? -1) < world.stepIndex) {
            world.hitCooldown.set(key, world.stepIndex + SIM.hitCooldownSteps);
            events.push({
              type: 'impact',
              a,
              b,
              x: (a.x + b.x) / 2,
              z: (a.z + b.z) / 2,
              impulse: jn,
            });
          }
        }
      }
    }
  }

  if (world.hitCooldown.size > 256) world.hitCooldown.clear();
}

function startFalling(world, events) {
  for (const p of world.pieces) {
    if (p.dead || p.falling) continue;
    if (Math.abs(p.x) <= HALF_BOARD && Math.abs(p.z) <= HALF_BOARD) continue;

    p.falling = true;
    p.y = 0;
    p.vy = -0.4;
    const speed = len(p.vx, p.vz) || 1;
    p.tiltRateX = (p.vz / speed) * SIM.tumble;
    p.tiltRateZ = (-p.vx / speed) * SIM.tumble;
    p.spin *= 0.4;
    events.push({ type: 'falloff', piece: p });
  }
}

export function isAtRest(world) {
  for (const p of world.pieces) {
    if (p.dead) continue;
    if (p.falling) return false;
    if (p.vx !== 0 || p.vz !== 0 || p.y !== 0) return false;
  }
  return true;
}

/**
 * Predicts the path of a single piece ignoring everything else on the board.
 * Used for the dotted aim trajectory — cheap, and it shares the real
 * friction constant so what you see matches what happens.
 */
export function predictPath(x, z, dirX, dirZ, speed, maxPoints = 40) {
  const l = len(dirX, dirZ) || 1;
  let vx = (dirX / l) * speed;
  let vz = (dirZ / l) * speed;
  let px = x;
  let pz = z;
  const dt = 1 / 60;
  const points = [];
  let offBoard = false;

  for (let i = 0; i < 400; i++) {
    const sp = len(vx, vz);
    if (sp < SIM.restSpeed) break;
    const drop = SIM.friction * dt;
    if (sp <= drop) {
      vx = 0;
      vz = 0;
    } else {
      const k = (sp - drop) / sp;
      vx *= k;
      vz *= k;
    }
    px += vx * dt;
    pz += vz * dt;
    if (Math.abs(px) > HALF_BOARD || Math.abs(pz) > HALF_BOARD) {
      offBoard = true;
      points.push({ x: px, z: pz, offBoard: true });
      break;
    }
    if (i % 4 === 0 && points.length < maxPoints) points.push({ x: px, z: pz, offBoard: false });
  }

  return { points, offBoard };
}

export function squareOf(x, z) {
  const file = Math.round(x + HALF_BOARD - 0.5);
  const rank = Math.round(HALF_BOARD - 0.5 - z);
  if (file < 0 || file >= BOARD_SIZE || rank < 0 || rank >= BOARD_SIZE) return null;
  return { file, rank };
}

export function squareCenter(file, rank) {
  return { x: file - HALF_BOARD + 0.5, z: HALF_BOARD - 0.5 - rank };
}

/**
 * Greedy nearest-square assignment used by hybrid mode when pieces come to
 * rest. Deterministic: pieces are considered in id order and each takes the
 * closest still-free square, so two pieces can never claim the same cell.
 */
export function computeSnapTargets(world) {
  const targets = [];
  const taken = new Set();
  const movable = world.pieces
    .filter((p) => !p.dead && !p.falling)
    .slice()
    .sort((a, b) => a.id - b.id);

  const squares = [];
  for (let rank = 0; rank < BOARD_SIZE; rank++) {
    for (let file = 0; file < BOARD_SIZE; file++) {
      const c = squareCenter(file, rank);
      squares.push({ file, rank, x: c.x, z: c.z });
    }
  }

  for (const p of movable) {
    const ranked = squares
      .map((s) => {
        const dx = s.x - p.x;
        const dz = s.z - p.z;
        return { s, d: dx * dx + dz * dz };
      })
      .sort((a, b) => a.d - b.d || a.s.rank * BOARD_SIZE + a.s.file - (b.s.rank * BOARD_SIZE + b.s.file));
    const pick = ranked.find((r) => !taken.has(r.s.rank * BOARD_SIZE + r.s.file));
    if (!pick) continue;
    taken.add(pick.s.rank * BOARD_SIZE + pick.s.file);
    targets.push({ piece: p, x: pick.s.x, z: pick.s.z, file: pick.s.file, rank: pick.s.rank });
  }

  return targets;
}

export function serializeWorld(world) {
  return world.pieces.map((p) => ({
    id: p.id,
    color: p.color,
    type: p.type,
    x: p.x,
    z: p.z,
    y: p.y,
    vx: p.vx,
    vz: p.vz,
    vy: p.vy,
    angle: p.angle,
    spin: p.spin,
    tiltX: p.tiltX,
    tiltZ: p.tiltZ,
    tiltRateX: p.tiltRateX,
    tiltRateZ: p.tiltRateZ,
    falling: p.falling,
    dead: p.dead,
  }));
}

export function deserializeWorld(data) {
  const world = createWorld();
  for (const raw of data) {
    const p = makePiece(raw);
    Object.assign(p, raw);
    p.radius = PIECE_RADIUS[raw.type] ?? 0.25;
    p.mass = PIECE_MASS[raw.type] ?? 1;
    p.invMass = 1 / p.mass;
    world.pieces.push(p);
  }
  return world;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}
