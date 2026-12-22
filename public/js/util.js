import { t, locale } from './i18n.js';
import { icon } from './icons.js';
import { flip, calm } from './motion.js';

export const $ = (s, root = document) => root.querySelector(s);
export const $$ = (s, root = document) => [...root.querySelectorAll(s)];

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function initials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  return (parts.slice(0, 2).map((w) => w[0]).join('') || '?').toUpperCase();
}

// Обивка кресел: светлые тона, на всех читается тёмный текст
export const PALETTE = ['#ff7a2f', '#7dbef5', '#7fd6b4', '#ff9eb5', '#b9a0f5', '#b5d56a', '#f0776a', '#e3c79d'];
export function colorFor(key) {
  let h = 0;
  for (const c of String(key)) h = (h * 31 + c.charCodeAt(0)) | 0;
  return PALETTE[Math.abs(h) % PALETTE.length];
}

export function linkify(text) {
  return esc(text).replace(/(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"])/g, '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>');
}

export const fmtTime = (ts) => new Date(ts).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });

export function fmtDuration(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
}

export function fmtSize(bytes) {
  const mb = (bytes || 0) / 1048576;
  const num = (v, digits) => v.toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return mb >= 1000 ? `${num(mb / 1024, 1)} ${t('ГБ')}` : `${num(Math.max(0.1, mb), mb < 10 ? 1 : 0)} ${t('МБ')}`;
}

// Перерисовываем только если содержимое правда изменилось — меньше работы для браузера.
export function setHTML(el, html) {
  if (!el || el._html === html) return false;
  el._html = html;
  el.innerHTML = html;
  return true;
}

export function setText(el, text) {
  if (el && el.textContent !== text) el.textContent = text;
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;opacity:0';
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

function toastBox() {
  let box = $('#toasts');
  if (!box) {
    box = document.createElement('div');
    box.id = 'toasts';
    document.body.append(box);
  }
  return box;
}

function dismissToast(el, instant = false) {
  if (el._gone) return;
  el._gone = true;
  clearTimeout(el._timer);
  const box = el.parentElement;
  const rest = () => (box ? [...box.children].filter((x) => x !== el) : []);
  const drop = () => flip(rest, () => el.remove(), { duration: 240 });
  if (instant || calm()) return drop();
  el.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(6px) scale(.96)' }], { duration: 180, easing: 'ease-in', fill: 'forwards' })
    .finished.then(drop, drop);
}

export function toast(message, { kind = 'info', timeout = 3800, iconName } = {}) {
  const box = toastBox();
  const el = document.createElement('div');
  el.className = `toast toast-${kind}`;
  el.innerHTML = `${iconName ? icon(iconName, 18) : ''}<span>${esc(message)}</span>`;
  // старые уведомления плавно сдвигаются вверх, новое появляется снизу (анимация в CSS)
  flip(() => [...box.children], () => box.append(el), { duration: 260 });
  const live = [...box.children].filter((x) => !x._gone);
  for (const old of live.slice(0, Math.max(0, live.length - 4))) dismissToast(old, true);
  el._timer = setTimeout(() => dismissToast(el), timeout);
}

// ---------- Адрес для приглашений ----------
// Сайт открыт на этом компьютере (localhost), а ученикам нужна ссылка из интернета.
// Сервер сообщает адрес туннеля Cloudflare, как только он готов.
const isLocalHost = () => /^(localhost|127\.|\[::1\]|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(location.hostname);
export const net = { origin: location.origin, status: isLocalHost() ? 'checking' : 'public', url: null };

export function watchPublicOrigin(onChange) {
  if (!isLocalHost()) return;
  let last = '';
  const tick = async () => {
    const st = await fetch('/api/public-url').then((r) => r.json()).catch(() => null);
    net.status = st?.status || 'off';
    net.url = st?.status === 'ready' ? st.url : null;
    net.origin = net.url || location.origin;
    const key = `${net.status}|${net.url}`;
    if (key !== last) {
      last = key;
      onChange?.(net);
    }
    setTimeout(tick, net.status === 'starting' ? 3000 : 30000);
  };
  tick();
}
