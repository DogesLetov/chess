// HUD and overlays. Pure DOM — reads state from the game and never touches it.

import { MODES, MODE_INFO, WHITE, BLACK } from './config.js';
import { PIECE_GLYPH } from './pieces.js';

const MODE_ICON = { [MODES.CHAPAEV]: '♟', [MODES.HYBRID]: '♛' };

export const PIECE_NAME = {
  pawn: 'пешку',
  knight: 'коня',
  bishop: 'слона',
  rook: 'ладью',
  queen: 'ферзя',
  king: 'короля',
};

const REASON_TEXT = {
  swept: 'Все фигуры противника сбиты с доски',
  'king-down': 'Король противника улетел с доски',
  'both-wiped': 'Доска пуста с обеих сторон',
  stalemate: 'Ни одна фигура больше не может быть толкнута',
};

const $ = (id) => document.getElementById(id);

export class UI {
  constructor(handlers = {}) {
    this.h = handlers;
    this.selectedMode = MODES.CHAPAEV;

    this.el = {
      hud: $('hud'),
      boot: $('boot'),
      modeBadge: $('modeBadge'),
      turnPill: $('turnPill'),
      turnGlyph: $('turnGlyph'),
      turnLabel: $('turnLabel'),
      whiteCount: $('whiteCount'),
      blackCount: $('blackCount'),
      whiteTray: $('whiteTray'),
      blackTray: $('blackTray'),
      toasts: $('toasts'),
      power: $('power'),
      powerFill: $('powerFill'),
      powerLabel: $('powerLabel'),
      hint: $('hint'),
      menu: $('menu'),
      modes: $('modes'),
      btnStart: $('btnStart'),
      over: $('over'),
      overGlyph: $('overGlyph'),
      overTitle: $('overTitle'),
      overReason: $('overReason'),
      overStats: $('overStats'),
      btnRematch: $('btnRematch'),
      btnOverMenu: $('btnOverMenu'),
      help: $('help'),
      helpBody: $('helpBody'),
      btnHelpClose: $('btnHelpClose'),
      btnMenu: $('btnMenu'),
      btnRestart: $('btnRestart'),
      btnCamera: $('btnCamera'),
      btnSound: $('btnSound'),
      btnHelp: $('btnHelp'),
      net: $('net'),
      netRole: $('netRole'),
      netExchange: $('netExchange'),
      netStatus: $('netStatus'),
      netModeNote: $('netModeNote'),
      btnNet: $('btnNet'),
      btnNetClose: $('btnNetClose'),
      btnNetBack: $('btnNetBack'),
      btnNetHost: $('btnNetHost'),
      btnNetJoin: $('btnNetJoin'),
      netFieldA: $('netFieldA'),
      netLabelA: $('netLabelA'),
      netCodeA: $('netCodeA'),
      netActionA: $('netActionA'),
      netFieldB: $('netFieldB'),
      netLabelB: $('netLabelB'),
      netCodeB: $('netCodeB'),
      netActionB: $('netActionB'),
    };

    this._buildModes();
    this._buildHelp();
    this._bind();
    this.setPower(null);
  }

