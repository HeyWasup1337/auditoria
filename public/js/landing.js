import { t } from './i18n.js';
import { icon, logo } from './icons.js';
import { $, $$, esc, toast } from './util.js';
import { mountHall, planSeats, PLAN, SEAT_PATH } from './hall.js';

$$('[data-logo]').forEach((el) => (el.outerHTML = logo()));
$$('[data-icon]').forEach((el) => (el.innerHTML = icon(el.dataset.icon, 18)));
mountHall($('#hall'), { fill: 0.56, hands: 4, interactive: true });

// ---- Вкладки ----
function setTab(name) {
  $$('.seg-btn').forEach((b, i) => {
    b.classList.toggle('active', b.dataset.tab === name);
    if (b.dataset.tab === name) b.parentElement.dataset.active = i;
  });
  $$('.tab-pane').forEach((p) => p.classList.toggle('hidden', p.dataset.pane !== name));
  $(`[data-pane="${name}"] input`)?.focus({ preventScroll: true });
}
$$('.seg-btn').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));

const savedName = localStorage.getItem('name') || '';
$('#create-form [name=name]').value = savedName;

// ---- Создание урока ----
$('#create-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.currentTarget;
  const btn = form.querySelector('button[type=submit]');
  const title = form.title.value.trim();
  const name = form.name.value.trim();
  if (!name) return form.name.focus();
  btn.disabled = true;
  try {
    const res = await fetch('/api/rooms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title }),
    });
    if (!res.ok) throw new Error();
    const room = await res.json();
    localStorage.setItem('name', name);
    localStorage.setItem(`host:${room.code}`, room.hostKey);
    const mine = JSON.parse(localStorage.getItem('myRooms') || '[]').filter((r) => r.code !== room.code);
    mine.unshift({ code: room.code, title: room.title, createdAt: Date.now() });
    localStorage.setItem('myRooms', JSON.stringify(mine.slice(0, 8)));
    location.href = `/r/${room.code}`;
  } catch {
    toast(t('Не получилось создать урок. Проверьте, что сервер запущен.'), { kind: 'error' });
    btn.disabled = false;
  }
});

// ---- Вход по коду ----
function parseCode(input) {
  const s = input.trim();
  const m = s.match(/\/r\/([a-z-]+)/i);
  return (m ? m[1] : s).toLowerCase().replace(/\s+/g, '');
}

$('#join-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('#join-error');
  const code = parseCode(e.currentTarget.code.value);
  err.classList.add('hidden');
  if (!code) return;
  const res = await fetch(`/api/rooms/${encodeURIComponent(code)}`).catch(() => null);
  if (!res?.ok) {
    err.textContent = res ? t('Урок с таким кодом не найден. Проверьте код у преподавателя.') : t('Сервер недоступен.');
    err.classList.remove('hidden');
    return;
  }
  location.href = `/r/${code}`;
});

// ---- Мои уроки ----
async function renderRecent() {
  const mine = JSON.parse(localStorage.getItem('myRooms') || '[]');
  if (!mine.length) return;
  const checked = await Promise.all(mine.map(async (r) => {
    const res = await fetch(`/api/rooms/${r.code}`).catch(() => null);
    return res?.ok ? { ...r, live: (await res.json()).count } : null;
  }));
  const list = checked.filter(Boolean);
  if (!list.length) return;
  $('#recent-list').innerHTML = list.map((r) => `
    <li>
      <div class="recent-info">
        <b>${esc(r.title)}</b>
        <span>${esc(r.code)}${r.live ? ` · <em class="live-dot">${t('сейчас {0} чел.', r.live)}</em>` : ''}</span>
      </div>
      <a class="btn btn-soft btn-sm" href="/r/${esc(r.code)}">${t('Начать')}</a>
    </li>`).join('');
  $('#recent').classList.remove('hidden');
}
renderRecent();

// ---- Живой план зала: что видит преподаватель ----
const NAMES = [t('Майя'), t('Лео'), t('Нора'), t('Адам'), t('Ева'), t('Макс'), t('Лина'), t('Оскар'), t('Ида'), t('Марк'), t('Софи'), t('Эрик'), t('Аня'), t('Том'), t('Зоя')];
const DEMO = {
  hands: {
    note: t('Три вопроса из зала. Первой руку подняла Нора.'),
    seat: (i) => ([2, 7, 11].includes(i) ? { c: 'var(--lemon)', up: 1 } : {}),
  },
  poll: {
    note: t('Ответили 14 из 15, верно 10. Лео, Ида, Софи и Том ошиблись, Зоя ещё думает.'),
    seat: (i) => (i === 14 ? { c: 'var(--seat-empty)' } : [1, 8, 10, 13].includes(i) ? { c: '#e8517a', t: '✕' } : { c: '#6fd0ab', t: '✓' }),
  },
  groups: {
    note: t('Четыре группы работают отдельно. До общего сбора 8 минут.'),
    seat: (i) => {
      const g = i % 4, k = Math.floor(i / 4);
      const cx = [52, 118, 182, 248][g], cy = [66, 40, 40, 66][g];
      return { c: ['#7dbef5', '#7fd6b4', '#ff9eb5', '#b9a0f5'][g], x: cx + (k % 2 ? 14 : -14), y: cy + (k > 1 ? 14 : -14), deg: 0 };
    },
  },
  journal: {
    note: t('Урок длился 45 минут. Макс опоздал на 12 минут, Эрик был меньше половины урока.'),
    seat: (i) => (i === 5 ? { c: 'var(--lemon)', t: '33' } : i === 11 ? { c: '#e8517a', t: '19' } : { c: '#e9dff5', t: String(45 - ((i * 7) % 4)) }),
  },
};
$('#demo-plan').innerHTML = `<svg class="plan plan-demo" viewBox="0 0 ${PLAN.w} ${PLAN.h}" role="img" aria-label="${t('План зала: 15 учеников и преподаватель')}">
  ${planSeats.map((_, i) => `<g class="seat taken" data-i="${i}"><path d="${SEAT_PATH}"/><text y="3.4"></text></g>`).join('')}
  <g class="desk taken" transform="translate(${PLAN.cx} ${PLAN.cy})"><path d="M-32 14C-30-2-16-9 0-9S30-2 32 14Z"/><text y="8">${t('Вы')}</text></g></svg>`;
function showDemo(name) {
  const d = DEMO[name];
  $$('#demo-tabs button').forEach((b) => b.setAttribute('aria-selected', b.dataset.demo === name));
  $('#demo-note').textContent = d.note;
  $$('#demo-plan .seat').forEach((g, i) => {
    const s = { ...planSeats[i], c: 'var(--tangerine)', t: NAMES[i], ...d.seat(i) };
    g.style.transform = `translate(${s.x}px, ${s.y}px)`;
    g.classList.toggle('hand', !!s.up);
    const [path, text] = g.children;
    path.style.setProperty('--c', s.c);
    path.style.transform = `rotate(${s.deg}deg)`;
    text.textContent = s.t;
    text.classList.toggle('long', s.t.length > 2);
  });
}
$('#demo-tabs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-demo]');
  if (b) showDemo(b.dataset.demo);
});
showDemo('hands');

// ---- Аккаунт ----
fetch('/api/me').then((r) => (r.ok ? r.json() : null)).then((d) => {
  if (!d) return;
  const a = $('#account-link');
  a.textContent = t('Мой кабинет');
  a.href = '/app';
  $('#teacher-promo').classList.add('hidden');
  if (!$('#create-form [name=name]').value) $('#create-form [name=name]').value = d.user.name;
}).catch(() => {});
