export const names = {
  patientInformation: 'बिरामीको विवरण',
  chiefComplaint: 'मुख्य गुनासो',
  historyOfPresentIllness: 'हालको रोगको इतिहास',
  pastMedicalHistory: 'विगतको स्वास्थ्य इतिहास',
  surgicalHistory: 'शल्यक्रिया',
  medicationHistory: 'औषधिको इतिहास',
  allergies: 'एलर्जी',
  familyHistory: 'पारिवारिक इतिहास',
  socialHistory: 'सामाजिक इतिहास',
  reviewOfSystems: 'प्रणालीगत समीक्षा',
  vitalSigns: 'महत्त्वपूर्ण मापन',
  physicalExamination: 'शारीरिक परीक्षण',
  investigationsRequested: 'जाँच अनुरोध',
  investigationResults: 'जाँचको नतिजा',
  clinicalAssessment: 'चिकित्सकीय मूल्याङ्कन',
  diagnosis: 'निदान',
  prescription: 'औषधिको मस्यौदा',
  medicalAdvice: 'चिकित्सकीय सल्लाह',
  followUp: 'पुनः जाँच',
  reviewRequired: 'समीक्षा आवश्यक',
};
function node(tag, text, style) {
  const result = document.createElement(tag);
  result.textContent = text ?? '';
  result.className = style ?? '';
  return result;
}
function title(key) {
  return key.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());
}
export function evidenceMessage(issue) {
  switch (issue) {
    case 'UNKNOWN_SEGMENT':
      return 'Finding excluded. The cited segment was not in this transcript.';
    case 'EMPTY_FINDING':
      return 'Finding excluded. No supporting detail was provided.';
    case 'QUOTE_MISMATCH':
      return 'Finding excluded. A detail did not match the cited words or number exactly.';
    default:
      return 'The scribe could not verify a finding against the saved transcript.';
  }
}
export function scribeError(code) {
  if (code === 'UNSUPPORTED_EVIDENCE')
    return (
      evidenceMessage() +
      ' Check the original transcript and earlier versions. Regenerate only after review.'
    );
  return code || 'Check the saved transcript.';
}
function cards(root) {
  const bodies = {};
  root.replaceChildren();
  for (const key of Object.keys(names)) {
    const box = node('details');
    const body = node('div', 'Not documented');
    box.append(node('summary', title(key)), body);
    root.append(box);
    bodies[key] = body;
  }
  function show(key, data, warnings = []) {
    if (!Object.hasOwn(bodies, key)) return;
    const body = bodies[key];
    body.replaceChildren();
    for (const fact of Array.isArray(data) ? data : [{ details: data }]) {
      const line = node('div', null, 'clinical-item');
      if (fact.status)
        line.append(
          node(
            'strong',
            [
              fact.status,
              fact.polarity,
              fact.speaker + ' speaker',
              'Unverified',
            ].join(' · '),
          ),
        );
      for (const [k, v] of Object.entries(fact.details ?? {}))
        if (v != null || key === 'patientInformation')
          line.append(
            node(
              'p',
              title(k) +
                ' · ' +
                (v == null
                  ? 'Not documented'
                  : typeof v === 'object'
                    ? JSON.stringify(v)
                    : v),
            ),
          );
      fact.evidence?.forEach((text, i) =>
        line.append(
          node('blockquote', text),
          node('code', fact.sourceSegmentIds[i]),
        ),
      );
      body.append(line);
    }
    for (const warning of warnings)
      body.append(
        node(
          'p',
          title(warning.section) +
            ' · ' +
            (warning.evidenceIssue
              ? evidenceMessage(warning.evidenceIssue)
              : warning.reason.replaceAll('_', ' ')) +
            (warning.sourceSegmentIds.length
              ? ' · ' + warning.sourceSegmentIds.join(', ')
              : ''),
          'draft-notice',
        ),
      );
    if (!body.childNodes.length) body.textContent = 'Not documented';
    body.parentElement.classList.toggle(
      'populated',
      !!(
        data?.length ||
        warnings.length ||
        (key === 'patientInformation' &&
          Object.values(data ?? {}).some(Boolean))
      ),
    );
  }
  return show;
}
async function request(path, body) {
  const res = await fetch(path, {
    cache: 'no-store',
    signal: AbortSignal.timeout(20000),
    ...(body && {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  });
  if (!res.ok)
    throw new Error(
      {
        404: 'No report found.',
        409: 'Already generated or busy. View the current report.',
        503: 'Medical scribe disabled.',
        429: 'Please retry later.',
      }[res.status] || 'Report unavailable.',
    );
  return res.json();
}
function summary(data) {
  const m = data.metrics;
  return (
    'Report ' +
    (data.reportId ?? '') +
    ' ' +
    (data.status ?? '') +
    ' · v' +
    (data.version ?? 0) +
    ' · ' +
    new Date(
      data.updatedAt ?? data.createdAt ?? Date.now(),
    ).toLocaleTimeString() +
    (m
      ? ' · ' +
        m.processedSegments +
        ' segments · ' +
        m.requests +
        ' AI requests · Tokens in / out ' +
        m.inputTokens +
        ' / ' +
        m.outputTokens +
        ' · Queue ' +
        m.queueSize +
        ' · First update ' +
        (m.firstUpdateMs ?? '—') +
        ' ms · Final ' +
        (m.finalizationMs ?? '—') +
        ' ms · Provider failures ' +
        m.failedRequests +
        ' · Batch ' +
        m.batchMs +
        ' ms'
      : '')
  );
}
function fill(show, draft) {
  for (const key of Object.keys(names))
    show(key, draft[key] ?? [], key === 'reviewRequired' ? draft.warnings : []);
}
let configuration;
export function reportSettings() {
  return (configuration ??= request('/audio-test/settings/reports'));
}

export function scribePanel(el) {
  const root = el('scribe-cards');
  if (!root || !document.createElement || !root.replaceChildren) return;
  const consent = el('scribe-consent'),
    language = el('scribe-language'),
    status = el('scribe-status'),
    metrics = el('scribe-metrics'),
    help = el('scribe-help');
  let show = cards(root),
    generation = 0,
    locked = false,
    config;
  const state = (label, note) => {
    status.textContent = label + (note ? ' · ' + note : '');
    status.setAttribute?.('data-state', label.toLowerCase());
  };
  function ready() {
    if (!config || locked) return;
    if (!config.live) state('Disabled', config.reason);
    else
      state(
        'Ready',
        consent.checked && el('ai-consent').checked
          ? 'Waiting for recording'
          : 'Select both live transcription and scribe consent before recording.',
      );
  }
  function session(run) {
    let version = -1,
      reportId,
      recovering = false,
      done = false,
      review = [],
      warnings = [];
    const seen = new Set();
    async function recover(id) {
      if (recovering || !id) return;
      recovering = true;
      state('Analyzing', 'Checking the saved draft…');
      for (let i = 0; i < 80 && run === generation; i++) {
        try {
          const r = await request('/recordings/' + id + '/report');
          if (run !== generation || done) return;
          if ((!reportId || reportId === r.reportId) && r.version >= version) {
            version = r.version;
            if (r.clinicalData) fill(show, r.clinicalData);
            metrics.textContent = summary(r);
            if (!['PENDING', 'GENERATING'].includes(r.status)) {
              done = true;
              if (r.status === 'PARTIAL') {
                state(
                  'Partial',
                  'Saved for review. Check Review Required and the original transcript before using any finding.',
                );
                return;
              }
              state(
                r.status === 'DRAFT' ? 'Completed' : 'Failed',
                'Retrieved from database · ' +
                  r.status +
                  ' · ' +
                  (r.clinicalData?.warnings?.length ?? 0) +
                  ' review flags ' +
                  (r.errorCode ? scribeError(r.errorCode) : ''),
              );
              return;
            }
          }
        } catch {
          // A disconnect can precede the first committed report row.
          if (i >= 4) break;
        }
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
      if (run === generation && !done)
        state(
          'Failed',
          'Could not confirm the saved draft. Refresh recording history.',
        );
    }
    return (kind, data) => {
      if (
        run !== generation ||
        done ||
        (reportId && data.reportId && data.reportId !== reportId)
      )
        return;
      reportId ??= data.reportId;
      if (kind === 'disabled')
        return state('Disabled', 'Live scribe unavailable for this recording.');
      if (data.version < version) return;
      if (kind === 'saved' || kind === 'disconnected') {
        version = data.version ?? version;
        return void recover(data.recordingId);
      }
      if (data.version > version) {
        version = data.version;
        seen.clear();
      }
      const key = kind + '/' + (data.section ?? '');
      if (seen.has(key)) return;
      seen.add(key);
      if (kind === 'section-updated') {
        if (data.section === 'reviewRequired') review = data.data;
        show(
          data.section,
          data.data,
          data.section === 'reviewRequired' ? warnings : [],
        );
      } else if (kind === 'review-required') {
        warnings = data.warnings ?? [];
        show('reviewRequired', review, warnings);
      }
      metrics.textContent = summary(data);
      if (kind === 'failed') {
        done = true;
        state('Failed', scribeError(data.code));
      } else
        state(
          'Analyzing',
          kind === 'finalizing'
            ? 'Saving final draft…'
            : 'Draft v' +
                Math.max(0, version) +
                ' · ' +
                warnings.length +
                ' review flags',
        );
    };
  }
  return {
    async configure() {
      config = { live: false, reason: 'Analysis settings unavailable.' };
      try {
        config = await reportSettings();
        help.textContent = config.trial
          ? 'Saved reports are available separately in Recording history. Select a completed transcript to generate a draft.'
          : 'Live cards update only during a consented recording.';
        consent.disabled = locked || !config.live;
        consent.addEventListener('change', ready);
        el('ai-consent').addEventListener('change', ready);
        ready();
      } catch {
        consent.disabled = true;
        state('Failed', 'Could not load analysis settings. Refresh this page.');
      }
    },
    start() {
      locked = true;
      show = cards(root);
      const selected =
        !consent.disabled && consent.checked && el('ai-consent').checked;
      if (selected) state('Analyzing', 'Waiting for finalized speech…');
      else
        state(
          'Disabled',
          config?.reason ??
            'Live analysis was not selected for this recording.',
        );
      metrics.textContent = '';
      consent.disabled = language.disabled = true;
      return {
        scribeConsent: selected,
        reportLanguage: 'en',
        report: session(++generation),
      };
    },
    unlock() {
      locked = false;
      consent.checked = false;
      consent.disabled = config ? !config.live : false;
      language.disabled = true;
    },
  };
}