  _buildModes() {
    this.el.modes.replaceChildren(
      ...Object.entries(MODE_INFO).map(([mode, info]) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'mode';
        btn.dataset.mode = mode;
        btn.setAttribute('role', 'radio');
        btn.setAttribute('aria-checked', String(mode === this.selectedMode));
        btn.innerHTML = `
          <span class="mode-check" aria-hidden="true">✓</span>
          <span class="mode-icon" aria-hidden="true">${MODE_ICON[mode]}</span>
          <span class="mode-tag">${info.tagline}</span>
          <strong class="mode-name">${info.label}</strong>
          <p class="mode-desc">${info.description}</p>`;
        btn.addEventListener('click', () => this.selectMode(mode));
        return btn;
      }),
    );
  }

  _buildHelp() {
    const modes = Object.values(MODE_INFO)
      .map((m) => `<li><strong>${m.label}</strong> — ${m.description}</li>`)
      .join('');
    this.el.helpBody.innerHTML = `
      <section>
        <h3>Управление</h3>
        <ul>
          <li>Нажми на свою фигуру и тяни <em>назад</em> — как из рогатки. Отпусти, чтобы толкнуть.</li>
          <li>Чем дальше тянешь, тем сильнее удар; колесо мыши во время тяги доводит силу точнее.</li>
          <li>Правая кнопка мыши отменяет затяжку без удара.</li>
          <li>Потяни пустое место — вращение камеры. Колесо или щипок — зум.</li>
          <li><kbd>R</kbd> заново · <kbd>C</kbd> камера к своему краю · <kbd>M</kbd> звук · <kbd>H</kbd> помощь · <kbd>Esc</kbd> меню</li>
        </ul>
      </section>
      <section>
        <h3>Общее правило</h3>
        <ul>
          <li>Фигура, чей центр перевалил за край доски, падает и выбывает.</li>
          <li>Удачный нокдаун даёт право на повторный щелчок.</li>
          <li>Ходят по очереди, вдвоём за одним экраном.</li>
        </ul>
      </section>
      <section>
        <h3>Онлайн</h3>
        <ul>
          <li>«Играть онлайн»: один нажимает <em>Создать комнату</em>, второй — <em>Присоединиться</em>.</li>
          <li>Обменяйтесь двумя кодами в любом мессенджере — соединение идёт напрямую между браузерами, сервер не нужен.</li>
          <li>Кто создал комнату, тот выбирает режим и играет белыми.</li>
          <li>По сети передаётся только сам щелчок: физику обе стороны считают одинаково и после каждого хода сверяют контрольную сумму.</li>
        </ul>
      </section>
      <section>
        <h3>Режимы</h3>
        <ul>${modes}</ul>
      </section>`;
  }

  _bind() {
    this.el.btnStart.addEventListener('click', () => this.h.onStart?.(this.selectedMode));
    this.el.btnRematch.addEventListener('click', () => this.h.onRestart?.());
    this.el.btnOverMenu.addEventListener('click', () => this.h.onMenu?.());
    this.el.btnMenu.addEventListener('click', () => this.h.onMenu?.());
    this.el.btnRestart.addEventListener('click', () => this.h.onRestart?.());
    this.el.btnCamera.addEventListener('click', () => this.h.onFlipCamera?.());
    this.el.btnHelp.addEventListener('click', () => this.showHelp());
    this.el.btnHelpClose.addEventListener('click', () => this.hideHelp());
    this.el.btnSound.addEventListener('click', () => this.h.onToggleSound?.());
    this.el.help.addEventListener('click', (e) => {
      if (e.target === this.el.help) this.hideHelp();
    });

    this.el.btnNet.addEventListener('click', () => this.h.onNet?.());
    this.el.btnNetClose.addEventListener('click', () => this.h.onNetCancel?.());
    this.el.btnNetBack.addEventListener('click', () => this.h.onNetCancel?.());
    this.el.btnNetHost.addEventListener('click', () => this.h.onNetHost?.());
    this.el.btnNetJoin.addEventListener('click', () => this.h.onNetJoin?.());
    this.el.net.addEventListener('click', (e) => {
      if (e.target === this.el.net) this.h.onNetCancel?.();
    });
    for (const slot of ['A', 'B']) {
      this.el[`netAction${slot}`].addEventListener('click', () => {
        const action = this.el[`netAction${slot}`].dataset.action;
        if (action === 'copy') this.h.onNetCopy?.(slot);
        else if (action) this.h.onNetAccept?.(slot, this.el[`netCode${slot}`].value.trim());
      });
    }
  }

  selectMode(mode) {
    this.selectedMode = mode;
    for (const btn of this.el.modes.children) {
      btn.setAttribute('aria-checked', String(btn.dataset.mode === mode));
    }
    this.h.onSelectMode?.(mode);
  }

  // --- visibility -----------------------------------------------------------

  bootDone() {
    const el = this.el.boot;
    el.classList.add('is-done');
    // Drop the node outright once faded: a lingering full-screen overlay
    // would keep eating pointer events if a transition ever stalls.
    window.setTimeout(() => el.remove(), 700);
  }

  showMenu() {
    this.el.menu.classList.remove('is-hidden');
    this.el.menu.setAttribute('aria-hidden', 'false');
    this.el.over.classList.add('is-hidden');
    this.el.hud.classList.remove('is-live');
  }

  hideMenu() {
    this.el.menu.classList.add('is-hidden');
    this.el.menu.setAttribute('aria-hidden', 'true');
    this.el.hud.classList.add('is-live');
  }

  setModeBadge(label) {
    this.el.modeBadge.textContent = label;
  }

  showOver({ winner, reason, stats }) {
    this.el.overGlyph.textContent = winner === BLACK ? '♚' : '♔';
    this.el.overTitle.textContent =
      winner === null ? 'Ничья' : winner === WHITE ? 'Белые победили' : 'Чёрные победили';
    this.el.overReason.textContent = REASON_TEXT[reason] ?? '';

    const rows = [
      ['Щелчков', `${stats.shots[WHITE]} : ${stats.shots[BLACK]}`],
      ['Нокдаунов', `${stats.knockouts[WHITE]} : ${stats.knockouts[BLACK]}`],
      ['Осталось', `${stats.counts[WHITE]} : ${stats.counts[BLACK]}`],
    ];
    this.el.overStats.replaceChildren(
      ...rows.map(([label, value]) => {
        const wrap = document.createElement('div');
        wrap.className = 'stat';
        const dt = document.createElement('dt');
        dt.textContent = label;
        const dd = document.createElement('dd');
        dd.textContent = value;
        wrap.append(dt, dd);
        return wrap;
      }),
    );

    this.el.over.classList.remove('is-hidden');
    this.el.over.setAttribute('aria-hidden', 'false');
  }

  hideOver() {
    this.el.over.classList.add('is-hidden');
    this.el.over.setAttribute('aria-hidden', 'true');
  }

  showHelp() {
    this.el.help.classList.remove('is-hidden');
    this.el.help.setAttribute('aria-hidden', 'false');
  }

  hideHelp() {
    this.el.help.classList.add('is-hidden');
    this.el.help.setAttribute('aria-hidden', 'true');
  }

  // --- online match ---------------------------------------------------------

  showNet(modeNote) {
    if (modeNote) this.el.netModeNote.textContent = modeNote;
    this.setNetStep('role');
    this.el.net.classList.remove('is-hidden');
    this.el.net.setAttribute('aria-hidden', 'false');
  }

  hideNet() {
    this.el.net.classList.add('is-hidden');
    this.el.net.setAttribute('aria-hidden', 'true');
  }

  setNetStep(step) {
    const isRole = step === 'role';
    this.el.netRole.classList.toggle('is-hidden', !isRole);
    this.el.netExchange.classList.toggle('is-hidden', isRole);
  }

  setNetStatus(text, tone = '') {
    this.el.netStatus.textContent = text;
    this.el.netStatus.dataset.tone = tone;
  }

  /**
   * Configures one of the two code fields. `action: 'copy'` makes the button
   * copy the textarea, anything else hands its text to `onNetAccept`.
   */
  setNetField(slot, opts = {}) {
    const { label = '', value = null, placeholder = '', readonly = false, action = '', actionLabel = '', hidden = false } = opts;
    const field = this.el[`netField${slot}`];
    field.hidden = hidden;
    if (hidden) return;

    this.el[`netLabel${slot}`].textContent = label;
    const code = this.el[`netCode${slot}`];
    if (value !== null) code.value = value;
    code.readOnly = readonly;
    code.placeholder = placeholder;

    const button = this.el[`netAction${slot}`];
    button.hidden = !action;
    button.dataset.action = action;
    button.textContent = actionLabel || (action === 'copy' ? 'Скопировать' : 'Продолжить');
  }

  /** Copies a field and leaves it selected if the clipboard API refused. */
  async copyNetField(slot) {
    const code = this.el[`netCode${slot}`];
    code.focus();
    code.select();
    try {
      await navigator.clipboard.writeText(code.value);
      return true;
    } catch {
      document.execCommand?.('copy');
      return false;
    }
  }

  // --- live state -----------------------------------------------------------

  setTurn(color, { extra = false, acting = true } = {}) {
    this.el.turnPill.dataset.color = color;
    this.el.turnGlyph.textContent = PIECE_GLYPH.king[color];
    const side = color === WHITE ? 'белых' : 'чёрных';
    this.el.turnLabel.textContent = !acting
      ? 'Ход соперника'
      : extra
        ? `Нокдаун — снова ${side}`
        : `Ход ${side}`;
    this.el.turnPill.dataset.acting = String(acting);

    this.el.turnPill.classList.remove('is-pulse');
    // Force a reflow so re-adding the class restarts the animation.
    void this.el.turnPill.offsetWidth;
    this.el.turnPill.classList.add('is-pulse');
  }

  setCounts(counts) {
    this.el.whiteCount.textContent = counts[WHITE];
    this.el.blackCount.textContent = counts[BLACK];
    for (const [color, el] of [
      [WHITE, this.el.whiteCount.parentElement],
      [BLACK, this.el.blackCount.parentElement],
    ]) {
      el.classList.toggle('is-active', counts[color] > 0);
      el.classList.toggle('is-out', counts[color] === 0);
    }
  }

  setCaptured(captured) {
    // Each tray shows what that side has knocked off, i.e. enemy pieces.
    const render = (types, enemy) =>
      types.map((t) => PIECE_GLYPH[t]?.[enemy] ?? '').join('');
    this.el.whiteTray.textContent = render(captured[WHITE], BLACK);
    this.el.blackTray.textContent = render(captured[BLACK], WHITE);
  }

  /** `norm` null hides the gauge. */
  setPower(norm, label) {
    if (norm === null || norm === undefined) {
      this.el.power.dataset.visible = 'false';
      return;
    }
    this.el.power.dataset.visible = 'true';
    this.el.powerFill.style.width = `${Math.round(norm * 100)}%`;
    this.el.powerLabel.textContent = label ?? `Сила ${Math.round(norm * 100)}%`;
  }

  setHint(text, tone = '') {
    this.el.hint.textContent = text;
    this.el.hint.dataset.tone = tone;
    this.el.hint.style.opacity = text ? '' : '0';
  }

  toast(text, tone = '', ttl = 2000) {
    const el = document.createElement('div');
    el.className = 'toast';
    if (tone) el.dataset.tone = tone;
    el.textContent = text;
    this.el.toasts.append(el);
    while (this.el.toasts.children.length > 3) this.el.toasts.firstElementChild.remove();
    window.setTimeout(() => {
      el.classList.add('is-out');
      window.setTimeout(() => el.remove(), 320);
    }, ttl);
  }

  setSound(on) {
    this.el.btnSound.dataset.on = String(on);
    this.el.btnSound.setAttribute('aria-pressed', String(on));
  }

  setCameraLabel(text) {
    this.el.btnCamera.title = text;
  }
}
