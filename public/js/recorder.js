// Запись урока прямо в браузере преподавателя.
// Видео: то, что видно в рабочей области урока (плитки, экран, доска) — без кнопок интерфейса.
// Звук: свой микрофон и голоса всех собеседников, смешанные в один поток.
import { t } from './i18n.js';

const W = 1280, H = 720;
const MIMES = ['video/mp4;codecs=avc1.42E01F,opus', 'video/mp4;codecs=avc1,opus', 'video/mp4', 'video/webm;codecs=vp8,opus', 'video/webm'];

export const canRecord = () => typeof MediaRecorder !== 'undefined' && !!HTMLCanvasElement.prototype.captureStream;
export const pickMime = () => MIMES.find((m) => MediaRecorder.isTypeSupported(m)) || '';

// Таймер в отдельном потоке: в свёрнутой вкладке обычные таймеры замедляются до раза в секунду
function workerTicker(ms, fn) {
  const src = 'let t; onmessage = (e) => { clearInterval(t); if (e.data) t = setInterval(() => postMessage(0), e.data); };';
  try {
    const w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
    w.onmessage = fn;
    w.postMessage(ms);
    return () => w.terminate();
  } catch {
    const t = setInterval(fn, ms);
    return () => clearInterval(t);
  }
}

function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

export class LessonRecorder {
  /**
   * @param {{ stage: HTMLElement, audioCtx: AudioContext, fps: number, bitrate: number,
   *           onChunk: (blob: Blob) => void, onStop: () => void }} o
   */
  constructor(o) {
    this.o = o;
    this.sources = new Map();
  }

  start(tracks) {
    const o = this.o;
    this.canvas = document.createElement('canvas');
    this.canvas.width = W;
    this.canvas.height = H;
    this.g = this.canvas.getContext('2d', { alpha: false });
    this.draw();
    this.dest = o.audioCtx.createMediaStreamDestination();
    this.setAudio(tracks);
    const stream = new MediaStream([...this.canvas.captureStream(o.fps).getVideoTracks(), ...this.dest.stream.getAudioTracks()]);
    this.mime = pickMime();
    this.mr = new MediaRecorder(stream, { mimeType: this.mime || undefined, videoBitsPerSecond: o.bitrate, audioBitsPerSecond: 96000 });
    this.mr.ondataavailable = (e) => e.data.size && o.onChunk(e.data);
    this.mr.onstop = () => o.onStop();
    this.startedAt = Date.now();
    this.mr.start(4000); // кусочек каждые 4 секунды сразу уходит на сервер
    this.stopTick = workerTicker(Math.round(1000 / o.fps), () => this.draw());
  }

  // tracks: Map(id -> MediaStreamTrack) — микрофоны всех, кого слышно
  setAudio(tracks) {
    if (!this.dest) return;
    for (const [id, s] of this.sources) {
      if (tracks.get(id) !== s.track || s.track.readyState === 'ended') {
        try { s.node.disconnect(); } catch { /* уже отключён */ }
        this.sources.delete(id);
      }
    }
    for (const [id, t] of tracks) {
      if (!t || t.readyState !== 'live' || this.sources.has(id)) continue;
      try {
        const node = this.o.audioCtx.createMediaStreamSource(new MediaStream([t]));
        node.connect(this.dest);
        this.sources.set(id, { node, track: t });
      } catch (e) {
        console.warn('rec audio', e);
      }
    }
  }

  stop() {
    this.stopTick?.();
    for (const s of this.sources.values()) {
      try { s.node.disconnect(); } catch { /* уже отключён */ }
    }
    this.sources.clear();
    if (this.mr && this.mr.state !== 'inactive') this.mr.stop();
    else this.o.onStop();
  }

  get duration() {
    return this.startedAt ? Date.now() - this.startedAt : 0;
  }

  // Кадр: повторяем раскладку рабочей области, масштабируя её в 1280×720
  draw() {
    const g = this.g;
    const stage = this.o.stage;
    g.fillStyle = '#1c0a22';
    g.fillRect(0, 0, W, H);
    const sr = stage.getBoundingClientRect();
    if (!sr.width || !sr.height) return;
    const k = Math.min(W / sr.width, H / sr.height);
    const ox = (W - sr.width * k) / 2, oy = (H - sr.height * k) / 2;
    const map = (r) => [ox + (r.left - sr.left) * k, oy + (r.top - sr.top) * k, r.width * k, r.height * k];

    const board = stage.querySelector('.board:not(.hidden) canvas');
    if (board?.width) {
      const [x, y, w, h] = map(board.getBoundingClientRect());
      g.save();
      roundRect(g, x, y, w, h, 12 * k);
      g.clip();
      g.drawImage(board, x, y, w, h);
      g.restore();
    }

    for (const tile of stage.querySelectorAll('.tile[data-id]')) {
      const r = tile.getBoundingClientRect();
      if (!r.width || r.bottom < sr.top || r.top > sr.bottom || r.right < sr.left || r.left > sr.right) continue;
      const [x, y, w, h] = map(r);
      const rad = Math.min(16 * k, w / 8);
      g.save();
      roundRect(g, x, y, w, h, rad);
      g.clip();
      g.fillStyle = '#2c1335';
      g.fillRect(x, y, w, h);
      const v = tile.querySelector('video');
      if (!tile.classList.contains('video-off') && v?.videoWidth) {
        const vr = v.videoWidth / v.videoHeight, tr = w / h;
        const contain = tile.classList.contains('screen');
        let dw = w, dh = h;
        if (contain ? vr > tr : vr < tr) dh = w / vr;
        else dw = h * vr;
        g.drawImage(v, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh); // своё видео — без зеркала, как видят другие
      } else {
        // камера выключена: плитка цвета кресла участника и инициалы
        const av = tile.querySelector('.tile-avatar span');
        g.fillStyle = av?.style.background || '#ff7a2f';
        g.fillRect(x, y, w, h);
        g.fillStyle = '#34143f';
        g.font = `800 ${Math.round(Math.min(w, h) * 0.34)}px Commissioner, "Segoe UI", system-ui, sans-serif`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText(av?.textContent || '', x + w / 2, y + h / 2 + 1);
      }
      if (tile.classList.contains('speaking')) {
        g.strokeStyle = '#ff7a2f';
        g.lineWidth = 4;
        roundRect(g, x + 2, y + 2, w - 4, h - 4, rad);
        g.stroke();
      }
      const name = tile.querySelector('.tile-name')?.textContent.replace(t('(вы)'), '').trim();
      if (name) {
        const fs = Math.max(11, Math.min(15, h / 14));
        g.font = `600 ${fs}px Commissioner, "Segoe UI", system-ui, sans-serif`;
        g.textAlign = 'left';
        g.textBaseline = 'middle';
        const tw = Math.min(g.measureText(name).width, w - 30);
        g.fillStyle = 'rgba(28, 10, 34, .78)';
        roundRect(g, x + 8, y + h - fs * 2 - 8, tw + 16, fs * 2, 8);
        g.fill();
        g.fillStyle = '#fff';
        g.fillText(name, x + 16, y + h - fs - 8, w - 30);
      }
      g.restore();
    }
  }
}
