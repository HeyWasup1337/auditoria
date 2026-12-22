// Интерактивная доска: общий холст 16:9, координаты нормированы (0..1), синхронизация через сервер.
import { t } from './i18n.js';
import { icon } from './icons.js';
import { toast } from './util.js';

const AR = 16 / 9;
const COLORS = ['#34143f', '#d3123f', '#ff7a2f', '#1f8f6b', '#2b66d9', '#8a4fd0', '#ffffff'];
const SIZES = [{ v: 2, label: t('Тонкая') }, { v: 4, label: t('Средняя') }, { v: 8, label: t('Толстая') }];
const TOOLS = [
  { id: 'pen', icon: 'pencil', title: t('Карандаш'), key: 'p' },
  { id: 'hl', icon: 'highlighter', title: t('Маркер'), key: 'm' },
  { id: 'line', icon: 'line', title: t('Линия'), key: 'l' },
  { id: 'arrow', icon: 'arrow', title: t('Стрелка'), key: 'a' },
  { id: 'rect', icon: 'square', title: t('Прямоугольник'), key: 'r' },
  { id: 'ellipse', icon: 'circle', title: t('Овал'), key: 'o' },
  { id: 'text', icon: 'type', title: t('Текст'), key: 't' },
  { id: 'eraser', icon: 'eraser', title: t('Ластик'), key: 'e' },
];
const SHAPES = new Set(['line', 'arrow', 'rect', 'ellipse']);
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

export class Board {
  /**
   * @param {HTMLElement} root  контейнер #board
   * @param {{ emit: Function, canDraw: () => boolean, isHost: () => boolean, title: () => string }} api
   */
  constructor(root, api) {
    this.root = root;
    this.api = api;
    this.strokes = [];
    this.mine = []; // id своих штрихов — для «Отменить»
    this.tool = 'pen';
    this.color = COLORS[0];
    this.size = 4;
    this.allowAll = false;
    this.drawing = null;
    // Готовые штрихи «запекаются» в отдельный слой и больше не перерисовываются:
    // при каждом движении пера рисуется только слой + штрихи, которые ещё рисуют.
    this.base = document.createElement('canvas');
    this.bctx = this.base.getContext('2d');
    this.baseValid = false;
    this.baked = 0; // сколько первых штрихов уже в слое
    this.touched = new Map(); // id чужого штриха -> когда он последний раз менялся
    this.frame = 0;
    this.bakeTimer = 0;
    this.buildUI();
    this.canvas = root.querySelector('canvas');
    this.ctx = this.canvas.getContext('2d');
    this.wrap = root.querySelector('.board-canvas-wrap');
    this.textInput = root.querySelector('.board-text');
    new ResizeObserver(() => this.resize()).observe(this.wrap);
    this.bindPointer();
  }

  // Перерисовка только по требованию и не чаще одного раза за кадр
  invalidate(full = false) {
    if (full) {
      this.baseValid = false;
      this.baked = 0;
    }
    if (!this.frame) {
      this.frame = requestAnimationFrame(() => {
        this.frame = 0;
        this.render();
      });
    }
  }

  touch(id) {
    const s = this.find(id);
    if (!s) return;
    if (this.strokes.lastIndexOf(s) < this.baked) this.invalidate(true); // уже «запечён» — пересобираем слой
    this.touched.set(id, performance.now());
    this.invalidate();
  }

