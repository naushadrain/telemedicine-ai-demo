const el = (id) => document.getElementById(id);
const records = el('records');
const limit = 5;
let page = 1;
let generation = 0;

async function request(path, method = 'GET') {
  const response = await fetch('/recordings' + path, {
    method,
    cache: 'no-store',
    credentials: 'same-origin',
    signal: AbortSignal.timeout(method === 'GET' ? 20000 : 180000),
  });
  if (!response.ok) throw new Error('Request failed.');
  return response.json();
}

function element(type, text, style) {
  const item = document.createElement(type);
  if (text) item.textContent = text;
  if (style) item.className = style;
  return item;
}

function duration(ms) {
  return (
    Math.floor(ms / 60000) +
    ':' +
    String(Math.floor(ms / 1000) % 60).padStart(2, '0') +
    '.' +
    String(ms % 1000).padStart(3, '0')
  );
}

function playback(row, container) {
  const play = element('button', 'Play', 'secondary');
  const audio = element('audio');
  const error = element('p', null, 'play-error');
  audio.controls = true;
  audio.preload = 'none';
  audio.hidden = true;
  audio.setAttribute('aria-label', 'Play ' + row.fileName);
  error.setAttribute('role', 'alert');
  let expires = 0;
  let renewing = false;
  let retried = false;
  async function load(position = 0) {
    if (renewing) return;
    renewing = true;
    play.disabled = true;
    error.textContent = '';
    try {
      const link = await request('/' + row.id + '/playback');
      if (!audio.isConnected) return;
      expires = Date.parse(link.expiresAt);
      if (!Number.isFinite(expires) || expires <= Date.now()) throw new Error();
      audio.src = link.url;
      audio.hidden = false;
      play.hidden = true;
      if (position > 0) audio.currentTime = position;
      await audio.play();
    } catch {
      if (!audio.isConnected) return;
      play.hidden = false;
      play.textContent = 'Reload player';
      error.textContent =
        'Playback unavailable. Reload the player for a fresh link or press Play in the audio controls.';
    } finally {
      renewing = false;
      play.disabled = false;
    }
  }
  play.onclick = () => {
    retried = false;
    void load();
  };
  audio.onplay = () => {
    for (const other of records.querySelectorAll('audio'))
      if (other !== audio) other.pause();
    if (Date.now() >= expires - 1000 && !renewing) {
      audio.pause();
      void load(audio.currentTime);
    }
  };
  audio.onerror = () => {
    if (!audio.isConnected) return;
    if (!renewing && !retried && Date.now() >= expires - 1000) {
      retried = true;
      void load(audio.currentTime);
      return;
    }
    play.hidden = false;
    play.textContent = 'Reload player';
    error.textContent =
      'Audio could not be loaded. Request a new playback link.';
  };
  container.append(play, audio, error);
}

function entry(row) {
  const item = element('article');
  const info = element('div');
  const details =
    new Date(row.startedAt).toLocaleString() +
    ' · ' +
    duration(row.durationMs) +
    ' · ' +
    row.fileSizeBytes.toLocaleString() +
    ' bytes';
  info.append(element('strong', row.fileName), element('p', details));
  const status = element('span', row.status, 'record-status');
  const controls = element('div');
  item.append(info, status, controls);
  if (row.status === 'COMPLETED') playback(row, controls);
  if (row.status === 'FAILED' && row.fileSizeBytes > 0) {
    const retry = element('button', 'Retry upload', 'secondary');
    retry.onclick = async () => {
      retry.disabled = true;
      try {
        await request('/' + row.id + '/retry', 'POST');
        await refresh();
      } catch {
        controls.append(
          element(
            'p',
            'Retry unavailable or failed. Refresh history to check the latest status.',
            'play-error',
          ),
        );
      }
    };
    controls.append(retry);
  }
  if (row.errorCode) info.append(element('p', row.errorCode, 'play-error'));
  return item;
}

function clearPlayers() {
  for (const audio of records.querySelectorAll('audio')) {
    audio.onerror = null;
    audio.onplay = null;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
  }
}

async function refresh(target = page) {
  const version = ++generation;
  el('history-note').textContent = 'Loading recordings…';
  try {
    const result = await request('?limit=' + limit + '&page=' + target);
    if (version !== generation) return;
    page = target;
    clearPlayers();
    records.replaceChildren(...result.items.map(entry));
    el('history-note').textContent = result.total
      ? ''
      : 'No saved recordings yet.';
    el('page').textContent =
      page + ' / ' + Math.max(1, Math.ceil(result.total / limit));
    el('previous').disabled = page <= 1;
    el('next').disabled = page * limit >= result.total;
  } catch {
    if (version !== generation) return;
    clearPlayers();
    records.replaceChildren();
    el('history-note').textContent =
      'History unavailable. Check the database migration and reload this page.';
  }
}
el('refresh').onclick = () => void refresh(1);
el('previous').onclick = () => void refresh(page - 1);
el('next').onclick = () => void refresh(page + 1);
window.addEventListener('pagehide', () => {
  generation++;
  clearPlayers();
});
window.addEventListener('pageshow', (event) => {
  if (event.persisted) void refresh();
});
void refresh();
