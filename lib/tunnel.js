// Бесплатный интернет-адрес через Cloudflare Tunnel (trycloudflare.com).
// Программа cloudflared открывает защищённый https-адрес, который ведёт на этот компьютер.
// Аккаунт не нужен; адрес новый при каждом запуске.
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const URL_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/;

function findBinary(root) {
  const exe = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
  const local = path.join(root, 'tools', exe);
  if (fs.existsSync(local)) return local;
  try {
    execFileSync(exe, ['--version'], { stdio: 'ignore', timeout: 10e3 });
    return exe; // установлен в системе
  } catch {
    return null;
  }
}

function createTunnel({ root, port, log = console.log }) {
  const state = { status: 'off', url: null };
  if (process.env.TUNNEL === '0') return { state, stop() {} };
  const bin = findBinary(root);
  if (!bin) return { state, stop() {} };

  let child = null;
  let stopped = false;
  let fails = 0;

  async function waitReachable(url) {
    // новый адрес становится доступен не сразу — ждём, пока он начнёт отвечать
    for (let i = 0; i < 30 && state.url === url && !stopped; i++) {
      try {
        const res = await fetch(`${url}/api/ping`, { signal: AbortSignal.timeout(5000) });
        if (res.ok) return true;
      } catch { /* ещё не готов */ }
      await new Promise((r) => setTimeout(r, 2000));
    }
    return false;
  }

  function start() {
    state.status = 'starting';
    state.url = null;
    child = spawn(bin, ['tunnel', '--no-autoupdate', '--url', `http://localhost:${port}`], { windowsHide: true });
    let buf = '';
    const onData = async (d) => {
      if (state.url) return;
      buf = (buf + d.toString()).slice(-4000);
      const m = buf.match(URL_RE);
      if (!m) return;
      const url = m[0];
      state.url = url;
      if (await waitReachable(url)) {
        if (state.url !== url) return;
        state.status = 'ready';
        fails = 0;
        log(url);
      } else if (state.url === url) {
        state.status = 'error';
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', () => {});
    child.on('exit', () => {
      child = null;
      state.url = null;
      if (stopped) return;
      state.status = 'starting';
      fails++;
      setTimeout(start, Math.min(60e3, 3000 * fails)); // туннель оборвался — поднимаем заново
    });
  }

  function stop() {
    stopped = true;
    child?.kill();
  }

  start();
  process.on('exit', stop);
  return { state, stop };
}

module.exports = { createTunnel };
