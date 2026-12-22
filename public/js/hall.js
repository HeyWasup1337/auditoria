// Лекционный зал — главный образ «Аудитории». Два вида:
//   seatPlan()  — план зала сверху: кто где сидит, кто поднял руку (урок, лобби, кабинет, страница класса);
//   mountHall() — взгляд из последнего ряда на экран (главная, вход, страница класса).
import { t } from './i18n.js';
import { esc } from './util.js';

// ================= План зала =================
const ROWS = [{ n: 4, r: 58, spread: 116 }, { n: 5, r: 92, spread: 122 }, { n: 6, r: 126, spread: 124 }];
export const PLAN = { w: 300, h: 168, cx: 150, cy: 146, seats: ROWS.reduce((a, r) => a + r.n, 0) };

/** Места плана: координаты и поворот (спинка смотрит от кафедры). Ближние ряды заполняются первыми, от центра. */
export const planSeats = (() => {
  const all = [];
  for (const { n, r, spread } of ROWS) {
    const row = Array.from({ length: n }, (_, i) => {
      const deg = -spread / 2 + (spread * i) / (n - 1);
      const a = (deg * Math.PI) / 180;
      return { deg, x: PLAN.cx + r * Math.sin(a), y: PLAN.cy - r * Math.cos(a) };
    });
    all.push(...row.sort((a, b) => Math.abs(a.deg) - Math.abs(b.deg) || a.deg - b.deg));
  }
  return all;
})();

// Кресло сверху: выпуклая спинка снаружи, прямой край к кафедре
export const SEAT_PATH = 'M-12 9V-1C-12-9-7-12 0-12S12-9 12-1V9a3 3 0 0 1-3 3H-9a3 3 0 0 1-3-3Z';

/**
 * @param {{label?:string,title?:string,color?:string,hand?:boolean,me?:boolean,host?:boolean}[]} people
 * @param {{ count?: number, label?: string, color?: string }} opts  count — если известно только число людей
 */
export function seatPlan(people = [], { count = 0, label = t('План зала'), color = 'var(--tangerine)' } = {}) {
  const list = people.length ? people : Array.from({ length: count }, () => ({ color }));
  // 15 мест и кафедра — ровно предел урока; если преподавателя нет, шестнадцатый встаёт к кафедре
  const host = list.find((p) => p.host) || list[PLAN.seats];
  const sitting = list.filter((p) => p !== host);
  const seats = planSeats.map((s, i) => {
    const p = sitting[i];
    const cls = `seat${p ? ' taken' : ''}${p?.hand ? ' hand' : ''}${p?.me ? ' me' : ''}`;
    return `<g class="${cls}" transform="translate(${s.x.toFixed(1)} ${s.y.toFixed(1)})">${p?.title ? `<title>${esc(p.title)}</title>` : ''}<path d="${SEAT_PATH}" transform="rotate(${s.deg.toFixed(1)})"${p ? ` style="--c:${p.color || color}"` : ''}/>${p?.label ? `<text y="3.6">${esc(p.label)}</text>` : ''}</g>`;
  }).join('');
  return `<svg class="plan" viewBox="0 0 ${PLAN.w} ${PLAN.h}" role="img" aria-label="${esc(label)}">${seats}
    <g class="desk${host ? ' taken' : ''}${host?.hand ? ' hand' : ''}" transform="translate(${PLAN.cx} ${PLAN.cy})">${host?.title ? `<title>${esc(host.title)}</title>` : ''}<path d="M-32 14C-30-2-16-9 0-9S30-2 32 14Z"/>${host?.label ? `<text y="8">${esc(host.label)}</text>` : ''}</g></svg>`;
}

// ================= Вид из последнего ряда =================
const W = 1440, H = 372;
const CAM = { d: 21.2, h: 4.9, f: 800 };
const HALL_ROWS = Array.from({ length: 5 }, (_, i) => ({ r: 7 + i * 2.25, h: i * 0.42 }));
const HAIR = ['#1d0c24', '#5a2d1c', '#2a1a14', '#6e3519', '#3b2140', '#e3b75f', '#6b6470'];
const SKIN = ['#8d5638', '#d99a74', '#5f3725', '#eeb999', '#b87750'];
const SHIRT = ['#7dbef5', '#ff9eb5', '#7fd6b4', '#f8f5ff', '#b9a0f5', '#f0776a', '#b5d56a', '#e3c79d'];

// Предсказуемая «случайность»: зал выглядит одинаково при каждом открытии
const rnd = (n) => {
  const x = Math.sin(n * 127.1 + 11.7) * 43758.5453;
  return x - Math.floor(x);
};

