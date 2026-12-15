import { icon, logo } from './icons.js';
import { $, $$, esc, toast } from './util.js';

$$('[data-logo]').forEach((el) => (el.outerHTML = logo()));
$$('[data-icon]').forEach((el) => (el.innerHTML = icon(el.dataset.icon, el.classList.contains('f-ic') ? 22 : 18)));

// ---- Вкладки ----
function setTab(name) {
  $$('.seg-btn').forEach((b, i) => {
    b.classList.toggle('active', b.dataset.tab === name);
    if (b.dataset.tab === name) b.parentElement.dataset.active = i;
  });
  $$('.tab-pane').forEach((p) => p.classList.toggle('hidden', p.dataset.pane !== name));
  $(`[data-pane="${name}"] input`)?.focus();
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
    toast('Не получилось создать урок. Проверьте, что сервер запущен.', { kind: 'error' });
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
    err.textContent = res ? 'Урок с таким кодом не найден. Проверьте код у преподавателя.' : 'Сервер недоступен.';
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
        <span>${esc(r.code)}${r.live ? ` · <em class="live-dot">сейчас ${r.live} чел.</em>` : ''}</span>
      </div>
      <a class="btn btn-soft btn-sm" href="/r/${esc(r.code)}">Начать</a>
    </li>`).join('');
  $('#recent').classList.remove('hidden');
}
renderRecent();

// ---- Разделы плавно появляются при прокрутке (то, что уже на экране, не трогаем) ----
if ('IntersectionObserver' in window) {
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      e.target.classList.add('in');
      io.unobserve(e.target);
    }
  }, { rootMargin: '0px 0px -8% 0px' });
  $$('.section-title, .feature, .steps li').forEach((el, i) => {
    if (el.getBoundingClientRect().top < innerHeight) return;
    el.classList.add('reveal');
    el.style.setProperty('--d', `${(i % 3) * 70}ms`);
    io.observe(el);
  });
}

// ---- Аккаунт ----
fetch('/api/me').then((r) => (r.ok ? r.json() : null)).then((d) => {
  if (!d) return;
  const a = $('#account-link');
  a.textContent = 'Мой кабинет';
  a.href = '/app';
  $('#teacher-promo').classList.add('hidden');
  if (!$('#create-form [name=name]').value) $('#create-form [name=name]').value = d.user.name;
}).catch(() => {});
