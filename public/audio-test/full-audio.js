const el = (id) => document.getElementById(id);
const labelNames = {
  patientName: 'Patient name',
  medication: 'Medication',
  investigation: 'Investigation',
  number: 'Numerical value',
  dateDuration: 'Date or duration',
  followUp: 'Follow-up',
  negation: 'Negation',
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function node(tag, text = '', className = '') {
  const result = document.createElement(tag);
  result.textContent = text;
  result.className = className;
  return result;
}
async function api(path, body) {
  const response = await fetch('/recordings/' + path, {
    cache: 'no-store',
    credentials: 'same-origin',
    signal: AbortSignal.timeout(25000),
    ...(body && {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  });
  if (!response.ok)
    throw new Error(
      {
        400: 'Check settings or reference text.',
        401: 'Reopen the local test page.',
        404: 'No accessible transcription found.',
        409: 'Already requested or still processing. Check stored versions and the live transcript.',
        413: 'Comparison too large. View each version separately.',
        429: 'Request limit reached. Please wait.',
        503: 'Feature disabled or queue full.',
      }[response.status] || 'Request failed. Check server and migrations.',
    );
  return response.json();
}
function button(container, label, fn) {
  const b = node('button', label, 'secondary');
  b.onclick = async () => {
    b.disabled = true;
    try {
      await fn();
    } catch (e) {
      container.append(node('p', e.message, 'play-error'));
    } finally {
      b.disabled = false;
    }
  };
  container.append(b);
  return b;
}
function choices(select, values, preferred) {
  select.replaceChildren();
  for (const value of values) {
    const option = node(
      'option',
      {
        'ne-en': 'Nepali + English',
        'ne-en-hi': 'Nepali + English + Hindi',
        auto: 'Automatic',
        ne: 'Nepali',
        en: 'English',
        hi: 'Hindi',
      }[value] ?? value,
    );
    option.value = value;
    select.append(option);
  }
  select.value = values.includes(preferred) ? preferred : values[0];
}
function settings() {
  return {
    consent: true,
    language: el('full-language').value,
    model: el('full-model').value,
    vocabulary: el('full-terms').checked,
  };
}
function describe(v) {
  const q = v.quality;
  return [
    v.type,
    v.status,
    v.model,
    v.language,
    v.vocabulary ? 'Vocabulary hints' : '',
    v.processingDurationMs != null ? v.processingDurationMs + ' ms' : '',
    v.reviewStatus,
    v.errorCode,
    q &&
      'PCM ' +
        q.pcmDurationMs +
        ' ms · ' +
        q.chunks +
        ' chunks · RMS ' +
        q.rmsDbfs +
        ' dBFS · Quiet ' +
        (100 * q.silenceFraction).toFixed(1) +
        '% · Clipped ' +
        q.clippedSamples,
    ...(v.flags ?? []),
  ]
    .filter(Boolean)
    .join(' · ');
}
function renderText(container, text, ranges = []) {
  const block = node('div', '', 'pass-text');
  let cursor = 0;
  for (const { start, end } of ranges
    .filter(Boolean)
    .sort((a, b) => a.start - b.start)) {
    if (end <= cursor) continue;
    if (start > cursor)
      block.append(document.createTextNode(text.slice(cursor, start)));
    block.append(node('mark', text.slice(Math.max(start, cursor), end)));
    cursor = end;
  }
  block.append(document.createTextNode(text.slice(cursor)));
  container.append(block);
}
function show(container, v) {
  container.replaceChildren(node('p', describe(v)));
  if (!v.text) return;
  renderText(container, v.text);
  if (v.type !== 'FULL_AUDIO') return;
  button(container, 'Copy Full Transcript', async () => {
    await navigator.clipboard.writeText(v.text);
    container.append(node('p', 'Copied.'));
  });
  button(container, 'Download Full Transcript', () => {
    const a = node('a');
    a.download = 'full-' + v.transcriptionId + '.txt';
    a.href = URL.createObjectURL(
      new Blob([v.text], { type: 'text/plain;charset=utf-8' }),
    );
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
}
function compare(container, r) {
  const { differences, suspicious, reviewRequired, similarity } = r.comparison;
  const columns = node('div', '', 'pass-columns');
  for (const [title, version, key, lang] of [
    ['Realtime', r.realtimeTranscript, 'before', 'realtime'],
    ['Full audio', r.fullAudioTranscript, 'after', 'fullAudio'],
  ]) {
    const side = node('article');
    side.append(node('h3', title), node('p', describe(version)));
    renderText(side, version.text, [
      ...differences.map((d) => d[key]),
      ...(suspicious?.[lang] ?? []),
    ]);
    columns.append(side);
  }
  const count = (kind) => differences.filter((d) => d.type === kind).length;
  container.replaceChildren(
    node(
      'p',
      'Word similarity ' +
        (100 * similarity).toFixed(1) +
        '% · ' +
        count('ADDED') +
        ' added · ' +
        count('MISSING') +
        ' missing · ' +
        count('CHANGED') +
        ' changed relative to realtime. Similarity does not measure accuracy.',
    ),
    columns,
  );
  if (reviewRequired.length)
    container.append(
      node('p', 'Review · ' + reviewRequired.join(' · '), 'draft-notice'),
    );
  if (r.referenceScores) {
    for (const key of ['realtime', 'fullAudio']) {
      const s = r.referenceScores[key];
      container.append(
        node(
          'p',
          key +
            ' vs verified reference · WER ' +
            (100 * s.wer).toFixed(2) +
            '% · CER ' +
            (100 * s.cer).toFixed(2) +
            '% · Unexpected fragments ' +
            s.unexpectedFragments,
        ),
      );
      for (const [category, value] of Object.entries(s.accuracy)) {
        if (value)
          container.append(
            node(
              'p',
              labelNames[category] +
                ' · ' +
                value.matched +
                ' / ' +
                value.total +
                ' verified phrases found',
            ),
          );
      }
    }
  } else
    container.append(
      node('p', 'Accuracy requires a human-verified transcript.'),
    );
}
async function poll(id, container, version, active) {
  for (let i = 0; i < 120 && active(); i++) {
    const result = await api(id + '/transcriptions');
    if (!active()) return;
    const v = result.versions.find((x) =>
      version ? x.transcriptionId === version : x.type === 'FULL_AUDIO',
    );
    if (v) {
      version = v.transcriptionId;
      show(container, v);
      if (['FAILED', 'COMPLETED'].includes(v.status)) return;
    } else if (i >= 4) break;
    await sleep(2000);
  }
  if (active())
    container.append(
      node('p', 'Check Recording History for the latest status.'),
    );
}
export function fullPanel(get) {
  const model = get('full-model');
  if (!document.createElement || !model?.replaceChildren || !model.tagName)
    return;
  const language = get('full-language'),
    auto = get('full-auto'),
    terms = get('full-terms'),
    status = get('full-status'),
    result = get('full-result');
  let generation = 0;
  void api('full-audio/options')
    .then((c) => {
      choices(model, c.models, c.model);
      model.onchange = () =>
        choices(
          language,
          c.languages.filter(
            (l) => model.value === 'gpt-transcribe' || !l.includes('-'),
          ),
          language.value || c.language,
        );
      model.onchange();
      model.disabled = language.disabled = auto.disabled = !c.enabled;
      terms.disabled = !c.enabled || !c.vocabulary;
      status.textContent = c.enabled
        ? 'Ready. Manual transcription is available in Recording History.'
        : 'Off. Set OPENAI_FULL_AUDIO_TRANSCRIPTION_ENABLED=true and restart Nest.';
      auto.onchange = () => {
        if (auto.checked) get('scribe-consent').checked = false;
      };
      get('scribe-consent').addEventListener('change', () => {
        if (get('scribe-consent').checked) auto.checked = false;
      });
    })
    .catch(() => {
      status.textContent = 'Full audio settings unavailable.';
    });
  return {
    mic(settings, rate) {
      get('mic-details').textContent =
        'Input ' +
        (settings.sampleRate ?? 'unknown') +
        ' Hz · Channels ' +
        (settings.channelCount ?? 'unknown') +
        ' · Automatic gain ' +
        (settings.autoGainControl ?? 'unknown') +
        ' · Noise suppression ' +
        (settings.noiseSuppression ?? 'unknown') +
        ' · AudioContext ' +
        rate +
        ' Hz → 24000 Hz mono PCM16';
    },
    start() {
      const run = ++generation;
      result.replaceChildren();
      if (!auto.checked) return {};
      status.textContent = 'Waiting for private upload';
      const active = () => generation === run;
      return {
        fullAudio: settings(),
        fullEvent(event, data) {
          if (active())
            status.textContent = event + ' ' + (data.errorCode ?? '');
        },
        fullSaved(id) {
          status.textContent = 'Full audio · ' + id;
          void poll(id, result, null, active).catch(() => {
            if (active())
              status.textContent =
                'Check Recording History for transcription status.';
          });
        },
      };
    },
    unlock() {
      auto.checked = false;
    },
  };
}
export function fullControls(id, item, controls) {
  const box = node('div', '', 'pass-history');
  item.append(box);
  let action = 0;
  const selected = () =>
    window.confirm(
      'Send this saved synthetic WAV to OpenAI and store its transcript? Charges may apply.',
    );
  async function start(retry) {
    if (!selected()) return;
    const run = ++action;
    const request = await api(
      id + '/transcribe-full' + (retry ? '/retry' : ''),
      retry ? { consent: true, transcriptionId: retry } : settings(),
    );
    if (run !== action) return;
    box.replaceChildren(node('p', 'Queued'));
    await poll(
      id,
      box,
      request.transcriptionId,
      () => action === run && box.isConnected,
    );
  }
  const full = button(controls, 'Full Audio Transcription', async () => {
    await start();
    item.dispatchEvent(new Event('sources-changed'));
  });
  async function view(page = 1) {
    const run = ++action;
    const r = await api(id + '/transcriptions?page=' + page);
    if (run !== action) return;
    const versions = node('div'),
      output = node('div');
    box.replaceChildren(versions, output);
    for (const v of r.versions) {
      const stamp = new Date(v.createdAt).toLocaleString();
      button(versions, stamp + ' · ' + v.type + ' · ' + v.status, () =>
        show(output, v),
      );
      if (v.status === 'FAILED')
        button(versions, 'Retry Transcription', () => start(v.transcriptionId));
      if (v.type === 'FULL_AUDIO' && v.status === 'COMPLETED')
        button(versions, 'Compare this version', async () => {
          const comparison = await api(
            id +
              '/transcription-comparison?transcriptionId=' +
              v.transcriptionId,
          );
          if (run === action) compare(output, comparison);
        });
    }
    if (page > 1) button(versions, 'Newer', () => view(page - 1));
    if (page * 10 < r.total) button(versions, 'Older', () => view(page + 1));
    const v =
      r.versions.find(
        (x) => x.type === 'FULL_AUDIO' && x.status === 'COMPLETED',
      ) ??
      r.versions.find((x) => x.status === 'COMPLETED') ??
      r.versions[0];
    if (v) show(output, v);
    else output.append(node('p', 'No saved full transcript yet.'));
  }
  const viewButton = button(controls, 'View Full Transcript', () => view());
  const compareButton = button(controls, 'Compare Transcripts', async () => {
    const run = ++action;
    const comparison = await api(id + '/transcription-comparison');
    if (run === action) compare(box, comparison);
  });
  const verify = button(controls, 'Verify Reference', () => {
    ++action;
    const text = node('textarea');
    text.setAttribute('aria-label', 'Manually verified transcript');
    box.replaceChildren(
      node(
        'p',
        'Listen to the full recording. Enter the exact spoken words, including names, corrections, numbers and negation. This saves a separate reference.',
      ),
      text,
    );
    const labels = node('details');
    labels.append(
      node('summary', 'Optional scoring labels'),
      node(
        'p',
        'Quote exact phrases from your verified text. Use one phrase per line. Unlabeled categories will remain unscored.',
      ),
    );
    const inputs = Object.entries(labelNames).map(([name, title]) => {
      const label = node('label', title);
      const input = node('textarea');
      input.rows = 2;
      label.append(input);
      labels.append(label);
      return [name, input];
    });
    box.append(labels);
    button(box, 'Save verified reference', async () => {
      if (
        !text.value.trim() ||
        !window.confirm(
          'I listened to the entire audio and manually verified this reference.',
        )
      )
        return;
      await api(id + '/transcriptions/verify', {
        confirmed: true,
        text: text.value,
        annotations: Object.fromEntries(
          inputs.map(([name, input]) => [
            name,
            input.value
              .split('\n')
              .map((s) => s.trim())
              .filter(Boolean),
          ]),
        ),
      });
      await view();
      item.dispatchEvent(new Event('sources-changed'));
    });
  });
  for (const control of [full, viewButton, compareButton, verify])
    control.disabled = true;
  return { full, view: viewButton, compare: compareButton, verify };
}
