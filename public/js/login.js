import { t } from './i18n.js';
import { logo } from './icons.js';
import { $, $$ } from './util.js';
import { mountHall } from './hall.js';

$$('[data-logo]').forEach((el) => (el.outerHTML = logo()));
mountHall($('#hall'), { fill: 0 }); // зал ещё пуст: урок впереди

const next = new URLSearchParams(location.search).get('next');
const target = next && next.startsWith('/') && !next.startsWith('//') ? next : '/app';

// Уже вошли — сразу в кабинет
fetch('/api/me').then((r) => r.ok && location.replace(target)).catch(() => {});

let mode = location.hash === '#register' ? 'register' : 'login';
function setMode(m) {
  mode = m;
  $$('.seg-btn').forEach((b, i) => {
    b.classList.toggle('active', b.dataset.tab === m);
    if (b.dataset.tab === m) b.parentElement.dataset.active = i;
  });
  $$('.reg-only').forEach((el) => el.classList.toggle('hidden', m !== 'register'));
  $('#auth-btn').textContent = m === 'register' ? t('Создать аккаунт') : t('Войти в кабинет');
  $('#auth-title').textContent = m === 'register' ? t('Регистрация преподавателя') : t('Вход для преподавателей');
  $('[name=password]').autocomplete = m === 'register' ? 'new-password' : 'current-password';
  $('#auth-error').classList.add('hidden');
  (m === 'register' ? $('[name=name]') : $('[name=email]')).focus();
}
$$('.seg-btn').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.tab)));
setMode(mode);

$('#auth-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.currentTarget;
  const err = $('#auth-error');
  const btn = $('#auth-btn');
  const body = { email: f.email.value.trim(), password: f.password.value, name: f.name.value.trim() };
  err.classList.add('hidden');
  btn.disabled = true;
  try {
    const res = await fetch(`/api/auth/${mode}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(t(data.error || 'Что-то пошло не так'));
    localStorage.setItem('name', data.user.name);
    location.replace(target);
  } catch (ex) {
    err.textContent = ex.message === 'Failed to fetch' ? t('Сервер недоступен') : ex.message;
    err.classList.remove('hidden');
    btn.disabled = false;
  }
});
