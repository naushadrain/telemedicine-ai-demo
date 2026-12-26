import { mountReview } from './clinical-review.js';
import {
  names,
  reportSettings,
  evidenceMessage,
  scribeError,
} from './scribe.js';
import { api, editor, editedView } from './report-trial.js';

const headings = [
  'Patient Information',
  'Chief Complaint',
  'History of Present Illness',
  'Past Medical History',
  'Surgical History',
  'Medication History',
  'Allergies',
  'Family History',
  'Social History',
  'Review of Systems',
  'Vital Signs',
  'Physical Examination',
  'Investigations Requested',
  'Investigation Results',
  'Clinical Assessment',
  'Diagnosis',
  'Prescription Draft',
  'Medical Advice',
  'Follow-up',
  'Review Required',
];
const tabs = [
  ['Overview', 0, 1, 2],
  ['Patient History', 3, 4, 5, 6, 7, 8, 9],
  ['Examination', 10, 11],
  ['Investigations', 12, 13],
  ['Diagnosis and Assessment', 14, 15],
  ['Prescription', 16],
  ['Advice and Follow-up', 17, 18],
  ['Review Warnings', 19],
  ['JSON Response'],
  ['Version History'],
];
const missing = 'Not documented';
const pending = (r) =>
  ['PROCESSING', 'PENDING', 'GENERATING'].includes(r?.status);
const date = (d) => (d ? new Date(d).toLocaleString() : missing);
const human = (s) =>
  typeof s === 'string' && /^[A-Z_]+$/.test(s) ? label(s.toLowerCase()) : s;
const label = (s) =>
  s
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replaceAll('_', ' ')
    .replace(/^./, (c) => c.toUpperCase());
const time = (ms) =>
  Math.floor(ms / 60000) +
  ':' +
  String(Math.floor(ms / 1000) % 60).padStart(2, '0') +
  '.' +
  String(ms % 1000).padStart(3, '0');
function node(tag, text = '', cls = '') {
  const n = document.createElement(tag);
  if (typeof text === 'object' && text !== null) n.append(value(text));
  else if (text !== '') n.textContent = text;
  if (cls) n.className = cls;
  return n;
}
function button(title, handler, disabled = false) {
  const b = node('button', title, 'secondary');
  b.type = 'button';
  b.disabled = disabled;
  b.onclick = handler;
  return b;
}
function value(data) {
  if (data == null || data === '') return node('span', missing, 'muted');
  if (typeof data !== 'object') return node('span', String(data));
  if (Array.isArray(data)) {
    const list = node('ul');
    for (const entry of data) {
      const li = node('li');
      li.append(value(entry));
      list.append(li);
    }
    return list.childElementCount ? list : value(null);
  }
  const list = node('dl', '', 'doc-values');
  for (const [k, v] of Object.entries(data)) {
    const part = node('div'),
      dd = node('dd');
    dd.append(
      value(
        [
          'verificationStatus',
          'label',
          'inferredSpeaker',
          'status',
          'source',
          'verification',
          'polarity',
          'speaker',
          'category',
        ].includes(k)
          ? human(v)
          : v,
      ),
    );
    part.append(node('dt', label(k)), dd);
    list.append(part);
  }
  return list.childElementCount ? list : value(null);
}

