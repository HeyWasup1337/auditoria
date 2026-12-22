// Кабинет преподавателя: классы и расписание.
import { t, lang, locale } from './i18n.js';
import { icon, logo } from './icons.js';
import { $, $$, esc, initials, PALETTE, copyText, toast, setHTML, setText, net, watchPublicOrigin } from './util.js';
import { show, hide, isShown, nudge } from './motion.js';
import { seatPlan } from './hall.js';
import { loadRecordings, recordingsHTML, wirePlayer } from './recs.js';
import {
  occurrences, status, startOfDay, startOfWeek, addDays, hm, timeRange, dayLabel, untilText,
  dateShort, toInputs, fromInputs, WEEKDAYS, DAY, MIN,
} from './schedule.js';

const COLORS = PALETTE;
const S = { user: null, classes: [], lessons: [], weekStart: startOfWeek(Date.now()), sig: '', today: [], weekOcc: [] };

$$('[data-logo]').forEach((el) => (el.outerHTML = logo()));
$$('[data-icon]').forEach((el) => (el.innerHTML = icon(el.dataset.icon, 18)));
$$('[data-close]').forEach((el) => (el.innerHTML = icon('x', 18)));
$('#onb-plan').innerHTML = seatPlan([], { label: t('Пустой зал') });
$('#week-prev').innerHTML = icon('arrowRight', 18, 'flip');
$('#week-next').innerHTML = icon('arrowRight', 18);
$('#add-class-mini').innerHTML = icon('plus', 18);

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) {
    location.replace(`/login?next=${encodeURIComponent(location.pathname)}`);
    throw new Error('auth');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(t(data.error || 'Что-то пошло не так'));
  return data;
}

const classById = (id) => S.classes.find((c) => c.id === id);
const studentLink = (c) => `${net.origin}/s/${c.roomCode}`;

// Плашка с адресом сайта в интернете
function renderNet(n) {
  const box = $('#net-bar');
  if (n.status === 'public') return box.classList.add('hidden');
  box.classList.remove('hidden');
  box.dataset.state = n.status;
  const url = n.url ? n.url.replace('https://', '') : '';
  setHTML(box, n.status === 'ready'
    ? `<span class="net-dot"></span><div class="net-text"><b>${t('Сайт открыт в интернете')}</b><span>${t('Ученики заходят по ссылкам из кабинета: они уже ведут на')} <a href="${esc(n.url)}" target="_blank" rel="noopener">${esc(url)}</a>${t('. Адрес работает, пока на этом компьютере открыто окно программы, и меняется при каждом запуске — после перезапуска отправьте ученикам новую ссылку.')}</span></div><button class="btn btn-soft btn-sm" data-net-copy>${icon('link', 16)}${t('Копировать адрес')}</button>`
    : n.status === 'starting' || n.status === 'checking'
      ? `<div class="spinner sm"></div><div class="net-text"><b>${t('Открываем адрес в интернете…')}</b><span>${t('Обычно это занимает 5–15 секунд.')}</span></div>`
      : n.status === 'error'
        ? `<span class="net-dot"></span><div class="net-text"><b>${t('Не удалось открыть адрес в интернете')}</b><span>${t('Проверьте подключение к интернету и перезапустите start.bat. Пока сайт доступен только на этом компьютере.')}</span></div>`
        : `<span class="net-dot"></span><div class="net-text"><b>${t('Сайт доступен только на этом компьютере')}</b><span>${t('Чтобы ученики могли зайти из дома, запустите сайт через start.bat — он сам откроет бесплатный адрес в интернете.')}</span></div>`);
}
watchPublicOrigin(renderNet);
$('#net-bar').addEventListener('click', async (e) => {
  if (!e.target.closest('[data-net-copy]')) return;
  const ok = await copyText(net.origin);
  toast(ok ? t('Адрес сайта скопирован') : net.origin, { kind: 'success', iconName: 'link' });
});
const roomLink = (c) => `/r/${c.roomCode}`;

