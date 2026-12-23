// Application entry: builds the stage, owns the piece views, and routes the
// game's event stream to the renderer, the HUD and the audio.

import * as THREE from 'three';
import { Stage } from './scene.js';
import { createBoard } from './board.js';
import { createPieceMesh } from './pieces.js';
import { Effects } from './effects.js';
import { Aim } from './aim.js';
import { Audio } from './audio.js';
import { Input } from './input.js';
import { UI, PIECE_NAME } from './ui.js';
import { Game, PHASE } from './game.js';
import { NetSession, ROLE } from './net.js';
import { Peer } from './webrtc.js';
import { MODES, MODE_INFO, WHITE, SHOT } from './config.js';

const FILES = 'abcdefgh';
const DEFAULT_HINT = 'Тяни назад от своей фигуры — как из рогатки';

class App {
  constructor(canvas) {
    this.stage = new Stage(canvas);
    this.board = createBoard();
    this.stage.scene.add(this.board);

    this.pieceRoot = new THREE.Group();
    this.stage.scene.add(this.pieceRoot);

    this.effects = new Effects(this.stage.scene);
    this.aim = new Aim(this.stage.scene);
    this.audio = new Audio();
    this.soundOn = true;
    this.autoFlip = true;

    this.views = new Map();
    this.proxies = [];
    this.selectable = new Set();

    this.grabbedId = null;
    this.currentShot = null;
    this.pullPower = 0;

    /** @type {NetSession|null} */
    this.net = null;
    this.netPeer = null;
    this.netInMatch = false;

    this.ui = new UI({
      onStart: (mode) => this.startGame(mode),
      onRestart: () => this.restart(),
      onMenu: () => this.toMenu(),
      onFlipCamera: () => this.flipCamera(),
      onToggleSound: () => this.toggleSound(),
      onHelp: () => this.ui.showHelp(),
      onSelectMode: () => this.audio.blip(680, 0.05, 0.05),
      onNet: () => this.openNetDialog(),
      onNetHost: () => this.netHost(),
      onNetJoin: () => this.netJoin(),
      onNetAccept: (slot, code) => this.netAccept(slot, code),
      onNetCopy: (slot) => this.netCopy(slot),
      onNetCancel: () => this.netCancel(),
    });

    this.input = new Input(this.stage.canvas, this.stage, {
      pickPiece: (x, y) => this.pickPiece(x, y),
      onGrab: (piece) => this.onGrab(piece),
      onDrag: (drag) => this.onDrag(drag),
      onRelease: () => this.onRelease(),
      onCancel: () => this.endAim(),
      onEscape: () => (this.ui.el.help.classList.contains('is-hidden') ? this.toMenu() : this.ui.hideHelp()),
      onRestart: () => this.restart(),
      onHelp: () => this.ui.showHelp(),
      onFlipCamera: () => this.flipCamera(),
      onToggleSound: () => this.toggleSound(),
    });

    // A game already exists behind the menu so the board is not empty.
    this.game = new Game({ mode: MODES.CHAPAEV, onEvent: (e) => this.onGameEvent(e) });

    // Deep link: ?autostart=1&mode=hybrid jumps straight into a match, which is
    // also what the headless smoke test uses to get past the menu.
    const params = new URLSearchParams(window.location.search);
    const urlMode = params.get('mode');
    if (params.get('autostart') !== null || (urlMode && MODE_INFO[urlMode])) {
      this.startGame(MODE_INFO[urlMode] ? urlMode : MODES.CHAPAEV);
    } else {
      this.ui.showMenu();
    }

    this.ui.setSound(this.soundOn);
    this.stage.faceSide(WHITE, true);
    this.syncHud();

    this._last = performance.now();
    this._frame = this._frame.bind(this);
    requestAnimationFrame(this._frame);
    this.ui.bootDone();
  }

  // --- view lifecycle -------------------------------------------------------

  buildViews() {
    for (const v of this.views.values()) {
      this.pieceRoot.remove(v.group);
      v.proxy.geometry.dispose();
      v.proxy.material.dispose();
    }
    this.views.clear();
    this.proxies = [];

    for (const p of this.game.world.pieces) {
      const group = createPieceMesh(p.type, p.color);
      group.rotation.order = 'XYZ';
      group.position.set(p.x, p.y, p.z);
      const proxy = group.userData.proxy;
      proxy.userData.pieceId = p.id;
      this.pieceRoot.add(group);
      this.proxies.push(proxy);
      this.views.set(p.id, {
        group,
        proxy,
        // Black pieces are turned around so knights face the enemy, and the
        // knights get an extra three-quarter turn so their silhouette reads
        // from the default behind-the-player camera instead of edge-on.
        baseYaw: (p.color === WHITE ? 0 : Math.PI) + (p.type === 'knight' ? 0.85 : 0),
        leanX: 0,
        leanZ: 0,
      });
    }
  }