function clinicalRows(report) {
  if (report.clinicalSections) {
    const rows = report.clinicalSections.map((section) => section.items);
    const fields = report.report.patientInformation;
    rows[0] = [
      {
        details: Object.fromEntries(
          Object.entries(fields).map(([key, field]) => [
            key === 'consultationDateTime' ? 'Consultation time' : key,
            key === 'consultationDateTime' &&
            field.label === 'FROM_RECORDING_METADATA'
              ? date(field.value) + ' (recording metadata)'
              : field.value,
          ]),
        ),
        sourceRefs: [
          ...new Set(
            Object.values(fields).flatMap((field) => field.sourceRefs),
          ),
        ],
      },
    ];
    return rows;
  }
  const data = report.clinicalData ?? {};
  return Object.keys(names).map((key) => {
    if (key === 'patientInformation')
      return data[key]
        ? [
            {
              details: data[key],
              sourceSegmentIds: [
                ...new Set(Object.values(data.patientEvidence ?? {}).flat()),
              ],
            },
          ]
        : [];
    if (key === 'reviewRequired')
      return [...(data[key] ?? []), ...(data.warnings ?? [])];
    return data[key] ?? [];
  });
}
function evidence(fact, segments) {
  const refs = fact.sourceRefs ?? fact.sourceSegmentIds ?? [];
  if (!refs.length)
    return node('small', 'No linked transcript segment', 'muted');
  const box = node('details', '', 'doc-evidence');
  box.append(node('summary', 'Source evidence · ' + refs.length));
  refs.forEach((ref, i) => {
    const seg = segments.get(ref);
    const id = seg?.sourceSegmentId ?? fact.sourceSegmentIds?.[i] ?? ref;
    const stamp =
      seg?.startMs == null
        ? ''
        : ' · ' +
          time(seg.startMs) +
          (seg.endMs == null ? '' : ' – ' + time(seg.endMs));
    box.append(
      node('strong', 'Segment ' + id + stamp),
      node(
        'p',
        label(fact.verificationStatus ?? 'UNVERIFIED') +
          ' · Clinician verification required',
      ),
    );
    const original = seg?.original;
    const corrected = seg?.corrected ?? seg?.text;
    if (seg?.speaker)
      box.append(
        node('p', human(seg.speaker) + ' · ' + human(seg.speakerSource)),
      );
    box.append(
      node(
        'div',
        original ? 'Original transcript' : 'Source excerpt',
        'doc-key',
      ),
      node(
        'blockquote',
        original ||
          seg?.consolidated ||
          fact.evidence?.[i] ||
          fact.sourceText?.[i] ||
          missing,
      ),
    );
    if (corrected && corrected !== original)
      box.append(
        node('div', 'Corrected transcript', 'doc-key'),
        node('blockquote', corrected),
      );
    if (seg?.english && seg.english !== corrected)
      box.append(
        node('div', 'English translation · Unverified', 'doc-key'),
        node('blockquote', seg.english),
      );
    for (const item of seg?.suggestions ?? [])
      box.append(
        node(
          'p',
          'Review suggested correction · ' +
            item.original +
            ' → ' +
            item.replacement,
        ),
      );
  });
  return box;
}
function prescription(rows, segments) {
  const box = node('div', '', 'rx-scroll'),
    table = node('table'),
    header = table.createTHead().insertRow();
  box.tabIndex = 0;
  box.setAttribute('aria-label', 'Prescription draft table');
  for (const title of [
    'Medication name',
    'Strength',
    'Dosage',
    'Route',
    'Frequency',
    'Duration',
    'Special instructions',
    'Verification status',
  ]) {
    const th = node('th', title);
    th.scope = 'col';
    header.append(th);
  }
  const body = table.createTBody();
  for (const fact of rows) {
    const med = fact.details ?? fact;
    const tr = body.insertRow();
    const instructions = [med.timing, med.instructions].filter(Boolean);
    for (const field of [
      med.medicine ?? med.name,
      med.strength,
      med.dosage,
      med.route,
      med.frequency,
      med.duration,
      instructions.length ? instructions : null,
    ]) {
      const cell = tr.insertCell();
      cell.append(value(field));
      if (!field) cell.append(node('small', 'Verify', 'attention'));
    }
    tr.insertCell().append(
      node('strong', 'Clinician verification required', 'attention'),
      value(
        [fact.status, fact.polarity, fact.label, ...(fact.checks ?? [])].filter(
          Boolean,
        ),
      ),
    );
    [...tr.cells].forEach((cell, i) => {
      cell.dataset.column = header.cells[i].textContent;
    });
    const source = body.insertRow().insertCell();
    source.colSpan = 8;
    if (fact.text) source.append(node('p', fact.text));
    if (fact.note) source.append(node('p', fact.note, 'attention'));
    source.append(evidence(fact, segments));
  }
  box.append(table);
  return box;
}
function section(index, rows, segments) {
  const panel = node('section', '', 'doc-section');
  panel.append(node('h3', headings[index]));
  if (!rows.length) panel.append(value(null));
  else if (index === 16) panel.append(prescription(rows, segments));
  else
    for (const fact of rows) {
      const entry = node('div', '', 'doc-entry');
      if (fact.evidenceIssue)
        entry.append(
          node('strong', evidenceMessage(fact.evidenceIssue), 'attention'),
        );
      if (fact.value || fact.text)
        entry.append(node('strong', fact.value ?? fact.text));
      const {
        sourceRefs,
        sourceSegmentIds,
        sourceText,
        evidence: quotes,
        id,
        value: summary,
        text,
        details,
        reviewRequired,
        ...fields
      } = fact;
      const metadata = Object.fromEntries(
        Object.entries(fields).filter(
          ([, v]) => v != null && (!Array.isArray(v) || v.length),
        ),
      );
      delete metadata.modelLabel;
      if (fact.evidenceIssue) {
        delete metadata.reason;
        delete metadata.evidenceIssue;
      }
      if (metadata.inferredSpeaker) delete metadata.speaker;
      if (details) entry.append(value(details));
      if (Object.keys(metadata).length) entry.append(value(metadata));
      if (index !== 0 || fact.sourceRefs?.length)
        entry.append(evidence(fact, segments));
      panel.append(entry);
    }
  return panel;
}
async function optional(path) {
  try {
    return await api(path);
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
}
function download(report) {
  const link = node('a');
  link.href = URL.createObjectURL(
    new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }),
  );
  link.download =
    'clinical-draft-v' + (report.attempt ?? report.version) + '.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}

