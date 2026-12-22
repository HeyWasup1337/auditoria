// Аккаунты преподавателей, классы и расписание.
const express = require('express');
const crypto = require('crypto');

const SESSION_DAYS = 30;
const COLORS = ['#ff7a2f', '#7dbef5', '#7fd6b4', '#ff9eb5', '#b9a0f5', '#b5d56a', '#f0776a', '#e3c79d'];
// Цвета прежнего оформления: у уже созданных классов показываем их новые пары
const OLD_COLORS = ['#5b57f0', '#0ea5e9', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899', '#14b8a6'];

const clean = (s, max) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const newId = () => crypto.randomBytes(9).toString('base64url');

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `${salt}:${crypto.scryptSync(password, salt, 64).toString('hex')}`;
}

function checkPassword(password, stored) {
  const [salt, hash] = String(stored).split(':');
  if (!salt || !hash) return false;
  const a = crypto.scryptSync(password, salt, 64);
  const b = Buffer.from(hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

/**
 * @param {import('./store').Store} db
 * @param {{ createRoom: Function, getRoom: Function, deleteRoom: Function, renameRoom: Function }} roomsApi
 */
const freshColor = (c) => COLORS[OLD_COLORS.indexOf(c)] || c;

function createAccounts(db, roomsApi) {
  const d = db.data;

  /** Пользователь по заголовку Cookie (используется и в сокетах). */
  function userFromCookie(cookieHeader) {
    const sid = parseCookies(cookieHeader).sid;
    const s = sid && d.sessions[sid];
    if (!s) return null;
    if (Date.now() - s.createdAt > SESSION_DAYS * 864e5) {
      delete d.sessions[sid];
      db.save();
      return null;
    }
    return d.users.find((u) => u.id === s.userId) || null;
  }

  const publicUser = (u) => ({ id: u.id, name: u.name, email: u.email });

  function startSession(req, res, user) {
    const sid = crypto.randomBytes(32).toString('hex');
    d.sessions[sid] = { userId: user.id, createdAt: Date.now() };
    db.save();
    const secure = req.secure ? '; Secure' : '';
    res.setHeader('Set-Cookie', `sid=${sid}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86400}${secure}`);
  }

  // Ограничение попыток входа: 10 попыток за 10 минут с одного адреса
  const attempts = new Map();
  function tooMany(ip) {
    const now = Date.now();
    const list = (attempts.get(ip) || []).filter((t) => now - t < 10 * 60e3);
    list.push(now);
    attempts.set(ip, list);
    return list.length > 10;
  }

  const router = express.Router();

  const auth = (req, res, next) => {
    const user = userFromCookie(req.headers.cookie);
    if (!user) return res.status(401).json({ error: 'Нужно войти в аккаунт' });
    req.user = user;
    next();
  };

  // ---------- Регистрация и вход ----------
  router.post('/auth/register', (req, res) => {
    const name = clean(req.body?.name, 60);
    const email = clean(req.body?.email, 120).toLowerCase();
    const password = String(req.body?.password ?? '');
    if (!name) return res.status(400).json({ error: 'Укажите имя' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Проверьте адрес почты' });
    if (password.length < 6) return res.status(400).json({ error: 'Пароль должен быть не короче 6 символов' });
    if (d.users.some((u) => u.email === email)) return res.status(409).json({ error: 'Аккаунт с этой почтой уже есть — войдите' });
    const user = { id: newId(), name, email, pass: hashPassword(password), createdAt: Date.now() };
    d.users.push(user);
    startSession(req, res, user);
    res.json({ user: publicUser(user) });
  });

  router.post('/auth/login', (req, res) => {
    if (tooMany(req.ip)) return res.status(429).json({ error: 'Слишком много попыток. Подождите 10 минут' });
    const email = clean(req.body?.email, 120).toLowerCase();
    const user = d.users.find((u) => u.email === email);
    if (!user || !checkPassword(String(req.body?.password ?? ''), user.pass)) {
      return res.status(401).json({ error: 'Неверная почта или пароль' });
    }
    startSession(req, res, user);
    res.json({ user: publicUser(user) });
  });

  router.post('/auth/logout', (req, res) => {
    const sid = parseCookies(req.headers.cookie).sid;
    if (sid && d.sessions[sid]) {
      delete d.sessions[sid];
      db.save();
    }
    res.setHeader('Set-Cookie', 'sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
    res.json({ ok: true });
  });

  router.get('/me', auth, (req, res) => res.json({ user: publicUser(req.user) }));

  // ---------- Классы ----------
  const classOut = (c) => {
    const room = roomsApi.getRoom(c.roomCode);
    return { id: c.id, name: c.name, color: freshColor(c.color), roomCode: c.roomCode, createdAt: c.createdAt, live: room ? room.participants.size : 0 };
  };
  const ownClass = (req) => d.classes.find((c) => c.id === req.params.id && c.ownerId === req.user.id);

  router.get('/classes', auth, (req, res) => {
    res.json({ classes: d.classes.filter((c) => c.ownerId === req.user.id).map(classOut) });
  });

  router.post('/classes', auth, (req, res) => {
    const name = clean(req.body?.name, 80);
    if (!name) return res.status(400).json({ error: 'Укажите название класса' });
    if (d.classes.filter((c) => c.ownerId === req.user.id).length >= 100) return res.status(400).json({ error: 'Слишком много классов' });
    const color = COLORS.includes(req.body?.color) ? req.body.color : COLORS[d.classes.length % COLORS.length];
    const room = roomsApi.createRoom(name, req.user.id);
    const c = { id: newId(), ownerId: req.user.id, name, color, roomCode: room.code, createdAt: Date.now() };
    d.classes.push(c);
    db.save();
    res.json({ class: classOut(c) });
  });

  router.patch('/classes/:id', auth, (req, res) => {
    const c = ownClass(req);
    if (!c) return res.status(404).json({ error: 'Класс не найден' });
    const name = clean(req.body?.name, 80);
    if (name) {
      c.name = name;
      roomsApi.renameRoom(c.roomCode, name);
    }
    if (COLORS.includes(req.body?.color)) c.color = req.body.color;
    db.save();
    res.json({ class: classOut(c) });
  });

  router.delete('/classes/:id', auth, (req, res) => {
    const c = ownClass(req);
    if (!c) return res.status(404).json({ error: 'Класс не найден' });
    d.classes = d.classes.filter((x) => x.id !== c.id);
    d.lessons = d.lessons.filter((l) => l.classId !== c.id);
    roomsApi.deleteRoom(c.roomCode);
    db.save();
    res.json({ ok: true });
  });

  // ---------- Журнал посещаемости ----------
  router.get('/classes/:id/attendance', auth, (req, res) => {
    const c = ownClass(req);
    if (!c) return res.status(404).json({ error: 'Класс не найден' });
    const sessions = (d.attendance || [])
      .filter((s) => s.roomCode === c.roomCode)
      .sort((a, b) => b.start - a.start)
      .slice(0, 200);
    res.json({ sessions });
  });

  // ---------- Расписание ----------
  function readLesson(body, userId) {
    const cls = d.classes.find((c) => c.id === body?.classId && c.ownerId === userId);
    if (!cls) return { error: 'Выберите класс' };
    const start = Number(body.start);
    if (!Number.isFinite(start) || start < 0) return { error: 'Укажите дату и время' };
    const duration = Math.round(Number(body.duration));
    if (!(duration >= 5 && duration <= 600)) return { error: 'Длительность — от 5 до 600 минут' };
    const until = body.until ? Number(body.until) : null;
    return {
      classId: cls.id,
      topic: clean(body.topic, 120),
      start,
      duration,
      weekly: !!body.weekly,
      until: Number.isFinite(until) ? until : null,
    };
  }

  const lessonOut = (l) => ({ id: l.id, classId: l.classId, topic: l.topic, start: l.start, duration: l.duration, weekly: l.weekly, until: l.until, skips: l.skips || [] });
  const ownLesson = (req) => d.lessons.find((l) => l.id === req.params.id && l.ownerId === req.user.id);

  router.get('/lessons', auth, (req, res) => {
    res.json({ lessons: d.lessons.filter((l) => l.ownerId === req.user.id).map(lessonOut) });
  });

  router.post('/lessons', auth, (req, res) => {
    const days = Array.isArray(req.body?.starts) ? req.body.starts.slice(0, 7) : [req.body?.start];
    const created = [];
    for (const start of days) {
      const data = readLesson({ ...req.body, start }, req.user.id);
      if (data.error) return res.status(400).json({ error: data.error });
      created.push({ id: newId(), ownerId: req.user.id, ...data, skips: [], createdAt: Date.now() });
    }
    d.lessons.push(...created);
    db.save();
    res.json({ lessons: created.map(lessonOut) });
  });

  router.patch('/lessons/:id', auth, (req, res) => {
    const l = ownLesson(req);
    if (!l) return res.status(404).json({ error: 'Занятие не найдено' });
    const data = readLesson({ ...lessonOut(l), ...req.body }, req.user.id);
    if (data.error) return res.status(400).json({ error: data.error });
    Object.assign(l, data);
    db.save();
    res.json({ lesson: lessonOut(l) });
  });

  // Отменить одно занятие из повторяющейся серии
  router.post('/lessons/:id/skip', auth, (req, res) => {
    const l = ownLesson(req);
    const at = Number(req.body?.at);
    if (!l || !Number.isFinite(at)) return res.status(404).json({ error: 'Занятие не найдено' });
    l.skips = [...new Set([...(l.skips || []), at])].slice(-200);
    db.save();
    res.json({ lesson: lessonOut(l) });
  });

  router.delete('/lessons/:id', auth, (req, res) => {
    const l = ownLesson(req);
    if (!l) return res.status(404).json({ error: 'Занятие не найдено' });
    d.lessons = d.lessons.filter((x) => x.id !== l.id);
    db.save();
    res.json({ ok: true });
  });

  // ---------- Публичная страница класса (для учеников) ----------
  router.get('/public/class/:code', (req, res) => {
    const code = String(req.params.code).toLowerCase();
    const c = d.classes.find((x) => x.roomCode === code);
    if (!c) return res.status(404).json({ error: 'Класс не найден' });
    const teacher = d.users.find((u) => u.id === c.ownerId);
    const room = roomsApi.getRoom(c.roomCode);
    res.json({
      name: c.name,
      color: freshColor(c.color),
      roomCode: c.roomCode,
      teacher: teacher?.name || '',
      live: room ? room.participants.size : 0,
      lessons: d.lessons.filter((l) => l.classId === c.id).map((l) => ({ ...lessonOut(l), id: undefined })),
    });
  });

  return { router, userFromCookie };
}

module.exports = { createAccounts, parseCookies };
