// The board: inlaid squares proud of a sunken frame, coordinate labels baked
// into a canvas texture, and a table that catches the shadows.
//
// The frame top deliberately sits *below* the playing surface. A piece whose
// centre crosses the edge starts falling immediately, and a flush or raised
// rim would have it visibly clipping through the wood on the way down.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { BOARD_SIZE, HALF_BOARD, SQUARE } from './config.js';

export const BOARD_TOP = 0;
export const SLAB_DEPTH = 0.1;
export const RIM_TOP = -0.045;
export const RIM_WIDTH = 0.5;
export const TABLE_Y = RIM_TOP - SLAB_DEPTH - 0.1;

const LIGHT = 0xd9bd93;
const DARK = 0x7b5133;
const FRAME = 0x3b2a1d;

/**
 * Rectangular outline used as the frame's inner hole. Drawn clockwise, the
 * opposite winding to the outer shape, so the extruder cuts it out rather than
 * filling it in.
 */
function squareHolePath(size) {
  const h = size / 2;
  const p = new THREE.Path();
  p.moveTo(-h, -h);
  p.lineTo(-h, h);
  p.lineTo(h, h);
  p.lineTo(h, -h);
  p.closePath();
  return p;
}

/** Canvas with the a–h / 1–8 labels, drawn on all four rim edges so the board
 *  reads correctly from either player's side of the camera. */
function coordinateTexture() {
  const size = 1024;
  const cell = size / (BOARD_SIZE + 1); // 8 squares plus two half-square rims
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, size, size);

  ctx.fillStyle = 'rgba(226, 205, 172, 0.7)';
  ctx.font = `600 ${Math.round(cell * 0.3)}px ui-sans-serif, system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  for (let f = 0; f < BOARD_SIZE; f++) {
    const x = (f + 1) * cell;
    const letter = 'abcdefgh'[f];
    ctx.fillText(letter, x, cell * 0.5);
    ctx.fillText(letter, x, size - cell * 0.5);
  }
  for (let r = 0; r < BOARD_SIZE; r++) {
    // Canvas y=0 is the rank-8 edge once the plane is laid flat.
    const y = (BOARD_SIZE - r) * cell;
    const digit = String(r + 1);
    ctx.fillText(digit, cell * 0.5, y);
    ctx.fillText(digit, size - cell * 0.5, y);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

function tableTexture() {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const g = ctx.createRadialGradient(size / 2, size / 2, size * 0.05, size / 2, size / 2, size * 0.5);
  g.addColorStop(0, '#232c3d');
  g.addColorStop(0.45, '#161c28');
  g.addColorStop(1, '#080a0f');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export function createBoard() {
  const group = new THREE.Group();
  const disposables = [];

  const frameMat = new THREE.MeshStandardMaterial({
    color: FRAME,
    roughness: 0.42,
    metalness: 0.12,
    envMapIntensity: 0.9,
  });
  const lightMat = new THREE.MeshStandardMaterial({
    color: LIGHT,
    roughness: 0.55,
    metalness: 0.02,
    envMapIntensity: 0.6,
  });
  const darkMat = new THREE.MeshStandardMaterial({
    color: DARK,
    roughness: 0.5,
    metalness: 0.03,
    envMapIntensity: 0.6,
  });
  disposables.push(frameMat, lightMat, darkMat);

  // --- frame: rounded outer rect with a square hole for the playing field ---
  const outer = new THREE.Shape();
  const ow = BOARD_SIZE * SQUARE + RIM_WIDTH * 2;
  const corner = 0.16;
  {
    const x = -ow / 2;
    const y = -ow / 2;
    outer.moveTo(x + corner, y);
    outer.lineTo(x + ow - corner, y);
    outer.quadraticCurveTo(x + ow, y, x + ow, y + corner);
    outer.lineTo(x + ow, y + ow - corner);
    outer.quadraticCurveTo(x + ow, y + ow, x + ow - corner, y + ow);
    outer.lineTo(x + corner, y + ow);
    outer.quadraticCurveTo(x, y + ow, x, y + ow - corner);
    outer.lineTo(x, y + corner);
    outer.quadraticCurveTo(x, y, x + corner, y);
  }
  outer.holes.push(squareHolePath(BOARD_SIZE * SQUARE));

  const frameGeo = new THREE.ExtrudeGeometry(outer, {
    depth: SLAB_DEPTH + 0.16,
    bevelEnabled: false,
    curveSegments: 10,
  });
  frameGeo.rotateX(-Math.PI / 2);
  frameGeo.translate(0, RIM_TOP - (SLAB_DEPTH + 0.16), 0);
  disposables.push(frameGeo);
  const frame = new THREE.Mesh(frameGeo, frameMat);
  frame.castShadow = true;
  frame.receiveShadow = true;
  group.add(frame);

  // --- squares: merged per colour so the whole field is two draw calls ------
  const lightParts = [];
  const darkParts = [];
  for (let rank = 0; rank < BOARD_SIZE; rank++) {
    for (let file = 0; file < BOARD_SIZE; file++) {
      const geo = new THREE.BoxGeometry(SQUARE, SLAB_DEPTH, SQUARE);
      geo.translate(file - HALF_BOARD + SQUARE / 2, -SLAB_DEPTH / 2, HALF_BOARD - SQUARE / 2 - rank);
      ((file + rank) % 2 === 0 ? lightParts : darkParts).push(geo);
    }
  }
  for (const [parts, mat] of [[lightParts, lightMat], [darkParts, darkMat]]) {
    const merged = mergeGeometries(parts, false);
    merged.computeBoundingSphere();
    for (const g of parts) g.dispose();
    disposables.push(merged);
    const mesh = new THREE.Mesh(merged, mat);
    mesh.receiveShadow = true;
    group.add(mesh);
  }

  // --- coordinate labels sitting on the rim ---------------------------------
  const labelGeo = new THREE.PlaneGeometry(ow, ow);
  labelGeo.rotateX(-Math.PI / 2);
  const labelTex = coordinateTexture();
  const labelMat = new THREE.MeshBasicMaterial({
    map: labelTex,
    transparent: true,
    depthWrite: false,
    opacity: 0.95,
  });
  disposables.push(labelGeo, labelTex, labelMat);
  const labels = new THREE.Mesh(labelGeo, labelMat);
  labels.position.y = RIM_TOP + 0.002;
  labels.renderOrder = 1;
  group.add(labels);

  // --- table ----------------------------------------------------------------
  const tableTex = tableTexture();
  const tableGeo = new THREE.CircleGeometry(30, 64);
  tableGeo.rotateX(-Math.PI / 2);
  const tableMat = new THREE.MeshStandardMaterial({
    map: tableTex,
    color: 0xffffff,
    roughness: 0.88,
    metalness: 0,
  });
  disposables.push(tableTex, tableGeo, tableMat);
  const table = new THREE.Mesh(tableGeo, tableMat);
  table.position.y = TABLE_Y;
  table.receiveShadow = true;
  group.add(table);

  group.userData.dispose = () => disposables.forEach((d) => d.dispose());
  return group;
}
