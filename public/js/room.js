import { t, locale } from './i18n.js';
import { icon, logo } from './icons.js';
import { Board } from './board.js';
import { $, $$, esc, initials, colorFor, linkify, fmtTime, fmtDuration, fmtSize, copyText, toast, setHTML, setText, watchPublicOrigin } from './util.js';
import { flip, ghostOut, hide, show, isShown, lite, setLite } from './motion.js';
import { seatPlan } from './hall.js';
import { LessonRecorder, canRecord, pickMime } from './recorder.js';

// ================= Константы и состояние =================
const code = decodeURIComponent(location.pathname.split('/').filter(Boolean).pop() || '').toLowerCase();
const ICE = { iceServers: [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }] };
const EMOJIS = ['👍', '❤️', '😂', '👏', '🎉', '🤔', '😮', '🙏'];
let inviteLink = `${location.origin}/r/${code}`;
watchPublicOrigin((n) => (inviteLink = `${n.origin}/r/${code}`));

// Ссылка второго преподавателя: /r/код#host=ключ
const hostHash = location.hash.match(/host=([a-f0-9]{32})/);
if (hostHash) {
  localStorage.setItem(`host:${code}`, hostHash[1]);
  history.replaceState(null, '', location.pathname);
}

const S = {
  socket: null,
  joined: false,
  self: null,
  isHost: false,
  title: '',
  name: '',
  mic: true,
  cam: true,
  hand: false,
  audioTrack: null,
  videoTrack: null,
  screenTrack: null,
  devices: { audio: localStorage.getItem('dev:audio') || '', video: localStorage.getItem('dev:video') || '', out: localStorage.getItem('dev:out') || '' },
  peers: new Map(), // id -> { id, info, pc, stream, pending, queue, initiator }
  tiles: new Map(), // id -> element ('self' — свой)
  pinned: null,
  roster: [], // все участники урока (в том числе в группах)
  group: null, // моя группа (null — общий зал)
  breakout: null,
  poll: null,
  rec: null, // идёт ли запись урока (видят все)
  boardOpen: false, // доску открыл преподаватель для всех
  boardView: false, // доска показана у меня
  boardAllow: false, // ученикам разрешено рисовать
  panel: null,
  unread: 0,
  lastMsg: null,
  startedAt: 0,
};

const camLive = () => S.cam && !!S.videoTrack && S.videoTrack.readyState === 'live';
const currentVideoTrack = () => S.screenTrack || (camLive() ? S.videoTrack : null);

// Группы называет сервер («Группа 2»), а показываем их на языке участника
const groupLabel = (name) => (name || '').replace(/^Группа (\d+)$/, (_, n) => t('Группа {0}', n));

// ================= Общие элементы =================
$$('[data-logo]').forEach((el) => (el.outerHTML = logo()));
$$('[data-icon]').forEach((el) => (el.innerHTML = icon(el.dataset.icon, el.classList.contains('msg-card-ic') ? 28 : 18)));
$('#panel-close').innerHTML = icon('x', 18);
$('.send-btn').innerHTML = icon('send', 18);

const VIEWS = ['loading', 'notfound', 'lobby', 'room', 'left'];
function showView(v) {
  for (const x of VIEWS) $(`#view-${x}`).classList.toggle('hidden', x !== v);
  document.body.dataset.view = v;
}

const board = new Board($('#board'), {
  emit: (ev, data) => S.socket?.emit(ev, data),
  canDraw: () => S.isHost || S.boardAllow,
  isHost: () => S.isHost,
  title: () => S.title,
});

function setBoardView(on) {
  if (on === S.boardView && $('#board').classList.contains('hidden') === !on) {
    renderControls();
    return layout();
  }
  relayout(() => {
    S.boardView = on;
    $('#board').classList.toggle('hidden', !on);
    renderControls();
  });
}

function toggleBoard() {
  if (S.isHost) S.socket?.emit('board:open', !S.boardView);
  else setBoardView(!S.boardView);
}

// ================= Медиа =================
const audioC = (id, exact) => ({ deviceId: id ? (exact ? { exact: id } : { ideal: id }) : undefined, echoCancellation: true, noiseSuppression: true, autoGainControl: true });
const captureSize = () => (lite
  ? { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 15, max: 15 } }
  : { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 } });
const videoC = (id, exact) => ({ deviceId: id ? (exact ? { exact: id } : { ideal: id }) : undefined, ...captureSize() });

async function getTrack(kind, deviceId, exact = false) {
  try {
    const s = await navigator.mediaDevices.getUserMedia(kind === 'audio' ? { audio: audioC(deviceId, exact) } : { video: videoC(deviceId, exact) });
    return s.getTracks()[0] || null;
  } catch (e) {
    console.warn('getUserMedia', kind, e);
    return null;
  }
}

function showMediaWarning(text) {
  const w = $('#media-warning');
  w.innerHTML = `${icon('alert', 18)}<span>${esc(text)}</span>`;
  w.classList.remove('hidden');
}

async function acquireInitial() {
  if (!navigator.mediaDevices?.getUserMedia) {
    S.mic = S.cam = false;
    showMediaWarning(t('Браузер не даёт доступ к камере и микрофону на этом адресе. Откройте сайт через https:// или localhost.'));
    return;
  }
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: audioC(S.devices.audio), video: videoC(S.devices.video) });
    S.audioTrack = s.getAudioTracks()[0] || null;
    S.videoTrack = s.getVideoTracks()[0] || null;
  } catch {
    S.audioTrack = await getTrack('audio', S.devices.audio);
    S.videoTrack = await getTrack('video', S.devices.video);
  }
  if (!S.audioTrack) S.mic = false;
  if (!S.videoTrack) S.cam = false;
  if (!S.audioTrack && !S.videoTrack) {
    showMediaWarning(t('Нет доступа к камере и микрофону. Разрешите доступ (значок замка в адресной строке) и обновите страницу. Войти можно и без них.'));
  } else if (!S.videoTrack) {
    showMediaWarning(t('Камера не найдена или занята другой программой. Вы войдёте с микрофоном.'));
  } else if (!S.audioTrack) {
    showMediaWarning(t('Микрофон не найден или доступ к нему запрещён.'));
  }
}

async function setMic(on) {
  if (on && (!S.audioTrack || S.audioTrack.readyState === 'ended')) {
    S.audioTrack = await getTrack('audio', S.devices.audio);
    if (!S.audioTrack) {
      toast(t('Не удалось включить микрофон — проверьте разрешения браузера'), { kind: 'error' });
      on = false;
    } else if (S.joined) {
      await updateSenders('audio');
      monitorAudio('self', S.audioTrack);
    } else {
      monitorAudio('self', S.audioTrack);
    }
  }
  if (S.audioTrack) S.audioTrack.enabled = on;
  S.mic = on;
  afterLocalChange();
}

async function setCam(on) {
  if (on) {
    if (!S.videoTrack || S.videoTrack.readyState === 'ended') S.videoTrack = await getTrack('video', S.devices.video);
    if (!S.videoTrack) {
      toast(t('Не удалось включить камеру — возможно, она занята другой программой'), { kind: 'error' });
      on = false;
    }
  } else {
    S.videoTrack?.stop(); // выключаем по-настоящему, чтобы погас индикатор камеры
    S.videoTrack = null;
  }
  S.cam = on;
  if (S.joined) await updateSenders('video');
  afterLocalChange();
}

async function toggleScreen() {
  if (S.screenTrack) return stopScreen();
  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 15, max: 30 } }, audio: false });
  } catch {
    return; // пользователь передумал
  }
  const track = stream.getVideoTracks()[0];
  if (!track) return;
  if ('contentHint' in track) track.contentHint = 'detail';
  track.onended = () => stopScreen();
  S.screenTrack = track;
  await updateSenders('video');
  afterLocalChange();
  toast(t('Вы показываете экран. Чтобы остановить — нажмите «Экран» ещё раз'), { iconName: 'screen' });
}

async function stopScreen() {
  if (!S.screenTrack) return;
  S.screenTrack.onended = null;
  S.screenTrack.stop();
  S.screenTrack = null;
  if (S.cam && (!S.videoTrack || S.videoTrack.readyState === 'ended')) S.videoTrack = await getTrack('video', S.devices.video);
  await updateSenders('video');
  afterLocalChange();
}

function setHand(on) {
  S.hand = on;
  afterLocalChange();
}

function afterLocalChange() {
  if (S.joined) {
    sendState();
    updateLocalVideo();
    updateTile('self');
    renderPeople();
    layout();
    scheduleTune();
    syncRecAudio();
  } else {
    updatePreview();
  }
  renderControls();
}

function sendState() {
  S.socket?.emit('state', { mic: S.mic, cam: camLive(), hand: S.hand, screen: !!S.screenTrack });
}

async function updateSenders(kind) {
  const track = kind === 'audio' ? S.audioTrack : currentVideoTrack();
  const jobs = [];
  for (const p of S.peers.values()) {
    for (const t of p.pc.getTransceivers()) {
      if (t.stopped || t.receiver.track?.kind !== kind) continue;
      if (t.sender.track !== track) jobs.push(t.sender.replaceTrack(track).catch((e) => console.warn('replaceTrack', e)));
    }
  }
  await Promise.all(jobs);
}

