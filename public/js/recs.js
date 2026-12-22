// Список записей уроков: общий для кабинета преподавателя и страницы класса.
import { t, locale } from './i18n.js';
import { icon } from './icons.js';
import { esc, fmtDuration, fmtSize } from './util.js';

export async function loadRecordings(code) {
  const res = await fetch(`/api/recordings?code=${encodeURIComponent(code)}`);
  if (!res.ok) throw new Error(t('Не удалось загрузить записи'));
  return (await res.json()).recordings;
}

const fmtWhen = (ts) => new Date(ts).toLocaleString(locale, { weekday: 'short', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

export function recordingsHTML(list, { canDelete = false } = {}) {
  return `<ul class="rec-list">${list.map((r, i) => `
    <li class="rec-item" data-rec="${r.id}"${r.live ? ' data-live' : ''} style="animation-delay:${Math.min(i, 8) * 40}ms">
      <a class="rec-thumb" href="/rec/${r.id}" data-play title="${t('Смотреть')}">${icon(r.live ? 'rec' : 'play', 18)}</a>
      <div class="rec-info">
        <b>${esc(fmtWhen(r.start))}</b>
        <span>${r.live ? t('Идёт запись…') : `${fmtDuration(r.durationMs)} · ${fmtSize(r.size)}`}</span>
      </div>
      <div class="rec-acts">
        ${r.live ? '' : `<a class="btn btn-soft btn-sm" href="/rec/${r.id}?dl=1" title="${t('Скачать файл')}">${icon('download', 16)}<span class="hide-sm">${t('Скачать')}</span></a>`}
        ${canDelete && !r.live ? `<button class="icon-btn" data-del title="${t('Удалить запись')}">${icon('trash', 16)}</button>` : ''}
      </div>
    </li>`).join('')}</ul>`;
}

// Встроенный плеер над списком: нажали «смотреть» — видео открывается тут же
export function wirePlayer(box, onDelete) {
  box.addEventListener('click', async (e) => {
    const item = e.target.closest('[data-rec]');
    if (!item) return;
    if (e.target.closest('[data-play]')) {
      if ('live' in item.dataset) return e.preventDefault();
      e.preventDefault();
      let v = box.querySelector('.rec-player');
      if (!v) {
        v = document.createElement('video');
        v.className = 'rec-player';
        v.controls = true;
        v.playsInline = true;
        box.prepend(v);
      }
      if (v.dataset.id !== item.dataset.rec) {
        v.dataset.id = item.dataset.rec;
        v.src = `/rec/${item.dataset.rec}`;
      }
      v.play().catch(() => {});
      v.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } else if (e.target.closest('[data-del]') && onDelete) {
      onDelete(item.dataset.rec, item);
    }
  });
}
