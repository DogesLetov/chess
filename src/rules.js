// Full chess move generation.
//
// Two consumers with different needs:
//   * tests/perft — needs the complete, legal-move-only ruleset (castling,
//     en passant, promotion, check filtering) to reproduce the canonical
//     perft numbers.
//   * hybrid mode in game.js — needs pseudo-legal flick *directions* only,
//     since a physical slide ignores check and cannot castle.
//
// Board is a 64-char array, index = rank * 8 + file, rank 0 == rank "1".
// White pieces are uppercase, black lowercase, empty is '.'.

export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
export const KIWIPETE_FEN = 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1';

const KNIGHT_DELTAS = [
  [1, 2], [2, 1], [2, -1], [1, -2],
  [-1, -2], [-2, -1], [-2, 1], [-1, 2],
];
const KING_DELTAS = [
  [1, 0], [1, 1], [0, 1], [-1, 1],
  [-1, 0], [-1, -1], [0, -1], [1, -1],
];
const BISHOP_DIRS = [[1, 1], [1, -1], [-1, -1], [-1, 1]];
const ROOK_DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]];
const SLIDER_DIRS = { b: BISHOP_DIRS, r: ROOK_DIRS, q: [...BISHOP_DIRS, ...ROOK_DIRS] };
const PROMO_PIECES = ['q', 'r', 'b', 'n'];

export const fileOf = (i) => i & 7;
export const rankOf = (i) => i >> 3;
export const squareOf = (file, rank) => rank * 8 + file;
export const squareName = (i) => 'abcdefgh'[fileOf(i)] + String(rankOf(i) + 1);
export const isWhitePiece = (ch) => ch >= 'A' && ch <= 'Z';
export const colorOf = (ch) => (isWhitePiece(ch) ? 'w' : 'b');
export const opposite = (color) => (color === 'w' ? 'b' : 'w');
const onBoard = (file, rank) => file >= 0 && file < 8 && rank >= 0 && rank < 8;

export function squareFromName(name) {
  const file = name.charCodeAt(0) - 97;
  const rank = Number(name[1]) - 1;
  return onBoard(file, rank) ? squareOf(file, rank) : -1;
}

export function parseFen(fen) {
  const parts = fen.trim().split(/\s+/);
  const board = new Array(64).fill('.');
  const rows = parts[0].split('/');

  for (let r = 0; r < rows.length; r++) {
    const rank = 7 - r;
    let file = 0;
    for (const ch of rows[r]) {
      if (ch >= '1' && ch <= '8') {
        file += Number(ch);
        continue;
      }
      if (file < 8) board[squareOf(file, rank)] = ch;
      file++;
    }
  }

  return {
    board,
    turn: parts[1] === 'b' ? 'b' : 'w',
    castling: parts[2] && parts[2] !== '-' ? parts[2] : '',
    ep: parts[3] && parts[3] !== '-' ? squareFromName(parts[3]) : -1,
    halfmove: Number(parts[4] ?? 0),
    fullmove: Number(parts[5] ?? 1),
  };
}

export function toFen(pos) {
  const rows = [];
  for (let rank = 7; rank >= 0; rank--) {
    let row = '';
    let empty = 0;
    for (let file = 0; file < 8; file++) {
      const ch = pos.board[squareOf(file, rank)];
      if (ch === '.') empty++;
      else {
        if (empty) row += empty;
        empty = 0;
        row += ch;
      }
    }
    if (empty) row += empty;
    rows.push(row);
  }
  return [
    rows.join('/'),
    pos.turn,
    pos.castling || '-',
    pos.ep >= 0 ? squareName(pos.ep) : '-',
    pos.halfmove,
    pos.fullmove,
  ].join(' ');
}

export function isAttacked(pos, sq, byColor) {
  if (sq < 0) return false;
  const { board } = pos;
  const file = fileOf(sq);
  const rank = rankOf(sq);
  const white = byColor === 'w';

  const pawn = white ? 'P' : 'p';
  const pawnRank = white ? rank - 1 : rank + 1;
  if (onBoard(file - 1, pawnRank) && board[squareOf(file - 1, pawnRank)] === pawn) return true;
  if (onBoard(file + 1, pawnRank) && board[squareOf(file + 1, pawnRank)] === pawn) return true;

  const knight = white ? 'N' : 'n';
  for (const [df, dr] of KNIGHT_DELTAS) {
    const f = file + df;
    const r = rank + dr;
    if (onBoard(f, r) && board[squareOf(f, r)] === knight) return true;
  }

  const king = white ? 'K' : 'k';
  for (const [df, dr] of KING_DELTAS) {
    const f = file + df;
    const r = rank + dr;
    if (onBoard(f, r) && board[squareOf(f, r)] === king) return true;
  }

  const bishop = white ? 'B' : 'b';
  const rook = white ? 'R' : 'r';
  const queen = white ? 'Q' : 'q';
  for (const [df, dr] of BISHOP_DIRS) {
    const hit = scanRay(board, file, rank, df, dr, bishop, queen);
    if (hit) return true;
  }
  for (const [df, dr] of ROOK_DIRS) {
    const hit = scanRay(board, file, rank, df, dr, rook, queen);
    if (hit) return true;
  }
  return false;
}