  refreshSelectable() {
    this.selectable.clear();
    // In an online match only our own turn is playable — and only while the
    // peer is actually connected.
    if (this.net && !this.net.myTurn) return;
    for (const p of this.game.selectable()) this.selectable.add(p.id);
  }

  syncHud() {
    const s = this.game.stats();
    this.ui.setCounts(s.counts);
    this.ui.setCaptured(s.captured);
    const label = MODE_INFO[this.game.mode].label;
    this.ui.setModeBadge(this.net ? `${label} · онлайн` : label);
  }

  // --- input hooks ----------------------------------------------------------

  pickPiece(clientX, clientY) {
    if (this.game.phase !== PHASE.AIM || !this.selectable.size) return null;
    const hit = this.stage.pick(this.proxies, clientX, clientY);
    if (!hit) return null;
    const id = hit.object.userData.pieceId;
    if (!this.selectable.has(id)) return null;
    return this.game.world.pieces[id];
  }

  onGrab(piece) {
    this.audio.ensure();
    this.grabbedId = piece.id;
    this.pullPower = 0;
    this.currentShot = null;
    this.audio.blip(540, 0.05, 0.05);
    if (this.game.rules.snapToSquares) this.aim.showLegal(this.game.targetsFor(piece));
    else this.aim.hideLegal();
    this.ui.setHint('Тяни назад · колесо — сила · ПКМ — отмена', 'warn');
  }

  onDrag(drag) {
    const piece = this.game.world.pieces[this.grabbedId];
    if (!piece) return;
    this.pullPower = drag.power;
    this.currentShot = this.game.planShot(piece.id, drag.dirX, drag.dirZ, drag.power);
    this.aim.update(piece, this.currentShot, drag.power);
    this.ui.setPower(drag.power, this.powerLabel(this.currentShot, drag.power));
    this.ui.setHint(
      this.currentShot.ok ? 'Отпусти, чтобы толкнуть' : 'Сюда эта фигура ходить не может',
      this.currentShot.ok ? 'warn' : 'bad',
    );
  }

  powerLabel(shot, power) {
    if (!shot || !shot.ok) return 'Нельзя';
    const pct = Math.round(power * 100);
    if (shot.target) return `${FILES[shot.target.file]}${shot.target.rank + 1} · ${pct}%`;
    return `Сила ${pct}%`;
  }

  onRelease() {
    const shot = this.currentShot;
    const power = this.pullPower;
    const id = this.grabbedId;
    this.endAim();
    if (id === null || !shot || !shot.ok) return;
    if (power * SHOT.maxPull < SHOT.minPull) return;
    // Online, the shot goes through the session: it fires locally only once
    // the peer has it, so the two worlds can never drift apart silently.
    const fired = this.net ? this.net.sendShot(shot) : this.game.fire(shot);
    if (fired) this.audio.whoosh(power);
  }

  endAim() {
    this.grabbedId = null;
    this.currentShot = null;
    this.pullPower = 0;
    this.aim.clear();
    this.ui.setPower(null);
    this.ui.setHint(DEFAULT_HINT);
  }

  // --- game events ----------------------------------------------------------

