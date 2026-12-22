// Online match: lockstep protocol over an injected transport.
//
// Nothing here touches the DOM or WebRTC. A transport is any object with
// `send(msg)` and `close()`, which is what lets the whole protocol run under
// `node --test`; webrtc.js is the browser implementation.
//
// The model is lockstep: only the planned shot crosses the wire, both peers
// run the identical deterministic sim, and after every settle they compare a
// checksum of the world. On a mismatch the host ships its full state and the
// client rebuilds from it, so a floating-point disagreement between engines
// costs one visual snap instead of a broken match.

import { Game, PHASE } from './game.js';
import { MODES, MODE_INFO, WHITE, BLACK, NET } from './config.js';

export const ROLE = { HOST: 'host', CLIENT: 'client' };

export const MSG = {
  HELLO: 'hello',
  START: 'start',
  SHOT: 'shot',
  CK: 'ck',
  CK_BAD: 'ck-bad',
  SYNC: 'sync',
  REMATCH: 'rematch',
  BYE: 'bye',
};

const fix = (v, d) => (Number.isFinite(v) ? v.toFixed(d) : '?');

/**
 * FNV-1a over a canonical rendering of the whole match state. Positions are
 * quantised to `decimals` so that sub-micron noise between engines does not
 * read as divergence, while a real disagreement (a piece on another square)
 * always does.
 */
export function worldChecksum(game, decimals = NET.checksumDecimals) {
  let h = 0x811c9dc5;
  const eat = (str) => {
    for (let i = 0; i < str.length; i++) {
      h = Math.imul(h ^ str.charCodeAt(i), 0x01000193) >>> 0;
    }
  };

  eat(`${game.mode}|${game.turn}|${game.phase}|${game.winner}|${game.endReason}|`);
  for (const p of game.world.pieces) {
    eat(
      `${p.id},${p.color},${p.type},${p.dead ? 1 : 0},${p.falling ? 1 : 0},` +
        `${fix(p.x, decimals)},${fix(p.y, decimals)},${fix(p.z, decimals)},` +
        `${fix(p.vx, decimals)},${fix(p.vy, decimals)},${fix(p.vz, decimals)},` +
        `${fix(p.angle, decimals)},${fix(p.spin, decimals)},` +
        `${fix(p.tiltX, decimals)},${fix(p.tiltZ, decimals)},` +
        `${fix(p.tiltRateX, decimals)},${fix(p.tiltRateZ, decimals)};`,
    );
  }
  return h.toString(16).padStart(8, '0');
}

export class NetSession {
  /**
   * @param {object} opts
   * @param {'host'|'client'} opts.role  host plays white and owns the mode
   * @param {{send: Function, close?: Function}} opts.transport
   * @param {string} [opts.mode]  only meaningful for the host
   * @param {(e: object) => void} [opts.onGameEvent]  game events, forwarded first through the protocol
   * @param {(e: object) => void} [opts.onNetEvent]   protocol events for the UI
   */
  constructor({ role, transport, mode = MODES.CHAPAEV, onGameEvent = () => {}, onNetEvent = () => {} }) {
    if (role !== ROLE.HOST && role !== ROLE.CLIENT) throw new Error(`unknown net role: ${role}`);
    this.role = role;
    this.transport = transport ?? null;
    this.mode = MODE_INFO[mode] ? mode : MODES.CHAPAEV;
    this.myColor = role === ROLE.HOST ? WHITE : BLACK;
    this.onGameEvent = onGameEvent;
    this.onNetEvent = onNetEvent;

    this.connected = false;
    this.closed = false;
    /** Shots applied so far; identical on both peers because it only moves in lockstep. */
    this.seq = 0;
    this.lastError = null;

    this._myCk = new Map();
    this._peerCk = new Map();
    this._syncedSeq = null;
    this.game = null;

    // The host knows the mode up front and shows the board while the two codes
    // are being exchanged; the client learns it from START.
    if (role === ROLE.HOST) this._createGame(this.mode);
  }

  get active() {
    return this.connected && !this.closed && !!this.game;
  }

  get peerColor() {
    return this.myColor === WHITE ? BLACK : WHITE;
  }

  /** True only while it is our turn to flick — the gate the input layer uses. */
  get myTurn() {
    return (
      this.active && this.game.phase === PHASE.AIM && this.game.turn === this.myColor
    );
  }

  emitNet(event) {
    this.onNetEvent({ ...event, session: this });
  }

  // --- transport hooks ------------------------------------------------------

  /** Called by the transport once the channel is open in both directions. */
  onOpen() {
    if (this.closed || this.connected) return;
    this.connected = true;
    this.emitNet({ type: 'open' });
    if (this.role === ROLE.HOST) this._send({ t: MSG.START, mode: this.mode });
  }

  /** Called by the transport when the peer goes away or the connection dies. */
  onClose(reason = 'closed') {
    if (this.closed) return;
    this.closed = true;
    this.connected = false;
    this.emitNet({ type: 'closed', reason });
  }