  // ---------- Интерфейс ----------
  buildUI() {
    this.root.innerHTML = `
      <div class="board-toolbar">
        <div class="bt-group">${TOOLS.map((t) => `<button class="bt" data-tool="${t.id}" title="${t.title}">${icon(t.icon, 18)}</button>`).join('')}</div>
        <div class="bt-sep"></div>
        <div class="bt-group colors">${COLORS.map((c) => `<button class="swatch" data-color="${c}" title="${t('Цвет')}" style="--c:${c}"></button>`).join('')}</div>
        <div class="bt-sep"></div>
        <div class="bt-group">${SIZES.map((s) => `<button class="bt size" data-size="${s.v}" title="${s.label} ${t('линия')}"><span style="--d:${s.v * 1.6 + 2}px"></span></button>`).join('')}</div>
        <div class="bt-sep"></div>
        <div class="bt-group">
          <button class="bt" data-act="undo" title="${t('Отменить (Ctrl+Z)')}">${icon('undo', 18)}</button>
          <button class="bt host-only" data-act="clear" title="${t('Очистить доску')}">${icon('trash', 18)}</button>
          <button class="bt" data-act="download" title="${t('Сохранить картинкой')}">${icon('download', 18)}</button>
        </div>
      </div>
      <div class="board-canvas-wrap">
        <canvas></canvas>
        <textarea class="board-text hidden" rows="1" placeholder="${t('Текст…')}"></textarea>
        <div class="board-status"></div>
      </div>`;
    this.root.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.tool) this.setTool(b.dataset.tool);
      else if (b.dataset.color) this.color = b.dataset.color;
      else if (b.dataset.size) this.size = Number(b.dataset.size);
      else if (b.dataset.act === 'undo') this.undo();
      else if (b.dataset.act === 'clear') this.clearAll();
      else if (b.dataset.act === 'download') this.download();
      else if (b.dataset.act === 'allow') this.api.emit('board:allow', !this.allowAll);
      this.syncUI();
    });
    this.syncUI();
  }

  setTool(t) {
    this.commitText();
    this.tool = t;
    this.syncUI();
  }

  syncUI() {
    const r = this.root;
    r.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('active', b.dataset.tool === this.tool));
    r.querySelectorAll('[data-color]').forEach((b) => b.classList.toggle('active', b.dataset.color === this.color));
    r.querySelectorAll('[data-size]').forEach((b) => b.classList.toggle('active', Number(b.dataset.size) === this.size));
    const can = this.api.canDraw();
    const host = this.api.isHost();
    r.classList.toggle('readonly', !can);
    r.classList.toggle('is-host', host);
    r.dataset.mode = this.tool;
    const st = r.querySelector('.board-status');
    st.innerHTML = host
      ? `<button class="board-allow${this.allowAll ? ' on' : ''}" data-act="allow">${icon(this.allowAll ? 'users' : 'lock', 15)}${this.allowAll ? t('Рисуют все') : t('Рисует только преподаватель')}</button>`
      : `<span>${icon(can ? 'pencil' : 'lock', 15)}${can ? t('Преподаватель разрешил рисовать') : t('Доску ведёт преподаватель')}</span>`;
  }

  setAllow(v) {
    this.allowAll = v;
    if (!this.api.canDraw()) this.cancelDrawing();
    this.syncUI();
  }

  // ---------- Данные ----------
  load(strokes, allowAll) {
    this.strokes = strokes || [];
    this.mine = [];
    this.touched.clear();
    this.allowAll = !!allowAll;
    this.syncUI();
    this.invalidate(true);
  }

  find(id) {
    for (let i = this.strokes.length - 1; i >= 0; i--) if (this.strokes[i].id === id) return this.strokes[i];
    return null;
  }

  onRemote(type, d) {
    if (type === 'add') {
      this.strokes.push(d);
      this.touch(d.id);
    } else if (type === 'append') {
      const s = this.find(d.id);
      if (s) {
        s.pts.push(...d.pts);
        this.touch(d.id);
      }
    } else if (type === 'set') {
      const s = this.find(d.id);
      if (s) {
        s.pts = d.pts;
        this.touch(d.id);
      }
    } else if (type === 'delete') {
      const ids = new Set(d);
      this.strokes = this.strokes.filter((s) => !ids.has(s.id));
      this.invalidate(true);
    } else if (type === 'clear') {
      this.strokes = [];
      this.mine = [];
      this.touched.clear();
      this.invalidate(true);
    }
  }

  undo() {
    while (this.mine.length) {
      const id = this.mine.pop();
      if (this.find(id)) {
        this.removeIds([id]);
        return;
      }
    }
  }

  clearAll() {
    if (!this.api.isHost() || !this.strokes.length) return;
    if (!confirm(t('Очистить доску у всех участников?'))) return;
    this.api.emit('board:clear');
    this.onRemote('clear');
  }

  removeIds(ids) {
    if (!ids.length) return;
    this.api.emit('board:delete', ids);
    this.onRemote('delete', ids);
  }

  download() {
    const c = document.createElement('canvas');
    c.width = 1920;
    c.height = 1080;
    const ctx = c.getContext('2d');
    this.paint(ctx, 1920, 1080);
    const a = document.createElement('a');
    a.href = c.toDataURL('image/png');
    a.download = t('Доска — {0}.png', this.api.title() || t('урок'));
    a.click();
  }

  // ---------- Рисование ----------
  resize() {
    const W = this.wrap.clientWidth, H = this.wrap.clientHeight;
    if (!W || !H) return; // доска скрыта — нарисуем, когда покажут
    let w = W, h = W / AR;
    if (h > H) {
      h = H;
      w = H * AR;
    }
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = Math.floor(Math.floor(w) * dpr), ch = Math.floor(Math.floor(h) * dpr);
    if (cw === this.canvas.width && ch === this.canvas.height && this.dpr === dpr) return this.invalidate();
    this.w = Math.floor(w);
    this.h = Math.floor(h);
    this.dpr = dpr;
    this.canvas.style.width = `${this.w}px`;
    this.canvas.style.height = `${this.h}px`;
    this.canvas.width = this.base.width = cw;
    this.canvas.height = this.base.height = ch;
    this.invalidate(true);
  }

  // Штрих «готов», когда его больше не рисуют: свой — после отпускания, чужой — через 0,35 с тишины
  isDone(s, now) {
    if (this.drawing?.s === s) return false;
    const t = this.touched.get(s.id);
    return !t || now - t > 350;
  }

  render() {
    if (!this.w || this.root.classList.contains('hidden')) return;
    const now = performance.now();
    const b = this.bctx;
    b.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    if (!this.baseValid) {
      paintBackground(b, this.w, this.h);
      this.baseValid = true;
      this.baked = 0;
    }
    let pending = false;
    while (this.baked < this.strokes.length) {
      const s = this.strokes[this.baked];
      if (!this.isDone(s, now)) {
        pending = true;
        break;
      }
      drawStroke(b, s, this.w, this.h);
      this.touched.delete(s.id);
      this.baked++;
    }
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(this.base, 0, 0);
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    for (let i = this.baked; i < this.strokes.length; i++) drawStroke(ctx, this.strokes[i], this.w, this.h);
    if (pending && !this.bakeTimer) {
      this.bakeTimer = setTimeout(() => {
        this.bakeTimer = 0;
        this.invalidate();
      }, 400);
    }
  }

  paint(ctx, W, H) {
    paintBackground(ctx, W, H);
    for (const s of this.strokes) drawStroke(ctx, s, W, H);
  }

  toNorm(e) {
    const r = this.rect || this.canvas.getBoundingClientRect();
    return [
      Math.round(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * 10000) / 10000,
      Math.round(Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) * 10000) / 10000,
    ];
  }

  bindPointer() {
    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      if (!this.api.canDraw()) {
        toast(t('Сейчас рисовать может только преподаватель'), { iconName: 'lock' });
        return;
      }
      e.preventDefault();
      this.rect = c.getBoundingClientRect(); // на время штриха — без лишних замеров
      const p = this.toNorm(e);
      if (this.tool === 'text') {
        this.rect = null;
        return this.startText(p);
      }
      this.commitText();
      c.setPointerCapture(e.pointerId);
      if (this.tool === 'eraser') {
        this.drawing = { eraser: true };
        this.eraseAt(p);
        return;
      }
      const s = { id: uid(), tool: this.tool, color: this.color, size: this.size, pts: SHAPES.has(this.tool) ? [...p, ...p] : [...p] };
      this.strokes.push(s);
      this.mine.push(s.id);
      this.drawing = { s, buf: [], last: 0 };
      this.api.emit('board:add', s);
      this.invalidate();
    });
    c.addEventListener('pointermove', (e) => {
      const d = this.drawing;
      if (!d) return;
      const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
      if (d.eraser) {
        for (const ev of events) this.eraseAt(this.toNorm(ev));
        return;
      }
      const s = d.s;
      if (SHAPES.has(s.tool)) {
        const p = this.toNorm(e);
        s.pts[2] = p[0];
        s.pts[3] = p[1];
      } else {
        for (const ev of events) {
          const p = this.toNorm(ev);
          const n = s.pts.length;
          if (Math.hypot(p[0] - s.pts[n - 2], p[1] - s.pts[n - 1]) < 0.0015) continue;
          s.pts.push(...p);
          d.buf.push(...p);
        }
      }
      this.invalidate();
      this.flush();
    });
    const end = () => {
      this.rect = null;
      if (!this.drawing) return;
      this.flush(true);
      this.drawing = null;
      this.invalidate();
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
    window.addEventListener('keydown', (e) => {
      if (this.root.offsetParent === null || e.target.closest('input, textarea, select')) return;
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ') {
        e.preventDefault();
        this.undo();
      }
    });
  }

  flush(force = false) {
    const d = this.drawing;
    if (!d || d.eraser) return;
    const now = performance.now();
    if (!force && now - d.last < 40) return;
    d.last = now;
    if (SHAPES.has(d.s.tool)) this.api.emit('board:set', { id: d.s.id, pts: d.s.pts });
    else if (d.buf.length) {
      this.api.emit('board:append', { id: d.s.id, pts: d.buf });
      d.buf = [];
    }
  }

  cancelDrawing() {
    this.drawing = null;
    this.textInput.classList.add('hidden');
  }

  eraseAt([x, y]) {
    const tol = 0.012;
    const hit = this.strokes.filter((s) => nearBox(s, x, y, tol + 0.05) && hitStroke(s, x, y, tol, this.w, this.h)).map((s) => s.id);
    this.removeIds(hit);
  }

  // ---------- Текст ----------
  startText(p) {
    this.commitText();
    const ta = this.textInput;
    const r = this.canvas.getBoundingClientRect();
    const wr = this.wrap.getBoundingClientRect();
    const fs = fontPx(this.size, this.w);
    ta.style.left = `${r.left - wr.left + p[0] * r.width}px`;
    ta.style.top = `${r.top - wr.top + p[1] * r.height}px`;
    ta.style.fontSize = `${fs}px`;
    ta.style.color = this.color === '#ffffff' ? '#34143f' : this.color;
    ta.value = '';
    ta.classList.remove('hidden');
    this.textAt = p;
    setTimeout(() => ta.focus(), 0);
    ta.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        this.commitText();
      } else if (e.key === 'Escape') {
        ta.value = '';
        this.commitText();
      }
    };
    ta.oninput = () => {
      ta.style.height = 'auto';
      ta.style.height = `${ta.scrollHeight}px`;
    };
    ta.onblur = () => this.commitText();
  }

  commitText() {
    const ta = this.textInput;
    if (!this.textAt) return;
    const text = ta.value.trim().slice(0, 500);
    const p = this.textAt;
    this.textAt = null;
    ta.classList.add('hidden');
    if (!text) return;
    const s = { id: uid(), tool: 'text', color: this.color, size: this.size, pts: p, text };
    this.strokes.push(s);
    this.mine.push(s.id);
    this.api.emit('board:add', s);
    this.invalidate();
  }
}