// ================= Загрузка =================
async function load() {
  const [{ user }, { classes }, { lessons }] = await Promise.all([api('GET', '/api/me'), api('GET', '/api/classes'), api('GET', '/api/lessons')]);
  S.user = user;
  S.classes = classes;
  S.sig = JSON.stringify(classes);
  S.lessons = lessons;
  localStorage.setItem('name', user.name);
  $('#user-name').textContent = user.name;
  $('#user-avatar').textContent = initials(user.name);
  $('#app-main').classList.remove('hidden');
  document.body.classList.add('ready');
  render();
}

// Раз в полминуты сверяемся с сервером (кто сейчас в уроке) и перерисовываем, только если что-то изменилось
async function refreshLive() {
  if (document.hidden || !S.user) return;
  try {
    const { classes } = await api('GET', '/api/classes');
    const sig = JSON.stringify(classes);
    if (sig === S.sig) return;
    S.sig = sig;
    S.classes = classes;
    render();
  } catch { /* не страшно */ }
}

function render() {
  renderHero();
  renderNow();
  renderToday();
  renderWeek();
  renderClasses();
  const empty = !S.classes.length;
  $('#onboarding').classList.toggle('hidden', !empty);
  $('#app-grid').classList.toggle('hidden', empty);
  $('#new-lesson-btn').classList.toggle('hidden', empty);
}

function renderHero() {
  const h = new Date().getHours();
  const hello = h < 5 ? t('Доброй ночи') : h < 12 ? t('Доброе утро') : h < 18 ? t('Добрый день') : t('Добрый вечер');
  setText($('#greeting'), `${hello}, ${S.user.name.split(' ')[0]}!`);
  const now = Date.now();
  const today = occurrences(S.lessons, startOfDay(now), addDays(startOfDay(now), 1));
  const left = today.filter((o) => status(o, now) !== 'past');
  const next = occurrences(S.lessons, now, now + 30 * DAY).find((o) => status(o, now) !== 'past');
  let text;
  if (!S.classes.length) text = t('Здесь будут ваши классы и расписание.');
  else if (!today.length) text = next ? t('Сегодня занятий нет. Следующее — {0}.', untilText(next, now)) : t('Занятий в расписании пока нет.');
  else if (!left.length) text = t('Сегодня было занятий: {0}. На сегодня всё!', today.length);
  else text = t('Сегодня занятий: {0}, осталось {1}.', today.length, left.length);
  setText($('#today-summary'), text);
}

// ================= Ближайший урок =================
function renderNow() {
  const now = Date.now();
  const o = occurrences(S.lessons, now, now + 30 * DAY).find((x) => status(x, now) !== 'past');
  const c = o && classById(o.classId);
  const el = $('#now-card');
  el.classList.toggle('hidden', !c);
  if (!c) return;
  const live = status(o, now) === 'live';
  el.style.setProperty('--c', c.color);
  setHTML(el, `<div class="now-info">
      <p class="now-when">${live ? (c.live ? t('Урок идёт') : t('Пора начинать')) : t('Следующий урок {0}', untilText(o, now))}</p>
      <h2>${esc(o.topic || c.name)}</h2>
      <p class="now-class">${o.topic ? `${esc(c.name)}, ` : ''}${timeRange(o)}</p>
      <a class="btn btn-primary btn-lg" href="${roomLink(c)}">${t('Начать урок')}</a>
    </div>
    <div class="now-plan">${seatPlan([], { count: c.live, color: c.color, label: t('Сейчас в уроке: {0}', c.live) })}<span>${c.live ? t('В зале {0}', c.live) : t('В зале пока никого')}</span></div>`);
}

