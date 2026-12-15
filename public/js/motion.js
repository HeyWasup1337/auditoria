// Анимации: только transform и opacity — их рисует видеокарта, не нагружая процессор.
// «Экономный режим» (html.lite) и системная настройка «Уменьшить движение» отключают
// перестроения с анимацией и тяжёлые эффекты.

const weakDevice = (navigator.deviceMemory && navigator.deviceMemory <= 2)
  || (navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 2);
const saved = localStorage.getItem('lite');

export let lite = saved ? saved === '1' : !!weakDevice;
document.documentElement.classList.toggle('lite', lite);

export function setLite(on) {
  lite = !!on;
  localStorage.setItem('lite', lite ? '1' : '0');
  document.documentElement.classList.toggle('lite', lite);
}

const reduceQuery = matchMedia('(prefers-reduced-motion: reduce)');
export const calm = () => lite || reduceQuery.matches || document.hidden;

export const EASE = 'cubic-bezier(.2, .8, .2, 1)';
export const EASE_SPRING = 'cubic-bezier(.34, 1.4, .64, 1)';

// Показать элемент: анимацию появления задаёт CSS (она запускается сама при display: none → видно).
export function show(el) {
  if (!el) return;
  el._leaving = null;
  el.classList.remove('leaving', 'hidden');
}

// Скрыть элемент после анимации исчезновения (класс .leaving в CSS).
// wrap(done) — если само скрытие нужно обернуть (например, в плавное перестроение соседей).
export function hide(el, { wrap = null } = {}) {
  if (!el || el.classList.contains('hidden')) return Promise.resolve();
  if (el._leaving) return el._leaving;
  el.classList.add('leaving');
  const anims = calm() ? [] : el.getAnimations({ subtree: true })
    .filter((a) => a.playState === 'running' && Number.isFinite(a.effect?.getComputedTiming().endTime));
  const p = Promise.race([
    Promise.all(anims.map((a) => a.finished.catch(() => {}))),
    new Promise((r) => setTimeout(r, 450)),
  ]).then(() => {
    if (el._leaving !== p) return; // за это время элемент снова показали
    el._leaving = null;
    const done = () => {
      el.classList.remove('leaving');
      el.classList.add('hidden');
    };
    if (wrap) wrap(done);
    else done();
  });
  el._leaving = p;
  return p;
}

export const isShown = (el) => !!el && !el.classList.contains('hidden') && !el._leaving;

/**
 * FLIP: элементы плавно переезжают на новые места после изменения разметки.
 * getEls — список элементов (до и после), mutate — изменение разметки.
 */
export function flip(getEls, mutate, { duration = 300, enter = null, stagger = 0 } = {}) {
  if (calm()) {
    mutate();
    return;
  }
  const before = new Map();
  for (const el of getEls()) if (el.isConnected) before.set(el, el.getBoundingClientRect());
  mutate();
  const els = getEls().filter((el) => el.isConnected);
  for (const el of els) el._flip?.cancel();
  const after = els.map((el) => el.getBoundingClientRect()); // одно перестроение на всех
  let k = 0;
  els.forEach((el, i) => {
    const a = before.get(el), b = after[i];
    if (!b.width || !b.height) return;
    if (!a || !a.width || !a.height) {
      if (enter) el._flip = el.animate(enter, { duration, easing: EASE, delay: stagger * k++, fill: 'backwards' });
      return;
    }
    const dx = a.left - b.left, dy = a.top - b.top, sx = a.width / b.width, sy = a.height / b.height;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(sx - 1) < 0.01 && Math.abs(sy - 1) < 0.01) return;
    el._flip = el.animate([
      { transformOrigin: '0 0', transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})` },
      { transformOrigin: '0 0', transform: 'none' },
    ], { duration, easing: EASE });
  });
}

// Плавное исчезновение «на месте»: копия остаётся поверх, пока соседи переезжают.
export function ghostOut(el, container) {
  if (calm() || !el.isConnected || !container) {
    el.remove();
    return;
  }
  const r = el.getBoundingClientRect(), c = container.getBoundingClientRect();
  if (!r.width) return el.remove();
  el._flip?.cancel();
  Object.assign(el.style, {
    position: 'absolute', left: `${r.left - c.left}px`, top: `${r.top - c.top}px`,
    width: `${r.width}px`, height: `${r.height}px`, margin: '0', zIndex: '1', pointerEvents: 'none',
  });
  el.classList.add('ghost');
  container.append(el);
  const a = el.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.92)' }], { duration: 220, easing: 'ease-in', fill: 'forwards' });
  a.finished.then(() => el.remove(), () => el.remove());
}

// Короткая анимация элемента (смена недели, новое содержимое и т. п.)
export function nudge(el, keyframes, duration = 260) {
  if (calm() || !el) return;
  el.animate(keyframes, { duration, easing: EASE });
}
