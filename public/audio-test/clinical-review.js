// Doctor revisions are independent of immutable AI generations.
const missing = 'Not documented';
const label = (s) =>
  s
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replaceAll('_', ' ')
    .toLowerCase()
    .replace(/^./, (v) => v.toUpperCase());
const names = {
  phone: 'Phone number',
  instructions: 'Special instructions',
  name: 'Medicine name',
};
function caption(key, field) {
  if (key === 'prescription' && names[field]) return names[field];
  if (field === 'phone') return names.phone;
  if (key === 'followUp' && field === 'date') return 'Follow-up date';
  if (field === 'name' && key !== 'patientInformation')
    return 'Investigation name';
  return label(field);
}
function el(tag, text = '', cls = '') {
  const n = document.createElement(tag);
  n.textContent = text;
  if (cls) n.className = cls;
  return n;
}
function btn(text, fn, cls = '') {
  const b = el('button', text, 'secondary ' + cls);
  b.type = 'button';
  b.onclick = fn;
  return b;
}
function stamp(ms) {
  return (
    Math.floor(ms / 60000) +
    ':' +
    String(Math.floor(ms / 1000) % 60).padStart(2, '0') +
    '.' +
    String(ms % 1000).padStart(3, '0')
  );
}
async function call(path, method = 'GET', body) {
  const r = await fetch(path, {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    signal: AbortSignal.timeout(20000),
    ...(body && {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  });
  const data = await r.json();
  if (!r.ok)
    throw Error(
      r.status >= 500 && r.status !== 503
        ? 'Unable to save or load this report. Check the latest revision.'
        : data.message || 'Review unavailable.',
    );
  return data;
}
function showEvidence(doc, refs, audio = false) {
  const box = el('details', '', 'doc-evidence');
  const sources = doc.evidence.filter((e) => refs.includes(e.id));
  box.append(el('summary', 'Source evidence · ' + sources.length));
  for (const s of sources) {
    box.append(
      el(
        'strong',
        'Segment ' +
          s.id +
          (s.startMs != null ? ' · ' + stamp(s.startMs) : '') +
          ' · ' +
          label(s.speaker || 'UNKNOWN'),
      ),
      el('blockquote', s.original),
    );
    if (s.corrected && s.corrected !== s.original)
      box.append(el('small', 'Corrected transcript'), el('p', s.corrected));
    if (s.english && s.english !== s.original)
      box.append(
        el('small', 'English translation · Unverified'),
        el('p', s.english),
      );
    if (audio && s.recordingId) {
      const area = el('div', '', 'cr-play');
      const play = btn(
        s.startMs != null ? 'Play from ' + stamp(s.startMs) : 'Play audio',
        async () => {
          play.disabled = true;
          try {
            const link = await call(
              '/recordings/' + s.recordingId + '/playback',
            );
            const player = el('audio');
            player.controls = true;
            player.src = link.url;
            area.replaceChildren(player);
            player.onerror = () =>
              area.replaceChildren(el('span', 'Playback unavailable.'), play);
            for (const other of document.querySelectorAll('audio'))
              if (other !== player) other.pause();
            player.currentTime = (s.startMs ?? 0) / 1000;
            await player.play();
          } catch {
            area.replaceChildren(
              el('span', 'Audio unavailable. Check the recording.'),
              play,
            );
          } finally {
            play.disabled = false;
          }
        },
      );
      area.append(play);
      box.append(area);
    }
  }
  return box;
}
function readSection(s, doc, history = false) {
  const part = el('section', '', 'doc-section cr-section');
  part.append(el('h3', s.title));
  if (!s.entries.length) part.append(el('p', missing, 'muted'));
  for (const e of s.entries) {
    const row = el('div', '', 'doc-entry');
    const grid = el('div', '', 'cr-data');
    for (const col of s.columns) {
      const cell = el('div');
      const value = e.fields[col];
      const origin = e.doctorFields.includes(col)
        ? 'Doctor'
        : e.origin === 'AI'
          ? 'AI'
          : 'Doctor';
      const title = el('div', caption(s.key, col), 'cr-label');
      if (value)
        title.append(
          el(
            'span',
            origin,
            'cr-origin ' + (origin === 'AI' ? 'ai' : 'doctor'),
          ),
        );
      cell.append(
        title,
        el('div', value || missing, value ? 'cr-text' : 'muted'),
      );
      grid.append(cell);
    }
    row.append(grid);
    if (e.qualifier)
      row.append(
        el('small', 'Source · ' + e.qualifier.replaceAll('_', ' '), 'doc-key'),
      );
    if (!history && e.refs.length) row.append(showEvidence(doc, e.refs));
    part.append(row);
  }
  return part;
}
function field(text, value = '', long = false) {
  const wrap = el('label', text, 'cr-field');
  const input = el(long ? 'textarea' : 'input');
  input.value = value;
  input.placeholder = missing;
  input.maxLength = 2000;
  if (long) input.rows = 3;
  wrap.append(input);
  return { wrap, input };
}
function editSections(doc, body, focus) {
  const read = [];
  const jump = el('select');
  jump.setAttribute('aria-label', 'Jump to section');
  const list = el('div');
  const targets = [];
  body.append(jump, list);
  for (const s of doc.sections) {
    const part = el('section', '', 'doc-section');
    const option = el('option', s.title);
    option.value = s.key;
    jump.append(option);
    targets.push(part);
    const top = el('div', '', 'cr-row');
    top.append(el('h3', s.title));
    part.append(top);
    if (s.key === 'medicationHistory')
      part.append(
        el(
          'p',
          'Previously or currently used medicines. These are not new orders.',
          'muted',
        ),
      );
    if (s.key === 'prescription')
      part.append(
        el(
          'p',
          'New medication instructions for review. Saving or approving this report does not issue a prescription.',
          'muted',
        ),
      );
    const empty = el('p', missing, 'muted');
    empty.hidden = !!s.entries.length;
    part.append(empty);
    function line(e) {
      empty.hidden = true;
      const row = el('div', '', 'cr-edit');
      const grid = el('div', '', 'cr-data');
      const inputs = new Map();
      let removed = false;
      for (const col of s.columns) {
        const { wrap, input } = field(
          caption(s.key, col),
          e?.fields[col] ?? '',
          ['description', 'instructions', 'interpretation'].includes(col),
        );
        if (
          col === 'date' &&
          (!input.value || /^\d{4}-\d{2}-\d{2}$/u.test(input.value))
        )
          input.type = 'date';
        if (col === 'age') input.inputMode = 'numeric';
        if (col === 'phone') input.type = 'tel';
        if (e?.fields[col])
          wrap.append(
            el(
              'small',
              e.doctorFields.includes(col) ? 'Doctor entry' : 'AI draft',
              'doc-key',
            ),
          );
        grid.append(wrap);
        inputs.set(col, input);
      }
      row.append(grid);
      if (e?.qualifier)
        row.append(
          el(
            'small',
            'Original · ' + e.qualifier.replaceAll('_', ' '),
            'doc-key',
          ),
        );
      if (e?.refs.length) row.append(showEvidence(doc, e.refs, true));
      if (s.key !== 'patientInformation') {
        const text =
          s.key === 'prescription' ? 'Remove medicine' : 'Remove entry';
        const remove = btn(
          text,
          () => {
            removed = !removed;
            grid.hidden = removed;
            remove.textContent = removed ? 'Undo removal' : text;
            if (!e && removed) row.remove();
          },
          'cr-remove',
        );
        row.append(remove);
      }
      part.append(row);
      read.push(() => {
        const base = { section: s.key, ...(e && { id: e.id }) };
        if (removed) return e ? { ...base, remove: true } : null;
        const fields = Object.fromEntries(
          [...inputs]
            .filter(([key, n]) => n.value.trim() !== (e?.fields[key] ?? ''))
            .map(([k, n]) => [k, n.value.trim()]),
        );
        return Object.keys(fields).length ? { ...base, fields } : null;
      });
      return row;
    }
    for (const e of s.entries) line(e);
    if (s.key !== 'patientInformation')
      top.append(
        btn(
          {
            prescription: 'Add medicine',
            investigationsRequested: 'Add investigation',
            investigationResults: 'Add result',
            followUp: 'Add follow-up',
          }[s.key] ?? 'Add entry',
          () => {
            const row = line();
            row.querySelector('input,textarea').focus();
          },
        ),
      );
    list.append(part);
  }
  jump.onchange = () =>
    targets[jump.selectedIndex].scrollIntoView({ block: 'start' });
  if (focus) {
    jump.value = focus;
    requestAnimationFrame(() => jump.onchange());
  }
  return () => read.map((fn) => fn()).filter(Boolean);
}
function popup(parent, title) {
  const dialog = el('dialog', '', 'cr-modal');
  dialog.setAttribute('aria-label', title);
  const top = el('div', '', 'cr-head'),
    content = el('div', '', 'cr-content'),
    foot = el('div', '', 'cr-foot'),
    message = el('div', '', 'cr-error');
  message.setAttribute('role', 'alert');
  top.append(
    el('h3', title),
    btn('Close', () => dialog.close()),
  );
  foot.append(message);
  dialog.append(top, content, foot);
  parent.append(dialog);
  dialog.onclose = () => {
    for (const a of dialog.querySelectorAll('audio')) a.pause();
    dialog.remove();
  };
  dialog.showModal();
  async function run(fn) {
    if (content.inert) return;
    message.textContent = '';
    content.inert = foot.inert = top.inert = true;
    dialog.oncancel = (e) => e.preventDefault();
    try {
      await fn();
    } catch (e) {
      message.textContent = e.message;
    } finally {
      dialog.oncancel = null;
      content.inert = foot.inert = top.inert = false;
    }
  }
  return { dialog, content, foot, run, message };
}
export async function mountReview({
  report,
  version,
  dialog,
  head,
  notice,
  refresh,
  tools,
  info,
}) {
  const id = report.reportId;
  const base = '/api/clinical-reports/' + id;
  let doc;
  if (!id || !['DRAFT', 'COMPLETED', 'PARTIAL'].includes(report.status)) return;
  const area = el('div', '', 'cr-actions');
  head.append(area);
  try {
    doc = await call(base);
  } catch (e) {
    area.append(el('p', 'Doctor review unavailable. ' + e.message, 'muted'));
    return;
  }
  if (doc.sourceVersion !== version) {
    area.append(
      el('p', 'Historical AI generation · Open the current report to edit.'),
    );
    return;
  }
  const simulation = doc.identityKind === 'LOCAL_SIMULATION';
  const critical = () =>
    doc.warnings.filter((w) => w.critical && !w.resolution);
  function bar() {
    const approved = doc.reviewStatus === 'APPROVED';
    const count = critical().length;
    notice.classList.toggle('cr-approved', approved);
    notice.textContent =
      (simulation ? 'Synthetic data · Local simulation · ' : '') +
      (approved
        ? 'Report approved · ' +
          new Date(doc.approvedAt).toLocaleString() +
          ' · No prescription issued'
        : 'Unapproved draft · Clinician verification required');
    const status = el('div', '', 'cr-status');
    status.append(
      el('strong', label(doc.reviewStatus)),
      el(
        'span',
        'Revision ' +
          doc.reportVersion +
          ' · ' +
          (count
            ? count + (count === 1 ? ' critical alert' : ' critical alerts')
            : 'No open critical alerts'),
      ),
    );
    const approve = btn('Approve Report', approval, 'cr-primary');
    approve.disabled = approved || count > 0;
    if (count) approve.title = 'Resolve critical alerts first';
    area.replaceChildren(
      status,
      btn(approved ? 'Create Revision' : 'Edit Report', () => edit()),
      btn('Review Alerts', alerts),
      btn('Review History', history),
      approve,
    );
    if (doc.reportVersion) {
      info.parentElement.querySelector('summary').textContent =
        'Original AI generation details';
      for (const button of tools.querySelectorAll('button')) {
        if (button.textContent === 'Edit draft report') button.hidden = true;
        if (button.textContent === 'Copy report')
          button.textContent = 'Copy original AI draft';
        if (button.textContent === 'Download report JSON')
          button.textContent = 'Download original AI JSON';
      }
    }
  }
  async function submit(p, path, body, after) {
    await p.run(async () => {
      const request = {
        reportVersion: doc.reportVersion,
        sourceVersion: doc.sourceVersion,
        requestId: crypto.randomUUID(),
        ...body,
      };
      doc = await call(
        base + path,
        path === '/approve' ? 'POST' : 'PATCH',
        request,
      );
      p.dialog.close();
      bar();
      refresh();
      after?.();
    });
  }
  function edit(warning) {
    const p = popup(
      dialog,
      warning
        ? 'Correct clinical information'
        : doc.reviewStatus === 'APPROVED'
          ? 'Create Revision'
          : 'Edit Report',
    );
    p.content.append(
      el(
        'p',
        'Enter documented information in English. Leave unavailable fields blank.',
        'muted',
      ),
    );
    const changes = editSections(doc, p.content, warning?.section);
    const note = field('Correction note');
    if (warning) p.foot.append(note.wrap);
    p.foot.append(
      btn(
        warning ? 'Save correction' : 'Save Draft',
        () => {
          const edits = changes();
          if (!edits.length) {
            p.message.textContent = 'Make a change before saving.';
            return;
          }
          if (warning && !note.input.value.trim()) {
            p.message.textContent = 'Document the correction.';
            return;
          }
          void submit(
            p,
            warning ? '/warnings/' + warning.id : '',
            {
              changes: edits,
              ...(warning && { decision: 'CORRECT', note: note.input.value }),
            },
            warning ? alerts : null,
          );
        },
        'cr-primary',
      ),
    );
  }
  function alerts() {
    const p = popup(dialog, 'Review Alerts');
    const active = doc.warnings.filter((w) => !w.resolution);
    p.content.append(
      el(
        'p',
        critical().length +
          ' critical · ' +
          active.length +
          ' unresolved · ' +
          (doc.warnings.length - active.length) +
          ' resolved',
        'cr-count',
      ),
    );
    const missingSections = doc.sections
      .filter((s) => !s.entries.length && s.key !== 'reviewRequired')
      .map((s) => s.title);
    const patient = doc.sections[0];
    const fields = patient.columns
      .filter((k) => !patient.entries[0]?.fields[k])
      .map(label);
    if (fields.length || missingSections.length) {
      const summary = el('details', '', 'doc-evidence');
      summary.append(
        el('summary', 'Not documented · Optional information'),
        el('p', [...fields, ...missingSections].join(' · ')),
      );
      p.content.append(summary);
    }
    for (const w of [...doc.warnings].sort(
      (a, b) =>
        Number(!!a.resolution) - Number(!!b.resolution) ||
        Number(b.critical) - Number(a.critical),
    )) {
      const box = el('section', '', 'doc-section cr-alert');
      const s = doc.sections.find((s) => s.key === w.section);
      box.append(
        el(
          'div',
          (w.resolution ? 'Resolved' : w.critical ? 'Critical' : 'Review') +
            ' · ' +
            s.title +
            (w.count > 1 ? ' · ' + w.count + ' occurrences' : ''),
          w.critical && !w.resolution ? 'cr-critical' : 'doc-key',
        ),
        el('h4', label(w.code)),
      );
      if (w.context) box.append(el('p', w.context));
      if (!w.refs.length && !w.entryId && w.critical)
        box.append(
          el(
            'p',
            'No specific segment linked. Review the full transcript below.',
            'muted',
          ),
        );
      const related = s.entries.filter((e) =>
        w.entryId
          ? w.entryId === e.id
          : e.refs.some((ref) => w.refs.includes(ref)),
      );
      for (const e of related)
        box.append(
          el(
            'p',
            Object.entries(e.fields)
              .map(([k, v]) => caption(s.key, k) + ' · ' + v)
              .join('  |  ') || missing,
          ),
        );
      if (w.refs.length) box.append(showEvidence(doc, w.refs, true));
      if (w.resolution)
        box.append(
          el(
            'p',
            label(w.resolution.decision) + ' · ' + w.resolution.note,
            'muted',
          ),
        );
      else if (doc.reviewStatus !== 'APPROVED') {
        const actions = el('div', '', 'cr-row');
        if (!w.mustEdit) {
          const note = field('Review note');
          note.input.placeholder = 'Reason for confirmation or dismissal';
          box.append(note.wrap);
          for (const decision of ['CONFIRM', 'DISMISS']) {
            if (
              decision === 'DISMISS' &&
              ['VERIFY_NEW_MEDICINE', 'VERIFY_DIAGNOSIS'].includes(w.code)
            )
              continue;
            actions.append(
              btn(label(decision), () => {
                if (!note.input.value.trim()) {
                  note.input.focus();
                  p.message.textContent = 'Enter the reason for your decision.';
                  return;
                }
                void submit(
                  p,
                  '/warnings/' + w.id,
                  { decision, note: note.input.value.trim() },
                  alerts,
                );
              }),
            );
          }
        } else
          box.append(
            el(
              'p',
              'Correct this field or remove the incomplete medicine before approval.',
              'muted',
            ),
          );
        actions.append(
          btn('Correct', () => {
            p.dialog.close();
            edit(w);
          }),
        );
        box.append(actions);
      }
      p.content.append(box);
    }
    if (doc.evidence.length)
      p.content.append(
        el('h4', 'Original transcript'),
        showEvidence(
          doc,
          doc.evidence.map((e) => e.id),
          true,
        ),
      );
    p.foot.append(btn('Return to report', () => p.dialog.close()));
  }
  function approval() {
    if (critical().length || doc.reviewStatus === 'APPROVED') return;
    const p = popup(dialog, 'Approve Report');
    p.content.append(
      el(
        'p',
        (simulation ? 'Local simulation. ' : '') +
          'Approval locks this version. Any later edit creates a new draft. This does not issue a prescription.',
        'cr-count',
      ),
    );
    for (const s of doc.sections)
      if (s.entries.length) p.content.append(readSection(s, doc));
    const label = el('label', '', 'cr-attest'),
      check = el('input');
    check.type = 'checkbox';
    label.append(
      check,
      'I reviewed this report, diagnosis, medicines and source evidence.',
    );
    const done = btn(
      'Confirm approval',
      () => {
        if (check.checked) void submit(p, '/approve', { reviewed: true });
      },
      'cr-primary',
    );
    done.disabled = true;
    check.onchange = () => (done.disabled = !check.checked);
    p.foot.append(label, done);
  }
  function history() {
    const p = popup(dialog, 'Review History');
    async function load(page) {
      const data = await call(base + '/versions?page=' + page);
      p.content.replaceChildren();
      if (!data.items.length)
        p.content.append(el('p', 'No saved doctor revisions yet.'));
      for (const v of data.items) {
        const box = el('details', '', 'doc-section');
        box.append(
          el(
            'summary',
            'Revision ' +
              v.reportVersion +
              ' · ' +
              label(v.reviewStatus) +
              ' · ' +
              new Date(v.createdAt).toLocaleString(),
          ),
          el(
            'p',
            label(v.action) +
              ' · ' +
              v.actor +
              ' · AI version ' +
              v.sourceVersion,
          ),
        );
        if (v.audit.resolution)
          box.append(
            el(
              'p',
              label(v.audit.code) +
                ' · ' +
                label(v.audit.resolution.decision) +
                ' · ' +
                v.audit.resolution.note,
            ),
          );
        for (const change of v.audit.modified ?? [])
          box.append(
            el(
              'p',
              label(change.operation) +
                ' · ' +
                label(change.section) +
                ' · ' +
                (change.fields ?? []).map(label).join(', '),
            ),
          );
        for (const s of v.sections)
          if (s.entries.length) box.append(readSection(s, doc, true));
        p.content.append(box);
      }
      p.foot.replaceChildren(p.message);
      if (page > 1)
        p.foot.append(btn('Newer', () => p.run(() => load(page - 1))));
      if (data.hasMore)
        p.foot.append(btn('Older', () => p.run(() => load(page + 1))));
    }
    void p.run(() => load(1));
  }
  bar();
  return {
    render(body, indices) {
      if (!indices.length) return false;
      if (!doc.reportVersion && indices.some((i) => [16, 19].includes(i)))
        return false;
      for (const i of indices) {
        const panel = readSection(doc.sections[i], doc);
        if (i === 19)
          panel.append(
            el(
              'p',
              critical().length +
                ' unresolved critical alerts. Open Review Alerts for evidence and decisions.',
            ),
          );
        body.append(panel);
      }
      return true;
    },
    get data() {
      return doc;
    },
  };
}