// ================= Уровень звука =================
let actx = null;
const meters = new Map();

function ensureAudioCtx() {
  if (!actx) {
    const C = window.AudioContext || window.webkitAudioContext;
    if (!C) return null;
    actx = new C();
  }
  if (actx.state === 'suspended') actx.resume().catch(() => {});
  return actx;
}

function monitorAudio(id, track) {
  unmonitor(id);
  const ctx = ensureAudioCtx();
  if (!ctx || !track) return;
  try {
    const src = ctx.createMediaStreamSource(new MediaStream([track]));
    const an = ctx.createAnalyser();
    an.fftSize = 512;
    src.connect(an);
    meters.set(id, { src, an, buf: new Uint8Array(an.fftSize), hold: 0 });
  } catch (e) {
    console.warn('analyser', e);
  }
}

function unmonitor(id) {
  const m = meters.get(id);
  if (!m) return;
  try { m.src.disconnect(); } catch {}
  meters.delete(id);
}

function levelOf(id) {
  const m = meters.get(id);
  if (!m) return 0;
  m.an.getByteTimeDomainData(m.buf);
  let sum = 0;
  for (const v of m.buf) {
    const x = (v - 128) / 128;
    sum += x * x;
  }
  return Math.sqrt(sum / m.buf.length);
}

function meterTo(el, lvl) {
  const t = `scaleX(${Math.min(1, lvl * 4.5).toFixed(2)})`;
  if (el._t !== t) el.style.transform = el._t = t;
}

setInterval(() => {
  if (document.hidden || !meters.size) return; // вкладка свёрнута — не считаем
  if (!S.joined) {
    meterTo($('#mic-level'), S.mic ? levelOf('self') : 0);
    return;
  }
  if (isShown($('#settings-modal'))) meterTo($('#set-level'), S.mic ? levelOf('self') : 0);
  for (const [id, m] of meters) {
    const on = id === 'self' ? S.mic : S.peers.get(id)?.info.mic;
    const loud = on && levelOf(id) > 0.035;
    m.hold = loud ? 4 : Math.max(0, m.hold - 1); // плавное затухание подсветки
    S.tiles.get(id)?.classList.toggle('speaking', m.hold > 0);
  }
}, 100);

// ================= Лобби =================
async function initLobby() {
  let info;
  try {
    const res = await fetch(`/api/rooms/${encodeURIComponent(code)}`);
    if (!res.ok) return showView('notfound');
    info = await res.json();
  } catch {
    return showView('notfound');
  }
  S.title = info.title;
  document.title = t('{0} — Аудитория', info.title);
  $('#lobby-title').textContent = info.title;
  $('#lobby-code').textContent = code;
  $('#lobby-people').textContent = info.count
    ? t('Сейчас в уроке: {0}', info.names.join(', ')) + (info.count > info.names.length ? t(' и ещё {0}', info.count - info.names.length) : '')
    : t('В уроке пока никого нет');
  setHTML($('#lobby-plan'), seatPlan(Array.from({ length: info.count }, (_, i) => {
    const name = info.names[i];
    return name ? { label: initials(name), title: name, color: colorFor(name) } : { color: 'var(--tangerine)' };
  }), { label: t('Сейчас в уроке: {0}', info.count) }));
  const isHost = !!localStorage.getItem(`host:${code}`) || info.isOwner;
  $('#host-hint').classList.toggle('hidden', !isHost);
  $('#name').value = info.userName || localStorage.getItem('name') || '';
  updatePreviewAvatar();
  showView('lobby');

  await acquireInitial();
  if (S.audioTrack) monitorAudio('self', S.audioTrack);
  updatePreview();
  renderControls();
  await fillDevices();
  (isHost || !$('#name').value) ? $('#name').focus() : $('#join-btn').focus();
}

function updatePreview() {
  const v = $('#preview');
  const t = camLive() ? S.videoTrack : null;
  if (t) {
    if (v.srcObject?.getVideoTracks()[0] !== t) v.srcObject = new MediaStream([t]);
  } else {
    v.srcObject = null;
  }
  $('#preview-wrap').classList.toggle('video-off', !t);
}

function updatePreviewAvatar() {
  const name = $('#name').value.trim();
  const av = $('#preview-avatar');
  av.textContent = initials(name);
  av.style.background = colorFor(name || '?');
}

async function fillDevices(prefix = 'sel') {
  if (!navigator.mediaDevices?.enumerateDevices) return;
  const list = await navigator.mediaDevices.enumerateDevices();
  const fill = (sel, devs, current) => {
    const el = $(sel);
    el.innerHTML = devs.length
      ? devs.map((d, i) => `<option value="${esc(d.deviceId)}">${esc(d.label || t('Устройство {0}', i + 1))}</option>`).join('')
      : `<option value="">${t('Не найдено')}</option>`;
    if (current && devs.some((d) => d.deviceId === current)) el.value = current;
    el.disabled = !devs.length;
  };
  fill(`#${prefix}-mic`, list.filter((d) => d.kind === 'audioinput'), S.audioTrack?.getSettings().deviceId || S.devices.audio);
  fill(`#${prefix}-cam`, list.filter((d) => d.kind === 'videoinput'), S.videoTrack?.getSettings().deviceId || S.devices.video);
  const outs = list.filter((d) => d.kind === 'audiooutput');
  const canSink = 'setSinkId' in HTMLMediaElement.prototype;
  $(prefix === 'sel' ? '#out-wrap' : '#set-out-wrap').classList.toggle('hidden', !canSink || !outs.length);
  if (canSink) fill(`#${prefix}-out`, outs, S.devices.out);
}

// Смена устройств — работает и в лобби, и во время урока
async function changeMic(id) {
  S.devices.audio = id;
  localStorage.setItem('dev:audio', id);
  S.audioTrack?.stop();
  S.audioTrack = await getTrack('audio', id, true);
  if (S.audioTrack) S.audioTrack.enabled = S.mic;
  else {
    S.mic = false;
    toast(t('Не удалось включить этот микрофон'), { kind: 'error' });
  }
  monitorAudio('self', S.audioTrack);
  if (S.joined) await updateSenders('audio');
  afterLocalChange();
}

async function changeCam(id) {
  S.devices.video = id;
  localStorage.setItem('dev:video', id);
  if (!S.cam) return;
  S.videoTrack?.stop();
  S.videoTrack = await getTrack('video', id, true);
  if (!S.videoTrack) {
    S.cam = false;
    toast(t('Не удалось включить эту камеру — возможно, она занята'), { kind: 'error' });
  }
  if (S.joined) await updateSenders('video');
  afterLocalChange();
}

function changeOut(id) {
  S.devices.out = id;
  localStorage.setItem('dev:out', id);
  for (const el of S.tiles.values()) el.querySelector('video').setSinkId?.(id).catch(() => {});
}

for (const prefix of ['sel', 'set']) {
  $(`#${prefix}-mic`).addEventListener('change', (e) => changeMic(e.target.value));
  $(`#${prefix}-cam`).addEventListener('change', (e) => changeCam(e.target.value));
  $(`#${prefix}-out`).addEventListener('change', (e) => changeOut(e.target.value));
}

// ---- Окно настроек в уроке ----
function openSettings() {
  closePopovers();
  fillDevices('set');
  $('#set-lite').checked = lite;
  show($('#settings-modal'));
}
function closeSettings() {
  hide($('#settings-modal'));
}
$('#set-lite').addEventListener('change', (e) => {
  setLite(e.target.checked);
  S.videoTrack?.applyConstraints(captureSize()).catch(() => {});
  scheduleTune();
  toast(lite ? t('Экономный режим включён: меньше нагрузка на устройство') : t('Экономный режим выключен'), { iconName: 'settings' });
});
$$('.modal [data-close].icon-btn').forEach((b) => (b.innerHTML = icon('x', 18)));
$('#settings-modal').addEventListener('click', (e) => {
  if (e.target.id === 'settings-modal' || e.target.closest('[data-close]')) closeSettings();
});

$('#name').addEventListener('input', updatePreviewAvatar);
$('#name').addEventListener('keydown', (e) => e.key === 'Enter' && enterRoom());
$('#lb-mic').addEventListener('click', () => setMic(!S.mic));
$('#lb-cam').addEventListener('click', () => setCam(!S.cam));
$('#join-btn').addEventListener('click', enterRoom);
$('#lobby-copy').addEventListener('click', () => copyInvite());
$('#rejoin-btn').addEventListener('click', () => location.reload());

// ================= Вход в урок =================
function joinRequest() {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ ok: false, error: t('Сервер не отвечает') }), 10000);
    S.socket.emit('join', {
      code,
      name: S.name,
      hostKey: localStorage.getItem(`host:${code}`),
      mic: S.mic,
      cam: camLive(),
      hand: S.hand,
      screen: !!S.screenTrack,
    }, (res) => {
      clearTimeout(timer);
      resolve(res);
    });
  });
}