  onGameEvent(e) {
    // `new Game(...)` emits 'reset' from its own constructor, before the field
    // assignment finishes, so always trust the game the event carries.
    if (e.game) this.game = e.game;

    switch (e.type) {
      case 'reset':
        this.buildViews();
        this.effects.reset();
        this.endAim();
        this.refreshSelectable();
        this.syncHud();
        break;

      case 'shot':
        // Our own flick already played its whoosh in onRelease; this is the
        // peer's gesture arriving over the wire.
        if (this.net && e.color !== this.net.myColor) {
          this.audio.whoosh(Math.min(1, e.speed / SHOT.chapaev.maxSpeed));
        }
        break;

      case 'impact': {
        const strength = Math.min(1, e.impulse * 0.18);
        this.effects.impact(e.x, e.z, e.impulse);
        this.audio.clack(strength);
        this.stage.shake(strength * 0.45);
        break;
      }

      case 'falloff':
        this.effects.falloff(e.piece.x, e.piece.z);
        this.audio.thud();
        this.stage.shake(0.22);
        break;

      case 'knockout':
        this.ui.toast(
          `${e.by === WHITE ? 'Белые' : 'Чёрные'} сбивают ${PIECE_NAME[e.piece.type]}!`,
          'good',
        );
        break;

      case 'turn': {
        const mine = !this.net || this.net.myTurn;
        this.refreshSelectable();
        this.syncHud();
        this.ui.setTurn(e.color, { extra: Boolean(e.extra), acting: mine });
        // Online the camera belongs to our own edge, not to whoever is moving.
        if (this.autoFlip) this.stage.faceSide(this.net ? this.net.myColor : e.color);
        if (e.extra) this.ui.toast('Нокдаун — бейте ещё раз!', 'good', 1600);
        else if (!mine) this.ui.setHint('Ход соперника — ждём', 'warn');
        else this.ui.setHint(this.selectable.size ? DEFAULT_HINT : 'Нет доступных толчков', this.selectable.size ? '' : 'warn');
        break;
      }

      case 'phase':
        this.refreshSelectable();
        if (e.phase !== PHASE.AIM) this.endAim();
        break;

      case 'settled':
        this.refreshSelectable();
        this.syncHud();
        break;

      case 'pass':
        this.ui.toast(`${e.color === WHITE ? 'Белым' : 'Чёрным'} нечем толкнуть — пропуск`, 'bad');
        break;

      case 'gameover':
        this.endAim();
        this.syncHud();
        this.ui.showOver({ winner: e.winner, reason: e.reason, stats: this.game.stats() });
        this.audio.fanfare(e.winner !== null);
        break;

      default:
        break;
    }
  }

  // --- online match ---------------------------------------------------------

  onNetEvent(e) {
    switch (e.type) {
      case 'open':
        this.ui.setNetStatus(
          this.net?.role === ROLE.HOST ? 'Канал открыт, ждём подтверждения соперника…' : 'Канал открыт…',
          'warn',
        );
        break;

      // Host sees 'joined' (the client acked the mode), client sees 'ready'.
      case 'joined':
      case 'ready':
        this.enterNetMatch();
        break;

      case 'diverged':
        this.ui.toast('Состояния разошлись — сверяемся с соперником…', 'warn', 2600);
        break;

      case 'synced':
        // The host shipped its authoritative state; rebuild the board from it.
        this.game = e.game;
        this.buildViews();
        this.refreshSelectable();
        this.syncHud();
        this.stage.faceSide(this.net.myColor, true);
        this.ui.toast('Состояние синхронизировано', 'good');
        break;

      case 'rematch':
        this.ui.hideOver();
        this.stage.faceSide(this.net.myColor, true);
        this.ui.toast(e.by === 'local' ? 'Новая партия' : 'Соперник начал новую партию');
        break;

      case 'closed':
        this.onNetClosed(e.reason);
        break;

      case 'error':
        this.ui.toast(e.message, 'bad', 3600);
        break;

      default:
        break;
    }
  }

  onNetClosed(reason) {
    const wasPlaying = this.netInMatch;
    this.netInMatch = false;
    this.endAim();
    // `net` is still set but closed, so myTurn is false and the board freezes.
    this.refreshSelectable();
    this.syncHud();
    if (!wasPlaying) {
      this.ui.setNetStatus(`Соединение не состоялось: ${reason}`, 'bad');
      this.ui.setNetStep('role');
      return;
    }
    this.ui.toast(reason === 'bye' ? 'Соперник вышел из партии' : 'Связь с соперником потеряна', 'bad', 4000);
    this.ui.setHint('Соперник отключён — партия остановлена', 'bad');
  }

  openNetDialog() {
    this.audio.ensure();
    this.audio.blip(680, 0.05, 0.05);
    this.ui.showNet(`Режим: ${MODE_INFO[this.ui.selectedMode].label} · комната играет белыми`);
  }

  _makePeer() {
    return new Peer({
      onOpen: () => this.net?.onOpen(),
      onMessage: (msg) => this.net?.onMessage(msg),
      onClose: (reason) => this.net?.onClose(reason),
    });
  }