function scanRay(board, file, rank, df, dr, straight, diagonal) {
  let f = file + df;
  let r = rank + dr;
  while (onBoard(f, r)) {
    const ch = board[squareOf(f, r)];
    if (ch !== '.') return ch === straight || ch === diagonal;
    f += df;
    r += dr;
  }
  return false;
}

export function kingSquare(pos, color) {
  const king = color === 'w' ? 'K' : 'k';
  return pos.board.indexOf(king);
}

function generatePseudoMoves(pos, o) {
  const moves = [];
  const { board, turn } = pos;
  const white = turn === 'w';
  const pawnDir = white ? 1 : -1;
  const startRank = white ? 1 : 6;
  const promoRank = white ? 7 : 0;

  for (let from = 0; from < 64; from++) {
    const piece = board[from];
    if (piece === '.' || colorOf(piece) !== turn) continue;
    const type = piece.toLowerCase();
    const file = fileOf(from);
    const rank = rankOf(from);

    if (type === 'p') {
      pushPawn(moves, pos, from, piece, file, rank, pawnDir, promoRank, o);
      if (rank === startRank) {
        const one = squareOf(file, rank + pawnDir);
        const two = squareOf(file, rank + 2 * pawnDir);
        if (board[one] === '.' && board[two] === '.') {
          moves.push({ from, to: two, piece, captured: null, promo: null, double: true });
        }
      }
    } else if (type === 'n' || type === 'k') {
      const deltas = type === 'n' ? KNIGHT_DELTAS : KING_DELTAS;
      for (const [df, dr] of deltas) {
        const f = file + df;
        const r = rank + dr;
        if (!onBoard(f, r)) continue;
        addStepMove(moves, pos, from, piece, squareOf(f, r));
      }
      if (type === 'k' && o.castling) addCastling(moves, pos, from);
    } else {
      for (const [df, dr] of SLIDER_DIRS[type]) {
        let f = file + df;
        let r = rank + dr;
        while (onBoard(f, r)) {
          const to = squareOf(f, r);
          const target = board[to];
          if (target === '.') {
            moves.push({ from, to, piece, captured: null, promo: null });
          } else {
            if (colorOf(target) !== turn) {
              moves.push({ from, to, piece, captured: target, promo: null });
            }
            break;
          }
          f += df;
          r += dr;
        }
      }
    }
  }

  return moves;
}

function pushPawn(moves, pos, from, piece, file, rank, dir, promoRank, o) {
  const { board } = pos;
  if (!onBoard(file, rank + dir)) return;
  const one = squareOf(file, rank + dir);

  if (board[one] === '.') {
    if (rank + dir === promoRank && o.promotion) {
      for (const promo of PROMO_PIECES) {
        moves.push({ from, to: one, piece, captured: null, promo });
      }
    } else {
      moves.push({ from, to: one, piece, captured: null, promo: null });
    }
  }

  for (const df of [-1, 1]) {
    const f = file + df;
    if (!onBoard(f, rank + dir)) continue;
    const to = squareOf(f, rank + dir);
    const target = board[to];
    if (target !== '.' && colorOf(target) !== pos.turn) {
      if (rank + dir === promoRank && o.promotion) {
        for (const promo of PROMO_PIECES) {
          moves.push({ from, to, piece, captured: target, promo });
        }
      } else {
        moves.push({ from, to, piece, captured: target, promo: null });
      }
    } else if (o.ep && to === pos.ep && target === '.') {
      moves.push({ from, to, piece, captured: whitePawnFor(pos.turn), promo: null, ep: true });
    }
  }
}

function whitePawnFor(turn) {
  return turn === 'w' ? 'p' : 'P';
}

function addStepMove(moves, pos, from, piece, to) {
  const target = pos.board[to];
  if (target === '.') moves.push({ from, to, piece, captured: null, promo: null });
  else if (colorOf(target) !== pos.turn) moves.push({ from, to, piece, captured: target, promo: null });
}

function addCastling(moves, pos, from) {
  const { board, turn } = pos;
  const white = turn === 'w';
  // Everything is derived from the rank so the two sides can never be swapped.
  const rank = white ? 0 : 7;
  const home = squareOf(4, rank);
  const king = white ? 'K' : 'k';
  if (from !== home || board[home] !== king) return;

  const rook = white ? 'R' : 'r';
  const enemy = opposite(turn);
  const empty = (file) => board[squareOf(file, rank)] === '.';
  const safe = (file) => !isAttacked(pos, squareOf(file, rank), enemy);

  if (
    pos.castling.includes(white ? 'K' : 'k') &&
    board[squareOf(7, rank)] === rook &&
    empty(5) && empty(6) &&
    safe(4) && safe(5) && safe(6)
  ) {
    moves.push({
      from: home, to: squareOf(6, rank), piece: king,
      captured: null, promo: null, castle: 'K',
    });
  }

  if (
    pos.castling.includes(white ? 'Q' : 'q') &&
    board[squareOf(0, rank)] === rook &&
    empty(1) && empty(2) && empty(3) &&
    safe(4) && safe(3) && safe(2)
  ) {
    moves.push({
      from: home, to: squareOf(2, rank), piece: king,
      captured: null, promo: null, castle: 'Q',
    });
  }
}

