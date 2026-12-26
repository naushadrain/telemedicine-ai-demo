// Phases 2.9.2 to 2.9.6. Quality review, correction, accuracy and AI usage.
// Text is always rendered with textContent. Stored transcripts never change.

function node(tag, text = '', className = '') {
  const result = document.createElement(tag);
  result.textContent = text;
  result.className = className;
  return result;
}
const messages = {
  400: 'Check the request or consent.',
  401: 'Reopen the local test page.',
  402: 'The application AI spending limit has been reached.',
  404: 'Nothing available yet for this transcript.',
  409: 'Already in progress.',
  429: 'Request limit reached. Please wait.',
  503: 'Feature disabled, or AI spending could not be checked.',
};
async function api(path, body) {
  const response = await fetch(path, {
    cache: 'no-store',
    credentials: 'same-origin',
    signal: AbortSignal.timeout(25000),
    ...(body && {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    throw new Error(
      (typeof detail.message === 'string' && response.status === 402
        ? detail.message
        : messages[response.status]) || 'Request failed.',
    );
  }
  return response.json();
}
export function marked(container, text, spans) {
  const block = node('div', '', 'pass-text');
  let cursor = 0;
  for (const s of [...spans].sort((a, b) => a.start - b.start)) {
    if (s.end <= cursor) continue;
    if (s.start > cursor)
      block.append(document.createTextNode(text.slice(cursor, s.start)));
    const m = node('mark', text.slice(Math.max(s.start, cursor), s.end));
    m.title = (s.reasons || [s.code]).join(', ');
    block.append(m);
    cursor = s.end;
  }
  block.append(document.createTextNode(text.slice(cursor)));
  container.append(block);
}
export function showQuality(box, q) {
  const columns = node('div', '', 'pass-columns');
  const raw = node('article');
  raw.append(node('h3', 'Original (unchanged)'));
  marked(raw, q.rawText, []);
  const final = node('article');
  final.append(node('h3', 'Consolidated · highlighted for review'));
  marked(final, q.consolidatedText, q.uncertainSegments);
  columns.append(raw, final);
  const m = q.metadata;
  box.replaceChildren(
    node(
      'p',
      q.source.kind +
        ' · ' +
        m.wordCount +
        ' words · ' +
        m.duplicateSegmentsRemoved +
        ' duplicate segments and ' +
        m.overlapWordsRemoved +
        ' overlapping words removed · Provider confidence ' +
        m.providerConfidence.toLowerCase() +
        ' · Timestamps ' +
        (m.timestampsAvailable ? 'available' : 'unavailable'),
    ),
    columns,
  );
  if (q.warnings.length)
    box.append(
      node('p', 'Warnings · ' + q.warnings.join(' · '), 'draft-notice'),
    );
  const flags = q.medical.flags;
  if (flags.length) {
    const list = node('ul');
    for (const f of flags)
      list.append(
        node(
          'li',
          f.code + ' · “' + f.text + '”' + (f.detail ? ' · ' + f.detail : ''),
        ),
      );
    box.append(
      node(
        'p',
        'Verify against the audio before clinical use:',
        'draft-notice',
      ),
      list,
    );
  }
  box.append(node('p', q.medical.note));
}
export async function usagePanel(container) {
  try {
    const u = await api('/ai-usage');
    const limit = u.limits.total ?? u.limits.monthly ?? u.limits.daily;
    container.textContent =
      'Estimated AI spend $' +
      (u.spent.total == null ? 'unavailable' : u.spent.total.toFixed(4)) +
      (u.enabled && limit
        ? ' of $' + limit.toFixed(2) + ' limit'
        : ' · no application limit set') +
      '. The OpenAI billing dashboard is authoritative.';
  } catch {
    container.textContent = '';
  }
}

// Only on request, so loading the page makes no extra calls.
const check = globalThis.document?.getElementById?.('ai-usage-check');
if (check)
  check.onclick = () => usagePanel(document.getElementById('ai-usage'));