function personSVG(k, hand) {
  const hair = HAIR[Math.floor(rnd(k) * HAIR.length)];
  const skin = SKIN[Math.floor(rnd(k + 0.3) * SKIN.length)];
  const shirt = SHIRT[Math.floor(rnd(k + 0.6) * SHIRT.length)];
  const style = Math.floor(rnd(k + 0.8) * 4);
  const side = rnd(k + 0.9) > 0.5 ? 1 : -1;
  const head = [
    `<ellipse cy="-86" rx="17" ry="20" fill="${hair}"/>`,
    `<ellipse cy="-86" rx="17" ry="20" fill="${hair}"/><circle cy="-110" r="9" fill="${hair}"/>`,
    `<path d="M-19-84C-20-112 20-112 19-84V-54C12-50-12-50-19-54Z" fill="${hair}"/>`,
    `<path d="M-17-80C-22-114 22-114 17-80 14-68-14-68-17-80Z" fill="${hair}"/>`,
  ][style];
  return `<g class="hp${hand ? ' up' : ''}">
    <g class="arm" transform="translate(${side * 27} -44) rotate(${side * 9})"><g class="arm-in"><path d="M0 10V-46" stroke="${shirt}" stroke-width="15" stroke-linecap="round"/><path d="M0-48V-66" stroke="${skin}" stroke-width="11" stroke-linecap="round"/><path d="M-6-70-8-84M-1-72V-89M5-71 7-86" stroke="${skin}" stroke-width="5" stroke-linecap="round"/></g></g>
    <path d="M-7-76H7V-52H-7Z" fill="${skin}"/>
    <path d="M-36 0V-32C-36-52-20-58 0-58S36-52 36-32V0Z" fill="${shirt}"/>
    ${head}</g>`;
}

const BACK = 'M-42 34V-14C-42-36-26-42 0-42S42-36 42-14V34C42 42 36 46 28 46H-28C-36 46-42 42-42 34Z';

/**
 * Рисует зал внутри el. fill — доля занятых мест (0..1) или people — точное число людей.
 * interactive — щелчок по пустому креслу сажает ученика, по ученику — поднимает руку.
 */
export function mountHall(el, { fill = 0.5, people = null, hands = 0, interactive = false } = {}) {
  const seats = [];
  HALL_ROWS.forEach(({ r, h }, row) => {
    const step = 1.08 / r;
    const n = Math.floor(1.12 / step);
    for (let i = -n; i <= n; i++) {
      const a = i * step;
      if (Math.abs(i) === 3 + row) continue; // проходы между секторами
      const depth = CAM.d - r * Math.cos(a);
      const s = CAM.f / depth;
      const x = W / 2 + r * Math.sin(a) * s;
      const y = (CAM.h - h) * s - 168;
      if (x < -90 || x > W + 90) continue;
      const turn = a - Math.atan2(r * Math.sin(a), depth) * 0.6;
      seats.push({ x, y, row, i, k: s / 92, sx: Math.max(0.5, Math.cos(turn)), tilt: (-a * 180) / Math.PI * 0.1, id: row * 100 + i + 50 });
    }
  });
  // Кто сидит: при точном числе людей заполняем от центра средних рядов
  const order = seats.slice().sort((p, q) => Math.hypot((p.x - W / 2) / 300, (p.row - 2.4)) - Math.hypot((q.x - W / 2) / 300, (q.row - 2.4)));
  const taken = new Set(people == null
    ? seats.filter((s) => rnd(s.id) < fill).map((s) => s.id)
    : order.slice(0, people).map((s) => s.id));
  const up = new Set(order.filter((s) => taken.has(s.id) && Math.abs(s.x - W / 2) > 40).filter((_, i) => i % 4 === 1).slice(0, hands).map((s) => s.id));

  el.innerHTML = `<svg class="hall-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMin slice" aria-hidden="true">
    ${HALL_ROWS.map((_, row) => `<g class="hall-row" style="--row:${row}">${seats.filter((s) => s.row === row)
      .sort((p, q) => Math.abs(q.i) - Math.abs(p.i))
      .map((s) => `<g class="hs" data-seat="${s.id}" transform="translate(${s.x.toFixed(1)} ${s.y.toFixed(1)}) rotate(${s.tilt.toFixed(1)}) scale(${(s.k * s.sx).toFixed(3)} ${s.k.toFixed(3)})">
        <g class="who">${taken.has(s.id) ? personSVG(s.id) : ''}</g>
        <path class="hs-back" d="${BACK}"/><path class="hs-rim" d="M-38-14C-38-33-24-38.500 0-38.500S38-33 38-14"/></g>`).join('')}</g>`).join('')}
  </svg>`;

  const raise = (g, on) => g?.querySelector('.hp')?.classList.toggle('up', on);
  // Единственная «сцена» при открытии: несколько рук поднимаются одна за другой
  [...up].forEach((id, i) => setTimeout(() => raise(el.querySelector(`[data-seat="${id}"]`), true), 700 + i * 260));

  if (interactive) {
    el.classList.add('interactive');
    el.addEventListener('click', (e) => {
      const g = e.target.closest('[data-seat]');
      if (!g) return;
      const p = g.querySelector('.hp');
      if (p) p.classList.toggle('up');
      else g.querySelector('.who').innerHTML = personSVG(Number(g.dataset.seat) + Math.floor(Math.random() * 90)).replace('class="hp', 'class="hp sit');
    });
  }
}
