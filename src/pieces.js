// Procedural Staunton-ish pieces. No external models: every shape is built
// from lathe profiles, primitives and one extruded horse-head silhouette, then
// merged into a single geometry per type so 32 pieces stay cheap to draw.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const SEGMENTS = 52;

/** Base radius of the visible foot, used for caps and the raycast proxy. */
export const PIECE_BASE = {
  pawn: 0.3,
  knight: 0.31,
  bishop: 0.31,
  rook: 0.33,
  queen: 0.345,
  king: 0.35,
};

export const PIECE_HEIGHT = {
  pawn: 0.62,
  knight: 0.84,
  bishop: 0.81,
  rook: 0.75,
  queen: 0.92,
  king: 1.08,
};

/** Unicode glyphs for the HUD trays. */
export const PIECE_GLYPH = {
  pawn: { w: '♙', b: '♟' },
  knight: { w: '♘', b: '♞' },
  bishop: { w: '♗', b: '♝' },
  rook: { w: '♖', b: '♜' },
  queen: { w: '♕', b: '♛' },
  king: { w: '♔', b: '♚' },
};

const geometryCache = new Map();
let materialCache = null;

function lathe(profile, segments = SEGMENTS) {
  const points = profile.map(([r, y]) => new THREE.Vector2(Math.max(r, 1e-4), y));
  return new THREE.LatheGeometry(points, segments);
}

function baseCap(radius) {
  // Pieces tumble off the board, so the underside is genuinely visible.
  return new THREE.CircleGeometry(radius, SEGMENTS).rotateX(Math.PI / 2);
}

/** Merge parts into one geometry without recomputing normals — lathe and box
 *  normals are already correct, and averaging them across part boundaries
 *  would smear the hard edges. */
function merge(parts) {
  const flat = parts.map((g) => (g.index ? g.toNonIndexed() : g));
  const merged = mergeGeometries(flat, false);
  for (const g of flat) g.dispose();
  merged.computeBoundingSphere();
  merged.computeBoundingBox();
  return merged;
}

function box(w, h, d, x, y, z, rotY = 0, rotZ = 0) {
  const g = new THREE.BoxGeometry(w, h, d);
  if (rotZ) g.rotateZ(rotZ);
  if (rotY) g.rotateY(rotY);
  g.translate(x, y, z);
  return g;
}

function ball(radius, x, y, z) {
  const g = new THREE.SphereGeometry(radius, 20, 14);
  g.translate(x, y, z);
  return g;
}

function ring(radius, tube, y, tiltX = Math.PI / 2) {
  const g = new THREE.TorusGeometry(radius, tube, 12, SEGMENTS);
  g.rotateX(tiltX);
  g.translate(0, y, 0);
  return g;
}

// --- profiles ---------------------------------------------------------------

const PROFILES = {
  pawn: [
    [0.001, 0], [0.3, 0], [0.3, 0.035], [0.283, 0.055], [0.255, 0.075], [0.2, 0.11],
    [0.135, 0.19], [0.115, 0.265], [0.155, 0.295], [0.16, 0.32], [0.125, 0.345],
    [0.095, 0.365], [0.13, 0.41], [0.145, 0.47], [0.128, 0.545], [0.078, 0.6], [0.001, 0.62],
  ],
  bishop: [
    [0.001, 0], [0.31, 0], [0.31, 0.042], [0.288, 0.064], [0.255, 0.088], [0.195, 0.13],
    [0.13, 0.235], [0.112, 0.335], [0.155, 0.368], [0.162, 0.392], [0.128, 0.418],
    [0.105, 0.44], [0.155, 0.5], [0.185, 0.585], [0.178, 0.665], [0.13, 0.73],
    [0.075, 0.77], [0.05, 0.785], [0.001, 0.79],
  ],
  rook: [
    [0.001, 0], [0.33, 0], [0.33, 0.045], [0.305, 0.068], [0.27, 0.095], [0.215, 0.14],
    [0.165, 0.25], [0.16, 0.4], [0.195, 0.435], [0.225, 0.46], [0.235, 0.56], [0.235, 0.6],
  ],
  queen: [
    [0.001, 0], [0.345, 0], [0.345, 0.048], [0.318, 0.072], [0.28, 0.1], [0.215, 0.155],
    [0.145, 0.3], [0.128, 0.46], [0.175, 0.5], [0.19, 0.53], [0.155, 0.565],
    [0.135, 0.6], [0.175, 0.655], [0.215, 0.72], [0.235, 0.775], [0.2, 0.8],
  ],
  king: [
    [0.001, 0], [0.35, 0], [0.35, 0.05], [0.322, 0.075], [0.285, 0.105], [0.22, 0.16],
    [0.15, 0.31], [0.132, 0.48], [0.18, 0.52], [0.195, 0.55], [0.16, 0.585],
    [0.14, 0.63], [0.19, 0.69], [0.225, 0.755], [0.235, 0.8], [0.215, 0.83], [0.19, 0.85],
  ],
};

