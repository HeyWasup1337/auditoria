// Два языка интерфейса. Исходные строки написаны по-русски, перевод ищется по самой строке в /i18n/en.json.
// Язык выбирает сервер (cookie, ?lang= или язык браузера) и пишет его в <html lang>.
export const lang = document.documentElement.lang === 'en' ? 'en' : 'ru';
export const locale = lang === 'en' ? 'en-GB' : 'ru-RU';

const dict = lang === 'en' ? await fetch('/i18n/en.json').then((r) => r.json()).catch(() => ({})) : {};

/** t('Ответили {0} из {1}', 3, 8). Строка без перевода показывается как есть. */
export function t(text, ...args) {
  return (dict[text] ?? text).replace(/\{(\d)\}/g, (m, i) => args[i] ?? m);
}

// Переключатель: ссылка на эту же страницу на другом языке
for (const a of document.querySelectorAll('[data-lang-switch]')) {
  const other = lang === 'en' ? 'ru' : 'en';
  a.textContent = other === 'en' ? 'English' : 'Русский';
  a.lang = a.hreflang = other;
  a.addEventListener('click', () => {
    const q = new URLSearchParams(location.search);
    q.set('lang', other);
    a.href = `${location.pathname}?${q}${location.hash}`;
  });
  a.href = `?lang=${other}`;
}

// Выбор уже запомнен в cookie, в адресе он больше не нужен
if (new URLSearchParams(location.search).has('lang')) {
  const url = new URL(location.href);
  url.searchParams.delete('lang');
  history.replaceState(history.state, '', url);
}
