// Язык страниц. Исходный текст страниц русский, английский собирается по словарю public/i18n/en.json.
const fs = require('fs');
const path = require('path');
const { parseCookies } = require('./accounts');

const PUBLIC = path.join(__dirname, '..', 'public');
const EN = JSON.parse(fs.readFileSync(path.join(PUBLIC, 'i18n', 'en.json'), 'utf8'));
const LANGS = ['ru', 'en'];
const CYRILLIC = /[А-Яа-яЁё]/;

const tr = (text, lang) => (lang === 'en' && EN[text]) || text;

/** Язык запроса: выбор человека (cookie), иначе язык браузера. Русский, если он стоит раньше английского. */
function langOf(headers) {
  const saved = parseCookies(headers.cookie).lang;
  if (LANGS.includes(saved)) return saved;
  const prefs = String(headers['accept-language'] || '').split(',').map((part) => {
    const [tag, ...params] = part.trim().toLowerCase().split(';');
    const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
    return { lang: tag.split('-')[0], q: q ? Number(q.slice(2)) || 0 : 1 };
  }).filter((p) => LANGS.includes(p.lang) && p.q > 0).sort((a, b) => b.q - a.q);
  return prefs[0]?.lang || 'en';
}

/** Переводит текст между тегами, подписи в атрибутах и строки JSON-LD. */
function translateHtml(html) {
  const inner = (s) => s.replace(/^(\s*)([\s\S]*?)(\s*)$/, (_, a, text, b) => a + tr(text, 'en') + b);
  return html
    .replace(/<!--[\s\S]*?-->\s*/g, '')
    .replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/g, (block) => block
      .replace(/"([^"]*)"/g, (m, s) => (CYRILLIC.test(s) ? `"${tr(s, 'en')}"` : m))
      .replace('"inLanguage": "ru"', '"inLanguage": "en"'))
    .replace(/>([^<>]+)</g, (m, s) => (CYRILLIC.test(s) ? `>${inner(s)}<` : m))
    .replace(/\b(placeholder|title|content|aria-label)="([^"]*)"/g, (m, attr, s) => (CYRILLIC.test(s) ? `${attr}="${tr(s, 'en')}"` : m))
    .replace('<html lang="ru">', '<html lang="en">')
    .replace('content="ru_RU"', 'content="en_US"')
    .replaceAll('/og.png', '/og-en.png');
}

const pages = {};
for (const file of fs.readdirSync(PUBLIC).filter((f) => f.endsWith('.html'))) {
  const ru = fs.readFileSync(path.join(PUBLIC, file), 'utf8');
  pages[file] = { ru, en: translateHtml(ru) };
}

/** Отдаёт страницу на языке посетителя. ?lang=en|ru запоминает выбор на год. */
function sendPage(req, res, file, vars = {}) {
  let lang = langOf(req.headers);
  if (LANGS.includes(req.query.lang)) {
    lang = req.query.lang;
    res.cookie('lang', lang, { maxAge: 365 * 24 * 3600e3, sameSite: 'lax', path: '/' });
  }
  let html = pages[file][lang].replaceAll('%LANG%', lang);
  for (const [k, v] of Object.entries(vars)) html = html.replaceAll(`%${k}%`, v);
  res.set({ 'Content-Language': lang, 'Cache-Control': 'no-cache', Vary: 'Accept-Language, Cookie' }).type('html').send(html);
}

module.exports = { tr, langOf, sendPage };
