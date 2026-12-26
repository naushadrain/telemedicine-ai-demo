import { afterEach, it, expect, vi } from 'vitest';
import { scribePanel } from '../public/audio-test/scribe.js';

afterEach(() => vi.unstubAllGlobals());
function page() {
  function createElement(tag) {
    return {
      tag,
      classList: { toggle: vi.fn() },
      childNodes: [],
      append(...children) {
        for (const child of children) {
          this.childNodes.push(child);
          child.parentElement = this;
        }
      },
      replaceChildren(...children) {
        this.childNodes = [];
        this.append(...children);
      },
    };
  }
  vi.stubGlobal('document', { createElement });
  const nodes = new Map();
  const el = (id) => {
    if (!nodes.has(id)) nodes.set(id, createElement(id));
    return nodes.get(id);
  };
  el('scribe-language').value = 'ne';
  el('ai-consent').checked = false;
  el('scribe-consent').checked = true;
  const ui = scribePanel(el);
  return { el, ui };
}
it('requires both consents and resets the scribe selection on unlock', () => {
  const { el, ui } = page();
  expect(ui.start().scribeConsent).toBe(false);
  ui.unlock();
  expect(el('scribe-consent').checked).toBe(false);
  el('ai-consent').checked = true;
  el('scribe-consent').checked = true;
  expect(ui.start()).toMatchObject({
    scribeConsent: true,
    reportLanguage: 'en',
  });
});
it('renders all 20 sections, keeps evidence literal and ignores stale versions', () => {
  const { el, ui } = page();
  const { report } = ui.start();
  const cards = el('scribe-cards').childNodes;
  expect(cards.length).toBe(20);
  const value = 'तीन दिन <script>test</script>';
  const update = (version, text) =>
    report('section-updated', {
      version,
      section: 'chiefComplaint',
      data: [
        {
          details: { description: text },
          evidence: [text],
          sourceSegmentIds: ['id'],
        },
      ],
    });
  update(3, value);
  update(3, 'duplicate');
  update(2, 'older');
  report('section-updated', {
    version: 3,
    section: 'diagnosis',
    data: [{ details: { description: 'Synthetic' } }],
  });
  expect(
    cards[15].childNodes[1].childNodes[0].childNodes[0].textContent,
  ).toContain('Synthetic');
  const complaint = cards[1];
  expect(complaint.childNodes[0].textContent).toBe('Chief Complaint');
  const [details, evidence] = complaint.childNodes[1].childNodes[0].childNodes;
  expect(details.textContent).toContain(value);
  expect(evidence.textContent).toBe(value);
  expect(evidence.innerHTML).toBeUndefined();
});
it('recovers a saved draft on socket interruption without rendering a previous session', async () => {
  const { el, ui } = page();
  const fetch = vi.fn(async () => ({
    ok: true,
    json: async () => ({
      status: 'DRAFT',
      version: 2,
      clinicalData: { warnings: [] },
    }),
  }));
  vi.stubGlobal('fetch', fetch);
  const { report } = ui.start();
  report('disconnected', { recordingId: 'recording' });
  await vi.waitFor(() =>
    expect(el('scribe-status').textContent).toContain(
      'Retrieved from database',
    ),
  );
  expect(fetch.mock.calls[0][0]).toBe('/recordings/recording/report');
  report('disconnected', { recordingId: 'old' });
  ui.unlock();
  ui.start();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(el('scribe-status').textContent).toContain('Disabled');
});

it('labels a saved partial draft for review and explains legacy evidence failures', async () => {
  const { el, ui } = page();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      json: async () => ({
        status: 'PARTIAL',
        version: 3,
        clinicalData: {
          warnings: [
            {
              section: 'followUp',
              reason: 'UNSUPPORTED_EVIDENCE',
              evidenceIssue: 'QUOTE_MISMATCH',
              sourceSegmentIds: ['valid'],
            },
          ],
        },
      }),
    })),
  );
  ui.start().report('saved', { recordingId: 'recording', version: 3 });
  await vi.waitFor(() =>
    expect(el('scribe-status').textContent).toContain('Partial'),
  );
  expect(
    el('scribe-cards').childNodes[19].childNodes[1].childNodes[0].textContent,
  ).toContain('Finding excluded');
  ui.unlock();
  ui.start().report('failed', { code: 'UNSUPPORTED_EVIDENCE' });
  expect(el('scribe-status').textContent).toContain('could not verify');
});
