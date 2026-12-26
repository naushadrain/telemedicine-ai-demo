import { marked, showQuality } from './quality.js';
import {
  editor,
  editedView,
  transcriptColumns,
  extracted,
} from './report-trial.js';

const tabs = [
  'Review Quality',
  'Correct (Rules)',
  'AI Correction',
  'Accuracy',
  'Report Trial',
];
const descriptions = [
  'Inspect original turns for missing speech, repetition, conflicts and unclear clinical wording. No text is changed.',
  'Normalize spacing, punctuation and repeated speech in a separate copy. Deterministic processing · no AI API request.',
  'Review proposed edits to transcript text. OpenAI receives text only. Accepting an edit does not verify the transcript.',
  'Compare stored versions or confirm a reference after listening to the entire recording.',
  'Create an unapproved clinical draft from the selected synthetic transcript. Check each item against its evidence.',
];
const label = (x) =>
  String(x)
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replaceAll('_', ' ')
    .toLowerCase();
const when = (x) => new Date(x).toLocaleString();
const title = (v) =>
  label(v.kind) + ' · ' + when(v.createdAt) + ' · ' + v.id.slice(0, 6);
const pct = (n) => (n == null ? '—' : (n * 100).toFixed(1) + '%');
function el(tag, text = '', cls = '') {
  const e = document.createElement(tag);
  e.textContent = text;
  e.className = cls;
  return e;
}
function btn(text, fn, cls = 'secondary') {
  const b = el('button', text, cls);
  b.type = 'button';
  b.onclick = fn;
  return b;
}
function group(...children) {
  const bar = el('div', '', 'analysis-bar');
  bar.append(...children);
  return bar;
}
function detail(title, ...children) {
  const d = el('details');
  d.append(el('summary', title), ...children);
  return d;
}
function select(name, versions, id) {
  const field = el('select');
  field.setAttribute('aria-label', name);
  for (const v of versions) field.add(new Option(title(v), v.id));
  if (versions.some((v) => v.id === id)) field.value = id;
  return field;
}
function cards(data) {
  const grid = el('div', '', 'analysis-metrics');
  for (const [k, v] of Object.entries(data)) {
    const card = el('div');
    card.append(
      el('span', ['WER', 'CER'].includes(k) ? k : label(k)),
      el('strong', v ?? '—'),
    );
    grid.append(card);
  }
  return grid;
}
function table(headers, rows) {
  const wrap = el('div', '', 'data-scroll');
  const t = el('table');
  const tr = el('tr');
  for (const h of headers) tr.append(el('th', h));
  t.append(tr);
  for (const row of rows) {
    const r = el('tr');
    for (const value of row) {
      const cell = el('td');
      if (value instanceof Node) cell.append(value);
      else cell.textContent = value ?? '—';
      r.append(cell);
    }
    t.append(r);
  }
  wrap.append(t);
  return wrap;
}
function terms(entities) {
  return detail(
    'Dictionary matches · ' + entities.length + ' · unverified',
    table(
      ['Type', 'As spoken', 'Dictionary term', 'Context'],
      entities.map((e) => [
        label(e.type),
        e.text,
        e.canonical,
        e.negated
          ? 'Negated'
          : e.question
            ? 'Question'
            : e.hedged
              ? 'Uncertain'
              : 'Unverified',
      ]),
    ),
  );
}
function comparison(left, right, leftTitle, rightTitle, differences) {
  const columns = el('div', '', 'pass-columns');
  for (const [name, value, key] of [
    [leftTitle, left, 'before'],
    [rightTitle, right, 'after'],
  ]) {
    const col = el('article');
    col.append(el('h4', name));
    marked(
      col,
      value,
      differences.flatMap((d) =>
        d[key] ? [{ ...d[key], reasons: [d.type] }] : [],
      ),
    );
    columns.append(col);
  }
  return columns;
}
function issues(rows) {
  const out = el('div', '', 'issue-list');
  for (const i of rows) {
    const d = detail(
      (i.severity ?? 'Review') +
        ' · ' +
        label(i.issueType ?? i.changeType ?? 'Unresolved') +
        ' · ' +
        i.segmentId,
      el('blockquote', i.originalText || 'Empty segment'),
      el('p', i.explanation),
      el('p', i.suggestedAction ?? 'Verify against the audio.'),
    );
    d.dataset.severity = i.severity;
    out.append(d);
  }
  return out;
}
function diffLines(changes) {
  return table(
    ['Turn', 'Before', 'After', 'Rule and explanation'],
    changes.map((c) => [
      c.segmentId,
      el('del', c.before),
      el('ins', c.after),
      label(c.ruleName) +
        ' · ' +
        c.explanation +
        (c.reviewRequired ? ' Verify this change.' : ''),
    ]),
  );
}
async function request(path, method = 'GET', body) {
  const res = await fetch(path, {
    method,
    cache: 'no-store',
    credentials: 'same-origin',
    signal: AbortSignal.timeout(45000),
    ...(body && {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const error = new Error(
      data.message || 'Request failed (' + res.status + ')',
    );
    error.status = res.status;
    throw error;
  }
  return data;
}
function costs(r) {
  const u = r.usage;
  return cards({
    service: r.model ?? r.algorithm,
    processing:
      r.processingTimeMs != null
        ? r.processingTimeMs + ' ms'
        : r.processingDurationMs != null
          ? r.processingDurationMs + ' ms'
          : '—',
    requests: r.cached ? 0 : (u?.requests ?? r.requests),
    inputTokens: u?.inputTokens,
    outputTokens: u?.outputTokens,
    estimatedCost: r.cached
      ? 'Cached'
      : u?.costUsd == null
        ? '—'
        : '$' + u.costUsd.toFixed(5),
  });
}
function clinical(t) {
  const box = el('div', '', 'sections');
  for (const [index, section] of t.clinicalSections.entries()) {
    const d = detail(
      section.title + ' · ' + (section.items.length || 'Not mentioned'),
    );
    d.open = section.items.length > 0;
    if (!section.items.length)
      d.append(el('p', 'No supported information for this section.'));
    const fields =
      index === 16
        ? [
            'medicine',
            'strength',
            'dosage',
            'frequency',
            'duration',
            'route',
            'instructions',
          ]
        : index === 12 || index === 13
          ? ['name', 'state', 'result', 'unit']
          : [];
    if (fields.length && section.items.length)
      d.append(
        table(
          [...fields, 'Source'],
          section.items.map((i) => [
            ...fields.map((f) => i[f]),
            i.sourceRefs.join(', '),
          ]),
        ),
      );
    for (const i of section.items) {
      const item = el('div', '', 'clinical-item');
      item.append(
        el('strong', i.value),
        el(
          'p',
          label(i.verificationStatus) +
            ' · ' +
            (i.inferredSpeaker
              ? label(i.inferredSpeaker) + ' (inferred) · '
              : '') +
            'Review required',
        ),
      );
      if (i.checks?.length)
        item.append(el('p', i.checks.map(label).join(' · '), 'draft-notice'));
      if (i.sourceRefs.length)
        item.append(
          detail(
            'Evidence · ' + i.sourceRefs.join(', '),
            ...i.sourceText.map((text, k) =>
              el('blockquote', i.sourceSegmentIds[k] + ' · ' + text),
            ),
          ),
        );
      d.append(item);
    }
    box.append(d);
  }
  return box;
}

export function dashboard(id, item, controls, home = controls) {
  const base = '/recordings/' + id + '/';
  const root = el('section', '', 'analysis pass-history');
  root.hidden = true;
  item.append(root);
  const player = home.querySelector?.('.review-player');
  const nav = el('nav', '', 'analysis-tabs');
  nav.setAttribute('aria-label', 'Transcript analysis');
  const status = el('div', '', 'analysis-status');
  status.setAttribute('role', 'status');
  const content = el('div', '', 'analysis-output');
  const tools = el('div');
  const results = el('div');
  const events = el('ol', '', 'analysis-events');
  const timeline = detail('Processing timeline', events);
  timeline.open = true;
  const total = el('span', '0 ms', 'analysis-total');
  timeline.append(total);
  const top = group(
    el('h3', 'Transcript analysis'),
    el('span', 'Synthetic data only', 'analysis-tag'),
  );
  const description = el('p');
  root.append(top, nav, description, tools, status, content, results, timeline);
  let data,
    tab = 0,
    sourceId,
    busy = false,
    totalMs = 0;
  const versions = () => data.versions;
  const selected = (id) => versions().find((v) => v.id === id);
  const source = () => selected(sourceId);
  const sourceBody = () => ({
    source: source().kind,
    transcriptionId: sourceId,
  });
  const log = (
    operation,
    state,
    service,
    summary,
    ms = 0,
    time = new Date(),
  ) => {
    const li = el('li');
    li.append(
      el('time', when(time)),
      el('strong', operation),
      el('span', state + ' · ' + ms + ' ms · ' + service),
      el('span', summary),
    );
    events.prepend(li);
  };
  async function run(operation, service, work) {
    if (busy) return;
    busy = true;
    const start = performance.now();
    status.dataset.state = 'busy';
    status.textContent = operation + ' · Processing…';
    root.setAttribute('aria-busy', 'true');
    log(operation, 'Started', service, 'Requested');
    for (const c of root.querySelectorAll('button, select, textarea, input'))
      if (!c.disabled) {
        c.disabled = true;
        c.dataset.locked = 'true';
      }
    try {
      const summary = await work();
      status.dataset.state = 'done';
      status.textContent = operation + ' · Completed · ' + (summary ?? '');
      log(
        operation,
        'Completed',
        service,
        summary ?? '',
        Math.round(performance.now() - start),
      );
    } catch (error) {
      status.dataset.state = 'error';
      status.textContent = operation + ' · Failed · ' + error.message;
      log(
        operation,
        'Failed',
        service,
        error.message,
        Math.round(performance.now() - start),
      );
    } finally {
      totalMs += performance.now() - start;
      total.textContent = Math.round(totalMs) + ' ms total';
      busy = false;
      root.setAttribute('aria-busy', 'false');
      for (const c of root.querySelectorAll('[data-locked]')) {
        c.disabled = false;
        delete c.dataset.locked;
      }
    }
  }
  async function reload() {
    data = await request(base + 'transcript-versions');
    if (!source())
      sourceId = versions().find((v) =>
        ['REALTIME', 'FULL_AUDIO'].includes(v.kind),
      )?.id;
  }
  async function poll(row, url) {
    const cached = row.cached;
    const deadline = Date.now() + 1200000;
    while (['PROCESSING', 'QUEUED'].includes(row.status)) {
      status.textContent = label(row.status) + ' · ' + row.model;
      if (Date.now() > deadline || !root.isConnected)
        throw Error(
          'Polling stopped. Reopen the saved version to check status.',
        );
      await new Promise((resolve) => setTimeout(resolve, 1600));
      row = await request(url);
    }
    if (row.status !== 'COMPLETED') {
      results.replaceChildren(costs(row));
      throw Error(row.errorCode ?? 'Processing failed');
    }
    return { ...row, cached };
  }
  const buttons = tabs.map((name, i) =>
    btn(
      name,
      () => {
        if (!busy) {
          tab = i;
          render();
        }
      },
      'analysis-tab',
    ),
  );
  nav.append(...buttons);
  const open = btn('Analyze transcript', () => {
    root.hidden = !root.hidden;
    open.setAttribute('aria-expanded', String(!root.hidden));
    open.textContent = root.hidden ? 'Analyze transcript' : 'Close analysis';
    if (root.hidden) {
      if (player) home.prepend(player);
      return;
    }
    if (player) root.insertBefore(player, nav);
    if (!busy)
      void run('Original transcript loaded', 'PostgreSQL', async () => {
        await reload();
        tab = 0;
        render();
        return versions().length + ' saved versions';
      });
  });
  controls.append(open);
  return open;
  function render() {
    buttons.forEach((b, i) =>
      b.setAttribute('aria-pressed', String(i === tab)),
    );
    tools.replaceChildren();
    results.replaceChildren();
    content.replaceChildren();
    status.textContent = '';
    description.textContent = descriptions[tab];
    if (!versions().length) {
      content.append(
        el(
          'p',
          'No saved transcript yet. Complete a live or full-audio transcription first.',
        ),
      );
      return;
    }
    if (tab === 3) return accuracy();
    if (tab === 4) return trial();
    const inputs = versions().filter((v) =>
      ['REALTIME', 'FULL_AUDIO'].includes(v.kind),
    );
    const picker = select('Original transcript', inputs, sourceId);
    picker.onchange = () => {
      sourceId = picker.value;
      render();
    };
    const action = btn(
      ['Run quality review', 'Apply rules', 'Run AI correction'][tab],
      () => {
        if (tab === 0) void review();
        else void correct(tab === 2);
      },
      'analysis-primary',
    );
    tools.append(group(picker, action));
    if (!source()) return;
    if (tab === 2) {
      action.disabled =
        !data.correction.enabled || source().status !== 'COMPLETED';
      tools.append(
        el(
          'p',
          data.correction.model +
            (data.correction.enabled
              ? ' · Explicit consent required'
              : ' · Disabled on server. Set OPENAI_TRANSCRIPT_CORRECTION_ENABLED=true.'),
        ),
      );
      for (const v of versions().filter(
        (v) => v.kind === 'AI_CORRECTED' && v.sourceId === sourceId,
      ))
        tools.append(
          btn(
            'View saved correction · ' + when(v.createdAt),
            () => void loadCorrection(v.id),
          ),
        );
    }
    content.append(
      detail(
        'Original · ' +
          source().text.length +
          ' characters · ' +
          source().status,
        el('div', source().text, 'pass-text'),
      ),
    );
  }
  function review() {
    return run('Quality validation', 'Local dictionary', async () => {
      const r = await request(base + 'review-quality', 'POST', sourceBody());
      const view = el('div');
      showQuality(view, r);
      results.replaceChildren(
        cards(r.summary),
        el('h4', 'Findings · ' + r.issues.length),
        issues(r.issues),
        view,
        terms(r.medical.entities),
        costs(r),
      );
      return r.summary.flaggedSegments + ' turns require review';
    });
  }
  function renderCorrection(r) {
    const ai = r.stage === 'MODEL';
    const target = r.review?.correctedText ?? r.correctedText;
    const changes = r.review?.changes ?? r.changes ?? [];
    const applied = ai ? (r.ruleChanges ?? []) : changes;
    const original = r.originalTranscript ?? r.rawText ?? source().text;
    const container = el('div');
    const lines = r.review?.segments ?? r.correctedSegments ?? r.segments ?? [];
    const before = r.originalSegments ?? source().segments ?? [];
    const different = (side, other) => {
      let offset = 0;
      return side
        .map((s) => {
          const match = other.find((x) => x.id === s.id);
          const start = offset;
          offset += s.text.length + 1;
          return match?.text !== s.text
            ? { start, end: start + s.text.length, reasons: ['Changed turn'] }
            : null;
        })
        .filter(Boolean);
    };
    const columns = el('div', '', 'pass-columns');
    const left = el('article'),
      right = el('article');
    left.append(el('h4', 'Original transcript'));
    right.append(
      el(
        'h4',
        r.review
          ? 'Reviewed copy · unverified'
          : ai
            ? 'AI-corrected transcript'
            : 'Rule-corrected transcript',
      ),
    );
    marked(
      left,
      original,
      before.length && before.map((s) => s.text).join(' ') === original
        ? different(before, lines)
        : [],
    );
    marked(right, target, different(lines, before));
    columns.append(left, right);
    container.append(
      columns,
      costs(r),
      detail('Applied rules · ' + applied.length, diffLines(applied)),
    );
    if (ai) {
      container.append(
        el('h4', 'Correction decisions · ' + changes.length),
        el(
          'p',
          'Unverified copy. Review each suggestion before saving a reference.',
        ),
      );
      for (const c of changes) {
        const row = el('div', '', 'decision');
        row.append(
          el('strong', c.segmentId + ' · ' + label(c.changeType)),
          el('blockquote', c.evidence),
          group(el('del', c.originalText), el('ins', c.suggestedText)),
          el('p', c.explanation),
          el('p', c.reasons.map(label).join(' · ')),
        );
        const bar = group(
          el(
            'strong',
            c.decision ?? (c.reviewRequired ? 'Awaiting review' : 'Applied'),
          ),
        );
        for (const d of ['ACCEPT', 'REJECT']) {
          const b = btn(
            d === 'ACCEPT' ? 'Accept' : 'Reject',
            () =>
              void run('Correction decision', 'PostgreSQL', async () => {
                await request(
                  base +
                    'transcription-correction/' +
                    r.correctionId +
                    '/changes/' +
                    c.changeId,
                  'PATCH',
                  { decision: d, previousId: r.review?.analysisId ?? null },
                );
                await reload();
                renderCorrection(
                  await request(
                    base +
                      'transcription-correction?correctionId=' +
                      r.correctionId,
                  ),
                );
                return label(d) + ' · unverified copy';
              }),
          );
          b.disabled =
            c.decision === d ||
            (d === 'ACCEPT' && c.reasons.includes('UNTRUSTED_CONTENT'));
          bar.append(b);
        }
        row.append(bar);
        container.append(row);
      }
    }
    const unresolved = (r.unresolvedIssues ?? []).filter(
      (i) =>
        !i.changeId ||
        !changes.find((c) => c.changeId === i.changeId)?.decision,
    );
    container.append(
      detail('Review warnings · ' + unresolved.length, issues(unresolved)),
      terms(r.review?.medicalTerms ?? r.medicalTerms ?? []),
    );
    results.replaceChildren(container);
  }
  function loadCorrection(cid) {
    return run('Saved AI correction', 'PostgreSQL', async () => {
      const r = await request(
        base + 'transcription-correction?correctionId=' + cid,
      );
      renderCorrection(r);
      return 'Stored result';
    });
  }
  function correct(ai) {
    if (
      ai &&
      !confirm(
        'I confirm this is synthetic text and consent to send it to OpenAI for correction. Charges may apply.',
      )
    )
      return;
    return run(
      ai ? 'AI correction' : 'Rule-based corrections',
      ai ? data.correction.model : 'Local rules',
      async () => {
        let r = await request(base + 'transcription-correction', 'POST', {
          ...sourceBody(),
          ai,
          consent: ai,
        });
        if (ai)
          r = await poll(
            r,
            base + 'transcription-correction?correctionId=' + r.correctionId,
          );
        await reload();
        render();
        renderCorrection(r);
        return (
          (r.cached ? 'Cached · ' : '') +
          (r.changes?.length ?? 0) +
          (ai ? ' edits · review required' : ' rules applied · no API request')
        );
      },
    );
  }

  function accuracy() {
    const candidates = versions().filter(
      (v) => v.kind !== 'HUMAN_VERIFIED' && v.text,
    );
    const reference = versions().find((v) => v.kind === 'HUMAN_VERIFIED');
    const candidate = select(
      'Candidate version',
      candidates,
      candidates.find((v) => v.kind === 'REVIEWED' || v.kind === 'AI_CORRECTED')
        ?.id ?? sourceId,
    );
    const baseline = select(
      'Baseline version',
      versions().filter((v) => v.text),
      reference?.id ??
        versions().find((v) => v.id !== candidate.value && v.text)?.id,
    );
    const note = el('p', '', 'draft-notice');
    const compare = btn(
      'Compare',
      () =>
        void run('Accuracy comparison', 'Local alignment', async () => {
          const r = await request(base + 'transcription-accuracy', 'POST', {
            baselineId: baseline.value,
            candidateId: candidate.value,
          });
          const left = selected(baseline.value),
            right = selected(candidate.value);
          results.replaceChildren(
            cards({
              similarity: pct(r.similarity),
              changed: r.changed,
              added: r.added,
              removed: r.removed,
              unresolved: r.unresolvedDiscrepancies,
            }),
            el(
              'p',
              r.reviewRequired
                ? 'Review required · similarity is based on word edit distance.'
                : 'No discrepancies detected.',
            ),
            comparison(
              left.text,
              right.text,
              title(left),
              title(right),
              r.differences,
            ),
          );
          if (r.metrics) {
            const m = r.metrics;
            results.append(
              el('h4', 'Verified reference metrics'),
              cards({
                WER: pct(m.wer),
                CER: pct(m.cer),
                polarityFlips: m.contextPreservation.polarityFlips,
              }),
            );
            const graph = el('div', '', 'recognition');
            for (const [k, v] of Object.entries(m.recognition)) {
              const bar = el('meter');
              bar.max = 1;
              bar.setAttribute('aria-label', label(k));
              if (v) bar.value = v.rate;
              graph.append(
                group(
                  el('span', label(k)),
                  v ? bar : el('span', 'No reference terms'),
                  el('strong', pct(v?.rate)),
                ),
              );
            }
            results.append(
              graph,
              el(
                'p',
                'Recognition is recall of labeled phrases or detected reference terms. A dash means there was no measurable reference.',
              ),
            );
          } else
            results.append(
              el(
                'p',
                'Reference transcript required · similarity only',
                'draft-notice',
              ),
            );
          results.append(
            detail(
              'Unresolved discrepancies · ' + r.differences.length,
              table(
                ['Operation', 'Baseline', 'Candidate', 'Check'],
                r.differences.map((d) => [
                  label(d.type),
                  d.before?.value,
                  d.after?.value,
                  d.tags.map(label).join(', '),
                ]),
              ),
            ),
            el('h4', 'Medical information comparison'),
            table(
              ['Type', 'Baseline', 'Candidate'],
              [
                ...new Set(
                  [...r.medical.baseline, ...r.medical.candidate].map(
                    (e) => e.type,
                  ),
                ),
              ].map((type) => [
                label(type),
                ...Object.values(r.medical).map((rows) =>
                  rows
                    .filter((e) => e.type === type)
                    .map((e) => (e.negated ? 'No · ' : '') + e.text)
                    .join(', '),
                ),
              ]),
            ),
            costs(r),
          );
          return r.verified
            ? 'Compared with verified reference'
            : 'Similarity only';
        }),
      'analysis-primary',
    );
    function sync() {
      results.replaceChildren();
      note.textContent =
        selected(baseline.value)?.kind === 'HUMAN_VERIFIED'
          ? 'Human-verified reference selected · exact phrase labels are used when supplied.'
          : 'Reference transcript required · similarity alone cannot measure accuracy.';
      compare.disabled =
        !candidate.value ||
        !baseline.value ||
        candidate.value === baseline.value;
      if (compare.disabled)
        note.textContent +=
          ' Choose two distinct versions or save a reference first.';
    }
    baseline.onchange = candidate.onchange = sync;
    sync();
    const text = el('textarea');
    text.value = reference?.text ?? source()?.text ?? '';
    text.setAttribute('aria-label', 'Reference transcript');
    text.rows = 6;
    const labels = {};
    const fields = el('div', '', 'annotation-fields');
    for (const k of [
      'patientName',
      'medication',
      'investigation',
      'number',
      'dateDuration',
      'followUp',
      'negation',
    ]) {
      const input = el('input');
      input.placeholder = 'Exact phrase';
      input.value = reference?.annotations?.[k]?.join('|') ?? '';
      const field = el('label', label(k));
      field.append(input);
      fields.append(field);
      labels[k] = input;
    }
    const checked = el('input');
    checked.type = 'checkbox';
    const consent = el('label');
    consent.append(
      checked,
      document.createTextNode(
        ' I listened to the complete recording and verified this reference.',
      ),
    );
    const save = btn(
      'Save verified reference',
      () =>
        void run('Reference saved', 'PostgreSQL', async () => {
          if (!checked.checked) throw Error('Confirm verification first.');
          const annotations = Object.fromEntries(
            Object.entries(labels)
              .filter(([, i]) => i.value.trim())
              .map(([k, i]) => [
                k,
                i.value
                  .split('|')
                  .map((x) => x.trim())
                  .filter(Boolean),
              ]),
          );
          await request(base + 'transcriptions/verify', 'POST', {
            confirmed: true,
            text: text.value,
            annotations,
          });
          await reload();
          render();
          item.dispatchEvent(new Event('sources-changed'));
          return 'Human-verified version saved.';
        }),
      'analysis-primary',
    );
    const reset = () => {
      checked.checked = false;
    };
    text.oninput = fields.oninput = reset;
    const edit = detail(
      'Reference transcript editor',
      text,
      el(
        'p',
        'Optional reference quotes · separate phrases with |. Label names and dates for accurate matching.',
      ),
      fields,
      consent,
      group(save),
    );
    edit.open = !reference;
    tools.append(
      group(
        el('span', 'Baseline'),
        baseline,
        el('span', 'Candidate'),
        candidate,
        compare,
      ),
      note,
      edit,
    );
  }
  function trial() {
    const options = versions().filter(
      (v) => v.kind !== 'RULES' && v.status === 'COMPLETED' && v.text,
    );
    if (!options.length) {
      tools.append(el('p', 'A complete transcript is required.'));
      return;
    }
    const picker = select(
      'Report source',
      options,
      options.find((v) => v.kind === 'HUMAN_VERIFIED')?.id ?? sourceId,
    );
    const actions = el('div');
    tools.append(group(el('span', 'Report source'), picker), actions);
    const load = () =>
      void run('Report input', 'PostgreSQL', async () => {
        const v = selected(picker.value);
        actions.replaceChildren();
        content.replaceChildren();
        results.replaceChildren();
        const source = { source: v.kind, transcriptionId: v.id };
        const input = await request(
          base + 'report-trial/input?' + new URLSearchParams(source),
        );
        const cfg = input.trial;
        const generate = btn(
          'Generate Trial Report',
          () => void start(false),
          'analysis-primary',
        );
        const regenerate = btn('Regenerate Report', () => void start(true));
        const versionsButton = btn(
          'View Report Versions',
          () => void run('Report versions', 'PostgreSQL', () => latest(true)),
        );
        generate.disabled = !cfg.enabled || !input.finalized;
        regenerate.disabled = true;
        const history = el('div');
        actions.append(
          group(generate, regenerate, versionsButton),
          el(
            'p',
            cfg.model +
              ' · ' +
              (!cfg.enabled
                ? 'Report generation is off. Set MEDICAL_REPORT_TRIAL_ENABLED=true in the local development .env and restart the server.'
                : cfg.maxReservedUsd == null
                  ? 'Cost unavailable'
                  : 'Estimated reservation $' +
                    cfg.maxReservedUsd.toFixed(4) +
                    ' per attempt'),
          ),
          history,
        );
        content.append(transcriptColumns(input), extracted(input));
        if (input.warnings.length)
          content.append(
            el('p', input.warnings.map(label).join(' · '), 'draft-notice'),
          );
        async function latest(list = false) {
          let saved;
          try {
            saved = await request(
              base + 'report-trial?transcriptionId=' + v.id,
            );
          } catch (e) {
            if (e.status !== 404) throw e;
            history.textContent =
              cfg.enabled && input.finalized
                ? 'Choose Generate Trial Report to create the first draft for this transcript.'
                : 'No saved drafts for this transcript.';
            return 'No saved drafts for this transcript.';
          }
          if (list) {
            history.replaceChildren(
              ...saved.attempts.map((a) =>
                btn(
                  'Draft ' +
                    a.attempt +
                    ' · ' +
                    a.status +
                    ' · ' +
                    when(a.createdAt),
                  () =>
                    void run('Load draft', 'PostgreSQL', async () => {
                      const row = await request('/report-trials/' + a.trialId);
                      show(row);
                      return 'Attempt ' + row.attempt;
                    }),
                ),
              ),
            );
            const count = saved.attempts.length;
            return (
              count +
              (count === 1 ? ' saved attempt' : ' saved attempts') +
              ' for this transcript.'
            );
          }
          show(saved.latest);
        }
        function show(t) {
          if (t.source.transcriptionId !== v.id)
            throw Error('Report source mismatch.');
          results.replaceChildren();
          if (t.status !== 'COMPLETED') {
            results.append(
              el(
                'p',
                t.status +
                  ' · ' +
                  (t.errorCode ??
                    'Use View Report Versions to check progress.'),
                'draft-notice',
              ),
            );
            return;
          }
          regenerate.disabled = !cfg.enabled || !input.finalized;
          const edit = el('div');
          const json = el('pre', JSON.stringify(t, null, 2));
          json.hidden = true;
          const copy = btn(
            'Copy Report',
            () =>
              void run('Copy draft', 'Clipboard', async () => {
                await navigator.clipboard.writeText(t.reportText);
                return 'AI draft copied.';
              }),
          );
          const download = btn('Download JSON', () => {
            const link = el('a');
            link.href = URL.createObjectURL(
              new Blob([json.textContent], { type: 'application/json' }),
            );
            link.download = 'trial-' + t.trialId + '.json';
            link.click();
            setTimeout(() => URL.revokeObjectURL(link.href), 2000);
          });
          const change = btn('Edit Draft Report', () => {
            edit.replaceChildren(
              editor(t, (updated) => {
                show(updated);
                log(
                  'Draft edit saved',
                  'Completed',
                  'PostgreSQL',
                  'Version ' + updated.editVersion,
                  0,
                  updated.editedAt,
                );
              }),
            );
            edit.scrollIntoView({ block: 'nearest' });
          });
          results.append(
            el('p', t.banner, 'trial-banner'),
            el('h3', 'Clinical report · attempt ' + t.attempt),
            costs(t),
            group(
              change,
              btn('View JSON Response', () => {
                json.hidden = !json.hidden;
              }),
              copy,
              download,
            ),
            json,
            edit,
          );
          if (t.edited) results.append(editedView(t));
          results.append(
            detail(
              'Transcript used by this draft',
              transcriptColumns(t.transcript),
            ),
            clinical(t),
          );
          if (t.report.removedItems.length)
            results.append(
              detail(
                'Excluded unsupported output · ' + t.report.removedItems.length,
                table(
                  ['Section', 'Reason', 'Excluded text'],
                  t.report.removedItems.map((i) => [
                    i.section,
                    label(i.reason),
                    i.text,
                  ]),
                ),
              ),
            );
        }
        function start(regenerate) {
          if (
            !confirm(
              'I confirm this is synthetic test data. Send the selected transcript text to OpenAI to draft a report? Charges may apply, including retries.',
            )
          )
            return;
          return run('Report generation', cfg.model, async () => {
            const initial = await request(base + 'report-trial', 'POST', {
              ...source,
              consent: true,
              synthetic: true,
              regenerate,
            });
            const t = await poll(initial, '/report-trials/' + initial.trialId);
            show(t);
            item.dispatchEvent(new Event('sources-changed'));
            history.replaceChildren();
            if (!initial.cached) {
              if (t.validation)
                log(
                  'Report validation',
                  'Completed',
                  'Clinical checks',
                  t.report.counts.removed + ' excluded',
                  t.validation.durationMs,
                  t.validation.completedAt,
                );
              log(
                'Report saved',
                'Completed',
                'PostgreSQL',
                'Attempt ' + t.attempt + ' · total job time',
                t.processingDurationMs,
                t.updatedAt,
              );
            }
            return initial.cached
              ? 'Cached version · no additional request'
              : 'Draft saved · clinician review required';
          });
        }
        await latest();
        return title(v);
      });
    picker.onchange = load;
    load();
  }
}