  onMessage(msg) {
    if (this.closed || !msg || typeof msg !== 'object') return;
    if (msg.v !== undefined && msg.v !== NET.protocolVersion) {
      this.emitNet({
        type: 'error',
        message: `У соперника версия протокола ${msg.v}, у нас ${NET.protocolVersion} — обновите страницу`,
      });
      return;
    }

    switch (msg.t) {
      case MSG.START:
        // Only the client waits for it, and only once.
        if (this.role === ROLE.HOST || this.game) return;
        this._createGame(MODE_INFO[msg.mode] ? msg.mode : MODES.CHAPAEV);
        this._send({ t: MSG.HELLO });
        this.emitNet({ type: 'ready', mode: this.mode });
        return;

      case MSG.HELLO:
        if (this.role === ROLE.CLIENT) return;
        this.emitNet({ type: 'joined' });
        return;

      case MSG.SHOT:
        this._applyShot(msg);
        return;

      case MSG.CK:
        if (typeof msg.h !== 'string') return;
        this._onPeerChecksum(msg.seq, msg.h);
        return;

      case MSG.CK_BAD:
        // The client noticed the mismatch; the host is the source of truth.
        if (this.role === ROLE.HOST) this._sendSync(msg.seq);
        return;

      case MSG.SYNC:
        this._applySync(msg.state, msg.seq);
        return;

      case MSG.REMATCH:
        this._rematch('peer');
        return;

      case MSG.BYE:
        this.onClose('bye');
        return;

      default:
        return;
    }
  }

  // --- gameplay -------------------------------------------------------------

  /**
   * Fires a locally planned shot and ships it. Takes the *planned* shot (with
   * its resolved direction and speed) rather than the raw drag, so the peer
   * never has to re-derive the plan from its own copy of the state.
   */
  sendShot(shot) {
    if (!this.myTurn || !shot || !shot.ok || !shot.piece) return false;
    const msg = {
      t: MSG.SHOT,
      pieceId: shot.piece.id,
      dirX: shot.dirX,
      dirZ: shot.dirZ,
      speed: shot.speed,
    };
    if (!this._send(msg)) {
      this.emitNet({ type: 'error', message: 'Соединение закрыто — щелчок не отправлен' });
      return false;
    }
    return this._applyShot(msg);
  }

  _applyShot(msg) {
    const game = this.game;
    if (!game || game.phase !== PHASE.AIM) return false;
    const piece = game.world.pieces[msg.pieceId];
    if (!piece || piece.dead || piece.color !== game.turn) return false;
    const { dirX, dirZ, speed } = msg;
    if (!Number.isFinite(dirX) || !Number.isFinite(dirZ) || !Number.isFinite(speed)) return false;

    const fired = game.fire({ ok: true, piece, dirX, dirZ, speed });
    if (!fired) return false;
    this.seq++;
    this._syncedSeq = null;
    this._myCk.clear();
    this._peerCk.clear();
    return true;
  }

  requestRematch() {
    if (!this.active) return false;
    this._send({ t: MSG.REMATCH });
    this._rematch('local');
    return true;
  }

  _rematch(by) {
    if (!this.game) return;
    this._resetLockstep();
    this.game.reset();
    this.emitNet({ type: 'rematch', by });
  }

  /** Say goodbye and tear the transport down. */
  close(reason = 'local') {
    if (this.closed) return;
    this._send({ t: MSG.BYE });
    this.closed = true;
    this.connected = false;
    try {
      this.transport?.close?.();
    } catch {
      // A transport that refuses to close is not worth failing over.
    }
    this.emitNet({ type: 'closed', reason });
  }

  // --- lockstep bookkeeping -------------------------------------------------

  _createGame(mode) {
    this.mode = mode;
    this._resetLockstep();
    this.game = new Game({ mode, onEvent: (e) => this._handleGameEvent(e) });
    return this.game;
  }

  _resetLockstep() {
    this.seq = 0;
    this._syncedSeq = null;
    this._myCk.clear();
    this._peerCk.clear();
  }

  _handleGameEvent(e) {
    if (e.type === 'settled') this._publishChecksum();
    this.onGameEvent(e);
  }

  _publishChecksum() {
    if (!this.game) return;
    const seq = this.seq;
    const h = worldChecksum(this.game);
    this._myCk.set(seq, h);
    // Read the peer's value *before* sending: a synchronous transport can
    // deliver its reply — and a full resync — inside our own send().
    const theirs = this._peerCk.get(seq);
    if (this.connected) this._send({ t: MSG.CK, seq, h });
    if (theirs !== undefined) this._compareValues(seq, h, theirs);
  }

  _onPeerChecksum(seq, theirs) {
    this._peerCk.set(seq, theirs);
    const mine = this._myCk.get(seq);
    if (mine !== undefined) this._compareValues(seq, mine, theirs);
  }

  _compareValues(seq, mine, theirs) {
    this._myCk.delete(seq);
    this._peerCk.delete(seq);

    if (mine === theirs) {
      this.emitNet({ type: 'in-sync', seq });
      return;
    }
    this.emitNet({ type: 'diverged', seq });
    if (this.role === ROLE.HOST) this._sendSync(seq);
    else this._send({ t: MSG.CK_BAD, seq });
  }

  _sendSync(seq) {
    // Both the mismatch we spotted ourselves and the peer's CK_BAD ask for a
    // resync; one snapshot per seq is enough.
    if (!this.game || this._syncedSeq === seq) return;
    this._syncedSeq = seq;
    this._send({ t: MSG.SYNC, seq, state: this.game.serialize() });
  }

  _applySync(state, seq) {
    if (!state || !Array.isArray(state.world)) {
      this.emitNet({ type: 'error', message: 'Пришёл повреждённый снапшот состояния' });
      return;
    }
    this.game = Game.deserialize(state, (e) => this._handleGameEvent(e));
    this.mode = this.game.mode;
    this.seq = Number.isFinite(seq) ? seq : this.seq;
    this._myCk.clear();
    this._peerCk.clear();
    this.emitNet({ type: 'synced', seq: this.seq, game: this.game });
  }

  _send(msg) {
    if (!this.transport || this.closed) return false;
    try {
      return this.transport.send({ v: NET.protocolVersion, ...msg }) !== false;
    } catch (err) {
      this.lastError = String(err?.message ?? err);
      this.emitNet({ type: 'error', message: this.lastError });
      return false;
    }
  }
}
