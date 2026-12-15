// Записи уроков: браузер преподавателя записывает урок и присылает файл частями каждые несколько секунд,
// поэтому даже при сбое сохраняется всё, что было записано до него.
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const TYPES = { mp4: 'video/mp4', webm: 'video/webm' };

function createRecordings({ db, dataDir, getRoom, userFromCookie }) {
  const dir = path.join(dataDir, 'recordings');
  if (!Array.isArray(db.data.recordings)) db.data.recordings = [];
  const list = () => db.data.recordings;
  const uploads = new Map(); // id -> { token, seq, file, chain }
  const fileOf = (r) => path.join(dir, `${r.id}.${r.ext}`);
  const sizeOf = (r) => {
    try { return fs.statSync(fileOf(r)).size; } catch { return 0; }
  };

  // Незаконченные записи (сервер выключили во время урока) считаем завершёнными
  for (const r of list()) {
    if (!r.end) {
      r.end = r.start;
      try { r.end = fs.statSync(fileOf(r)).mtimeMs; } catch { /* файла нет */ }
      r.durationMs = Math.max(0, r.end - r.start);
    }
  }

  function begin(room, me, mime) {
    fs.mkdirSync(dir, { recursive: true });
    const ext = /mp4/.test(String(mime)) ? 'mp4' : 'webm';
    const rec = {
      id: crypto.randomUUID(), code: room.code, title: room.title, ownerId: room.ownerId || null,
      by: me.name, start: Date.now(), end: null, durationMs: 0, ext,
    };
    list().push(rec);
    db.save();
    const token = crypto.randomBytes(16).toString('hex');
    uploads.set(rec.id, { token, seq: 0, chain: Promise.resolve() });
    fs.writeFileSync(fileOf(rec), '');
    return { id: rec.id, token };
  }

  function finish(rec, durationMs) {
    uploads.delete(rec.id);
    rec.end = Date.now();
    rec.durationMs = Math.round(Number(durationMs) > 0 ? Math.min(Number(durationMs), rec.end - rec.start + 60e3) : rec.end - rec.start);
    rec.size = sizeOf(rec);
    db.save();
  }

  const out = (r) => ({
    id: r.id, title: r.title, by: r.by, start: r.start, durationMs: r.durationMs || 0,
    size: r.size || sizeOf(r), ext: r.ext, live: !r.end,
  });

  const canManage = (req, rec) => {
    const room = getRoom(rec.code);
    const user = userFromCookie(req.headers.cookie);
    if (user && rec.ownerId && user.id === rec.ownerId) return true;
    return !!room && typeof req.headers['x-host-key'] === 'string' && req.headers['x-host-key'] === room.hostKey;
  };

  const router = express.Router();

  // часть записи (по порядку)
  router.post('/rec/:id/chunk', express.raw({ type: () => true, limit: '40mb' }), (req, res) => {
    const up = uploads.get(req.params.id);
    const rec = list().find((r) => r.id === req.params.id);
    if (!up || !rec || req.query.t !== up.token) return res.status(404).json({ error: 'Запись не найдена' });
    const seq = Number(req.query.seq);
    up.chain = up.chain.then(async () => {
      if (seq < up.seq) return res.json({ ok: true }); // повтор уже принятой части
      if (seq !== up.seq) return res.status(409).json({ error: 'Нарушен порядок частей' });
      await fs.promises.appendFile(fileOf(rec), req.body);
      up.seq++;
      res.json({ ok: true });
    }).catch((e) => {
      console.error('Запись: не удалось сохранить часть', e.message);
      if (!res.headersSent) res.status(500).json({ error: 'Не удалось сохранить' });
    });
  });

  router.post('/rec/:id/finish', (req, res) => {
    const up = uploads.get(req.params.id);
    const rec = list().find((r) => r.id === req.params.id);
    if (!up || !rec || req.query.t !== up.token) return res.status(404).json({ error: 'Запись не найдена' });
    up.chain.then(() => {
      finish(rec, req.body?.durationMs);
      res.json({ recording: out(rec) });
    });
  });

  // список записей урока (доступен всем, у кого есть ссылка на урок)
  router.get('/recordings', (req, res) => {
    const code = String(req.query.code || '').toLowerCase();
    res.json({
      recordings: list().filter((r) => r.code === code).map(out).filter((r) => r.size > 0 || r.live).sort((a, b) => b.start - a.start),
    });
  });

  router.delete('/recordings/:id', (req, res) => {
    const rec = list().find((r) => r.id === req.params.id);
    if (!rec) return res.status(404).json({ error: 'Запись не найдена' });
    if (!canManage(req, rec)) return res.status(403).json({ error: 'Нет прав' });
    db.data.recordings = list().filter((r) => r !== rec);
    uploads.delete(rec.id);
    fs.unlink(fileOf(rec), () => {});
    db.save();
    res.json({ ok: true });
  });

  // просмотр и скачивание (с поддержкой перемотки)
  function serve(req, res) {
    const rec = list().find((r) => r.id === req.params.id);
    if (!rec || !fs.existsSync(fileOf(rec))) return res.status(404).send('Запись не найдена');
    const d = new Date(rec.start);
    const p2 = (n) => String(n).padStart(2, '0');
    const name = `${rec.title} ${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}-${p2(d.getMinutes())}.${rec.ext}`.replace(/[\\/:*?"<>|]/g, ' ');
    res.type(TYPES[rec.ext]);
    if (req.query.dl) res.attachment(name);
    res.sendFile(fileOf(rec), { acceptRanges: true, cacheControl: false });
  }

  // Преподаватель вышел, не остановив запись (закрыл вкладку, пропала сеть):
  // ждём опоздавшие части, затем закрываем запись сами, а пустую удаляем.
  function release(id) {
    setTimeout(() => {
      const up = uploads.get(id);
      const rec = list().find((r) => r.id === id);
      if (!up || !rec) return;
      up.chain.then(() => {
        if (!uploads.has(id)) return;
        finish(rec);
        if (!rec.size) {
          db.data.recordings = list().filter((r) => r !== rec);
          fs.unlink(fileOf(rec), () => {});
          db.save();
        }
      });
    }, 30e3);
  }

  return {
    router, serve, begin, release,
    deleteForRoom(code) {
      for (const r of list().filter((x) => x.code === code)) fs.unlink(fileOf(r), () => {});
      db.data.recordings = list().filter((x) => x.code !== code);
    },
  };
}

module.exports = { createRecordings };