async function enterRoom() {
  const input = $('#name');
  const name = input.value.trim();
  if (!name) {
    input.focus();
    input.classList.add('shake');
    setTimeout(() => input.classList.remove('shake'), 500);
    return;
  }
  S.name = name;
  localStorage.setItem('name', name);
  ensureAudioCtx();
  const btn = $('#join-btn');
  btn.disabled = true;
  btn.textContent = t('Подключаемся…');

  connectSocket();
  const res = await joinRequest();
  if (!res?.ok) {
    toast(t(res?.error || 'Не удалось войти в урок', ...(res?.args || [])), { kind: 'error' });
    S.socket.disconnect();
    S.socket = null;
    btn.disabled = false;
    btn.textContent = t('Войти в урок');
    return;
  }
  S.joined = true;
  S.startedAt = Date.now();
  setupRoom(res);
}

function setupRoom(res) {
  S.self = res.self;
  S.isHost = res.self.host;
  S.title = res.title;
  showView('room');
  $('#room-title').textContent = res.title;
  $('#room-code').textContent = code;
  relayout(() => {
    if (!S.tiles.has('self')) createTile('self');
    updateLocalVideo();
    updateTile('self');
    for (const p of res.participants) addPeer(p, true);
  }, { stagger: 45 });
  monitorAudio('self', S.audioTrack);
  $('#chat-list').innerHTML = '';
  S.lastMsg = null;
  res.chat.forEach(renderMsg);
  S.roster = res.roster || [];
  S.group = null;
  S.breakout = res.breakout;
  renderBreakoutBar();
  S.poll = null;
  if (res.poll) onPoll(res.poll);
  S.rec = res.rec || null;
  renderRecPill();
  S.boardAllow = res.board.allowAll;
  S.boardOpen = res.board.open;
  board.load(res.board.strokes, res.board.allowAll);
  setBoardView(S.boardOpen || S.boardView);
  updateChatEmpty();
  renderControls();
  renderPeople();
  layout();
}

function connectSocket() {
  const socket = io({ transports: ['websocket', 'polling'] });
  S.socket = socket;

  socket.on('connect', async () => {
    if (!S.joined) return;
    const res = await joinRequest();
    $('#conn-banner').classList.add('hidden');
    if (!res?.ok) return leave(t(res?.error || 'Связь с уроком потеряна', ...(res?.args || [])));
    setupRoom(res);
    toast(t('Связь восстановлена'), { kind: 'success', iconName: 'check' });
  });

  socket.on('disconnect', (reason) => {
    if (!S.joined || reason === 'io client disconnect') return;
    $('#conn-banner').classList.remove('hidden');
    relayout(() => {
      for (const id of [...S.peers.keys()]) removePeer(id, 'ghost');
    });
  });

  socket.on('peer-joined', (p, moved) => {
    relayout(() => addPeer(p, false));
    if (!moved) toast(t('{0} — в уроке', p.name), { iconName: 'users' });
    renderPeople();
  });

  socket.on('peer-left', (id, moved) => {
    const p = S.peers.get(id);
    if (p && !moved) toast(t('{0} покидает урок', p.info.name));
    removePeer(id);
  });

  socket.on('peer-state', (info) => {
    const peer = S.peers.get(info.id);
    if (!peer) return;
    const prev = peer.info;
    peer.info = info;
    if (info.hand && !prev.hand) toast(t('{0} поднимает руку', info.name), { kind: 'hand', iconName: 'hand', timeout: 6000 });
    if (info.screen && !prev.screen) toast(t('{0} показывает экран', info.name), { iconName: 'screen' });
    updateTile(info.id);
    renderPeople();
    if (info.screen !== prev.screen) relayout();
    else layout();
  });

  socket.on('signal', onSignal);
  socket.on('chat', onChat);
  socket.on('reaction', onReaction);

  socket.on('force-mute', ({ by }) => {
    if (!S.mic) return;
    setMic(false);
    toast(t('{0} выключает вам микрофон', by), { iconName: 'micOff' });
  });

  socket.on('force-lower-hand', ({ by }) => {
    if (!S.hand) return;
    setHand(false);
    toast(t('{0} опускает вашу руку', by));
  });

  for (const t of ['add', 'append', 'set', 'delete', 'clear']) socket.on(`board:${t}`, (d) => board.onRemote(t, d));
  socket.on('board:open', ({ open, by, from }) => {
    S.boardOpen = open;
    setBoardView(open);
    if (from !== S.self?.id) toast(open ? t('{0} открывает доску', by) : t('{0} закрывает доску', by), { iconName: 'board' });
  });
  socket.on('board:allow', (allow) => {
    S.boardAllow = allow;
    board.setAllow(allow);
    if (!S.isHost) toast(allow ? t('Теперь вы можете рисовать на доске') : t('Рисовать на доске снова может только преподаватель'), { iconName: allow ? 'pencil' : 'lock' });
  });

  socket.on('roster', (list) => {
    S.roster = list;
    renderPeople();
  });
  socket.on('poll', onPoll);
  socket.on('moved', onMoved);
  socket.on('breakout', onBreakout);
  socket.on('breakout:called', ({ name, group, groupName }) => {
    toast(t('{0} зовёт вас в «{1}»', name, groupLabel(groupName)), { kind: 'hand', iconName: 'hand', timeout: 9000 });
    const bar = $('#breakout-bar .bo-actions');
    if (bar && S.group !== group && !bar.querySelector(`[data-go="${group}"]`)) {
      const btn = document.createElement('button');
      btn.className = 'btn btn-primary btn-sm';
      btn.dataset.go = group;
      btn.textContent = t('Перейти в «{0}»', groupLabel(groupName));
      btn.onclick = () => S.socket.emit('breakout:move', { id: S.self.id, group });
      bar.prepend(btn);
    }
  });

  socket.on('rec', (r) => {
    const was = S.rec;
    S.rec = r;
    renderRecPill();
    if (recMine) { // это я записываю — свои уведомления уже показаны
      if (!r) recMine = false;
      return;
    }
    if (r && !was) toast(t('{0} начинает запись урока', r.by), { iconName: 'rec' });
    else if (!r && was) toast(t('Запись урока остановлена'), { iconName: 'rec' });
  });

  socket.on('removed', ({ by }) => leave(t('{0} удаляет вас из урока', by)));
}

function leave(message) {
  if (!S.joined && !S.socket) return;
  stopRecording();
  S.joined = false;
  for (const id of [...S.peers.keys()]) removePeer(id, 'instant');
  S.socket?.emit('leave');
  S.socket?.disconnect();
  S.socket = null;
  for (const t of [S.audioTrack, S.videoTrack, S.screenTrack]) t?.stop();
  for (const id of [...meters.keys()]) unmonitor(id);
  $('#left-msg').textContent = message || t('Вы вышли из урока');
  $('#left-time').textContent = t('Вы были на уроке {0}', fmtDuration(Date.now() - S.startedAt));
  showView('left');
}

// ================= WebRTC =================
function addPeer(info, initiator) {
  if (S.peers.has(info.id)) return S.peers.get(info.id);
  const pc = new RTCPeerConnection(ICE);
  const peer = { id: info.id, info, pc, stream: new MediaStream(), pending: [], queue: Promise.resolve(), initiator };
  S.peers.set(info.id, peer);
  createTile(info.id);

  pc.onicecandidate = (e) => {
    if (e.candidate) S.socket?.emit('signal', { to: info.id, data: { candidate: e.candidate } });
  };
  pc.ontrack = (e) => {
    if (!peer.stream.getTracks().includes(e.track)) peer.stream.addTrack(e.track);
    if (e.track.kind === 'audio') {
      monitorAudio(info.id, e.track);
      syncRecAudio();
    }
    attachRemote(peer);
  };
  pc.onconnectionstatechange = () => {
    const st = pc.connectionState;
    S.tiles.get(info.id)?.classList.toggle('connecting', st !== 'connected');
    if (st === 'connected') scheduleTune();
    if (st === 'failed' && peer.initiator) negotiate(peer, true);
  };

  if (initiator) {
    pc.addTransceiver(S.audioTrack || 'audio', { direction: 'sendrecv' });
    pc.addTransceiver(currentVideoTrack() || 'video', { direction: 'sendrecv' });
    negotiate(peer);
  }
  updateTile(info.id);
  return peer;
}

async function negotiate(peer, iceRestart = false) {
  try {
    const offer = await peer.pc.createOffer({ iceRestart });
    await peer.pc.setLocalDescription(offer);
    S.socket?.emit('signal', { to: peer.id, data: { sdp: peer.pc.localDescription } });
  } catch (e) {
    console.warn('negotiate', e);
  }
}

function onSignal({ from, data }) {
  const peer = S.peers.get(from);
  if (!peer || !data) return;
  // Обрабатываем сигналы строго по очереди, чтобы не было гонок
  peer.queue = peer.queue.then(() => handleSignal(peer, data)).catch((e) => console.warn('signal', e));
}

async function handleSignal(peer, data) {
  const { pc } = peer;
  if (data.sdp) {
    await pc.setRemoteDescription(data.sdp);
    if (data.sdp.type === 'offer') {
      for (const t of pc.getTransceivers()) {
        const kind = t.receiver.track?.kind;
        if (t.direction !== 'sendrecv') t.direction = 'sendrecv';
        const track = kind === 'audio' ? S.audioTrack : currentVideoTrack();
        if (t.sender.track !== track) await t.sender.replaceTrack(track);
      }
      await pc.setLocalDescription(await pc.createAnswer());
      S.socket?.emit('signal', { to: peer.id, data: { sdp: pc.localDescription } });
    }
    for (const c of peer.pending.splice(0)) await pc.addIceCandidate(c).catch(() => {});
  } else if (data.candidate) {
    if (pc.remoteDescription) await pc.addIceCandidate(data.candidate).catch(() => {});
    else peer.pending.push(data.candidate);
  }
}