// --- per-type extras --------------------------------------------------------

function buildRook() {
  const parts = [lathe(PROFILES.rook), baseCap(PIECE_BASE.rook)];
  // Crenellated crown: a solid band the merlons sink into, plus a recessed
  // well so the top is never see-through.
  const band = new THREE.CylinderGeometry(0.25, 0.235, 0.13, SEGMENTS, 1, false);
  band.translate(0, 0.64, 0);
  parts.push(band);

  const well = new THREE.CircleGeometry(0.21, SEGMENTS).rotateX(-Math.PI / 2);
  well.translate(0, 0.685, 0);
  parts.push(well);

  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const merlon = box(0.095, 0.14, 0.09, Math.cos(a) * 0.19, 0.72, Math.sin(a) * 0.19, -a);
    parts.push(merlon);
  }
  return merge(parts);
}

function buildQueen() {
  const parts = [lathe(PROFILES.queen), baseCap(PIECE_BASE.queen)];
  const cap = new THREE.CircleGeometry(0.2, SEGMENTS).rotateX(-Math.PI / 2);
  cap.translate(0, 0.785, 0);
  parts.push(cap);

  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
    parts.push(ball(0.046, Math.cos(a) * 0.185, 0.845, Math.sin(a) * 0.185));
  }
  parts.push(ring(0.165, 0.018, 0.815));
  parts.push(ball(0.07, 0, 0.9, 0));
  return merge(parts);
}

function buildKing() {
  const parts = [lathe(PROFILES.king), baseCap(PIECE_BASE.king)];
  parts.push(ring(0.195, 0.028, 0.855));
  parts.push(ball(0.05, 0, 0.9, 0));
  // Cross
  parts.push(box(0.062, 0.3, 0.062, 0, 1.04, 0));
  parts.push(box(0.2, 0.062, 0.062, 0, 1.09, 0));
  return merge(parts);
}

function buildBishop() {
  const parts = [lathe(PROFILES.bishop), baseCap(PIECE_BASE.bishop)];
  parts.push(ball(0.055, 0, 0.825, 0));
  parts.push(ring(0.115, 0.018, 0.45));
  return merge(parts);
}

function buildPawn() {
  return merge([lathe(PROFILES.pawn), baseCap(PIECE_BASE.pawn)]);
}

/**
 * Horse head drawn as a 2D silhouette (x = forward, y = up) and extruded,
 * then baked so "forward" points along -Z. Baking it into the geometry rather
 * than the mesh keeps mesh.rotation.y free for simulation spin.
 */
