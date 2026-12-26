const explanation = {
  DISABLED:
    'Set OPENAI_REALTIME_ENABLED=true and configure the server key, then restart Nest.',
  SESSION_CAPACITY: 'The live session limit has been reached.',
  AUTH_FAILED: 'Check the server API key and project access.',
  RATE_LIMITED:
    'Check the OpenAI project quota and rate limits before trying again.',
  QUEUE_OVERFLOW: 'OpenAI did not accept audio quickly enough.',
  CONNECT_TIMEOUT: 'OpenAI did not confirm the session in time.',
  FINALIZATION_TIMEOUT: 'Some final speech segments are missing.',
  EMPTY_AUDIO: 'No audio arrived.',
  BUDGET_LIMIT:
    'The application AI spending limit was reached. Recording continues; live text stops here.',
  PRICE_UNKNOWN:
    'No verified price is configured for the live model, so spending cannot be limited.',
  BUDGET_UNAVAILABLE: 'AI spending could not be checked. Check the database.',
};

export function transcriptPanel(el) {
  const consent = el('ai-consent'),
    language = el('ai-language'),
    copy = el('ai-copy'),
    clear = el('ai-clear');
  const out = el('ai-text'),
    partial = el('ai-partial'),
    scroll = el('ai-scroll');
  const segments = new Map();
  const set = (id, value) => {
    el('ai-' + id).textContent = value;
  };
  function reset() {
    segments.clear();
    out.textContent = partial.textContent = '';
    set('error', '');
    copy.disabled = true;
    copy.textContent = 'Copy transcript';
  }
  clear.onclick = reset;
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(out.textContent);
      copy.textContent = 'Copied';
    } catch {
      set(
        'error',
        'Clipboard unavailable. Select the text and copy it manually.',
      );
    }
  };
  function render() {
    const rows = [...segments.values()];
    out.textContent = rows
      .filter((r) => r.final)
      .map((r) => r.text)
      .join('\n');
    partial.textContent = rows
      .filter((r) => !r.final)
      .map((r) => r.text)
      .join('\n');
  }
  function receive(kind, data) {
    if (data.model) set('model', data.model);
    if (data.firstTextMs != null) set('first', data.firstTextMs + ' ms');
    if (data.finalizationMs != null) set('final', data.finalizationMs + ' ms');
    if (kind === 'connecting') {
      set('connection', 'Connecting');
      set('status', 'Waiting for OpenAI');
    } else if (kind === 'ready') {
      set('connection', 'Connected');
      set('status', 'Listening');
    } else if (kind === 'delta' || kind === 'segment') {
      const old = segments.get(data.segmentId);
      if (old?.final) return;
      const final = kind === 'segment';
      // Final events arrive in spoken order, deltas can arrive earlier.
      if (final) segments.delete(data.segmentId);
      segments.set(data.segmentId, {
        text: final ? data.text : (old?.text || '') + data.delta,
        final,
      });
      render();
      set('status', final ? 'Segment finalized' : 'Transcribing');
    } else if (kind === 'limited') {
      // Text received so far is still finalized and saved.
      set('status', 'Finishing · limit reached');
      set('error', data.code + ' — ' + (explanation[data.code] || ''));
    } else {
      set('connection', 'Closed');
      clear.disabled = false;
      if (kind === 'completed') {
        out.textContent = data.transcript;
        partial.textContent = '';
        segments.clear();
        set(
          'status',
          data.transcript ? 'Complete' : 'Complete · No text returned',
        );
      } else {
        set('status', 'Incomplete');
        set(
          'error',
          data.code +
            ' — ' +
            (explanation[data.code] ||
              'Live transcription ended early. Any text shown may be incomplete.'),
        );
      }
    }
    copy.disabled = !out.textContent;
    copy.textContent = 'Copy transcript';
    if (el('ai-follow').checked) scroll.scrollTop = scroll.scrollHeight;
  }
  return {
    start() {
      reset();
      const transcribe = !!consent.checked;
      consent.disabled = language.disabled = true;
      clear.disabled = transcribe;
      set('status', transcribe ? 'Starting' : 'Off');
      set('db', transcribe ? 'Waiting' : 'Off');
      set('id', '—');
      set('count', '0');
      set('words', '—');
      set('save-error', '');
      set('connection', 'Offline');
      for (const k of ['model', 'first', 'final']) set(k, '—');
      return { transcribe, language: language.value };
    },
    unlock() {
      if (clear.disabled) receive('interrupted', { code: 'INCOMPLETE' });
      consent.checked = false;
      consent.disabled = language.disabled = false;
    },
    duration(bytes) {
      set('duration', (bytes / 48000).toFixed(2) + ' s');
    },
    receive,
    persistence(kind, data) {
      if (data.transcriptId) set('id', data.transcriptId);
      if (data.segmentCount != null) set('count', String(data.segmentCount));
      if (data.wordCount != null) set('words', String(data.wordCount));
      if (data.status)
        set('db', kind === 'saved' ? 'Saved · ' + data.status : data.status);
      if (data.code)
        set(
          'save-error',
          data.code === 'MIGRATION_REQUIRED'
            ? 'Transcript tables missing. Apply the Phase 2.8 migration before the next recording.'
            : 'Transcript save incomplete (' +
                data.code +
                '). Refresh recording history to verify saved segments.',
        );
    },
  };
}
