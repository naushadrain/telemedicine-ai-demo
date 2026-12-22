const notice =
  'AI-generated clinical draft. Requires clinician review. Not a finalized medical record or prescription.';
const names = {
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
const nepaliFields = {
  patientId: 'बिरामी परिचय',
  doctorId: 'चिकित्सक परिचय',
  consultationId: 'परामर्श परिचय',
  consultationDate: 'परामर्श मिति',
  age: 'उमेर',
  gender: 'लिङ्ग',
  name: 'नाम',
  description: 'विवरण',
  secondary: 'अन्य गुनासो',
  duration: 'अवधि',
  reason: 'कारण',
  onset: 'सुरुवात',
  location: 'स्थान',
  severity: 'गम्भीरता',
  character: 'प्रकृति',
  frequency: 'आवृत्ति',
  associatedSymptoms: 'सम्बन्धित लक्षण',
  aggravatingFactors: 'बढाउने कारक',
  relievingFactors: 'कम गर्ने कारक',
  progression: 'प्रगति',
  disease: 'रोग',
  chronicCondition: 'दीर्घकालीन अवस्था',
  hospitalization: 'अस्पताल भर्ना',
  previousTreatment: 'अघिल्लो उपचार',
  surgery: 'शल्यक्रिया',
  date: 'मिति',
  currentMedication: 'हालको औषधि',
  previousMedication: 'अघिल्लो औषधि',
  dosage: 'मात्रा',
  adherence: 'पालना',
  medicationUse: 'औषधि प्रयोग',
  medication: 'औषधि',
  food: 'खाना',
  other: 'अन्य',
  reaction: 'प्रतिक्रिया',
  allergyHistory: 'एलर्जीको इतिहास',
  hereditaryCondition: 'वंशानुगत अवस्था',
  smoking: 'धूम्रपान',
  alcohol: 'मदिरा',
  diet: 'आहार',
  exercise: 'व्यायाम',
  occupation: 'पेशा',
  lifestyle: 'जीवनशैली',
  symptom: 'लक्षण',
  bloodPressure: 'रक्तचाप',
  heartRate: 'मुटुको चाल',
  temperature: 'तापक्रम',
  respiratoryRate: 'श्वास दर',
  oxygenSaturation: 'अक्सिजन स्तर',
  height: 'उचाइ',
  weight: 'तौल',
  bmi: 'बीएमआई',
  appearance: 'सामान्य अवस्था',
  finding: 'निष्कर्ष',
  system: 'प्रणाली',
  observation: 'अवलोकन',
  laboratory: 'प्रयोगशाला',
  imaging: 'इमेजिङ',
  procedure: 'प्रक्रिया',
  result: 'नतिजा',
  unit: 'एकाइ',
  referenceRange: 'सन्दर्भ दायरा',
  interpretation: 'व्याख्या',
  assessment: 'मूल्याङ्कन',
  differential: 'सम्भावित निदान',
  uncertainty: 'अनिश्चितता',
  strength: 'शक्ति',
  route: 'प्रयोग विधि',
  timing: 'समय',
  instructions: 'निर्देशन',
  hydration: 'तरल पदार्थ',
  rest: 'आराम',
  investigations: 'जाँच',
  returnPrecautions: 'फर्कनुपर्ने अवस्था',
  unclearMedication: 'अस्पष्ट औषधि',
  missingDose: 'मात्रा खुलाइएको छैन',
  missingFrequency: 'आवृत्ति खुलाइएको छैन',
  ambiguousDiagnosis: 'अस्पष्ट निदान',
  conflict: 'बाझिएको विवरण',
  uncertainSpeaker: 'वक्ता अस्पष्ट',
  incomplete: 'अपूर्ण',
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
function cards(root, language) {
  const bodies = {};
  root.replaceChildren();
  for (const [key, ne] of Object.entries(names)) {
    const box = node('details');
    const body = node('div', 'Not documented');
    box.append(node('summary', language === 'ne' ? ne : title(key)), body);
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
              (language === 'ne' ? (nepaliFields[k] ?? title(k)) : title(k)) +
                ' · ' +
                (v ?? 'Not documented'),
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
            warning.reason.replaceAll('_', ' ') +
            ' · ' +
            warning.sourceSegmentIds.join(', '),
          'draft-notice',
        ),
      );
    if (!body.childNodes.length) body.textContent = 'Not documented';
    body.parentElement.classList.toggle(
      'populated',
      !!(
        data?.length ||
        warnings.length ||
        (key === 'patientInformation' && data?.patientId)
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
        ' ms · Failed requests ' +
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
export function scribePanel(el) {
  const root = el('scribe-cards');
  if (!root || !document.createElement || !root.replaceChildren) return;
  const consent = el('scribe-consent'),
    language = el('scribe-language'),
    status = el('scribe-status'),
    metrics = el('scribe-metrics');
  let show = cards(root, language.value),
    version = 0,
    review = [],
    generation = 0;
  function report(kind, data) {
    if (data.version < version) return;
    version = data.version ?? version;
    if (kind === 'section-updated') {
      if (data.section === 'reviewRequired') review = data.data;
      show(data.section, data.data);
    } else if (kind === 'review-required') {
      show('reviewRequired', review, data.warnings);
    }
    status.textContent =
      'Analysis · ' +
      kind +
      ' ' +
      (data.code || '') +
      (data.warnings?.length
        ? ' · ' + data.warnings.length + ' review flags'
        : '');
    metrics.textContent = summary(data);
    if (kind === 'disconnected' || kind === 'saved') {
      const run = generation;
      async function refresh() {
        for (let i = 0; i < 45 && run === generation; i++) {
          const r = await request(
            '/recordings/' + data.recordingId + '/report',
          );
          if (run !== generation || r.version < version) return;
          if (r.clinicalData) fill(show, r.clinicalData);
          metrics.textContent = summary(r);
          if (!['PENDING', 'GENERATING'].includes(r.status)) {
            status.textContent =
              'Analysis · ' +
              r.status +
              ' · ' +
              (r.clinicalData?.warnings.length ?? 0) +
              ' review flags · Retrieved from database ' +
              (r.errorCode ?? '');
            return;
          }
          await new Promise((resolve) => setTimeout(resolve, 2000));
        }
      }
      void refresh().catch(() => {
        if (run === generation)
          status.textContent +=
            ' · Refresh recording history to check persistence.';
      });
    }
  }
  return {
    start() {
      generation++;
      review = [];
      version = 0;
      show = cards(root, language.value);
      const selected = consent.checked && el('ai-consent').checked;
      status.textContent = selected
        ? 'Waiting for transcript'
        : consent.checked
          ? 'Live transcription required'
          : 'Analysis off';
      metrics.textContent = '';
      consent.disabled = language.disabled = true;
      return {
        scribeConsent: selected,
        reportLanguage: language.value,
        report,
      };
    },
    unlock() {
      consent.checked = false;
      consent.disabled = language.disabled = false;
    },
  };
}

export function reportControls(row, item, controls) {
  const body = node('div', null, 'report-history');
  item.append(body);
  let action = 0;
  const path = '/recordings/' + row.id + '/report';
  function button(label, fn, container = controls) {
    const b = node('button', label, 'secondary');
    b.onclick = async () => {
      b.disabled = true;
      try {
        await fn();
      } catch (e) {
        body.append(node('p', e.message || 'Request failed.'));
      } finally {
        b.disabled = false;
      }
    };
    container.append(b);
  }
  function render(data) {
    body.replaceChildren(
      node('p', notice, 'draft-notice'),
      node('p', summary(data) + ' ' + (data.errorCode ?? '')),
    );
    if (!data.clinicalData) return;
    const grid = node('div', null, 'clinical-grid');
    fill(cards(grid, data.clinicalData.language), data.clinicalData);
    const json = JSON.stringify({ ...data, notice }, null, 2);
    button(
      'Copy Report',
      async () => {
        await navigator.clipboard.writeText(json);
        body.append(node('p', 'Draft copied.'));
      },
      body,
    );
    button(
      'Download Report JSON',
      () => {
        const a = node('a');
        a.download = 'draft-v' + data.version + '.json';
        a.href = URL.createObjectURL(
          new Blob([json], { type: 'application/json' }),
        );
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      },
      body,
    );
    body.append(grid);
  }
  async function view(token) {
    for (let i = 0; i < 90 && token === action; i++) {
      const report = await request(path);
      if (token !== action) return;
      render(report);
      if (
        !['PENDING', 'GENERATING'].includes(report.status) ||
        !body.isConnected
      )
        return;
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
  async function generate(regenerate) {
    if (
      !window.confirm(
        'Send the saved synthetic transcript and any linked report sources to OpenAI and save an unapproved clinical draft? Charges may apply.',
      )
    )
      return;
    const token = ++action;
    const target = regenerate
      ? '/medical-reports/' + (await request(path)).reportId + '/regenerate'
      : path;
    await request(target, {
      consent: true,
      language: document.getElementById('scribe-language').value,
    });
    await view(token);
  }
  button('Generate Medical Report', () => generate(false));
  button('View Medical Report', () => view(++action));
  button('Regenerate Medical Report', () => generate(true));
  async function versions(page) {
    const token = ++action;
    const id = (await request(path)).reportId;
    const result = await request(
      '/medical-reports/' + id + '/versions?page=' + page,
    );
    if (token !== action) return;
    body.replaceChildren(node('p', notice, 'draft-notice'));
    for (const v of result.items)
      button('Version ' + v.version + ' · ' + v.status, () => render(v), body);
    if (page > 1) button('Newer', () => versions(page - 1), body);
    if (page * result.limit < result.total)
      button('Older', () => versions(page + 1), body);
  }
  button('View Report Versions', () => versions(1));
}