  async netHost() {
    this.netTeardown();
    const mode = this.ui.selectedMode;
    this.ui.setNetStep('exchange');
    this.ui.setNetStatus('Готовим код комнаты…', 'warn');
    this.ui.setNetField('A', { hidden: true });
    this.ui.setNetField('B', { hidden: true });

    try {
      this.netPeer = this._makePeer();
      this.net = new NetSession({
        role: ROLE.HOST,
        transport: this.netPeer,
        mode,
        onGameEvent: (ev) => this.onGameEvent(ev),
        onNetEvent: (ev) => this.onNetEvent(ev),
      });
      this.refreshSelectable();
      this.syncHud();

      const code = await this.netPeer.createOffer();
      this.ui.setNetField('A', {
        label: 'Код 1 — отправьте сопернику',
        value: code,
        readonly: true,
        action: 'copy',
      });
      this.ui.setNetField('B', {
        label: 'Код 2 — ответ соперника',
        placeholder: 'Вставьте сюда код, который пришлёт соперник',
        action: 'accept',
        actionLabel: 'Подключить',
      });
      this.ui.setNetStatus('Отправьте код 1 сопернику и дождитесь его кода 2', 'warn');
    } catch (err) {
      this.netFail(err);
    }
  }

  netJoin() {
    this.netTeardown();
    this.netPeer = this._makePeer();
    this.net = new NetSession({
      role: ROLE.CLIENT,
      transport: this.netPeer,
      onGameEvent: (ev) => this.onGameEvent(ev),
      onNetEvent: (ev) => this.onNetEvent(ev),
    });
    this.ui.setNetStep('exchange');
    this.ui.setNetField('A', {
      label: 'Код 1 — код комнаты соперника',
      placeholder: 'Вставьте код, который прислал соперник',
      action: 'accept',
      actionLabel: 'Принять',
    });
    this.ui.setNetField('B', { hidden: true });
    this.ui.setNetStatus('Вставьте код комнаты соперника', 'warn');
  }

  async netAccept(slot, code) {
    if (!this.netPeer || !this.net) {
      this.ui.setNetStatus('Соединение не готово — начните заново', 'bad');
      return;
    }
    if (!code) {
      this.ui.setNetStatus('Код пустой — скопируйте его целиком', 'bad');
      return;
    }
    this.ui.setNetStatus('Обрабатываем код…', 'warn');
    try {
      if (this.net.role === ROLE.HOST) {
        await this.netPeer.acceptAnswer(code);
        this.ui.setNetField(slot, { label: 'Код 2 — принят', readonly: true, action: '' });
        this.ui.setNetField(slot === 'A' ? 'B' : 'A', { label: 'Код 1 — отправлен', readonly: true, action: '' });
        this.ui.setNetStatus('Соединяемся напрямую…', 'warn');
      } else {
        const answer = await this.netPeer.acceptOffer(code);
        this.ui.setNetField('A', { label: 'Код 1 — принят', readonly: true, action: '' });
        this.ui.setNetField('B', {
          label: 'Код 2 — отправьте обратно сопернику',
          value: answer,
          readonly: true,
          action: 'copy',
        });
        this.ui.setNetStatus('Отправьте код 2 сопернику — ждём подключения', 'warn');
      }
    } catch (err) {
      this.netFail(err);
    }
  }

  async netCopy(slot) {
    const copied = await this.ui.copyNetField(slot);
    this.ui.toast(copied ? 'Код скопирован' : 'Код выделен — скопируйте его вручную', copied ? 'good' : 'warn');
  }

  enterNetMatch() {
    if (!this.net) return;
    this.netInMatch = true;
    this.audio.ensure();
    this.ui.hideNet();
    this.ui.hideMenu();
    this.ui.hideOver();
    this.stage.faceSide(this.net.myColor, true);
    this.refreshSelectable();
    this.syncHud();
    const side = this.net.myColor === WHITE ? 'белыми' : 'чёрными';
    this.ui.toast(`Соперник на связи · вы играете ${side}`, 'good', 2800);
    this.ui.setHint(this.net.myTurn ? DEFAULT_HINT : 'Ход соперника — ждём', this.net.myTurn ? '' : 'warn');
  }

  netFail(err) {
    const message = err?.message ?? String(err);
    this.netTeardown();
    this.ui.setNetStatus(`Не получилось: ${message}`, 'bad');
    this.ui.setNetStep('role');
    this.ui.toast(message, 'bad', 4000);
  }

  /** Drops the session and its transport without touching any overlay. */
  netTeardown() {
    const session = this.net;
    this.net = null;
    this.netPeer = null;
    this.netInMatch = false;
    if (!session) return;
    // Detach first: tearing down on purpose must not raise a "peer left" toast.
    session.onNetEvent = () => {};
    session.close('local');
  }

  netCancel() {
    this.netTeardown();
    this.ui.hideNet();
    this.ui.showMenu();
    this.refreshSelectable();
    this.syncHud();
  }

  // --- controls -------------------------------------------------------------