// ================= Сегодня =================
function renderToday() {
  const now = Date.now();
  setText($('#today-date'), new Date().toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long' }));
  const list = occurrences(S.lessons, startOfDay(now), addDays(startOfDay(now), 1));
  S.today = list;
  const el = $('#today-list');
  if (!list.length) {
    setHTML(el, `<li class="empty-line">${t('На сегодня занятий нет.')} <button class="link-btn" data-new-lesson>${t('Добавить занятие')}</button></li>`);
    return;
  }
  setHTML(el, list.map((o, i) => {
    const c = classById(o.classId);
    const st = status(o, now);
    return `<li class="today-item ${st}" data-occ="${i}">
      <div class="ti-time"><b>${hm(o.at)}</b><span>${hm(o.end)}</span></div>
      <span class="ti-bar" style="--c:${c?.color}"></span>
      <div class="ti-info">
        <b>${esc(c?.name || t('Класс'))}</b>
        <span>${esc(o.topic || t('Без темы'))}</span>
      </div>
      <div class="ti-side">
        ${st === 'live' ? `<span class="pill live">${c?.live ? t('в уроке {0}', c.live) : t('идёт сейчас')}</span>` : st === 'past' ? `<span class="pill">${t('прошло')}</span>` : `<span class="pill soft">${untilText(o, now)}</span>`}
        ${st !== 'past' ? `<a class="btn ${st === 'live' ? 'btn-primary' : 'btn-soft'} btn-sm" href="${roomLink(c)}">${t('Начать')}</a>` : ''}
      </div>
    </li>`;
  }).join(''));
}
$('#today-list').addEventListener('click', (e) => {
  const li = e.target.closest('[data-occ]');
  if (li && !e.target.closest('a')) openOcc(S.today[Number(li.dataset.occ)]);
});

// ================= Неделя =================
function renderWeek() {
  const from = S.weekStart, to = addDays(from, 7);
  const now = Date.now();
  const occ = occurrences(S.lessons, from, to);
  S.weekOcc = occ;
  setText($('#week-title'), `${dateShort(from)} – ${dateShort(addDays(from, 6))} ${new Date(addDays(from, 6)).getFullYear()}`);
  $('#week-today').classList.toggle('hidden', from === startOfWeek(now));
  const days = [];
  for (let i = 0; i < 7; i++) {
    const ds = addDays(from, i);
    const items = occ.filter((o) => o.at >= ds && o.at < addDays(ds, 1));
    const isToday = ds === startOfDay(now);
    days.push(`<div class="wday${isToday ? ' today' : ''}${ds < startOfDay(now) ? ' past' : ''}">
      <div class="wday-head"><span>${WEEKDAYS[i]}</span><b>${new Date(ds).getDate()}</b></div>
      <div class="wday-body" data-day="${ds}">
        ${items.map((o) => {
          const c = classById(o.classId);
          return `<button class="chip ${status(o, now)}" data-key="${o.id}:${o.at}" style="--c:${c?.color}">
            <span class="chip-time">${hm(o.at)}</span>
            <span class="chip-name">${esc(c?.name || '')}</span>
            ${o.topic ? `<span class="chip-topic">${esc(o.topic)}</span>` : ''}
          </button>`;
        }).join('')}
        <button class="wday-add" data-add="${ds}" title="${t('Добавить занятие')}">${icon('plus', 16)}</button>
      </div>
    </div>`);
  }
  setHTML($('#week'), days.join(''));
}
$('#week').addEventListener('click', (e) => {
  const chip = e.target.closest('[data-key]');
  if (chip) {
    const [id, at] = chip.dataset.key.split(':');
    openOcc(S.weekOcc.find((o) => o.id === id && o.at === Number(at)));
    return;
  }
  const add = e.target.closest('[data-add]');
  if (add) openLesson({ day: Number(add.dataset.add) });
});

// Неделя «въезжает» с той стороны, куда листаем
function goWeek(start) {
  const dir = Math.sign(start - S.weekStart);
  S.weekStart = start;
  renderWeek();
  if (dir) nudge($('#week'), [{ opacity: 0, transform: `translateX(${dir * 28}px)` }, { opacity: 1, transform: 'none' }], 300);
}
$('#week-prev').addEventListener('click', () => goWeek(addDays(S.weekStart, -7)));
$('#week-next').addEventListener('click', () => goWeek(addDays(S.weekStart, 7)));
$('#week-today').addEventListener('click', () => goWeek(startOfWeek(Date.now())));

// ================= Классы =================
function renderClasses() {
  const now = Date.now();
  const upcoming = occurrences(S.lessons, now, now + 60 * DAY).filter((o) => status(o, now) !== 'past');
  setHTML($('#class-list'), S.classes.map((c) => {
    const next = upcoming.find((o) => o.classId === c.id);
    return `<li class="class-item" style="--c:${c.color}">
      <div class="ci-top">
        <b class="ci-name">${esc(c.name)}</b>
        ${c.live ? `<span class="pill live">${t('в уроке {0}', c.live)}</span>` : ''}
        <button class="icon-btn ci-edit" data-edit="${c.id}" title="${t('Изменить класс')}">${icon('settings', 16)}</button>
      </div>
      <p class="ci-next">${next ? (status(next, now) === 'live' ? t('Занятие идёт сейчас') : t('Следующее занятие: {0}', untilText(next, now))) : t('Занятий в расписании нет')}</p>
      <div class="ci-actions">
        <a class="btn btn-primary btn-sm" href="${roomLink(c)}">${icon('cam', 16)}${t('Начать урок')}</a>
        <button class="btn btn-soft btn-sm" data-copy="${c.id}" title="${t('Скопировать ссылку для учеников')}">${icon('link', 16)}${t('Ссылка')}</button>
        <button class="btn btn-ghost btn-sm" data-plan="${c.id}">${t('+ Занятие')}</button>
        <button class="btn btn-ghost btn-sm" data-att="${c.id}">${t('Журнал')}</button>
        <button class="btn btn-ghost btn-sm" data-recs="${c.id}">${t('Записи')}</button>
      </div>
    </li>`;
  }).join('') || `<li class="empty-line">${t('Классов пока нет.')}</li>`);
}

$('#class-list').addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.copy) {
    const c = classById(b.dataset.copy);
    const ok = await copyText(studentLink(c));
    toast(ok ? t('Ссылка для учеников скопирована — отправьте её классу') : studentLink(c), { kind: 'success', iconName: 'link' });
  } else if (b.dataset.edit) openClass(classById(b.dataset.edit));
  else if (b.dataset.plan) openLesson({ classId: b.dataset.plan });
  else if (b.dataset.att) openAttendance(classById(b.dataset.att));
  else if (b.dataset.recs) openRecordings(classById(b.dataset.recs));
});