function attachRemote(peer) {
  const el = S.tiles.get(peer.id);
  if (!el) return;
  const v = el.querySelector('video');
  if (v.srcObject !== peer.stream) v.srcObject = peer.stream;
  if (S.devices.out && v.setSinkId) v.setSinkId(S.devices.out).catch(() => {});
  v.play().catch(() => {});
}

// mode: 'animate' — плитка тает, соседи плавно переезжают; 'ghost' — только тает
// (перестроение делает вызывающий код); 'instant' — сразу.
function removePeer(id, mode = 'animate') {
  const peer = S.peers.get(id);
  if (!peer) return;
  peer.pc.close();
  S.peers.delete(id);
  unmonitor(id);
  const el = S.tiles.get(id);
  S.tiles.delete(id);
  if (S.pinned === id) S.pinned = null;
  if (el) {
    if (mode === 'instant' || !S.joined) el.remove();
    else if (mode === 'ghost') ghostOut(el, $('#stage'));
    else relayout(() => ghostOut(el, $('#stage')));
  }
  renderPeople();
  if (mode === 'instant') layout();
  scheduleTune();
  syncRecAudio();
}

// В сети «каждый с каждым» своё видео кодируется отдельно для каждого собеседника.
// Чем больше людей, тем меньше разрешение и частота кадров — иначе слабый компьютер не справится.
let tuneTimer = 0;
function scheduleTune() {
  clearTimeout(tuneTimer);
  tuneTimer = setTimeout(tuneSenders, 300);
}

function videoProfile() {
  const n = S.peers.size;
  if (S.screenTrack) {
    return { maxBitrate: (n <= 2 ? 2000 : n <= 6 ? 1000 : 600) * 1000, scaleResolutionDownBy: 1, maxFramerate: lite ? 8 : 15 };
  }
  let [kbps, height, fps] = n <= 1 ? [1500, 720, 30] : n <= 3 ? [900, 480, 30] : n <= 6 ? [500, 360, 24] : n <= 10 ? [300, 240, 20] : [180, 180, 15];
  if (lite) [kbps, height, fps] = [Math.min(kbps, 350), Math.min(height, 360), Math.min(fps, 15)];
  const h = S.videoTrack?.getSettings().height || 720;
  return { maxBitrate: kbps * 1000, scaleResolutionDownBy: Math.max(1, Math.round((h / height) * 100) / 100), maxFramerate: fps };
}

async function tuneSenders() {
  if (!S.joined) return;
  const prof = videoProfile();
  for (const p of S.peers.values()) {
    for (const t of p.pc.getTransceivers()) {
      if (t.stopped || t.receiver.track?.kind !== 'video') continue;
      try {
        const params = t.sender.getParameters();
        const e = params.encodings?.[0];
        if (!e || (e.maxBitrate === prof.maxBitrate && e.scaleResolutionDownBy === prof.scaleResolutionDownBy && e.maxFramerate === prof.maxFramerate)) continue;
        Object.assign(e, prof);
        await t.sender.setParameters(params);
      } catch (err) {
        console.debug('setParameters', err);
      }
    }
  }
}

// ================= Плитки видео =================
function infoOf(id) {
  if (id === 'self') {
    return { name: S.name, host: S.isHost, mic: S.mic, cam: camLive(), hand: S.hand, screen: !!S.screenTrack };
  }
  return S.peers.get(id)?.info;
}

function createTile(id) {
  const el = document.createElement('div');
  el.className = `tile${id === 'self' ? ' self' : ' connecting'}`;
  el.dataset.id = id;
  el.innerHTML = `
    <video autoplay playsinline ${id === 'self' ? 'muted' : ''}></video>
    <div class="tile-avatar"><span></span></div>
    <div class="tile-hand">${icon('hand', 24)}</div>
    <div class="tile-label"><span class="tile-mic"></span><span class="tile-name"></span></div>
    <button class="tile-pin" title="${t('Закрепить на весь экран')}">${icon('pin', 16)}</button>
    <div class="tile-connecting"><div class="spinner sm"></div>${t('Подключение…')}</div>`;
  el.querySelector('.tile-pin').addEventListener('click', (e) => {
    e.stopPropagation();
    togglePin(id);
  });
  el.addEventListener('dblclick', () => togglePin(id));
  S.tiles.set(id, el);
  $('#grid').append(el);
  return el;
}

function updateTile(id) {
  const el = S.tiles.get(id);
  const p = infoOf(id);
  if (!el || !p) return;
  el.classList.toggle('video-off', !(p.cam || p.screen));
  el.classList.toggle('muted', !p.mic);
  el.classList.toggle('hand', !!p.hand);
  el.classList.toggle('screen', !!p.screen);
  el.classList.toggle('pinned', S.pinned === id);
  const av = el.querySelector('.tile-avatar span');
  setText(av, initials(p.name));
  if (av.dataset.c !== p.name) {
    av.dataset.c = p.name;
    av.style.background = colorFor(p.name);
    av.parentElement.style.setProperty('--c', colorFor(p.name));
  }
  setHTML(el.querySelector('.tile-name'),
    `${p.host ? `<span class="host-ic" title="${t('Преподаватель')}">${icon('cap', 14)}</span>` : ''}${esc(p.name)}${id === 'self' ? ` <i>${t('(вы)')}</i>` : ''}${p.screen ? ` <i>${t('· экран')}</i>` : ''}`);
  setIcon(el.querySelector('.tile-mic'), p.mic ? 'mic' : 'micOff', 14);
}

function setIcon(el, name, size = 22) {
  if (el.dataset.ic === name) return;
  el.dataset.ic = name;
  el.innerHTML = icon(name, size);
}

function updateLocalVideo() {
  const el = S.tiles.get('self');
  if (!el) return;
  const v = el.querySelector('video');
  const t = currentVideoTrack();
  if (!t) v.srcObject = null;
  else if (v.srcObject?.getVideoTracks()[0] !== t) v.srcObject = new MediaStream([t]);
  v.play().catch(() => {});
}

function togglePin(id) {
  relayout(() => {
    S.pinned = S.pinned === id ? null : id;
    for (const tid of S.tiles.keys()) updateTile(tid);
  });
}

// Перестроение сетки с плавным переездом плиток (новые — появляются, ушедшие — тают)
const TILE_IN = [{ opacity: 0, transform: 'scale(.9)' }, { opacity: 1, transform: 'none' }];
function relayout(mutate, opts = {}) {
  if (!S.joined) return void mutate?.();
  flip(() => [...S.tiles.values(), $('#empty-invite')], () => {
    mutate?.();
    layout();
  }, { enter: TILE_IN, duration: 320, ...opts });
}

function spotlightId() {
  if (S.pinned && S.tiles.has(S.pinned)) return S.pinned;
  for (const [id, p] of S.peers) if (p.info.screen) return id;
  return null;
}

function layout() {
  if (!S.joined) return;
  const stage = $('#stage'), main = $('#main'), grid = $('#grid');
  const showBoard = S.boardView;
  const spot = showBoard ? null : spotlightId();
  stage.classList.toggle('spot', !!spot || showBoard);
  stage.classList.toggle('with-board', showBoard);
  for (const [id, el] of S.tiles) {
    const target = id === spot ? main : grid;
    if (el.parentElement !== target) {
      target.append(el);
      el.querySelector('video').play().catch(() => {});
    }
  }
  const invite = $('#empty-invite');
  if (grid.lastElementChild !== invite) grid.append(invite); // карточка приглашения — всегда последней
  invite.classList.toggle('hidden', S.peers.size > 0 || !!spot || showBoard);
  if (spot || showBoard) {
    if (grid._tw) {
      grid.style.removeProperty('--tile-w');
      grid.style.removeProperty('--tile-h');
      grid._tw = grid._th = null;
    }
  } else {
    fitGrid(grid);
  }
}

// Подбираем число колонок так, чтобы плитки были максимально крупными
function fitGrid(grid) {
  const n = grid.querySelectorAll('.tile:not(.hidden)').length || 1;
  const gap = 12;
  const W = grid.clientWidth, H = grid.clientHeight;
  if (!W || !H) return;
  const ar = W / H < 0.9 ? 1 : 16 / 9;
  let best = { w: 0, h: 0 };
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    let w = (W - gap * (cols - 1)) / cols;
    let h = w / ar;
    if (h * rows + gap * (rows - 1) > H) {
      h = (H - gap * (rows - 1)) / rows;
      w = h * ar;
    }
    if (w > best.w) best = { w, h };
  }
  const tw = `${Math.floor(best.w) - 1}px`, th = `${Math.floor(best.h) - 1}px`;
  if (grid._tw !== tw) grid.style.setProperty('--tile-w', (grid._tw = tw));
  if (grid._th !== th) grid.style.setProperty('--tile-h', (grid._th = th));
}

new ResizeObserver(() => layout()).observe($('#stage'));

