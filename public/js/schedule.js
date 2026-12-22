// Общие функции расписания: развёртка повторяющихся занятий и форматирование дат.
import { t, lang, locale } from './i18n.js';
export const MIN = 60e3;
export const DAY = 864e5;
export const WEEKDAYS = [t('Пн'), t('Вт'), t('Ср'), t('Чт'), t('Пт'), t('Сб'), t('Вс')];

/** Все занятия (с учётом еженедельных повторов и отмен) в промежутке [from, to). */
export function occurrences(series, from, to) {
  const out = [];
  for (const s of series) {
    const dur = s.duration * MIN;
    const skips = new Set(s.skips || []);
    if (!s.weekly) {
      if (s.start < to && s.start + dur > from && !skips.has(s.start)) out.push({ ...s, at: s.start, end: s.start + dur, series: s });
      continue;
    }
    const d = new Date(s.start);
    // перескакиваем сразу к нужной неделе
    const weeks = Math.floor((from - s.start) / (7 * DAY)) - 1;
    if (weeks > 0) d.setDate(d.getDate() + 7 * weeks);
    for (let guard = 0; d.getTime() < to && guard < 600; guard++) {
      const t = d.getTime();
      if (s.until && t > s.until) break;
      if (t + dur > from && !skips.has(t)) out.push({ ...s, at: t, end: t + dur, series: s });
      d.setDate(d.getDate() + 7);
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

/** live — идёт (или начнётся в ближайшие 10 минут), past — прошло, next — впереди */
export function status(o, now = Date.now()) {
  if (now >= o.end) return 'past';
  if (now >= o.at - 10 * MIN) return 'live';
  return 'next';
}

export function startOfDay(ts) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function startOfWeek(ts) {
  const d = new Date(startOfDay(ts));
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.getTime();
}

export function addDays(ts, n) {
  const d = new Date(ts);
  d.setDate(d.getDate() + n);
  return d.getTime();
}

export const hm = (ts) => new Date(ts).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
export const timeRange = (o) => `${hm(o.at)}–${hm(o.end)}`;

export function dayLabel(ts, now = Date.now()) {
  const diff = Math.round((startOfDay(ts) - startOfDay(now)) / DAY);
  if (diff === 0) return t('Сегодня');
  if (diff === 1) return t('Завтра');
  if (diff === -1) return t('Вчера');
  return new Date(ts).toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long' });
}

export function untilText(o, now = Date.now()) {
  const m = Math.round((o.at - now) / MIN);
  if (m <= 0) return t('идёт сейчас');
  if (m < 60) return t('через {0} мин', m);
  if (m < 24 * 60) {
    const h = Math.floor(m / 60), mm = m % 60;
    return mm ? t('через {0} ч {1} мин', h, mm) : t('через {0} ч', h);
  }
  const day = dayLabel(o.at, now);
  // по-английски дни недели и месяцы пишутся с большой буквы, «tomorrow» — с маленькой
  return `${lang === 'ru' || day === t('Завтра') ? day.toLowerCase() : day}, ${hm(o.at)}`;
}

/** «12 декабря» для заголовков */
export const dateShort = (ts) => new Date(ts).toLocaleDateString(locale, { day: 'numeric', month: 'long' });

/** Значения для <input type=date> и <input type=time> */
export function toInputs(ts) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return { date: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`, time: `${p(d.getHours())}:${p(d.getMinutes())}` };
}

export function fromInputs(date, time) {
  const [y, mo, da] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  return new Date(y, mo - 1, da, h, mi).getTime();
}