// ================= Модальные окна =================
function openModal(id) {
  const m = $(`#${id}`);
  // если открыто другое окно — меняем содержимое без повторного затемнения фона
  const open = $$('.lmodal').filter((x) => x !== m && isShown(x));
  for (const o of open) {
    o._leaving = null;
    o.classList.remove('leaving', 'swap');
    o.classList.add('hidden');
  }
  m.classList.toggle('swap', open.length > 0);
  show(m);
  setTimeout(() => $(`#${id} input:not([type=checkbox]), #${id} .btn-primary`)?.focus({ preventScroll: true }), 40);
}
function closeModals() {
  $$('.lmodal video').forEach((v) => v.pause());
  $$('.lmodal').forEach((m) => {
    m.classList.remove('swap');
    hide(m);
  });
}
$$('.lmodal').forEach((m) => m.addEventListener('click', (e) => {
  if (e.target === m || e.target.closest('[data-close]')) closeModals();
}));
document.addEventListener('keydown', (e) => e.key === 'Escape' && closeModals());
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-new-lesson]')) openLesson({});
});

function showError(form, msg) {
  const el = form.querySelector('[data-error]');
  el.textContent = msg;
  el.classList.toggle('hidden', !msg);
}

// ---- Класс ----
let editingClass = null;
let pickedColor = COLORS[0];

function renderColors() {
  $('#color-pick').innerHTML = COLORS.map((c) => `<button type="button" class="color-dot${c === pickedColor ? ' active' : ''}" data-color="${c}" style="--c:${c}" title="${t('Цвет')}"></button>`).join('');
}
$('#color-pick').addEventListener('click', (e) => {
  const b = e.target.closest('[data-color]');
  if (!b) return;
  pickedColor = b.dataset.color;
  renderColors();
});

