import { reportControls } from './report-preview.js';
import { fullControls } from './full-audio.js';
import { dashboard } from './dashboard.js';
const el = (id) => document.getElementById(id);
const records = el('records');
const limit = 1;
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
  const play = element('button', 'Play Recording', 'secondary');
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
  const player = element('div', null, 'review-player');
  player.append(play, audio, error);
  container.append(player);
}

function transcriptView(row, item, controls) {
  const button = element(
    'button',
    'View transcript',
    'secondary view-transcript',
  );
  button.disabled = !row.transcriptAvailable;
  button.setAttribute('aria-expanded', 'false');
  controls.append(button);
  const box = element('section', null, 'saved-text');
  box.hidden = true;
  item.append(box);
  button.onclick = async () => {
    if (!box.hidden) {
      box.hidden = true;
      box.replaceChildren();
      button.textContent = 'View transcript';
      button.setAttribute('aria-expanded', 'false');
      return;
    }
    button.disabled = true;
    try {
      const data = await request('/' + row.id + '/transcript');
      if (!item.isConnected || data.recordingId !== row.id) return;
      const title = element(
        'strong',
        data.status +
          ' · ' +
          data.model +
          ' · ' +
          data.wordCount +
          ' words · ' +
          data.segmentCount +
          ' segments',
      );
      const text = element(
        'p',
        data.fullText || 'No assembled text available.',
        'full-transcript',
      );
      const copy = element('button', 'Copy transcript', 'secondary');
      const download = element('button', 'Download TXT', 'secondary');
      copy.disabled = download.disabled = !data.fullText;
      copy.onclick = async () => {
        try {
          await navigator.clipboard.writeText(data.fullText);
          copy.textContent = 'Copied';
        } catch {
          copy.textContent = 'Select and copy text manually';
        }
      };
      download.onclick = () => {
        const url = URL.createObjectURL(
          new Blob([data.fullText], { type: 'text/plain;charset=utf-8' }),
        );
        const link = element('a');
        link.href = url;
        link.download = 'transcript-' + data.transcriptId + '.txt';
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
      };
      const actions = element('div', null, 'ai-tools');
      actions.append(copy, download);
      box.replaceChildren(title, text, actions);
      if (data.status === 'PARTIAL' || data.status === 'TRANSCRIBING')
        box.append(
          element(
            'p',
            'Incomplete. Only confirmed, ordered text is included in the assembled transcript.',
            'play-error',
          ),
        );
      const turns = element('ol');
      for (const segment of data.segments) {
        const label =
          segment.sequenceIndex == null ? 'Order unconfirmed · ' : '';
        turns.append(
          element('li', label + (segment.text || 'No text returned')),
        );
      }
      box.append(element('strong', 'Finalized segments'), turns);
    } catch {
      box.replaceChildren(
        element(
          'p',
          'Transcript unavailable. Refresh history and try again.',
          'play-error',
        ),
      );
    } finally {
      button.disabled = false;
      box.hidden = false;
      button.textContent = 'Hide transcript';
      button.setAttribute('aria-expanded', 'true');
    }
  };
}

function entry(row) {
  const item = element('article', null, 'record-card');
  const info = element('div', null, 'record-info');
  const details =
    new Date(row.startedAt).toLocaleString() +
    ' · ' +
    duration(row.durationMs) +
    ' · ' +
    (row.fileSizeBytes >= 1048576
      ? (row.fileSizeBytes / 1048576).toFixed(2) + ' MB'
      : (row.fileSizeBytes / 1024).toFixed(1) + ' KB');
  const title = element(
    'strong',
    'Consultation recording · ' + row.id.slice(0, 8),
  );
  title.title = row.fileName;
  info.append(title, element('p', details));
  const statuses = element('div', null, 'record-badges');
  const badge = element('span', 'Report · Checking…', 'record-status');
  for (const [key, state] of [
    ['Wasabi', row.status === 'COMPLETED' ? 'Verified' : row.status],
    ['Transcription', row.transcriptionStatus || 'No result'],
    ['Persistence', row.transcriptStatus || 'No record'],
  ]) {
    statuses.append(
      element(
        'span',
        key + ' · ' + state,
        'record-status ' +
          (/^(verified|completed)$/i.test(state)
            ? 'good'
            : /failed|partial|interrupted/i.test(state)
              ? 'bad'
              : ''),
      ),
    );
  }
  statuses.append(badge);
  info.append(statuses);
  if (row.transcriptError)
    info.append(element('p', row.transcriptError, 'play-error'));
  const controls = element('div', null, 'record-actions');
  const menu = element('details', null, 'more-actions');
  const more = element('div');
  menu.append(element('summary', 'More Actions'), more);
  more.onclick = (event) => {
    if (event.target.tagName === 'BUTTON') menu.open = false;
  };
  menu.onkeydown = (event) => {
    if (event.key === 'Escape') {
      menu.open = false;
      menu.firstChild.focus();
    }
  };
  item.append(info, controls);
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
    more.append(retry);
  }
  if (row.errorCode) info.append(element('p', row.errorCode, 'play-error'));
  transcriptView(row, item, controls);
  const tools =
    row.status === 'COMPLETED' ? fullControls(row.id, item, more) : {};
  if (row.status === 'COMPLETED' || row.transcriptAvailable)
    tools.analyze = dashboard(row.id, item, more, controls);
  reportControls(row, item, controls, more, badge, tools);
  controls.append(menu);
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
  el('previous').disabled = el('next').disabled = true;
  el('history-note').textContent = 'Loading recording…';
  try {
    const result = await request('?limit=' + limit + '&page=' + target);
    if (version !== generation) return;
    const pages = Math.ceil(result.total / limit);
    if (target > 1 && target > pages) return refresh(Math.max(1, pages));
    page = target;
    clearPlayers();
    records.replaceChildren(...result.items.map(entry));
    el('history-note').textContent = result.total
      ? ''
      : 'No saved recordings yet.';
    el('page').textContent = pages ? 'Page ' + page + ' of ' + pages : '';
    el('previous').disabled = page <= 1;
    el('next').disabled = page >= pages;
  } catch {
    if (version !== generation) return;
    clearPlayers();
    records.replaceChildren();
    el('page').textContent = '';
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
