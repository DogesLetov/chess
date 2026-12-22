// Central tuning knobs. Everything here is unit-consistent:
// 1 world unit = 1 board square, board spans [-4, 4] on X and Z.

export const BOARD_SIZE = 8;
export const SQUARE = 1;
export const HALF_BOARD = (BOARD_SIZE * SQUARE) / 2;

export const WHITE = 'w';
export const BLACK = 'b';

/** Physical radius used by the solver. Slightly smaller than the visual base
 *  so pieces resting on neighbouring squares never start overlapping. */
export const PIECE_RADIUS = {
  pawn: 0.235,
  knight: 0.25,
  bishop: 0.25,
  rook: 0.265,
  queen: 0.28,
  king: 0.28,
};

/** Mass shapes how much a piece shoves the others around. */
export const PIECE_MASS = {
  pawn: 1.0,
  knight: 1.5,
  bishop: 1.4,
  rook: 1.8,
  queen: 2.0,
  king: 2.0,
};

export const SIM = {
  /** Fixed timestep; the game loop accumulates real time into these steps. */
  fixedDt: 1 / 120,
  /** Coulomb-style constant deceleration, in units/s^2. */
  friction: 2.9,
  restitution: 0.62,
  /** Fraction of the overlap removed per solver pass (0..1). */
  positionCorrection: 0.8,
  solverIterations: 3,
  surfaceFriction: 0.22,
  tangentFriction: 0.35,
  spinResponse: 0.9,
  spinDamping: 2.4,
  /** Below this speed a piece is snapped to a full stop, which is what makes
   *  `isAtRest` exact and the whole simulation deterministic. */
  restSpeed: 0.06,
  airDrag: 0.35,
  gravity: -13.5,
  tumble: 6.5,
  removeY: -3.4,
  /** Safety valve so a pathological loop can never lock the turn. */
  maxResolveSeconds: 10,
  minImpactForEvent: 0.55,
  hitCooldownSteps: 6,
};

export const SHOT = {
  /** Drag distance (world units) that means "full power". */
  maxPull: 2.4,
  /** Below this the shot is cancelled instead of fired. */
  minPull: 0.18,
  chapaev: { minSpeed: 1.4, maxSpeed: 8.0 },
  hybrid: {
    /** Direction snaps to a legal ray; power then scales the speed from "stop
     *  exactly on the nearest square of that ray" up to a full smash that
     *  carries momentum far past the farthest one. Without the top end a
     *  calibrated shot arrives with almost no speed left and could never
     *  knock anything off the board. */
    smash: 1.5,
    /** Cosine of the widest drag angle that still snaps to some legal ray. */
    minAlignment: 0.35,
  },
  lift: 0.1,
  maxLean: 0.16,
};

export const SETTLE = {
  /** Hybrid mode slides pieces onto square centres over this many seconds. */
  duration: 0.26,
  /** Chapaev keeps free positions; this is just a beat before the turn flips. */
  pause: 0.18,
};

export const CAMERA = {
  fov: 38,
  minRadius: 7,
  maxRadius: 22,
  minPhi: 0.22,
  maxPhi: 1.32,
  targetY: 0.15,
  radius: 13.6,
  phi: 0.66,
};

/** Renderer cost knobs. The MSAA framebuffer and the device pixel ratio — not
 *  the geometry — are what eat GPU memory, so these are the two things to
 *  lower first. `shadowExtent` is the half-width of the key light's ortho box
 *  in world units; the board's half-diagonal is ~5.66, so 6 still covers it. */
export const RENDER = {
  antialias: false,
  maxPixelRatio: 1.5,
  shadowMapSize: 1024,
  shadowExtent: 6,
};

export const NET = {
  protocolVersion: 1,
  channelLabel: 'chess-brawl',
  /** Swap in your own coturn here (`{ urls: 'turn:host:3478', username, credential }`)
   *  if peers behind symmetric NAT fail to connect. */
  iceServers: [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }],
  /** How long to wait for ICE gathering before shipping a partial candidate
   *  list — a public STUN server that never answers must not hang the UI. */
  iceTimeoutMs: 2500,
  /** Decimals kept when hashing the world, so sub-micron float noise between
   *  engines does not trigger a pointless resync. */
  checksumDecimals: 6,
};

export const MODES = {
  CHAPAEV: 'chapaev',
  HYBRID: 'hybrid',
};

export const MODE_INFO = {
  [MODES.CHAPAEV]: {
    label: 'Чапаев',
    tagline: 'Чистая физика',
    description:
      'Щёлкай по любой своей фигуре в любом направлении. Сбей все вражеские фигуры с доски. Нокдаун даёт право на повторный ход.',
    snapToSquares: false,
    kingMatters: false,
  },
  [MODES.HYBRID]: {
    label: 'Шахматный',
    tagline: 'Физика + правила',
    description:
      'Толкать можно только по легальным направлениям ходов этой фигуры. Клетки подсвечиваются. Выбей короля — или сбей всё остальное.',
    snapToSquares: true,
    kingMatters: true,
  },
};