// Белый лист в клетку, как в тетради
function paintBackground(ctx, W, H) {
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = 'rgba(52, 20, 63, 0.06)';
  ctx.lineWidth = 1;
  const step = W / 40;
  ctx.beginPath();
  for (let x = step; x < W; x += step) { ctx.moveTo(Math.round(x) + 0.5, 0); ctx.lineTo(Math.round(x) + 0.5, H); }
  for (let y = step; y < H; y += step) { ctx.moveTo(0, Math.round(y) + 0.5); ctx.lineTo(W, Math.round(y) + 0.5); }
  ctx.stroke();
}

// ---------- Отрисовка штрихов ----------
const fontPx = (size, W) => (14 + size * 4) * (W / 1000);

function drawStroke(ctx, s, W, H) {
  const k = W / 1000;
  const p = s.pts;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = s.color;
  ctx.fillStyle = s.color;
  ctx.lineWidth = Math.max(1, s.size * k * (s.tool === 'hl' ? 4 : 1));
  if (s.tool === 'hl') ctx.globalAlpha = 0.35;
  if (s.tool === 'pen' || s.tool === 'hl') {
    if (p.length === 2) {
      ctx.beginPath();
      ctx.arc(p[0] * W, p[1] * H, ctx.lineWidth / 2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.moveTo(p[0] * W, p[1] * H);
      for (let i = 2; i < p.length - 2; i += 2) {
        const mx = ((p[i] + p[i + 2]) / 2) * W, my = ((p[i + 1] + p[i + 3]) / 2) * H;
        ctx.quadraticCurveTo(p[i] * W, p[i + 1] * H, mx, my);
      }
      ctx.lineTo(p[p.length - 2] * W, p[p.length - 1] * H);
      ctx.stroke();
    }
  } else if (s.tool === 'line' || s.tool === 'arrow') {
    const [x1, y1, x2, y2] = [p[0] * W, p[1] * H, p[2] * W, p[3] * H];
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    if (s.tool === 'arrow' && Math.hypot(x2 - x1, y2 - y1) > 4) {
      const a = Math.atan2(y2 - y1, x2 - x1);
      const len = Math.max(10 * k, ctx.lineWidth * 4);
      ctx.beginPath();
      ctx.moveTo(x2, y2);
      ctx.lineTo(x2 - len * Math.cos(a - 0.45), y2 - len * Math.sin(a - 0.45));
      ctx.moveTo(x2, y2);
      ctx.lineTo(x2 - len * Math.cos(a + 0.45), y2 - len * Math.sin(a + 0.45));
      ctx.stroke();
    }
  } else if (s.tool === 'rect') {
    ctx.strokeRect(Math.min(p[0], p[2]) * W, Math.min(p[1], p[3]) * H, Math.abs(p[2] - p[0]) * W, Math.abs(p[3] - p[1]) * H);
  } else if (s.tool === 'ellipse') {
    ctx.beginPath();
    ctx.ellipse(((p[0] + p[2]) / 2) * W, ((p[1] + p[3]) / 2) * H, (Math.abs(p[2] - p[0]) / 2) * W, (Math.abs(p[3] - p[1]) / 2) * H, 0, 0, Math.PI * 2);
    ctx.stroke();
  } else if (s.tool === 'text') {
    const fs = fontPx(s.size, W);
    ctx.font = `500 ${fs}px Commissioner, "Segoe UI", system-ui, sans-serif`;
    ctx.textBaseline = 'top';
    if (s.color === '#ffffff') ctx.fillStyle = '#34143f';
    String(s.text).split('\n').forEach((line, i) => ctx.fillText(line, p[0] * W + 2, p[1] * H + 6 * k + i * fs * 1.25));
  }
  ctx.restore();
}

// Быстрая проверка по габаритам штриха: ластик не перебирает каждую точку далёких штрихов
const boxes = new WeakMap();
function nearBox(s, x, y, pad) {
  if (s.tool === 'text') return true;
  const p = s.pts;
  let b = boxes.get(s);
  if (!b || b.p !== p || b.n !== p.length) {
    b = { p, n: p.length, x1: 1, y1: 1, x2: 0, y2: 0 };
    for (let i = 0; i < p.length; i += 2) {
      if (p[i] < b.x1) b.x1 = p[i];
      if (p[i] > b.x2) b.x2 = p[i];
      if (p[i + 1] < b.y1) b.y1 = p[i + 1];
      if (p[i + 1] > b.y2) b.y2 = p[i + 1];
    }
    boxes.set(s, b);
  }
  return x >= b.x1 - pad && x <= b.x2 + pad && y >= b.y1 - pad * 1.8 && y <= b.y2 + pad * 1.8;
}

function segDist(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1, dy = y2 - y1;
  const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / l2)) : 0;
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function hitStroke(s, x, y, tol, W, H) {
  const p = s.pts;
  // работаем в пикселях, чтобы допуск был одинаковым по осям
  const X = x * W, Y = y * H, T = tol * W + s.size * (W / 1000) * (s.tool === 'hl' ? 2 : 0.5);
  if (s.tool === 'pen' || s.tool === 'hl') {
    if (p.length === 2) return Math.hypot(X - p[0] * W, Y - p[1] * H) < T;
    for (let i = 0; i < p.length - 2; i += 2) if (segDist(X, Y, p[i] * W, p[i + 1] * H, p[i + 2] * W, p[i + 3] * H) < T) return true;
    return false;
  }
  if (s.tool === 'line' || s.tool === 'arrow') return segDist(X, Y, p[0] * W, p[1] * H, p[2] * W, p[3] * H) < T;
  if (s.tool === 'rect') {
    const [x1, y1, x2, y2] = [p[0] * W, p[1] * H, p[2] * W, p[3] * H];
    return [[x1, y1, x2, y1], [x2, y1, x2, y2], [x2, y2, x1, y2], [x1, y2, x1, y1]].some((e) => segDist(X, Y, ...e) < T);
  }
  if (s.tool === 'ellipse') {
    const cx = ((p[0] + p[2]) / 2) * W, cy = ((p[1] + p[3]) / 2) * H;
    const rx = Math.max(1, (Math.abs(p[2] - p[0]) / 2) * W), ry = Math.max(1, (Math.abs(p[3] - p[1]) / 2) * H);
    const d = Math.hypot((X - cx) / rx, (Y - cy) / ry);
    return Math.abs(d - 1) * Math.min(rx, ry) < T;
  }
  if (s.tool === 'text') {
    const fs = fontPx(s.size, W);
    const lines = String(s.text).split('\n');
    const w = Math.max(...lines.map((l) => l.length)) * fs * 0.55;
    const h = lines.length * fs * 1.25 + 6;
    return X >= p[0] * W - T && X <= p[0] * W + w + T && Y >= p[1] * H - T && Y <= p[1] * H + h + T;
  }
  return false;
}