// ================= Панель управления =================
function setCtrl(sel, iconName, { off = false, active = false, label } = {}) {
  const b = $(sel);
  setIcon(b.querySelector('.ctrl-ic'), iconName);
  b.classList.toggle('off', off);
  b.classList.toggle('active', active);
  if (label) setText(b.querySelector('.ctrl-label'), label);
}

function renderControls() {
  // лобби
  const lm = $('#lb-mic'), lc = $('#lb-cam');
  setIcon(lm, S.mic ? 'mic' : 'micOff');
  lm.classList.toggle('off', !S.mic);
  lm.title = S.mic ? t('Выключить микрофон') : t('Включить микрофон');
  setIcon(lc, camLive() ? 'cam' : 'camOff');
  lc.classList.toggle('off', !camLive());
  lc.title = camLive() ? t('Выключить камеру') : t('Включить камеру');
  // урок
  setCtrl('#c-mic', S.mic ? 'mic' : 'micOff', { off: !S.mic });
  setCtrl('#c-cam', camLive() ? 'cam' : 'camOff', { off: !camLive() });
  setCtrl('#c-screen', 'screen', { active: !!S.screenTrack, label: S.screenTrack ? t('Остановить') : t('Экран') });
  setCtrl('#c-board', 'board', { active: S.boardView, label: S.boardView && S.isHost ? t('Закрыть') : t('Доска') });
  setCtrl('#c-settings', 'settings');
  setCtrl('#c-poll', 'poll');
  setCtrl('#c-groups', 'groups', { active: !!S.breakout });
  $('#c-poll').classList.toggle('hidden', !S.isHost);
  $('#c-groups').classList.toggle('hidden', !S.isHost);
  setCtrl('#c-rec', REC ? 'stop' : 'rec', { active: !!REC, label: REC ? t('Стоп') : t('Запись') });
  $('#c-rec').classList.toggle('hidden', !S.isHost || !canRecord());
  setCtrl('#c-hand', 'hand', { active: S.hand, label: S.hand ? t('Опустить') : t('Рука') });
  setCtrl('#c-react', 'smile');
  setCtrl('#c-leave', 'leave');
  setCtrl('#c-chat', 'chat', { active: S.panel === 'chat' });
  setCtrl('#c-people', 'users', { active: S.panel === 'people' });
  $('#c-screen').classList.toggle('hidden', !navigator.mediaDevices?.getDisplayMedia);
  const badge = $('#chat-badge');
  setText(badge, S.unread > 9 ? '9+' : String(S.unread));
  badge.classList.toggle('hidden', !S.unread);
}

$('#c-mic').addEventListener('click', () => setMic(!S.mic));
$('#c-cam').addEventListener('click', () => setCam(!S.cam || !camLive()));
$('#c-screen').addEventListener('click', toggleScreen);
$('#c-hand').addEventListener('click', () => setHand(!S.hand));
$('#c-board').addEventListener('click', toggleBoard);
$('#c-settings').addEventListener('click', openSettings);
$('#c-poll').addEventListener('click', () => (S.poll?.status === 'open' ? (pollHiddenId = null, renderPoll()) : openPollModal()));
$('#c-groups').addEventListener('click', openBreakoutModal);
$('#c-rec').addEventListener('click', () => (REC ? stopRecording() : startRecording()));
$('#c-leave').addEventListener('click', () => leave());
$('#c-chat').addEventListener('click', () => openPanel(S.panel === 'chat' ? null : 'chat'));
$('#c-people').addEventListener('click', () => openPanel(S.panel === 'people' ? null : 'people'));
$('#panel-close').addEventListener('click', () => openPanel(null));
$$('.panel-tabs button').forEach((b) => b.addEventListener('click', () => openPanel(b.dataset.tab)));

document.addEventListener('keydown', (e) => {
  if (!S.joined || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.target.closest('input, textarea, select')) return;
  const k = e.code;
  if (k === 'KeyM') setMic(!S.mic);
  else if (k === 'KeyV') setCam(!camLive());
  else if (k === 'KeyH') setHand(!S.hand);
  else if (k === 'KeyC') openPanel(S.panel === 'chat' ? null : 'chat');
  else if (k === 'KeyB' && !S.boardView) toggleBoard();
  else if (k === 'Escape') {
    closePopovers();
    closeSettings();
    $$('#poll-modal, #breakout-modal, #rec-modal').forEach((m) => hide(m));
  }
});

// ---- Попапы ----
function closePopovers() {
  $$('.popover').forEach((p) => hide(p));
}

function openPopover(pop, anchor) {
  const wasOpen = isShown(pop);
  closePopovers();
  if (wasOpen) return;
  show(pop);
  const r = anchor.getBoundingClientRect();
  const pr = pop.getBoundingClientRect();
  const left = Math.min(window.innerWidth - pr.width - 12, Math.max(12, r.left + r.width / 2 - pr.width / 2));
  pop.style.left = `${left}px`;
  const ox = `${Math.round(r.left + r.width / 2 - left)}px`; // окно «вырастает» из кнопки
  if (r.top > window.innerHeight / 2) {
    pop.style.top = '';
    pop.style.bottom = `${window.innerHeight - r.top + 10}px`;
    pop.style.setProperty('--origin', `${ox} 100%`);
  } else {
    pop.style.bottom = '';
    pop.style.top = `${r.bottom + 10}px`;
    pop.style.setProperty('--origin', `${ox} 0`);
  }
}

document.addEventListener('click', (e) => {
  if (!e.target.closest('.popover, #c-react, #invite-btn')) closePopovers();
});

$('#reaction-pop').innerHTML = EMOJIS.map((em) => `<button class="emoji-btn" data-emoji="${em}">${em}</button>`).join('');
$('#reaction-pop').addEventListener('click', (e) => {
  const b = e.target.closest('[data-emoji]');
  if (!b) return;
  S.socket?.emit('reaction', b.dataset.emoji);
  closePopovers();
});
$('#c-react').addEventListener('click', (e) => openPopover($('#reaction-pop'), e.currentTarget));

$('#invite-btn').addEventListener('click', (e) => {
  $('#invite-link').value = inviteLink;
  const key = localStorage.getItem(`host:${code}`);
  $('#teacher-link-box').classList.toggle('hidden', !S.isHost || !key);
  if (key) $('#teacher-link').value = `${inviteLink}#host=${key}`;
  $('#localhost-warn').classList.toggle('hidden', !/^(localhost|127\.)/.test(location.hostname));
  openPopover($('#invite-pop'), e.currentTarget);
});
$$('[data-copy]').forEach((b) => b.addEventListener('click', async () => {
  await copyText($(`#${b.dataset.copy}`).value);
  b.textContent = t('Скопировано');
  setTimeout(() => (b.textContent = t('Копировать')), 1600);
}));
$('#empty-copy').addEventListener('click', () => copyInvite());

async function copyInvite() {
  const ok = await copyText(inviteLink);
  toast(ok ? t('Ссылка на урок скопирована') : inviteLink, { kind: ok ? 'success' : 'info', iconName: 'link' });
}

// ---- Реакции ----
function onReaction({ from, emoji }) {
  const id = from === S.self?.id ? 'self' : from;
  const tile = S.tiles.get(id);
  if (!tile) return;
  const el = document.createElement('span');
  el.className = 'float-emoji';
  el.textContent = emoji;
  el.style.left = `${35 + Math.random() * 30}%`;
  tile.append(el);
  setTimeout(() => el.remove(), 2600);
}

// ================= Боковая панель =================
function openPanel(name) {
  const panel = $('#panel');
  S.panel = name;
  if (name) {
    $$('.panel-tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
    $$('.panel-pane').forEach((p) => p.classList.toggle('hidden', p.dataset.pane !== name));
    if (!isShown(panel)) relayout(() => show(panel)); // плитки плавно уступают место панели
  } else {
    hide(panel, { wrap: (done) => relayout(done) });
  }
  if (name === 'chat') {
    S.unread = 0;
    const list = $('#chat-list');
    list.scrollTop = list.scrollHeight;
    setTimeout(() => $('#chat-input').focus({ preventScroll: true }), 60);
  }
  renderControls();
}

// ---- Чат ----
function renderMsg(m, fresh = false) {
  const list = $('#chat-list');
  const mine = m.from === S.self?.id;
  const grouped = S.lastMsg && S.lastMsg.from === m.from && m.ts - S.lastMsg.ts < 120000;
  const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
  const el = document.createElement('div');
  el.className = `msg${mine ? ' mine' : ''}${grouped ? ' grouped' : ''}${fresh ? ' new' : ''}`;
  el.innerHTML = `${grouped ? '' : `<div class="msg-head">
      <span class="msg-avatar" style="background:${colorFor(m.name)}">${esc(initials(m.name))}</span>
      <span class="msg-name">${esc(m.name)}</span>${m.host ? `<span class="host-pill">${t('преподаватель')}</span>` : ''}
      <span class="msg-time">${fmtTime(m.ts)}</span></div>`}
    <div class="msg-text">${linkify(m.text)}</div>`;
  list.append(el);
  S.lastMsg = m;
  if (atBottom || mine) list.scrollTop = list.scrollHeight;
}

function updateChatEmpty() {
  $('#chat-empty').classList.toggle('hidden', $('#chat-list').children.length > 0);
}

function onChat(m) {
  renderMsg(m, true);
  updateChatEmpty();
  if (S.panel !== 'chat' && m.from !== S.self?.id) {
    S.unread++;
    renderControls();
    toast(`${m.name}: ${m.text.length > 80 ? `${m.text.slice(0, 80)}…` : m.text}`, { iconName: 'chat' });
  }
}

const chatInput = $('#chat-input');
function autosize() {
  chatInput.style.height = 'auto';
  chatInput.style.height = `${Math.min(140, chatInput.scrollHeight)}px`;
}
chatInput.addEventListener('input', autosize);
chatInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    $('#chat-form').requestSubmit();
  }
});
$('#chat-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = chatInput.value.trim();
  if (!text) return;
  S.socket?.emit('chat', text);
  chatInput.value = '';
  autosize();
});