function openClass(c = null) {
  editingClass = c;
  const f = $('#class-form');
  f.name.value = c?.name || '';
  pickedColor = c?.color || COLORS[S.classes.length % COLORS.length];
  renderColors();
  $('#class-modal-title').textContent = c ? t('Настройки класса') : t('Новый класс');
  $('#class-delete').classList.toggle('hidden', !c);
  showError(f, '');
  openModal('class-modal');
}

$('#class-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.currentTarget;
  try {
    const body = { name: f.name.value.trim(), color: pickedColor };
    if (editingClass) {
      const { class: c } = await api('PATCH', `/api/classes/${editingClass.id}`, body);
      Object.assign(editingClass, c);
      toast(t('Класс сохранён'), { kind: 'success', iconName: 'check' });
    } else {
      const { class: c } = await api('POST', '/api/classes', body);
      S.classes.push(c);
      toast(t('Класс создан. Теперь добавьте занятия в расписание'), { kind: 'success', iconName: 'check' });
    }
    closeModals();
    render();
  } catch (ex) {
    showError(f, ex.message);
  }
});

$('#class-delete').addEventListener('click', async () => {
  const c = editingClass;
  if (!c || !confirm(t('Удалить класс «{0}» вместе с его расписанием? Ссылка на урок перестанет работать.', c.name))) return;
  await api('DELETE', `/api/classes/${c.id}`);
  S.classes = S.classes.filter((x) => x.id !== c.id);
  S.lessons = S.lessons.filter((l) => l.classId !== c.id);
  closeModals();
  render();
  toast(t('Класс удалён'));
});

$('#new-class-btn').addEventListener('click', () => openClass());
$('#add-class-mini').addEventListener('click', () => openClass());
$('#onb-btn').addEventListener('click', () => openClass());

// ---- Занятие ----
let editingLesson = null;

function renderDayChips(selected) {
  $('#day-chips').innerHTML = WEEKDAYS.map((d, i) => `<button type="button" class="day-chip${selected.includes(i) ? ' active' : ''}" data-wd="${i}">${d}</button>`).join('');
}
$('#day-chips').addEventListener('click', (e) => {
  const b = e.target.closest('[data-wd]');
  if (b) b.classList.toggle('active');
});
const weekdayOf = (ts) => (new Date(ts).getDay() + 6) % 7;

$('#lesson-form').weekly.addEventListener('change', (e) => {
  $('#repeat-box').classList.toggle('hidden', !e.target.checked);
  if (e.target.checked && !$$('.day-chip.active').length) {
    const f = $('#lesson-form');
    renderDayChips([weekdayOf(fromInputs(f.date.value || toInputs(Date.now()).date, '12:00'))]);
  }
});

function openLesson({ classId, day, lesson } = {}) {
  if (!S.classes.length) return openClass();
  editingLesson = lesson || null;
  const f = $('#lesson-form');
  f.classId.innerHTML = S.classes.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
  f.classId.value = lesson?.classId || classId || S.classes[0].id;
  f.topic.value = lesson?.topic || '';
  // по умолчанию — ближайший целый час
  let start = lesson?.start;
  if (!start) {
    const base = day ? new Date(day) : new Date();
    if (day) base.setHours(Math.max(9, new Date().getHours() + 1), 0, 0, 0);
    else base.setHours(base.getHours() + 1, 0, 0, 0);
    start = base.getTime();
  }
  const { date, time } = toInputs(start);
  f.date.value = date;
  f.time.value = time;
  f.duration.value = String(lesson?.duration || 45);
  if (![...f.duration.options].some((o) => o.value === f.duration.value)) {
    f.duration.insertAdjacentHTML('beforeend', `<option value="${lesson.duration}">${lesson.duration} ${t('мин')}</option>`);
    f.duration.value = String(lesson.duration);
  }
  f.weekly.checked = !!lesson?.weekly;
  f.until.value = lesson?.until ? toInputs(lesson.until).date : '';
  $('#repeat-box').classList.toggle('hidden', !f.weekly.checked);
  renderDayChips([weekdayOf(start)]);
  $('#day-chips').classList.toggle('hidden', !!lesson); // при редактировании серия — один день недели
  $('#lesson-modal-title').textContent = lesson ? t('Изменить занятие') : t('Новое занятие');
  showError(f, '');
  openModal('lesson-modal');
}

