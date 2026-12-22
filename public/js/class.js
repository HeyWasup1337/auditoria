// Публичная страница класса: расписание и вход в урок для учеников.
import { icon, logo } from './icons.js';
import { $, $$, esc, setHTML } from './util.js';
import { mountHall } from './hall.js';
import { loadRecordings, recordingsHTML, wirePlayer } from './recs.js';
import { occurrences, status, startOfDay, dayLabel, timeRange, untilText, DAY } from './schedule.js';

$$('[data-logo]').forEach((el) => (el.outerHTML = logo()));
$$('[data-icon]').forEach((el) => (el.innerHTML = icon(el.dataset.icon, el.classList.contains('msg-card-ic') ? 28 : 18)));

const code = decodeURIComponent(location.pathname.split('/').filter(Boolean).pop() || '').toLowerCase();
let data = null;
let hallCount = null;

async function load() {
  const res = await fetch(`/api/public/class/${encodeURIComponent(code)}`).catch(() => null);
  $('#cl-loading').classList.add('hidden');
  if (!res?.ok) {
    if (!data) $('#cl-notfound').classList.remove('hidden');
    return;
  }
  data = await res.json();
  render();
}

function render() {
  const now = Date.now();
  document.title = `${data.name} — расписание`;
  $('#cl-content').classList.remove('hidden');
  // в зале занято столько кресел, сколько людей сейчас в уроке; обивка — цвета класса
  if (hallCount !== data.live) mountHall($('#hall'), { people: (hallCount = data.live) });
  $('#class-hero').style.setProperty('--c', data.color);
  $('#cl-name').textContent = data.name;
  $('#cl-teacher').textContent = data.teacher ? `Преподаватель: ${data.teacher}` : 'Класс';
  $('#cl-join').href = `/r/${data.roomCode}`;

  const list = occurrences(data.lessons, startOfDay(now), now + 14 * DAY).filter((o) => status(o, now) !== 'past');
  const current = list.find((o) => status(o, now) === 'live');
  const next = list.find((o) => status(o, now) === 'next');
  let st;
  if (data.live) st = `<span class="dot-live"></span>Урок идёт, в зале ${data.live} чел.`;
  else if (current) st = `<span class="dot-live"></span>Урок начинается: ${esc(current.topic || 'заходите')}`;
  else if (next) st = `Следующее занятие ${untilText(next, now)}`;
  else st = 'В ближайшие две недели занятий нет';
  $('#cl-status').innerHTML = st;
  $('#cl-status').classList.toggle('is-live', !!(data.live || current));

  if (!list.length) {
    $('#cl-list').innerHTML = '<p class="empty-line">Преподаватель пока не добавил занятия в расписание.</p>';
    return;
  }
  const groups = new Map();
  for (const o of list) {
    const k = startOfDay(o.at);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(o);
  }
  $('#cl-list').innerHTML = [...groups].map(([day, items]) => `
    <div class="sched-day">
      <h3>${dayLabel(day, now)}</h3>
      ${items.map((o) => `<div class="sched-item ${status(o, now)}">
        <span class="sched-time">${timeRange(o)}</span>
        <span class="sched-topic">${esc(o.topic || 'Занятие')}</span>
        ${status(o, now) === 'live' ? `<a class="btn btn-primary btn-sm" href="/r/${data.roomCode}">Войти</a>` : ''}
      </div>`).join('')}
    </div>`).join('');
}

// Записи: пропустившие урок смотрят их прямо здесь
async function loadRecs() {
  if (!data) return;
  const list = await loadRecordings(data.roomCode).catch(() => null);
  if (!list) return;
  $('#cl-recs-card').classList.toggle('hidden', !list.length);
  const box = $('#cl-recs');
  const html = recordingsHTML(list);
  if (box._html === html) return;
  const player = box.querySelector('.rec-player');
  setHTML(box, html);
  if (player) box.prepend(player); // не прерываем просмотр при обновлении списка
}
wirePlayer($('#cl-recs'));

load().then(loadRecs);
setInterval(() => load().then(loadRecs), 30e3);