// ---- Участники (весь урок, включая тех, кто в группах) ----
function rosterAll() {
  const selfId = S.self?.id;
  const list = S.roster.length ? S.roster : [{ ...S.self }, ...[...S.peers.values()].map((p) => p.info)];
  return list.map((p) => (p.id === selfId ? { ...p, ...infoOf('self'), id: selfId, isMe: true, group: S.group } : p));
}

function renderPeople() {
  if (!S.joined) return;
  const groups = S.breakout?.groups || [];
  const gIndex = (g) => (g ? groups.findIndex((x) => x.id === g) + 1 : 0);
  const all = rosterAll().sort((a, b) => (S.breakout ? gIndex(a.group) - gIndex(b.group) : 0)
    || (b.hand - a.hand) || (b.host - a.host) || (a.joinedAt - b.joinedAt));
  const count = String(all.length);
  setText($('#people-count'), count);
  setText($('#people-badge'), count);

  const hands = all.filter((p) => p.hand).length;
  const ha = $('#host-actions');
  ha.classList.toggle('hidden', !S.isHost);
  if (S.isHost) {
    setHTML(ha, `
      <button class="btn btn-soft btn-sm" data-act="mute-all">${icon('micOff', 16)}${t('Выключить микрофоны всем')}</button>
      ${hands ? `<button class="btn btn-soft btn-sm" data-act="lower-all">${icon('handDown', 16)}${t('Опустить все руки')}</button>` : ''}`);
  }

  setHTML($('#people-plan'), seatPlan(all.map((p) => ({
    label: initials(p.name), title: p.name, color: colorFor(p.name), hand: p.hand, me: p.isMe, host: p.host,
  })), { label: t('План зала: {0} чел.', count) }));

  let lastGroup;
  setHTML($('#people-list'), all.map((p) => {
    const manage = S.isHost && !p.isMe;
    let header = '';
    if (S.breakout && p.group !== lastGroup) {
      lastGroup = p.group;
      header = `<li class="people-group">${esc(p.group ? groupLabel(groups.find((g) => g.id === p.group)?.name) : t('Общий зал'))}</li>`;
    }
    return `${header}<li class="person${p.hand ? ' has-hand' : ''}">
      <span class="p-avatar" style="background:${colorFor(p.name)}">${esc(initials(p.name))}</span>
      <div class="p-info">
        <span class="p-name">${esc(p.name)}${p.isMe ? ` <i>${t('(вы)')}</i>` : ''}</span>
        <span class="p-role">${p.host ? t('Преподаватель') : t('Участник')}${p.screen ? t(' · показывает экран') : ''}</span>
      </div>
      <div class="p-state">
        ${p.hand ? `<span class="p-hand" title="${t('Поднята рука')}">${icon('hand', 16)}</span>` : ''}
        <span class="p-ic${p.cam ? '' : ' off'}" title="${p.cam ? t('Камера включена') : t('Камера выключена')}">${icon(p.cam ? 'cam' : 'camOff', 16)}</span>
        <span class="p-ic${p.mic ? '' : ' off'}" title="${p.mic ? t('Микрофон включён') : t('Микрофон выключен')}">${icon(p.mic ? 'mic' : 'micOff', 16)}</span>
      </div>
      ${manage ? `<div class="p-actions">
        ${p.hand ? `<button class="icon-btn" data-act="lower" data-id="${p.id}" title="${t('Опустить руку')}">${icon('handDown', 16)}</button>` : ''}
        ${p.mic ? `<button class="icon-btn" data-act="mute" data-id="${p.id}" title="${t('Выключить микрофон')}">${icon('micOff', 16)}</button>` : ''}
        ${!p.host ? `<button class="icon-btn danger" data-act="remove" data-id="${p.id}" title="${t('Удалить из урока')}">${icon('userX', 16)}</button>` : ''}
      </div>` : ''}
    </li>`;
  }).join(''));
}

$('[data-pane="people"]').addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]');
  if (!b || !S.isHost) return;
  const { act, id } = b.dataset;
  if (act === 'mute-all') {
    S.socket.emit('host:mute', 'all');
    toast(t('Микрофоны участников выключены'), { iconName: 'micOff' });
  } else if (act === 'lower-all') {
    S.socket.emit('host:lower-hand', 'all');
  } else if (act === 'mute') {
    S.socket.emit('host:mute', id);
  } else if (act === 'lower') {
    S.socket.emit('host:lower-hand', id);
  } else if (act === 'remove') {
    const name = S.roster.find((p) => p.id === id)?.name;
    if (confirm(t('Удалить участника «{0}» из урока?', name))) S.socket.emit('host:remove', id);
  }
});

// ================= Опросы и тесты =================
const pollCard = $('#poll-card');
let pollHiddenId = null;

function openPollModal() {
  closePopovers();
  const f = $('#poll-form');
  f.reset();
  $('#poll-options').innerHTML = '';
  addPollOption();
  addPollOption();
  syncPollForm();
  $('#poll-error').classList.add('hidden');
  show($('#poll-modal'));
  setTimeout(() => f.question.focus(), 30);
}

function addPollOption(value = '') {
  const box = $('#poll-options');
  if (box.children.length >= 6) return;
  const i = box.children.length;
  const row = document.createElement('div');
  row.className = 'poll-opt-row';
  row.innerHTML = `
    <label class="poll-correct" title="${t('Правильный ответ')}"><input type="radio" name="correct" value="${i}"${i === 0 ? ' checked' : ''}><span>${icon('check', 14)}</span></label>
    <input class="poll-opt" maxlength="120" placeholder="${t('Вариант {0}', i + 1)}" value="${esc(value)}">
    <button type="button" class="icon-btn" data-remove-opt title="${t('Убрать вариант')}">${icon('x', 16)}</button>`;
  box.append(row);
  syncPollForm();
}

function syncPollForm() {
  const f = $('#poll-form');
  const rows = $$('#poll-options .poll-opt-row');
  rows.forEach((r, i) => {
    r.querySelector('input[type=radio]').value = i;
    r.querySelector('.poll-opt').placeholder = t('Вариант {0}', i + 1);
    r.querySelector('[data-remove-opt]').classList.toggle('invisible', rows.length <= 2);
  });
  $('#poll-add').classList.toggle('hidden', rows.length >= 6);
  $('#poll-form').classList.toggle('is-quiz', f.quiz.checked);
}

$('#poll-add').addEventListener('click', () => {
  addPollOption();
  $$('#poll-options .poll-opt').at(-1).focus();
});
$('#poll-options').addEventListener('click', (e) => {
  const b = e.target.closest('[data-remove-opt]');
  if (!b) return;
  b.closest('.poll-opt-row').remove();
  syncPollForm();
});
$('#poll-form').quiz.addEventListener('change', syncPollForm);
$('#poll-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.currentTarget;
  const options = $$('#poll-options .poll-opt').map((i) => i.value.trim());
  const filled = options.filter(Boolean);
  const err = $('#poll-error');
  if (!f.question.value.trim()) {
    err.textContent = t('Напишите вопрос');
  } else if (filled.length < 2) {
    err.textContent = t('Нужно хотя бы два варианта ответа');
  } else {
    err.textContent = '';
  }
  if (err.textContent) return err.classList.remove('hidden');
  // индекс правильного ответа среди непустых вариантов
  const checked = Number(f.querySelector('input[name=correct]:checked')?.value ?? 0);
  const correct = options.slice(0, checked + 1).filter(Boolean).length - 1;
  if (f.quiz.checked && !options[checked]) {
    err.textContent = t('Отметьте правильный ответ среди заполненных вариантов');
    return err.classList.remove('hidden');
  }
  S.socket.emit('poll:create', { question: f.question.value.trim(), options: filled, quiz: f.quiz.checked, correct, showLive: f.showLive.checked });
  hide($('#poll-modal'));
});
$('#poll-modal').addEventListener('click', (e) => {
  if (e.target.id === 'poll-modal' || e.target.closest('[data-close]')) hide($('#poll-modal'));
});

function onPoll(poll) {
  const prev = S.poll;
  S.poll = poll;
  if (!prev || prev.id !== poll.id) {
    pollHiddenId = null;
    pollCard.classList.remove('min');
    if (!S.isHost && poll.status === 'open') toast(poll.quiz ? t('Преподаватель начал тест') : t('Преподаватель начал опрос'), { iconName: 'poll' });
  } else if (prev.status === 'open' && poll.status === 'closed') {
    pollHiddenId = null; // показываем итоги
    pollCard.classList.remove('min');
  }
  renderPoll();
}