// Rook home square -> the castling right that dies when it is vacated or captured.
const ROOK_HOME_RIGHTS = [
  [0, 'Q'], [7, 'K'], [56, 'q'], [63, 'k'],
];

export function makeMove(pos, move) {
  const board = pos.board.slice();
  const { from, to, piece, promo, ep, castle } = move;
  const white = pos.turn === 'w';

  board[to] = promo ? (white ? promo.toUpperCase() : promo) : piece;
  board[from] = '.';

  if (ep) board[squareOf(fileOf(to), rankOf(from))] = '.';

  if (castle === 'K') {
    const r = rankOf(from);
    board[squareOf(5, r)] = board[squareOf(7, r)];
    board[squareOf(7, r)] = '.';
  } else if (castle === 'Q') {
    const r = rankOf(from);
    board[squareOf(3, r)] = board[squareOf(0, r)];
    board[squareOf(0, r)] = '.';
  }

  let castling = pos.castling;
  if (piece === 'K') castling = castling.replace(/[KQ]/g, '');
  if (piece === 'k') castling = castling.replace(/[kq]/g, '');
  for (const [rookHome, flag] of ROOK_HOME_RIGHTS) {
    if (from === rookHome || to === rookHome) castling = castling.replace(flag, '');
  }

  return {
    board,
    turn: opposite(pos.turn),
    castling,
    ep: move.double ? squareOf(fileOf(from), (rankOf(from) + rankOf(to)) / 2) : -1,
    halfmove: piece.toLowerCase() === 'p' || move.captured ? 0 : pos.halfmove + 1,
    fullmove: white ? pos.fullmove : pos.fullmove + 1,
  };
}

const DEFAULT_OPTIONS = { legal: true, castling: true, ep: true, promotion: true };

export function generateMoves(pos, options = {}) {
  const o = { ...DEFAULT_OPTIONS, ...options };
  const pseudo = generatePseudoMoves(pos, o);
  if (!o.legal) return pseudo;

  const kingIdx = kingSquare(pos, pos.turn);
  if (kingIdx < 0) return pseudo;
  const enemy = opposite(pos.turn);

  return pseudo.filter((move) => {
    // The king itself relocates, so legality has to be tested at its new square.
    const checkSquare = move.piece.toLowerCase() === 'k' ? move.to : kingIdx;
    const next = makeMove(pos, move);
    return !isAttacked(next, checkSquare, enemy);
  });
}

export function perft(pos, depth) {
  if (depth <= 0) return 1;
  const moves = generateMoves(pos);
  if (depth === 1) return moves.length;
  let total = 0;
  for (const move of moves) total += perft(makeMove(pos, move), depth - 1);
  return total;
}

/**
 * Builds a chess position from live simulation pieces, so hybrid mode can ask
 * "which directions may this piece be flicked in?". Castling and en passant
 * are dropped: a physical slide has no way to express either.
 */
// `knight` and `king` both start with 'k', so the piece-letter mapping has to
// be explicit rather than derived from the type name.
const TYPE_TO_CHAR = { pawn: 'p', knight: 'n', bishop: 'b', rook: 'r', queen: 'q', king: 'k' };

export function positionFromPieces(pieces, turn) {
  const board = new Array(64).fill('.');
  for (const p of pieces) {
    if (p.dead || p.falling) continue;
    const file = Math.round(p.x + 3.5);
    const rank = Math.round(3.5 - p.z);
    if (file < 0 || file > 7 || rank < 0 || rank > 7) continue;
    const ch = TYPE_TO_CHAR[p.type];
    if (!ch) continue;
    board[squareOf(file, rank)] = p.color === 'w' ? ch.toUpperCase() : ch;
  }
  return { board, turn, castling: '', ep: -1, halfmove: 0, fullmove: 1 };
}

/**
 * Legal flick targets for one piece: the destination squares it may be pushed
 * toward. Pseudo-legal on purpose — being "in check" is meaningless when the
 * response is a physical shove rather than a capture.
 */
export function flickTargets(pos, from) {
  const moves = generateMoves(pos, { legal: false, castling: false, ep: false });
  const seen = new Map();
  for (const move of moves) {
    if (move.from !== from) continue;
    if (!seen.has(move.to)) seen.set(move.to, { to: move.to, captured: null });
    if (move.captured) seen.get(move.to).captured = move.captured;
  }
  return [...seen.values()].map((entry) => ({
    to: entry.to,
    file: fileOf(entry.to),
    rank: rankOf(entry.to),
    capture: Boolean(entry.captured),
  }));
}