$('#lesson-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.currentTarget;
  if (!f.date.value || !f.time.value) return showError(f, t('Укажите дату и время'));
  const start = fromInputs(f.date.value, f.time.value);
  const body = {
    classId: f.classId.value,
    topic: f.topic.value.trim(),
    start,
    duration: Number(f.duration.value),
    weekly: f.weekly.checked,
    until: f.weekly.checked && f.until.value ? fromInputs(f.until.value, '23:59') : null,
  };
  try {
    if (editingLesson) {
      const { lesson } = await api('PATCH', `/api/lessons/${editingLesson.id}`, body);
      Object.assign(S.lessons.find((l) => l.id === lesson.id), lesson);
      toast(t('Занятие сохранено'), { kind: 'success', iconName: 'check' });
    } else {
      if (body.weekly) {
        // для каждого выбранного дня недели — своя серия; первое занятие — в ближайший такой день от выбранной даты
        const days = $$('.day-chip.active').map((b) => Number(b.dataset.wd));
        if (!days.length) return showError(f, t('Выберите дни недели'));
        const wd = weekdayOf(start);
        body.starts = days.map((d) => addDays(start, (d - wd + 7) % 7));
      }
      const { lessons } = await api('POST', '/api/lessons', body);
      S.lessons.push(...lessons);
      toast(lessons.length > 1 || body.weekly ? t('Занятия добавлены в расписание') : t('Занятие добавлено в расписание'), { kind: 'success', iconName: 'check' });
      S.weekStart = startOfWeek(Math.min(...lessons.map((l) => l.start)));
    }
    closeModals();
    render();
  } catch (ex) {
    showError(f, ex.message);
  }
});

$('#new-lesson-btn').addEventListener('click', () => openLesson({}));

// ---- Детали занятия ----
let currentOcc = null;

function openOcc(o) {
  if (!o) return;
  currentOcc = o;
  const c = classById(o.classId);
  $('#occ-class').innerHTML = `<span class="ci-dot" style="--c:${c?.color}"></span>${esc(c?.name || '')}`;
  $('#occ-topic').textContent = o.topic || t('Без темы');
  $('#occ-when').textContent = `${dayLabel(o.at)}, ${timeRange(o)}${o.weekly ? t(', каждую неделю') : ''}`;
  const st = status(o);
  $('#occ-start').href = roomLink(c);
  $('#occ-start').classList.toggle('hidden', st === 'past');
  $('#occ-skip').classList.toggle('hidden', !o.weekly);
  $('#occ-delete').textContent = o.weekly ? t('Удалить всю серию') : t('Удалить');
  openModal('occ-modal');
}

$('#occ-copy').addEventListener('click', async () => {
  const c = classById(currentOcc.classId);
  await copyText(studentLink(c));
  toast(t('Ссылка для учеников скопирована'), { kind: 'success', iconName: 'link' });
});
$('#occ-edit').addEventListener('click', () => {
  const l = S.lessons.find((x) => x.id === currentOcc.id);
  closeModals();
  openLesson({ lesson: l });
});
$('#occ-skip').addEventListener('click', async () => {
  const { lesson } = await api('POST', `/api/lessons/${currentOcc.id}/skip`, { at: currentOcc.at });
  Object.assign(S.lessons.find((l) => l.id === lesson.id), lesson);
  closeModals();
  render();
  toast(t('Занятие {0} отменено', dayLabel(currentOcc.at).toLowerCase()));
});
$('#occ-delete').addEventListener('click', async () => {
  const msg = currentOcc.weekly ? t('Удалить все повторения этого занятия?') : t('Удалить это занятие?');
  if (!confirm(msg)) return;
  await api('DELETE', `/api/lessons/${currentOcc.id}`);
  S.lessons = S.lessons.filter((l) => l.id !== currentOcc.id);
  closeModals();
  render();
  toast(t('Занятие удалено'));
});