// Карточка опроса: разметка строится заново только при смене опроса или этапа,
// а проценты и отметки обновляются на месте — полоски плавно «дорастают».
function renderPoll() {
  const p = S.poll;
  if (!p || pollHiddenId === p.id) {
    hide(pollCard);
    return;
  }
  show(pollCard);
  const closed = p.status === 'closed';
  const showResults = !!p.counts;
  const total = p.counts ? p.counts.reduce((a, b) => a + b, 0) : 0;
  const kind = p.quiz ? t('Тест') : t('Опрос');
  let footer = '';
  if (S.isHost) {
    footer = `<div class="poll-foot"><span>${t('Ответили {0} из {1}', p.total, p.eligible)}</span>
      ${closed ? `<button class="btn btn-soft btn-sm" data-poll="new">${t('Новый опрос')}</button>` : `<button class="btn btn-primary btn-sm" data-poll="close">${t('Завершить')}</button>`}</div>`;
  } else if (!closed) {
    footer = `<div class="poll-foot"><span>${p.mine === null ? t('Выберите один вариант') : t('Ответ принят — его можно изменить до конца опроса')}</span></div>`;
  } else if (p.quiz && p.mine !== null) {
    footer = `<div class="poll-foot verdict ${p.mine === p.correct ? 'ok' : 'bad'}">${p.mine === p.correct ? t('Верно! 🎉') : t('Неверно — правильный ответ отмечен зелёным')}</div>`;
  } else {
    footer = `<div class="poll-foot"><span>${t('Опрос завершён')}</span></div>`;
  }
  const key = `${p.id}|${p.status}|${S.isHost}|${showResults}|${p.options.length}`;
  const fresh = pollCard._key !== key;
  if (fresh) {
    pollCard._key = key;
    pollCard.innerHTML = `
    <div class="poll-head">
      <span class="poll-kind">${icon('poll', 15)}${kind}${closed ? t(' · итоги') : ''}</span>
      <button class="icon-btn" data-poll="min" title="${t('Свернуть')}">${icon('minus', 16)}</button>
      <button class="icon-btn" data-poll="hide" title="${t('Скрыть')}">${icon('x', 16)}</button>
    </div>
    <div class="poll-body">
      <h4>${esc(p.question)}</h4>
      <div class="poll-options">
        ${p.options.map((o, i) => `<button class="poll-opt-btn" data-vote="${i}">
            ${showResults ? '<span class="poll-bar"></span>' : ''}
            <span class="poll-opt-text">${esc(o)}</span>
            ${showResults ? '<span class="poll-pct"></span>' : ''}
            <span class="poll-voters"></span>
          </button>`).join('')}
      </div>
      <div class="poll-foot-wrap"></div>
    </div>`;
    if (showResults) pollCard.offsetWidth; // полоски стартуют с нуля
  }
  pollCard.querySelectorAll('.poll-opt-btn').forEach((btn, i) => {
    const n = p.counts?.[i] || 0;
    const pct = total ? Math.round((n / total) * 100) : 0;
    btn.classList.toggle('mine', p.mine === i);
    btn.classList.toggle('correct', p.correct === i);
    btn.classList.toggle('wrong', closed && p.quiz && p.mine === i && p.correct !== i);
    btn.disabled = S.isHost || closed;
    const bar = btn.querySelector('.poll-bar');
    if (bar) bar.style.setProperty('--p', (pct / 100).toFixed(3));
    const pc = btn.querySelector('.poll-pct');
    if (pc) setText(pc, `${n} · ${pct}%`);
    const voters = S.isHost && p.voters ? p.voters.filter((v) => v[1] === i).map((v) => v[0]).join(', ') : '';
    setText(btn.querySelector('.poll-voters'), voters);
  });
  setHTML(pollCard.querySelector('.poll-foot-wrap'), footer);
}

pollCard.addEventListener('click', (e) => {
  const v = e.target.closest('[data-vote]');
  if (v && !v.disabled) {
    S.socket.emit('poll:vote', { id: S.poll.id, idx: Number(v.dataset.vote) });
    return;
  }
  const b = e.target.closest('[data-poll]');
  if (!b) return;
  const a = b.dataset.poll;
  if (a === 'close') S.socket.emit('poll:close', S.poll.id);
  else if (a === 'new') openPollModal();
  else if (a === 'hide') {
    pollHiddenId = S.poll.id;
    renderPoll();
  } else if (a === 'min') pollCard.classList.toggle('min');
});

// ================= Работа в группах =================
let bAssign = {}; // id участника -> номер группы (до старта)
let bCount = 2;

function students() {
  return rosterAll().filter((p) => !p.host);
}

function shuffleAssign() {
  const list = students().sort(() => Math.random() - 0.5);
  bAssign = {};
  list.forEach((p, i) => (bAssign[p.id] = i % bCount));
}

function openBreakoutModal() {
  closePopovers();
  if (!S.breakout) {
    bCount = Math.min(8, Math.max(2, Math.round(students().length / 3) || 2));
    shuffleAssign();
  }
  renderBreakoutModal();
  show($('#breakout-modal'));
}

function renderBreakoutModal() {
  const box = $('#breakout-body');
  const st = students();
  if (!S.breakout) {
    for (const p of st) if (!(p.id in bAssign) || bAssign[p.id] >= bCount) bAssign[p.id] = Math.floor(Math.random() * bCount);
    const opts = (sel) => Array.from({ length: bCount }, (_, i) => `<option value="${i}"${i === sel ? ' selected' : ''}>${t('Группа {0}', i + 1)}</option>`).join('');
    box.innerHTML = `
      <div class="bo-row">
        <label class="set-field"><span>${t('Сколько групп')}</span>
          <div class="stepper"><button type="button" data-b="dec">−</button><b>${bCount}</b><button type="button" data-b="inc">+</button></div>
        </label>
        <label class="set-field"><span>${t('Время работы')}</span>
          <select id="bo-minutes">
            <option value="0">${t('Без ограничения')}</option><option value="5">${t('5 минут')}</option><option value="10" selected>${t('10 минут')}</option>
            <option value="15">${t('15 минут')}</option><option value="20">${t('20 минут')}</option><option value="30">${t('30 минут')}</option>
          </select>
        </label>
      </div>
      <div class="bo-list-head"><span>${t('Участники ({0})', st.length)}</span><button type="button" class="btn btn-dark btn-sm" data-b="shuffle">${icon('repeat', 15)}${t('Перемешать')}</button></div>
      ${st.length ? `<ul class="bo-list">${st.map((p) => `<li><span class="p-avatar sm" style="background:${colorFor(p.name)}">${esc(initials(p.name))}</span><span class="bo-name">${esc(p.name)}</span>
        <select data-assign="${p.id}">${opts(bAssign[p.id])}</select></li>`).join('')}</ul>`
        : `<p class="set-hint">${t('Пока в уроке нет учеников — разделить некого.')}</p>`}
      <p class="set-hint">${t('Видео и звук будут только внутри группы. Чат остаётся общим. Вы сможете заходить в любую группу.')}</p>
      <div class="modal-foot"><button class="btn btn-primary" data-b="start" ${st.length ? '' : 'disabled'}>${icon('groups', 16)}${t('Начать работу в группах')}</button></div>`;
    return;
  }
  const groups = S.breakout.groups;
  const all = rosterAll();
  const gOpts = (sel) => `<option value=""${!sel ? ' selected' : ''}>${t('Общий зал')}</option>` + groups.map((g) => `<option value="${g.id}"${g.id === sel ? ' selected' : ''}>${esc(groupLabel(g.name))}</option>`).join('');
  const section = (g) => {
    const members = all.filter((p) => (p.group || null) === (g?.id || null));
    const mineHere = (S.group || null) === (g?.id || null);
    return `<div class="bo-group${mineHere ? ' here' : ''}">
      <div class="bo-group-head"><b>${esc(g ? groupLabel(g.name) : t('Общий зал'))}</b><span>${t('{0} чел.', members.length)}</span>
        ${mineHere ? `<span class="pill-dark">${t('вы здесь')}</span>` : `<button class="btn btn-dark btn-sm" data-b="go" data-g="${g?.id || ''}">${t('Перейти')}</button>`}</div>
      <ul class="bo-list">${members.map((p) => `<li><span class="p-avatar sm" style="background:${colorFor(p.name)}">${esc(initials(p.name))}</span>
        <span class="bo-name">${esc(p.name)}${p.isMe ? ` <i>${t('(вы)')}</i>` : ''}</span>
        ${p.host ? '' : `<select data-move="${p.id}">${gOpts(p.group)}</select>`}</li>`).join('') || `<li class="bo-empty">${t('Никого')}</li>`}</ul>
    </div>`;
  };
  box.innerHTML = `
    <p class="set-hint">${S.breakout.endsAt ? t('Осталось {0}. ', fmtDuration(S.breakout.endsAt - Date.now())) : ''}${t('Можно перемещать участников между группами.')}</p>
    <div class="bo-groups">${[null, ...groups].map(section).join('')}</div>
    <div class="modal-foot"><button class="btn btn-danger" data-b="end">${t('Завершить и вернуть всех в общий зал')}</button></div>`;
}