function buildKnight() {
  const parts = [];

  const baseProfile = [
    [0.001, 0], [0.31, 0], [0.31, 0.042], [0.288, 0.064], [0.255, 0.088], [0.2, 0.13],
    [0.155, 0.2], [0.15, 0.235], [0.175, 0.255], [0.175, 0.29], [0.001, 0.29],
  ];
  parts.push(lathe(baseProfile));
  parts.push(baseCap(PIECE_BASE.knight));

  const s = new THREE.Shape();
  s.moveTo(-0.17, 0);
  s.lineTo(-0.205, 0.14);
  s.bezierCurveTo(-0.245, 0.3, -0.195, 0.425, -0.078, 0.46);
  s.lineTo(-0.055, 0.575);
  s.lineTo(-0.005, 0.48);
  s.lineTo(0.048, 0.59);
  s.lineTo(0.088, 0.47);
  s.bezierCurveTo(0.205, 0.45, 0.28, 0.378, 0.3, 0.282);
  s.bezierCurveTo(0.33, 0.215, 0.305, 0.152, 0.238, 0.142);
  s.bezierCurveTo(0.16, 0.13, 0.092, 0.098, 0.038, 0.028);
  s.lineTo(-0.02, 0);
  s.closePath();

  const head = new THREE.ExtrudeGeometry(s, {
    depth: 0.24,
    bevelEnabled: true,
    bevelThickness: 0.03,
    bevelSize: 0.03,
    bevelSegments: 3,
    curveSegments: 16,
  });
  head.translate(0, 0, -0.12);
  head.rotateY(Math.PI / 2); // silhouette +x -> world -z (toward the enemy)
  head.translate(0, 0.245, 0);
  parts.push(head);

  // Chest/neck filler so the head meets the base without a visible seam.
  parts.push(ball(0.15, 0, 0.3, 0.02));
  return merge(parts);
}

const BUILDERS = {
  pawn: buildPawn,
  rook: buildRook,
  bishop: buildBishop,
  queen: buildQueen,
  king: buildKing,
  knight: buildKnight,
};

export function pieceGeometry(type) {
  if (!geometryCache.has(type)) {
    const build = BUILDERS[type];
    if (!build) throw new Error(`Unknown piece type: ${type}`);
    geometryCache.set(type, build());
  }
  return geometryCache.get(type);
}

export function pieceMaterials() {
  if (materialCache) return materialCache;
  materialCache = {
    w: new THREE.MeshPhysicalMaterial({
      color: 0xf1e7d3,
      roughness: 0.3,
      metalness: 0,
      clearcoat: 0.5,
      clearcoatRoughness: 0.26,
      sheen: 0.25,
      sheenColor: new THREE.Color(0xfff4dd),
      envMapIntensity: 1.0,
    }),
    b: new THREE.MeshPhysicalMaterial({
      color: 0x1c222d,
      roughness: 0.25,
      metalness: 0.08,
      clearcoat: 0.7,
      clearcoatRoughness: 0.16,
      envMapIntensity: 1.1,
    }),
  };
  return materialCache;
}

/**
 * One piece = a visible merged mesh plus an invisible cylinder used for
 * picking. The proxy is deliberately fatter than the piece so grabbing a thin
 * bishop spire is not a pixel-hunt.
 */
export function createPieceMesh(type, color) {
  const materials = pieceMaterials();
  const mesh = new THREE.Mesh(pieceGeometry(type), materials[color]);
  mesh.castShadow = true;
  mesh.receiveShadow = true;

  const height = PIECE_HEIGHT[type];
  const proxy = new THREE.Mesh(
    new THREE.CylinderGeometry(PIECE_BASE[type] + 0.09, PIECE_BASE[type] + 0.09, height, 14),
    new THREE.MeshBasicMaterial({ visible: false }),
  );
  proxy.position.y = height / 2;
  proxy.raycast = THREE.Mesh.prototype.raycast;

  const group = new THREE.Group();
  group.add(mesh, proxy);
  group.userData.proxy = proxy;
  group.userData.mesh = mesh;
  group.userData.height = height;
  return group;
}

export function disposePieces() {
  for (const g of geometryCache.values()) g.dispose();
  geometryCache.clear();
  if (materialCache) {
    materialCache.w.dispose();
    materialCache.b.dispose();
    materialCache = null;
  }
}