// ================= Записи уроков =================
async function openRecordings(cls) {
  const body = $('#recs-body');
  $('#recs-title').textContent = t('Записи · {0}', cls.name);
  body.innerHTML = '<div class="att-empty"><div class="spinner"></div></div>';
  openModal('recs-modal');
  let list;
  try {
    list = await loadRecordings(cls.roomCode);
  } catch (e) {
    body.innerHTML = `<div class="att-empty">${esc(e.message)}</div>`;
    return;
  }
  body.innerHTML = list.length
    ? `${recordingsHTML(list, { canDelete: true })}<p class="form-note rec-note">${t('Ученики видят эти записи на странице класса. Файлы хранятся на компьютере, где запущена программа.')}</p>`
    : `<div class="att-empty">${t('Записей пока нет. Чтобы записать урок, нажмите в уроке кнопку «Запись» внизу экрана. Готовые записи появятся здесь и на странице класса для учеников.')}</div>`;
}

wirePlayer($('#recs-body'), async (id, item) => {
  if (!confirm(t('Удалить эту запись? Файл будет удалён навсегда.'))) return;
  try {
    await api('DELETE', `/api/recordings/${id}`);
  } catch (e) {
    return toast(e.message, { kind: 'error' });
  }
  const player = $('#recs-body .rec-player');
  if (player?.dataset.id === id) player.remove();
  item.remove();
  if (!$('#recs-body .rec-item')) $('#recs-body').innerHTML = `<div class="att-empty">${t('Записей больше нет.')}</div>`;
  toast(t('Запись удалена'));
});