export function reportControls(row, item, controls, more, badge, tools) {
  const base = '/recordings/' + row.id + '/';
  const primary = button(
    'Generate Medical Report',
    () => openDialog(current ? 'view' : 'generate'),
    true,
  );
  primary.className = 'secondary report-primary';
  const regenerate = button(
    'Regenerate Medical Report',
    () => openDialog('regenerate'),
    true,
  );
  const versions = button(
    'View Report Versions',
    () => openDialog('versions'),
    true,
  );
  controls.append(primary);
  more.append(regenerate, versions);
  let config,
    options,
    current,
    serial = 0;
  const finalized = () => options.status === 'COMPLETED';
  const realtime = () => row.transcriptStatus === 'COMPLETED';
  const available = () =>
    finalized() &&
    ((config.trial &&
      (realtime() || options.passes.some((p) => p.status === 'COMPLETED'))) ||
      (config.scribe && realtime()));
  const canRepeat = (r) => {
    if (
      !available() ||
      pending(r) ||
      pending(options.live) ||
      pending(options.trial)
    )
      return false;
    if (!r.sourceId && !r.trialId) return config.scribe && realtime();
    if (!config.trial) return false;
    const kind = r.sourceKind ?? r.source?.kind;
    if (kind === 'REALTIME') return realtime();
    if (['FULL_AUDIO', 'HUMAN_VERIFIED'].includes(kind))
      return options.passes.some(
        (p) =>
          p.id === (r.sourceId ?? r.source.transcriptionId) &&
          p.status === 'COMPLETED',
      );
    return true;
  };
  async function refresh() {
    const token = ++serial;
    try {
      const result = await Promise.all([
        reportSettings(),
        api(base + 'report-options'),
      ]);
      if (token !== serial || !item.isConnected) return;
      [config, options] = result;
      if (options.recordingId !== row.id) throw Error();
      const { trial, live, passes } = options;
      current = [trial, live]
        .filter(Boolean)
        .sort(
          (a, b) =>
            Date.parse(b.updatedAt ?? b.createdAt) -
            Date.parse(a.updatedAt ?? a.createdAt),
        )[0];
      const full = passes.some(
        (p) => p.kind === 'FULL_AUDIO' && p.status === 'COMPLETED',
      );
      if (tools.full) {
        tools.full.disabled =
          !config.fullAudio ||
          !finalized() ||
          passes.some((p) => pending(p) || p.status === 'QUEUED');
        tools.view.disabled = !passes.length;
        const transcript = controls.querySelector('.view-transcript');
        if (!row.transcriptAvailable && transcript) {
          transcript.disabled = !passes.some((p) => p.status === 'COMPLETED');
          transcript.onclick = () => tools.view.click();
        }
        tools.full.title = config.fullAudio
          ? ''
          : 'Full audio transcription is disabled in server settings.';
        tools.compare.disabled = !(config.comparison && full && realtime());
        tools.verify.disabled = !finalized();
      }
      if (tools.analyze)
        tools.analyze.disabled = !passes.length && !row.transcriptAvailable;
      primary.textContent = current
        ? 'View Medical Report'
        : 'Generate Medical Report';
      primary.disabled = !current && !available();
      versions.disabled = !current;
      regenerate.disabled = !current || !canRepeat(current);
      const message = current
        ? pending(current)
          ? 'Analyzing'
          : ['COMPLETED', 'DRAFT'].includes(current.status)
            ? 'Draft · review required'
            : current.status === 'PARTIAL'
              ? 'Partial draft · review required'
              : human(current.status)
        : !finalized()
          ? 'Recording incomplete'
          : available()
            ? 'Ready'
            : config.trial || config.scribe
              ? 'Final transcript required'
              : 'Disabled';
      badge.textContent = 'Report · ' + message;
      badge.className =
        'record-status ' +
        (message === 'Ready'
          ? 'good'
          : message.toLowerCase().includes('draft')
            ? 'review'
            : '');
      const reportId = current?.reportId ?? current?.id;
      if (
        reportId &&
        ['DRAFT', 'COMPLETED', 'PARTIAL'].includes(current.status)
      ) {
        try {
          const state = await api(
            '/api/clinical-reports/' + reportId + '?summary=true',
          );
          if (
            token === serial &&
            item.isConnected &&
            state.sourceVersion === (current.attempt ?? current.version)
          ) {
            badge.textContent =
              'Report · ' +
              (state.reviewStatus === 'APPROVED'
                ? 'Approved' +
                  (state.identityKind === 'LOCAL_SIMULATION'
                    ? ' (simulation)'
                    : '')
                : human(state.reviewStatus)) +
              ' · r' +
              state.reportVersion;
            badge.className =
              'record-status ' +
              (state.reviewStatus === 'APPROVED' ? 'good' : 'review');
          }
        } catch {
          /* The existing draft viewer also works before migration. */
        }
      }
    } catch {
      badge.textContent = 'Report status unavailable · Refresh recordings';
      primary.disabled = regenerate.disabled = versions.disabled = true;
    }
  }
  item.addEventListener?.('sources-changed', refresh);
  void refresh();

  function openDialog(action) {
    const dialog = node('dialog', '', 'report-dialog');
    dialog.setAttribute('aria-label', 'Medical Report Preview');
    const top = node('div', '', 'doc-top'),
      head = node('div'),
      body = node('div', '', 'doc-body');
    const feedback = node('p', '', 'doc-feedback');
    feedback.setAttribute('role', 'status');
    const close = button('Close preview', () => dialog.close());
    const player = item.querySelector('.review-player'),
      anchor = document.createComment('player');
    if (player) {
      player.before(anchor);
      top.append(player);
    }
    top.prepend(node('h2', 'Medical Report Preview'));
    top.append(close);
    const notice = node(
      'p',
      'Unapproved AI draft · Clinician verification required · Synthetic data only',
      'doc-notice',
    );
    dialog.append(top, notice, feedback, head, body);
    item.append(dialog);
    dialog.onclose = () => {
      if (player) anchor.replaceWith(player);
      dialog.remove();
      void refresh();
    };
    dialog.showModal();
    let busy = false;
    async function task(message, fn) {
      if (busy || !dialog.open) return;
      busy = true;
      feedback.textContent = message;
      feedback.className = 'doc-feedback loading';
      head.inert = body.inert = true;
      try {
        const result = await fn();
        feedback.textContent = typeof result === 'string' ? result : '';
      } catch (e) {
        feedback.className = 'doc-feedback play-error';
        feedback.textContent =
          e.message || 'Report unavailable. Reopen the preview to retry.';
      } finally {
        busy = false;
        feedback.classList.remove('loading');
        head.inert = body.inert = false;
      }
    }
    const livePath = base + 'report';
    const trialPath = (id) => '/report-trials/' + id;
    const readCurrent = () =>
      current.sourceId ? api(trialPath(current.id)) : api(livePath);
    async function waitForDraft(report) {
      for (let i = 0; pending(report) && i < 180 && dialog.open; i++) {
        feedback.textContent = 'Analyzing · Waiting for the saved draft…';
        await new Promise((resolve) => setTimeout(resolve, 1500));
        if (!dialog.open) return;
        report = await api(
          report.trialId ? trialPath(report.trialId) : livePath,
        );
      }
      if (!dialog.open) return;
      await refresh();
      if (pending(report))
        throw Error(
          'Still analyzing. Reopen the report later to check progress.',
        );
      await display(report);
    }
    async function generate(previous) {
      const trial = previous ? !!previous.trialId : config.trial;
      const regenerate = !!previous;
      const title = regenerate
        ? 'Regenerate Medical Report'
        : 'Generate Medical Report';
      const model = trial ? config.trialModel : config.scribeModel;
      const sources = trial
        ? (await api(base + 'transcript-versions')).versions.filter(
            (v) =>
              v.kind !== 'RULES' && v.status === 'COMPLETED' && v.text.trim(),
          )
        : [];
      const picker = node('select');
      picker.setAttribute('aria-label', 'Report transcript version');
      const preview = node('div', '', 'doc-source');
      const submit = button(title, () => {
        const selected = sources.find((v) => v.id === picker.value);
        if (
          !window.confirm(
            'I confirm this is synthetic test data and consent to sending the selected transcript' +
              (!trial ? ' and linked sources' : '') +
              ' to OpenAI and saving an unapproved draft. Charges may apply.',
          )
        )
          return;
        void task('Submitting report…', async () => {
          const result = trial
            ? await api(base + 'report-trial', 'POST', {
                source: selected.kind,
                transcriptionId: selected.id,
                synthetic: true,
                consent: true,
                regenerate,
              })
            : await api(
                previous
                  ? '/medical-reports/' + previous.reportId + '/regenerate'
                  : livePath,
                'POST',
                {
                  consent: true,
                  language: document.getElementById('scribe-language').value,
                },
              );
          submit.disabled = true;
          await waitForDraft(result);
        });
      });
      submit.classList.add('report-primary');
      if (trial) {
        for (const v of sources) {
          const option = node(
            'option',
            label(v.kind) +
              ' · ' +
              date(v.createdAt) +
              ' · ' +
              v.id.slice(0, 8),
          );
          option.value = v.id;
          picker.append(option);
        }
        const preferred =
          previous?.source?.transcriptionId ??
          sources.find((v) => v.kind === 'HUMAN_VERIFIED')?.id ??
          sources[0]?.id;
        picker.value = preferred ?? '';
        picker.disabled = regenerate;
        const update = () => {
          const v = sources.find((v) => v.id === picker.value);
          preview.textContent =
            v?.text ?? 'The selected finalized transcript is unavailable.';
          submit.disabled = !v;
        };
        picker.onchange = update;
        update();
      } else preview.textContent = (await api(base + 'transcript')).fullText;
      head.replaceChildren(
        node('h3', title),
        node(
          'p',
          model +
            ' · ' +
            (regenerate
              ? 'Creates another billable version. Previous drafts remain available.'
              : 'Review the selected source before continuing.'),
        ),
      );
      body.replaceChildren(
        node('h4', trial ? 'Transcript version' : 'Saved realtime transcript'),
      );
      if (trial) body.append(picker);
      body.append(preview, submit);
    }
    async function history(container, page = 1) {
      const [saved, live] = await Promise.all([
        options.trial ? optional(base + 'report-trial') : null,
        options.live
          ? api(
              '/medical-reports/' +
                options.live.reportId +
                '/versions?page=' +
                page,
            )
          : null,
      ]);
      container.replaceChildren(node('h3', 'Version History'));
      const list = node('div', '', 'doc-list');
      for (const a of saved?.attempts ?? [])
        list.append(
          button(
            'Report v' +
              a.attempt +
              ' · ' +
              label(a.sourceKind) +
              ' · ' +
              a.status +
              ' · ' +
              date(a.createdAt) +
              (a.edited ? ' · Edited copy' : ''),
            () =>
              task('Loading version…', async () =>
                waitForDraft(await api(trialPath(a.trialId))),
              ),
          ),
        );
      for (const v of live?.items ?? [])
        list.append(
          button(
            'Live scribe v' +
              v.version +
              ' · ' +
              v.status +
              ' · ' +
              date(v.createdAt),
            () => task('Loading version…', () => display(v)),
          ),
        );
      if (page > 1)
        list.append(
          button('Newer live versions', () =>
            task('Loading…', () => history(container, page - 1)),
          ),
        );
      if (live && page * live.limit < live.total)
        list.append(
          button('Older live versions', () =>
            task('Loading…', () => history(container, page + 1)),
          ),
        );
      if (options.live?.version === 0)
        list.append(
          button('Live scribe · ' + options.live.status, () =>
            task('Loading…', async () => waitForDraft(await api(livePath))),
          ),
        );
      if (!list.childElementCount)
        list.append(node('p', 'No saved versions yet.'));
      container.append(list);
    }

    async function display(report, initial = 'Overview') {
      if (report.recordingId && report.recordingId !== row.id)
        throw Error('Recording mismatch.');
      const trial = !!report.trialId;
      const version = report.attempt ?? report.version;
      const segments = new Map(),
        originals = [];
      if (trial && report.transcript) {
        originals.push(report.transcript.original);
        for (const seg of report.transcript.segments)
          segments.set(seg.ref, seg);
      } else if (report.clinicalData?.sourceSegments) {
        for (const seg of report.clinicalData.sourceSegments) {
          segments.set(seg.sourceSegmentId, seg);
          originals.push(seg.original);
        }
      } else if (!trial && report.clinicalData) {
        for (const id of report.recordingIds ?? [row.id]) {
          const t = await optional('/recordings/' + id + '/transcript');
          if (!t) continue;
          originals.push(t.fullText);
          for (const seg of t.segments)
            segments.set(seg.id, {
              original: seg.text,
              startMs: seg.startTimeMs,
              endMs: seg.endTimeMs,
            });
        }
      }
      const rows = clinicalRows(report);
      const tools = node('div', '', 'doc-tools'),
        nav = node('nav', '', 'doc-tabs');
      nav.setAttribute('aria-label', 'Report sections');
      const title = node('h3', 'Clinical consultation report · v' + version);
      const info = value({
        consultationID: row.consultationId ?? report.consultationId,
        recording: date(row.startedAt),
        duration: time(row.durationMs),
        generated: date(
          report.validation?.completedAt ??
            (trial ? report.createdAt : (report.updatedAt ?? report.createdAt)),
        ),
        model: report.model,
        reportLanguage:
          (report.clinicalData ?? report.report)?.reportLanguage === 'en'
            ? 'English'
            : (report.clinicalData?.language ?? null),
        detectedLanguages: (
          report.clinicalData ?? report.report
        )?.detectedLanguages?.join(', '),
        source: trial ? human(report.source.kind) : 'Live scribe',
        status: report.status === 'COMPLETED' ? 'Draft' : report.status,
        verification: report.reviewStatus ?? 'REQUIRED',
      });
      const hasDraft = !!(report.clinicalData || report.report);
      const metadata = node('details', '', 'cr-meta');
      metadata.append(
        node('summary', 'Consultation and generation details'),
        info,
      );
      head.replaceChildren(title, metadata);
      if (report.status === 'PARTIAL')
        head.append(
          node(
            'p',
            'Partial draft. Check Review Warnings, the original transcript and earlier versions. Missing details must be verified.',
            'doc-notice',
          ),
        );
      if (!hasDraft || report.errorCode)
        head.append(
          node(
            'p',
            'Generation ' +
              report.status +
              ' · ' +
              (report.errorCode === 'UNSUPPORTED_EVIDENCE'
                ? scribeError(report.errorCode)
                : (report.errorCode ?? 'No saved draft for this attempt.') +
                  ' Check version history for earlier drafts.') +
              (hasDraft ? ' The content below is the last saved version.' : ''),
            'play-error',
          ),
        );
      if (report.edited)
        tools.append(button('View edited copy', () => select('Edited copy')));
      tools.append(
        button(
          'View original transcript',
          () => select('Original transcript'),
          !originals.length,
        ),
        button(
          'View source evidence',
          () => select('Source evidence'),
          !hasDraft,
        ),
        button(
          'Copy report',
          () =>
            task('Copying…', async () => {
              await navigator.clipboard.writeText(
                report.reportText ??
                  JSON.stringify(
                    {
                      status: 'Unapproved draft',
                      reviewStatus: report.reviewStatus,
                      clinicalData: report.clinicalData,
                    },
                    null,
                    2,
                  ),
              );
              return 'Draft copied.';
            }),
          !hasDraft,
        ),
        button('Download report JSON', () => download(report)),
      );
      if (trial && report.status === 'COMPLETED')
        tools.append(button('Edit draft report', () => select('Edit draft')));
      tools.append(
        button(
          'Regenerate report',
          () => task('Checking source…', () => generate(report)),
          !canRepeat(report),
        ),
      );
      if (!trial && config.trial && available())
        tools.append(
          button('Generate from saved transcript', () =>
            task('Checking source…', () => generate()),
          ),
        );
      for (const [name] of tabs) nav.append(button(name, () => select(name)));
      notice.classList.remove('cr-approved');
      notice.textContent =
        'Unapproved AI draft · Clinician verification required · Synthetic data only';
      const review = hasDraft
        ? await mountReview({
            report,
            version,
            dialog,
            head,
            notice,
            tools,
            info,
            refresh: () => {
              select('Overview');
              dialog.scrollTop = 0;
            },
          })
        : null;
      head.append(tools, nav);
      function select(name) {
        body.replaceChildren();
        for (const b of nav.children)
          b.setAttribute('aria-pressed', String(b.textContent === name));
        if (name === 'Version History')
          return void task('Loading versions…', () => history(body));
        if (name === 'Original transcript') {
          body.append(node('h3', name));
          for (const text of originals)
            body.append(node('p', text || missing, 'doc-source'));
          if (
            trial &&
            report.transcript.corrected !== report.transcript.original
          )
            body.append(
              node('h3', 'Corrected transcript'),
              node('p', report.transcript.corrected, 'doc-source'),
            );
          if (!trial && report.clinicalData?.sourceSegments)
            body.append(
              node('h3', 'Corrected transcript'),
              node(
                'p',
                report.clinicalData.sourceSegments
                  .map((s) => s.corrected)
                  .join('\n'),
                'doc-source',
              ),
            );
          if ((report.clinicalData ?? report.report)?.reportLanguage === 'en') {
            body.append(node('h3', 'English translation · Unverified'));
            for (const seg of segments.values())
              body.append(
                node(
                  'p',
                  human(seg.speaker) +
                    ' · ' +
                    (seg.english ??
                      'Translation unavailable. Review original evidence.'),
                  'doc-source',
                ),
              );
          }
        } else if (name === 'Source evidence') {
          body.append(node('h3', name));
          if (review?.data.reportVersion)
            body.append(
              node(
                'p',
                'Original AI draft evidence · Consult Review History for doctor changes.',
                'muted',
              ),
            );
          rows.forEach((facts, i) => {
            if (facts.length) body.append(section(i, facts, segments));
          });
          if (!rows.some((f) => f.length)) body.append(value(null));
        } else if (name === 'JSON Response')
          body.append(node('pre', JSON.stringify(report, null, 2)));
        else if (name === 'Edited copy') body.append(editedView(report));
        else if (name === 'Edit draft')
          body.append(
            editor(
              report,
              (updated) =>
                void task('Loading saved copy…', () =>
                  display(updated, 'Edited copy'),
                ),
            ),
          );
        else {
          const [, ...indices] = tabs.find((t) => t[0] === name);
          if (!hasDraft) {
            body.append(node('p', 'No clinical data for this attempt.'));
            return;
          }
          if (review?.render(body, indices)) {
            body.scrollTop = 0;
            return;
          }
          if (name === 'Overview')
            body.append(
              node(
                'p',
                'AI draft · ' +
                  rows.filter((r) => r.length).length +
                  ' of 20 sections populated · ' +
                  rows[19].length +
                  (rows[19].length === 1 ? ' review item' : ' review items'),
                'doc-key',
              ),
            );
          for (const i of indices) body.append(section(i, rows[i], segments));
          if (name === 'Review Warnings' && report.report?.removedItems?.length)
            body.append(
              node('h4', 'Excluded from draft · Unsupported items'),
              value(report.report.removedItems),
            );
        }
        body.scrollTop = 0;
      }
      select(initial);
      dialog.scrollTop = 0;
    }
    void task('Loading report…', async () => {
      if (action === 'generate') return generate();
      if (action === 'versions') return history(body);
      const record = await readCurrent();
      if (action === 'regenerate') return generate(record);
      return waitForDraft(record);
    });
  }
}
