// Аудитория — сервер: раздаёт сайт, хранит уроки и передаёт сигналы WebRTC между участниками.
const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { Server } = require('socket.io');
const { Store } = require('./lib/store');
const { createAccounts } = require('./lib/accounts');
const { createRecordings } = require('./lib/recordings');
const { createTunnel } = require('./lib/tunnel');
const { tr, langOf, sendPage } = require('./lib/i18n');

const PORT = Number(process.env.PORT) || 3000;
const MAX_PARTICIPANTS = 16; // связь «каждый с каждым» комфортна примерно до 12–16 человек
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, 'data');
const ROOMS_FILE = path.join(DATA_DIR, 'rooms.json');
const BOARD_TOOLS = ['pen', 'hl', 'line', 'arrow', 'rect', 'ellipse', 'text'];
const newBoard = () => ({ open: false, allowAll: false, strokes: [] });
const REACTIONS = ['👍', '❤️', '😂', '👏', '🎉', '🤔', '😮', '🙏'];

const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 1e6 });

app.disable('x-powered-by');
app.set('trust proxy', true); // за туннелем/прокси правильно определяем https
app.use(express.json({ limit: '10kb' }));
// ---------- Поисковики (SEO) ----------
// Адрес сайта для ссылок в поиске. Для постоянного домена задайте SITE_URL, например https://auditoria.example
const siteUrl = (req) => (process.env.SITE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
app.get(['/', '/index.html', '/index'], (req, res) => sendPage(req, res, 'index.html', { SITE: siteUrl(req) }));
app.get('/robots.txt', (req, res) => res.type('text/plain').send([
  'User-agent: *',
  'Allow: /$',
  'Disallow: /app',
  'Disallow: /login',
  'Disallow: /r/',
  'Disallow: /s/',
  'Disallow: /rec/',
  'Disallow: /api/',
  '',
  `Sitemap: ${siteUrl(req)}/sitemap.xml`,
  '',
].join('\n')));
const BUILD_DATE = new Date(fs.statSync(path.join(__dirname, 'public', 'index.html')).mtimeMs).toISOString().slice(0, 10);
app.get('/sitemap.xml', (req, res) => res.type('application/xml').send(
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${['en', 'ru'].map((lang) =>
    `  <url><loc>${siteUrl(req)}/?lang=${lang}</loc><lastmod>${BUILD_DATE}</lastmod><changefreq>monthly</changefreq><priority>1.0</priority></url>\n`).join('')}</urlset>\n`));
// личные страницы и данные не попадают в поиск
app.use(['/api', '/rec', '/r', '/s', '/app', '/login'], (_req, res, next) => {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  next();
});

// ---------- Страницы ----------
// Стоят до статики: каждая страница собирается на языке посетителя
const page = (file) => (req, res) => sendPage(req, res, file);
app.get(['/r/:code', '/room', '/room.html'], page('room.html'));
app.get(['/s/:code', '/class', '/class.html'], page('class.html'));
app.get(['/login', '/login.html'], page('login.html'));
app.get(['/app', '/app.html'], page('app.html'));
const MANIFEST = JSON.parse(fs.readFileSync(path.join(__dirname, 'public', 'site.webmanifest'), 'utf8'));
app.get('/site.webmanifest', (req, res) => {
  const lang = langOf(req.headers);
  res.vary('Accept-Language').vary('Cookie').type('application/manifest+json')
    .send(JSON.stringify({ ...MANIFEST, lang, name: tr(MANIFEST.name, lang), short_name: tr(MANIFEST.short_name, lang) }));
});

app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'], index: false }));

// ---------- Хранилище уроков ----------
/** code -> { code, title, hostKey, createdAt, participants: Map, chat: [] } */
const rooms = new Map();

function loadRooms() {
  try {
    const list = JSON.parse(fs.readFileSync(ROOMS_FILE, 'utf8'));
    for (const r of list) rooms.set(r.code, { ...r, participants: new Map(), chat: [], board: newBoard() });
  } catch { /* первый запуск — файла ещё нет */ }
}

function saveRooms() {
  const list = [...rooms.values()].map(({ code, title, hostKey, ownerId, createdAt }) => ({ code, title, hostKey, ownerId, createdAt }));
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFile(ROOMS_FILE, JSON.stringify(list, null, 2), (err) => err && console.error('Не удалось сохранить уроки:', err));
}

const ALPHABET = 'abcdefghjkmnpqrstuvwxyz';
function genCode() {
  const part = (n) => Array.from(crypto.randomBytes(n), (b) => ALPHABET[b % ALPHABET.length]).join('');
  let code;
  do code = `${part(3)}-${part(4)}-${part(3)}`; while (rooms.has(code));
  return code;
}

const clean = (s, max) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const normCode = (s) => String(s ?? '').trim().toLowerCase().slice(0, 20);

// ---------- HTTP API ----------
function createRoom(title, ownerId = null) {
  const code = genCode();
  const room = {
    code, title, ownerId, hostKey: crypto.randomBytes(16).toString('hex'), createdAt: Date.now(),
    participants: new Map(), chat: [], board: newBoard(),
  };
  rooms.set(code, room);
  saveRooms();
  return room;
}

// ---------- Аккаунты, классы, расписание ----------
const db = new Store(path.join(DATA_DIR, 'db.json'), { users: [], sessions: {}, classes: [], lessons: [], attendance: [], recordings: [] });
const accounts = createAccounts(db, {
  createRoom,
  getRoom: (code) => rooms.get(code),
  renameRoom: (code, title) => {
    const r = rooms.get(code);
    if (r) { r.title = title; saveRooms(); }
  },
  deleteRoom: (code) => {
    const r = rooms.get(code);
    if (r && r.participants.size === 0) {
      rooms.delete(code);
      saveRooms();
      recs.deleteForRoom(code);
    }
  },
});
app.use('/api', accounts.router);
const recs = createRecordings({ db, dataDir: DATA_DIR, getRoom: (code) => rooms.get(code), userFromCookie: accounts.userFromCookie });
app.use('/api', recs.router);
app.get('/rec/:id', recs.serve);

// ---------- Интернет-адрес (туннель Cloudflare) ----------
let tunnel = { state: { status: 'off', url: null } };
app.get('/api/ping', (_req, res) => res.json({ ok: true }));
app.get('/api/public-url', (_req, res) => res.json(tunnel.state));

app.post('/api/rooms', (req, res) => {
  const user = accounts.userFromCookie(req.headers.cookie);
  const room = createRoom(clean(req.body?.title, 80) || tr('Онлайн-урок', langOf(req.headers)), user?.id || null);
  res.json({ code: room.code, hostKey: room.hostKey, title: room.title });
});

app.get('/api/rooms/:code', (req, res) => {
  const r = rooms.get(normCode(req.params.code));
  if (!r) return res.status(404).json({ error: 'not_found' });
  const people = [...r.participants.values()];
  const user = accounts.userFromCookie(req.headers.cookie);
  res.json({
    isOwner: !!user && user.id === r.ownerId,
    userName: user?.name || null,
    code: r.code,
    title: r.title,
    count: people.length,
    names: people.slice(0, 4).map((p) => p.name),
    hostPresent: people.some((p) => p.host),
    max: MAX_PARTICIPANTS,
  });
});

// ---------- Комнаты в реальном времени ----------
const publicInfo = (p) => ({ id: p.id, name: p.name, host: p.host, mic: p.mic, cam: p.cam, hand: p.hand, screen: p.screen, joinedAt: p.joinedAt, group: p.group });

// Канал «области» участника: общий зал или одна из групп. Видео и реакции — только внутри области.
const scopeOf = (r, group) => `${r.code}|${group || 'main'}`;
const roster = (r) => [...r.participants.values()].map(publicInfo);
const sendRoster = (r) => io.to(r.code).emit('roster', roster(r));
const groupName = (r, g) => r.breakout?.groups.find((x) => x.id === g)?.name || null;

// ---------- Посещаемость ----------
const personKey = (name) => name.trim().toLowerCase();

function attendanceJoin(r, p) {
  if (!r.session) r.session = { id: crypto.randomUUID(), start: Date.now(), people: {}, polls: [] };
  const k = personKey(p.name);
  const rec = r.session.people[k] || (r.session.people[k] = { name: p.name, host: p.host, first: Date.now(), last: Date.now(), ms: 0, joins: 0 });
  rec.joins++;
  rec.host = rec.host || p.host;
  p.since = Date.now();
}

function attendanceLeave(r, p) {
  const rec = r.session?.people[personKey(p.name)];
  if (!rec || !p.since) return;
  rec.ms += Date.now() - p.since;
  rec.last = Date.now();
  p.since = null;
}

function finishSession(r) {
  const s = r.session;
  r.session = null;
  if (!s) return;
  for (const poll of r.polls || []) if (poll.status === 'open') closePoll(r, poll, s);
  const end = Date.now();
  if (end - s.start < 60e3) return; // заглянули на минуту — не урок
  db.data.attendance.push({
    id: s.id, roomCode: r.code, ownerId: r.ownerId || null, title: r.title, start: s.start, end,
    people: Object.values(s.people).map(({ name, host, first, last, ms, joins }) => ({ name, host, first, last, ms, joins })),
    polls: s.polls,
  });
  if (db.data.attendance.length > 5000) db.data.attendance.splice(0, db.data.attendance.length - 5000);
  db.save();
}

// ---------- Опросы ----------
function pollView(poll, p) {
  const counts = poll.options.map(() => 0);
  for (const v of Object.values(poll.votes)) counts[v.idx]++;
  const closed = poll.status === 'closed';
  const mine = poll.votes[p.id]?.idx ?? null;
  const base = { id: poll.id, question: poll.question, options: poll.options, quiz: poll.quiz, status: poll.status, total: Object.keys(poll.votes).length, eligible: poll.eligible, mine };
  if (p.host) {
    return { ...base, correct: poll.correct, counts, voters: Object.values(poll.votes).map((v) => [v.name, v.idx]) };
  }
  return { ...base, correct: closed ? poll.correct : null, counts: closed || poll.showLive ? counts : null };
}

function broadcastPoll(r, poll) {
  poll.eligible = [...r.participants.values()].filter((x) => !x.host).length;
  for (const p of r.participants.values()) io.to(p.id).emit('poll', pollView(poll, p));
}

function closePoll(r, poll, session = r.session) {
  poll.status = 'closed';
  const counts = poll.options.map(() => 0);
  for (const v of Object.values(poll.votes)) counts[v.idx]++;
  session?.polls.push({
    question: poll.question, options: poll.options, quiz: poll.quiz, correct: poll.correct, counts,
    answers: Object.values(poll.votes).map((v) => ({ name: v.name, idx: v.idx })), at: poll.createdAt,
  });
}

// ---------- Группы ----------
function moveTo(r, p, group) {
  const sock = io.sockets.sockets.get(p.id);
  if (!sock || p.group === group) return;
  const old = scopeOf(r, p.group);
  sock.to(old).emit('peer-left', p.id, true);
  sock.leave(old);
  p.group = group;
  const ch = scopeOf(r, group);
  sock.join(ch);
  sock.to(ch).emit('peer-joined', publicInfo(p), true);
  sock.emit('moved', {
    group,
    groupName: groupName(r, group),
    participants: [...r.participants.values()].filter((x) => x.id !== p.id && x.group === group).map(publicInfo),
  });
}

const recOut = (r) => (r.rec ? { by: r.rec.byName, start: r.rec.start } : null);

const breakoutOut = (r) => (r.breakout ? { groups: r.breakout.groups, endsAt: r.breakout.endsAt } : null);

function endBreakout(r) {
  if (!r.breakout) return;
  clearTimeout(r.breakout.timer);
  r.breakout = null;
  for (const p of r.participants.values()) moveTo(r, p, null);
  io.to(r.code).emit('breakout', null);
  sendRoster(r);
}

io.on('connection', (socket) => {
  let room = null;
  let me = null;
  const chatTimes = [];

  socket.on('join', (data, ack) => {
    if (typeof ack !== 'function') return;
    if (room) return ack({ ok: false, error: 'Вы уже в уроке' });
    const r = rooms.get(normCode(data?.code));
    if (!r) return ack({ ok: false, error: 'Урок не найден' });
    if (r.participants.size >= MAX_PARTICIPANTS) {
      return ack({ ok: false, error: 'В уроке уже {0} участников — это максимум', args: [MAX_PARTICIPANTS] });
    }
    me = {
      id: socket.id,
      name: clean(data?.name, 40) || tr('Гость', langOf(socket.handshake.headers)),
      host: (typeof data?.hostKey === 'string' && data.hostKey === r.hostKey)
        || (!!r.ownerId && accounts.userFromCookie(socket.handshake.headers.cookie)?.id === r.ownerId),
      mic: !!data?.mic,
      cam: !!data?.cam,
      hand: !!data?.hand,
      screen: !!data?.screen,
      joinedAt: Date.now(),
    };
    me.group = null;
    room = r;
    r.participants.set(socket.id, me);
    attendanceJoin(r, me);
    socket.join(r.code);
    socket.join(scopeOf(r, null));
    socket.to(scopeOf(r, null)).emit('peer-joined', publicInfo(me));
    const poll = r.polls?.at(-1);
    ack({
      ok: true,
      self: publicInfo(me),
      title: r.title,
      participants: [...r.participants.values()].filter((p) => p.id !== me.id && !p.group).map(publicInfo),
      chat: r.chat.slice(-150),
      board: r.board,
      roster: roster(r),
      breakout: breakoutOut(r),
      poll: poll ? pollView(poll, me) : null,
      rec: recOut(r),
    });
    sendRoster(r);
    if (poll?.status === 'open') broadcastPoll(r, poll);
  });

  socket.on('signal', (msg) => {
    if (!room || !msg || !room.participants.has(msg.to)) return;
    io.to(msg.to).emit('signal', { from: socket.id, data: msg.data });
  });

  socket.on('state', (s) => {
    if (!me) return;
    for (const k of ['mic', 'cam', 'hand', 'screen']) if (typeof s?.[k] === 'boolean') me[k] = s[k];
    socket.to(scopeOf(room, me.group)).emit('peer-state', publicInfo(me));
    sendRoster(room);
  });

  socket.on('chat', (text) => {
    if (!me) return;
    const now = Date.now();
    while (chatTimes.length && now - chatTimes[0] > 5000) chatTimes.shift();
    if (chatTimes.length >= 6) return; // защита от флуда
    chatTimes.push(now);
    const body = String(text ?? '').replace(/\r/g, '').trim().slice(0, 2000);
    if (!body) return;
    const msg = { id: crypto.randomUUID(), from: me.id, name: me.name, host: me.host, text: body, ts: now };
    room.chat.push(msg);
    if (room.chat.length > 500) room.chat.shift();
    io.to(room.code).emit('chat', msg);
  });

  // ---- Доска ----
  const canDraw = () => !!me && (me.host || room.board.allowAll);
  const isPts = (a) => Array.isArray(a) && a.length <= 20000 && a.every((n) => typeof n === 'number' && n >= 0 && n <= 1);
  const ownStroke = (id) => {
    const list = room.board.strokes;
    for (let i = list.length - 1; i >= 0; i--) if (list[i].id === id) return list[i].by === me.id ? list[i] : null;
    return null;
  };

  socket.on('board:add', (s) => {
    if (!canDraw() || !s || typeof s.id !== 'string' || s.id.length > 40) return;
    if (!BOARD_TOOLS.includes(s.tool) || !/^#[0-9a-f]{6}$/i.test(s.color) || !isPts(s.pts)) return;
    const stroke = {
      id: s.id, by: me.id, tool: s.tool, color: s.color,
      size: Math.min(20, Math.max(1, Number(s.size) || 4)), pts: s.pts,
      ...(s.tool === 'text' ? { text: String(s.text ?? '').slice(0, 500) } : {}),
    };
    room.board.strokes.push(stroke);
    if (room.board.strokes.length > 5000) room.board.strokes.shift();
    socket.to(room.code).emit('board:add', stroke);
  });

  socket.on('board:append', (d) => {
    if (!canDraw() || !isPts(d?.pts)) return;
    const s = ownStroke(d.id);
    if (!s || s.pts.length + d.pts.length > 40000) return;
    s.pts.push(...d.pts);
    socket.to(room.code).emit('board:append', { id: d.id, pts: d.pts });
  });

  socket.on('board:set', (d) => {
    if (!canDraw() || !isPts(d?.pts) || d.pts.length > 8) return;
    const s = ownStroke(d.id);
    if (!s) return;
    s.pts = d.pts;
    socket.to(room.code).emit('board:set', { id: d.id, pts: d.pts });
  });

  socket.on('board:delete', (ids) => {
    if (!canDraw() || !Array.isArray(ids)) return;
    const set = new Set(ids.slice(0, 500));
    room.board.strokes = room.board.strokes.filter((s) => !set.has(s.id));
    socket.to(room.code).emit('board:delete', [...set]);
  });

  socket.on('board:clear', () => {
    if (!me?.host) return;
    room.board.strokes = [];
    socket.to(room.code).emit('board:clear');
  });

  socket.on('board:open', (open) => {
    if (!me?.host) return;
    room.board.open = !!open;
    io.to(room.code).emit('board:open', { open: room.board.open, by: me.name, from: me.id });
  });

  socket.on('board:allow', (allow) => {
    if (!me?.host) return;
    room.board.allowAll = !!allow;
    io.to(room.code).emit('board:allow', room.board.allowAll);
  });

  socket.on('reaction', (emoji) => {
    if (!me || !REACTIONS.includes(emoji)) return;
    io.to(scopeOf(room, me.group)).emit('reaction', { from: me.id, name: me.name, emoji });
  });

  // ---- Действия преподавателя ----
  const target = (id) => (me?.host && room?.participants.get(id)) || null;

  socket.on('host:mute', (id) => {
    if (!me?.host) return;
    if (id === 'all') socket.to(room.code).emit('force-mute', { by: me.name });
    else if (target(id)) io.to(id).emit('force-mute', { by: me.name });
  });

  socket.on('host:lower-hand', (id) => {
    if (!me?.host) return;
    if (id === 'all') socket.to(room.code).emit('force-lower-hand', { by: me.name });
    else if (target(id)) io.to(id).emit('force-lower-hand', { by: me.name });
  });

  socket.on('host:remove', (id) => {
    const t = target(id);
    if (!t || t.host) return;
    io.to(id).emit('removed', { by: me.name });
    setTimeout(() => io.sockets.sockets.get(id)?.disconnect(true), 400);
  });

  // ---- Опросы и тесты ----
  socket.on('poll:create', (d) => {
    if (!me?.host) return;
    const question = clean(d?.question, 300);
    const options = (Array.isArray(d?.options) ? d.options : []).map((o) => clean(o, 120)).filter(Boolean).slice(0, 6);
    if (!question || options.length < 2) return;
    room.polls = room.polls || [];
    for (const p of room.polls) if (p.status === 'open') closePoll(room, p);
    const quiz = !!d.quiz && Number.isInteger(d.correct) && d.correct >= 0 && d.correct < options.length;
    const poll = {
      id: crypto.randomUUID(), question, options, quiz, correct: quiz ? d.correct : null,
      showLive: !!d.showLive, status: 'open', votes: {}, createdAt: Date.now(),
    };
    room.polls.push(poll);
    if (room.polls.length > 50) room.polls.shift();
    broadcastPoll(room, poll);
  });

  socket.on('poll:vote', (d) => {
    const poll = room?.polls?.find((p) => p.id === d?.id);
    if (!me || me.host || !poll || poll.status !== 'open') return;
    if (!Number.isInteger(d.idx) || d.idx < 0 || d.idx >= poll.options.length) return;
    poll.votes[me.id] = { name: me.name, idx: d.idx };
    broadcastPoll(room, poll);
  });

  socket.on('poll:close', (id) => {
    const poll = room?.polls?.find((p) => p.id === id);
    if (!me?.host || !poll || poll.status !== 'open') return;
    closePoll(room, poll);
    broadcastPoll(room, poll);
  });

  // ---- Работа в группах ----
  socket.on('breakout:start', (d) => {
    if (!me?.host || room.breakout) return;
    const count = Math.min(8, Math.max(2, Math.round(Number(d?.count) || 2)));
    const minutes = Math.min(120, Math.max(0, Math.round(Number(d?.minutes) || 0)));
    const groups = Array.from({ length: count }, (_, i) => ({ id: `g${i + 1}`, name: `Группа ${i + 1}` }));
    room.breakout = { groups, endsAt: minutes ? Date.now() + minutes * 60e3 : null, timer: null };
    if (minutes) room.breakout.timer = setTimeout(() => endBreakout(room), minutes * 60e3);
    const students = [...room.participants.values()].filter((p) => !p.host);
    const assign = d?.assign && typeof d.assign === 'object' ? d.assign : {};
    students.forEach((p, i) => {
      const gi = Number.isInteger(assign[p.id]) && assign[p.id] >= 0 && assign[p.id] < count ? assign[p.id] : i % count;
      moveTo(room, p, groups[gi].id);
    });
    io.to(room.code).emit('breakout', breakoutOut(room));
    sendRoster(room);
  });

  socket.on('breakout:move', (d) => {
    if (!me?.host || !room.breakout) return;
    const p = room.participants.get(d?.id);
    const group = d?.group === null ? null : room.breakout.groups.find((g) => g.id === d?.group)?.id;
    if (!p || group === undefined) return;
    moveTo(room, p, group);
    sendRoster(room);
  });

  socket.on('breakout:end', () => {
    if (me?.host) endBreakout(room);
  });

  socket.on('breakout:call', () => {
    if (!me || !me.group || !room.breakout) return;
    for (const p of room.participants.values()) {
      if (p.host) io.to(p.id).emit('breakout:called', { name: me.name, group: me.group, groupName: groupName(room, me.group) });
    }
  });

  // ---- Запись урока ----
  socket.on('rec:start', (d, ack) => {
    if (typeof ack !== 'function') return;
    if (!me?.host) return ack({ ok: false, error: 'Записывать урок может только преподаватель' });
    if (room.rec) return ack({ ok: false, error: 'Урок уже записывает {0}', args: [room.rec.byName] });
    const { id, token } = recs.begin(room, me, d?.mime);
    room.rec = { id, by: me.id, byName: me.name, start: Date.now() };
    io.to(room.code).emit('rec', recOut(room));
    ack({ ok: true, id, token });
  });

  const stopRec = () => {
    if (!room?.rec || room.rec.by !== socket.id) return;
    recs.release(room.rec.id);
    room.rec = null;
    io.to(room.code).emit('rec', null);
  };
  socket.on('rec:stop', stopRec);

  function leave() {
    if (!room) return;
    stopRec();
    attendanceLeave(room, me);
    room.participants.delete(socket.id);
    socket.to(scopeOf(room, me.group)).emit('peer-left', socket.id);
    socket.leave(room.code);
    socket.leave(scopeOf(room, me.group));
    sendRoster(room);
    if (room.participants.size === 0) { // урок закончился — чат, доску и группы очищаем
      clearTimeout(room.breakout?.timer);
      room.breakout = null;
      finishSession(room);
      room.polls = [];
      room.chat = [];
      room.board = newBoard();
    }
    room = null;
    me = null;
  }
  socket.on('leave', leave);
  socket.on('disconnect', leave);
});

loadRooms();
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    for (const r of rooms.values()) {
      for (const p of r.participants.values()) attendanceLeave(r, p);
      finishSession(r);
    }
    db.flush();
    process.exit(0);
  });
}
server.listen(PORT, () => {
  const lan = Object.values(os.networkInterfaces()).flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => `http://${i.address}:${PORT}`);
  console.log('\n  Аудитория запущена');
  console.log(`  На этом компьютере:  http://localhost:${PORT}`);
  if (lan.length) console.log(`  В локальной сети:    ${lan.join(', ')}  (камере нужен https, см. README)`);
  console.log('');
  tunnel = createTunnel({
    root: __dirname,
    port: PORT,
    log: (url) => {
      console.log('  ================================================================');
      console.log(`  Адрес в интернете:   ${url}`);
      console.log('  Ссылки для учеников в кабинете уже ведут на этот адрес.');
      console.log('  Адрес работает, пока открыто это окно. При следующем запуске он будет новым.');
      console.log('  ================================================================\n');
    },
  });
  if (tunnel.state.status === 'starting') console.log('  Открываем адрес в интернете, это занимает несколько секунд...\n');
});