// ================= Журнал посещаемости =================
let att = { cls: null, sessions: [] };
const mins = (ms) => Math.max(0, Math.round(ms / MIN));
const fmtDateTime = (ts) => new Date(ts).toLocaleString(locale, { weekday: 'short', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

// Сопоставляем урок с занятием из расписания, чтобы понять, кто опоздал
function scheduledFor(cls, s) {
  const lessons = S.lessons.filter((l) => l.classId === cls.id);
  const list = occurrences(lessons, s.start - 60 * MIN, s.start + 60 * MIN);
  if (!list.length) return null;
  return list.reduce((a, b) => (Math.abs(b.at - s.start) < Math.abs(a.at - s.start) ? b : a));
}

function sessionRows(cls, s) {
  const occ = scheduledFor(cls, s);
  const ref = occ ? occ.at : s.start;
  const lessonLen = Math.min(occ ? occ.end - occ.at : Infinity, s.end - s.start);
  return s.people
    .slice()
    .sort((a, b) => (b.host - a.host) || a.name.localeCompare(b.name, locale))
    .map((p) => {
      const late = p.host ? 0 : mins(p.first - ref);
      return { ...p, late: late > 5 ? late : 0, minutes: mins(p.ms), short: !p.host && p.ms < lessonLen * 0.5 };
    });
}

async function openAttendance(cls) {
  att = { cls, sessions: [] };
  $('#att-title').textContent = t('Журнал · {0}', cls.name);
  $('#att-body').innerHTML = '<div class="att-empty"><div class="spinner"></div></div>';
  openModal('att-modal');
  try {
    att.sessions = (await api('GET', `/api/classes/${cls.id}/attendance`)).sessions;
  } catch (e) {
    $('#att-body').innerHTML = `<div class="att-empty">${esc(e.message)}</div>`;
    return;
  }
  $('#att-csv').classList.toggle('hidden', !att.sessions.length);
  if (!att.sessions.length) {
    $('#att-body').innerHTML = `<div class="att-empty">${t('Здесь появятся проведённые уроки: кто пришёл, во сколько и сколько минут был на уроке, а также итоги опросов.')}</div>`;
    return;
  }
  $('#att-body').innerHTML = att.sessions.map((s, i) => {
    const rows = sessionRows(cls, s);
    const students = rows.filter((r) => !r.host);
    const occ = scheduledFor(cls, s);
    return `<div class="att-session${i === 0 ? ' open' : ''}">
      <button class="att-sum" data-toggle>
        <span class="att-date">${fmtDateTime(s.start)}</span>
        <span class="att-meta">${occ?.topic ? `${esc(occ.topic)} · ` : ''}${t('{0} мин · учеников: {1}', mins(s.end - s.start), students.length)}${s.polls?.length ? t(' · опросов: {0}', s.polls.length) : ''}</span>
        <span class="att-chev">${icon('arrowRight', 16)}</span>
      </button>
      <div class="att-detail">
        <table class="att-table">
          <thead><tr><th>${t('Участник')}</th><th>${t('Пришёл')}</th><th>${t('Ушёл')}</th><th>${t('На уроке')}</th><th></th></tr></thead>
          <tbody>${rows.map((r) => `<tr>
            <td>${esc(r.name)}${r.host ? ` <span class="tag ok">${t('преподаватель')}</span>` : ''}</td>
            <td class="num">${hm(r.first)}</td><td class="num">${hm(r.last)}</td><td class="num">${t('{0} мин', r.minutes)}</td>
            <td>${r.late ? `<span class="tag late">${t('опоздание {0} мин', r.late)}</span> ` : ''}${r.short ? `<span class="tag short">${t('меньше половины урока')}</span>` : ''}</td>
          </tr>`).join('')}</tbody>
        </table>
        ${s.polls?.length ? `<div class="att-polls">${s.polls.map((p) => {
          const total = p.counts.reduce((a, b) => a + b, 0);
          return `<div class="att-poll"><b>${p.quiz ? t('Тест') : t('Опрос')}: ${esc(p.question)}</b>
            ${p.options.map((o, k) => `<div class="att-poll-row${p.quiz && p.correct === k ? ' correct' : ''}"><span>${p.quiz && p.correct === k ? '✓ ' : ''}${esc(o)}</span><span>${p.counts[k]}${total ? ` · ${Math.round((p.counts[k] / total) * 100)}%` : ''}</span></div>`).join('')}
            ${p.quiz ? `<div class="att-poll-row"><span>${t('Ответили верно')}</span><span>${p.answers.filter((a) => a.idx === p.correct).map((a) => esc(a.name)).join(', ') || '—'}</span></div>` : ''}
          </div>`;
        }).join('')}</div>` : ''}
      </div>
    </div>`;
  }).join('');
}

$('#att-body').addEventListener('click', (e) => {
  const t = e.target.closest('[data-toggle]');
  if (t) t.parentElement.classList.toggle('open');
});

$('#att-csv').addEventListener('click', () => {
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const sep = lang === 'ru' ? ';' : ','; // Excel ждёт разделитель своей локали
  const lines = [[t('Дата'), t('Начало урока'), t('Тема'), t('Участник'), t('Роль'), t('Пришёл'), t('Ушёл'), t('Минут на уроке'), t('Опоздание, мин')].map(q).join(sep)];
  for (const s of att.sessions) {
    const occ = scheduledFor(att.cls, s);
    for (const r of sessionRows(att.cls, s)) {
      lines.push([
        new Date(s.start).toLocaleDateString(locale), hm(s.start), occ?.topic || '', r.name,
        r.host ? t('Преподаватель') : t('Ученик'), hm(r.first), hm(r.last), r.minutes, r.late || '',
      ].map(q).join(sep));
    }
  }
  const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = t('Журнал — {0}.csv', att.cls.name);
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

// ================= Выход =================
$('#logout-btn').addEventListener('click', async () => {
  await fetch('/api/auth/logout', { method: 'POST' });
  location.href = '/';
});

load().catch((e) => e.message !== 'auth' && toast(e.message, { kind: 'error' }));
setInterval(refreshLive, 30e3);
setInterval(() => S.user && (renderHero(), renderToday()), 60e3);