$('#breakout-modal').addEventListener('click', (e) => {
  if (e.target.id === 'breakout-modal' || e.target.closest('[data-close]')) {
    hide($('#breakout-modal'));
    return;
  }
  const b = e.target.closest('[data-b]');
  if (!b) return;
  const a = b.dataset.b;
  if (a === 'inc' || a === 'dec') {
    bCount = Math.min(8, Math.max(2, bCount + (a === 'inc' ? 1 : -1)));
    shuffleAssign();
    renderBreakoutModal();
  } else if (a === 'shuffle') {
    shuffleAssign();
    renderBreakoutModal();
  } else if (a === 'start') {
    S.socket.emit('breakout:start', { count: bCount, minutes: Number($('#bo-minutes').value), assign: bAssign });
    hide($('#breakout-modal'));
  } else if (a === 'go') {
    S.socket.emit('breakout:move', { id: S.self.id, group: b.dataset.g || null });
    hide($('#breakout-modal'));
  } else if (a === 'end') {
    S.socket.emit('breakout:end');
    hide($('#breakout-modal'));
  }
});
$('#breakout-modal').addEventListener('change', (e) => {
  const sel = e.target;
  if (sel.dataset.assign) bAssign[sel.dataset.assign] = Number(sel.value);
  if (sel.dataset.move) S.socket.emit('breakout:move', { id: sel.dataset.move, group: sel.value || null });
});

function onMoved({ group, groupName, participants }) {
  // старые собеседники тают, новые появляются, своя плитка плавно переезжает
  relayout(() => {
    for (const id of [...S.peers.keys()]) removePeer(id, 'ghost');
    S.group = group;
    S.pinned = null;
    for (const p of participants) addPeer(p, true);
    renderBreakoutBar();
  }, { stagger: 40 });
  if (group) toast(t('Вы в группе: {0}', groupLabel(groupName)), { iconName: 'groups' });
  else if (S.breakout || !S.isHost) toast(t('Вы в общем зале'), { iconName: 'groups' });
  renderPeople();
}

function onBreakout(b) {
  const was = !!S.breakout;
  S.breakout = b;
  if (!b && was) toast(t('Работа в группах завершена — все снова в общем зале'), { iconName: 'groups' });
  if (b && !was && S.isHost) toast(t('Группы созданы. Откройте «Группы», чтобы перейти в любую из них'), { iconName: 'groups' });
  relayout(() => renderBreakoutBar());
  renderControls();
  renderPeople();
  if (isShown($('#breakout-modal'))) renderBreakoutModal();
}

function renderBreakoutBar() {
  const bar = $('#breakout-bar');
  const b = S.breakout;
  $('.room-body').classList.toggle('has-bar', !!b);
  if (!b) {
    hide(bar);
    return;
  }
  const g = b.groups.find((x) => x.id === S.group);
  const left = b.endsAt ? `<span class="bo-timer">${icon('clock', 15)}<span id="bo-left">${fmtDuration(b.endsAt - Date.now())}</span></span>` : '';
  let actions = '';
  if (S.isHost) {
    actions = `${g ? `<button class="btn btn-dark btn-sm" data-bar="main">${t('Вернуться в общий зал')}</button>` : ''}
      <button class="btn btn-dark btn-sm" data-bar="manage">${t('Группы')}</button>`;
  } else if (g) {
    actions = `<button class="btn btn-dark btn-sm" data-bar="call">${t('✋ Позвать преподавателя')}</button>`;
  }
  bar.innerHTML = `<span class="bo-where">${icon('groups', 16)}<b>${g ? esc(groupLabel(g.name)) : t('Общий зал')}</b>${g ? '' : t(' · идёт работа в группах')}</span>${left}<span class="bo-actions">${actions}</span>`;
  show(bar);
}

$('#breakout-bar').addEventListener('click', (e) => {
  const b = e.target.closest('[data-bar]');
  if (!b) return;
  const a = b.dataset.bar;
  if (a === 'manage') openBreakoutModal();
  else if (a === 'main') S.socket.emit('breakout:move', { id: S.self.id, group: null });
  else if (a === 'call') {
    S.socket.emit('breakout:call');
    toast(t('Преподаватель получил приглашение в вашу группу'), { kind: 'success', iconName: 'check' });
    b.disabled = true;
    setTimeout(() => (b.disabled = false), 15000);
  }
});

setInterval(() => {
  const el = $('#bo-left');
  if (el && S.breakout?.endsAt) setText(el, fmtDuration(S.breakout.endsAt - Date.now()));
}, 1000);

// ================= Запись урока =================
// Видео и звук собираются в браузере преподавателя и каждые 4 секунды уходят на сервер.
let REC = null;
let recMine = false;

function recAudioTracks() {
  const m = new Map();
  if (S.audioTrack) m.set('self', S.audioTrack);
  for (const p of S.peers.values()) {
    const t = p.stream.getAudioTracks()[0];
    if (t) m.set(p.id, t);
  }
  return m;
}
function syncRecAudio() {
  REC?.r.setAudio(recAudioTracks());
}

async function startRecording() {
  if (!canRecord()) {
    toast(t('Этот браузер не умеет записывать видео. Откройте урок в Chrome, Edge или Яндекс Браузере'), { kind: 'error' });
    return;
  }
  const btn = $('#c-rec');
  btn.disabled = true;
  recMine = true;
  const res = await new Promise((resolve) => S.socket.emit('rec:start', { mime: pickMime() }, resolve));
  btn.disabled = false;
  if (!res?.ok) {
    recMine = false;
    return toast(t(res?.error || 'Не удалось начать запись', ...(res?.args || [])), { kind: 'error' });
  }
  const rec = { id: res.id, token: res.token, seq: 0, queue: Promise.resolve(), failed: false };
  rec.r = new LessonRecorder({
    stage: $('#stage'),
    audioCtx: ensureAudioCtx(),
    fps: lite ? 15 : 24,
    bitrate: lite ? 900e3 : 1800e3,
    onChunk: (blob) => {
      const seq = rec.seq++;
      rec.queue = rec.queue.then(() => uploadChunk(rec, seq, blob));
    },
    onStop: () => rec.queue.then(() => finishRecording(rec)),
  });
  try {
    rec.r.start(recAudioTracks());
  } catch (e) {
    console.warn('recorder', e);
    S.socket.emit('rec:stop');
    return toast(t('Не удалось начать запись в этом браузере'), { kind: 'error' });
  }
  REC = rec;
  renderControls();
  toast(t('Запись урока началась. Все участники видят значок записи'), { iconName: 'rec' });
}

function stopRecording() {
  if (!REC) return;
  const rec = REC;
  REC = null;
  S.socket?.emit('rec:stop');
  rec.durationMs = rec.r.duration;
  rec.r.stop();
  renderControls();
  if (S.joined) toast(t('Сохраняем запись…'), { iconName: 'rec' });
}

async function uploadChunk(rec, seq, blob) {
  for (let i = 0; i < 6; i++) {
    try {
      const res = await fetch(`/api/rec/${rec.id}/chunk?t=${rec.token}&seq=${seq}`, { method: 'POST', body: blob });
      if (res.ok) return;
      if (res.status === 404) break;
    } catch { /* сеть — пробуем ещё раз */ }
    await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
  }
  if (!rec.failed) {
    rec.failed = true;
    toast(t('Часть записи не удалось сохранить — проверьте, что программа на компьютере запущена'), { kind: 'error', timeout: 9000 });
  }
}

async function finishRecording(rec) {
  try {
    const res = await fetch(`/api/rec/${rec.id}/finish?t=${rec.token}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ durationMs: rec.durationMs }),
    });
    const { recording: r } = await res.json();
    $('#rec-done-name').textContent = S.title;
    $('#rec-done-info').textContent = `${fmtDuration(r.durationMs)} · ${fmtSize(r.size)}`;
    $('#rec-play').href = `/rec/${r.id}`;
    $('#rec-dl').href = `/rec/${r.id}?dl=1`;
    closePopovers();
    show($('#rec-modal'));
  } catch {
    toast(t('Не удалось сохранить запись'), { kind: 'error' });
  }
}

function renderRecPill() {
  const pill = $('#rec-pill');
  if (S.rec) {
    setText($('#rec-time'), fmtDuration(Date.now() - S.rec.start));
    show(pill);
  } else hide(pill);
}

$('#rec-modal').addEventListener('click', (e) => {
  if (e.target.id === 'rec-modal' || e.target.closest('[data-close]')) hide($('#rec-modal'));
});

// ================= Часы и таймер =================
setInterval(() => {
  if (S.rec) setText($('#rec-time'), fmtDuration(Date.now() - S.rec.start));
  if (!S.joined) return;
  setText($('#room-timer'), fmtDuration(Date.now() - S.startedAt));
  setText($('#clock'), new Date().toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }));
}, 1000);

window.addEventListener('beforeunload', (e) => {
  if (REC) { // запись ещё идёт — переспросим, чтобы не потерять её конец
    e.preventDefault();
    e.returnValue = '';
    return;
  }
  if (S.joined) S.socket?.emit('leave');
});

initLobby();