  startGame(mode) {
    this.audio.ensure();
    this.audio.blip(880, 0.08, 0.08);
    this.netTeardown();
    this.game = new Game({ mode, onEvent: (ev) => this.onGameEvent(ev) });
    this.ui.hideNet();
    this.ui.hideMenu();
    this.ui.hideOver();
    this.stage.faceSide(WHITE, true);
    this.syncHud();
  }

  restart() {
    this.ui.hideOver();
    this.ui.hideMenu();
    if (this.net) {
      if (this.net.active) {
        this.net.requestRematch();
        return;
      }
      // The peer is gone: fall back to a local board instead of doing nothing.
      this.netTeardown();
    }
    this.game.reset();
    this.stage.faceSide(this.game.turn, true);
    this.syncHud();
    this.ui.toast('Новая партия');
  }

  toMenu() {
    this.endAim();
    this.netTeardown();
    this.ui.hideOver();
    this.ui.hideNet();
    this.ui.showMenu();
    this.refreshSelectable();
    this.syncHud();
  }

  flipCamera() {
    this.stage.faceSide(this.net ? this.net.myColor : this.game.turn);
    this.audio.blip(620, 0.05, 0.05);
  }

  toggleSound() {
    this.soundOn = !this.soundOn;
    this.audio.setMuted(!this.soundOn);
    this.ui.setSound(this.soundOn);
    if (this.soundOn) this.audio.blip(760, 0.06, 0.06);
  }

  // --- frame ----------------------------------------------------------------

  _frame(now) {
    requestAnimationFrame(this._frame);
    const dt = Math.min(0.05, Math.max(0, (now - this._last) / 1000));
    this._last = now;

    this.game.update(dt);
    this.syncPieces(dt);
    this.effects.update(dt);
    this.aim.tick(dt);
    this.stage.render();
  }

  syncPieces(dt) {
    // Frame-rate independent smoothing factor for the motion lean.
    const k = 1 - Math.pow(0.0015, dt);

    for (const p of this.game.world.pieces) {
      const view = this.views.get(p.id);
      if (!view) continue;

      if (p.dead) {
        if (view.group.visible) view.group.visible = false;
        continue;
      }
      view.group.visible = true;

      const speed = Math.hypot(p.vx, p.vz);
      let tiltX = 0;
      let tiltZ = 0;

      if (p.falling) {
        tiltX = p.tiltX;
        tiltZ = p.tiltZ;
      } else if (speed > 0.08) {
        const lean = Math.min(SHOT.maxLean, speed * 0.03);
        tiltX = (p.vz / speed) * lean;
        tiltZ = (-p.vx / speed) * lean;
      }
      view.leanX += (tiltX - view.leanX) * k;
      view.leanZ += (tiltZ - view.leanZ) * k;

      const lift = this.grabbedId === p.id ? SHOT.lift * this.pullPower : 0;
      view.group.position.set(p.x, p.y + lift, p.z);
      view.group.rotation.set(
        p.falling ? p.tiltX : view.leanX,
        view.baseYaw + p.angle,
        p.falling ? p.tiltZ : view.leanZ,
      );
    }
  }

  dispose() {
    this.netTeardown();
    this.input.dispose();
    this.aim.dispose();
    this.effects.dispose();
    this.audio.dispose();
    this.board.userData.dispose?.();
    this.stage.dispose();
  }
}

const canvas = document.getElementById('scene');

try {
  window.__chessBrawl = new App(canvas);
} catch (e) {
  // Most common cause: WebGL is unavailable on this machine (hardware
  // acceleration disabled, blocked/blacklisted GPU driver, RDP/VM session).
  // Show a readable message instead of leaving the boot spinner forever.
  console.error(e);
  const boot = document.getElementById('boot');
  if (boot) {
    boot.classList.remove('is-done');
    boot.innerHTML = '';
    const title = document.createElement('p');
    title.className = 'boot-error-title';
    title.textContent = e && e.message === 'webgl-unavailable'
      ? 'Браузер не смог создать WebGL-контекст'
      : 'Не удалось запустить игру';
    const hint = document.createElement('p');
    hint.className = 'boot-error-hint';
    hint.textContent = e && e.message === 'webgl-unavailable'
      ? 'Включите аппаратное ускорение в настройках браузера (chrome://settings → «Использовать аппаратное ускорение»), обновите драйвер видеокарты или откройте сайт в другом браузере. На рабочем ПК это часто корпоративная политика или удалённая сессия без GPU.'
      : 'Обновите страницу. Если ошибка повторится, посмотрите детали в консоли разработчика.';
    boot.append(title, hint);
  }
}

