import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { chromium } from 'playwright-core';
import { CorrectionModel } from '../src/modules/transcription-quality/correction-model.js';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { getRepositoryToken } from '@nestjs/typeorm';
import { WsAdapter } from '@nestjs/platform-ws';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import {
  initializeDatabase,
  databaseOptions,
} from '../src/database/config/database.config.js';
import { Recording } from '../src/database/entities/recording.entity.js';
import { RealtimeTranscriptionModule } from '../src/modules/realtime-transcription/realtime-transcription.module.js';
import { realtimeAdapterOptions } from '../src/modules/realtime-transcription/realtime-transcription.gateway.js';
import { RecordingsService } from '../src/modules/recordings/recordings.service.js';
import { TranscriptStore } from '../src/modules/recordings/transcript-store.js';
import { WasabiConfig } from '../src/modules/storage/wasabi.config.js';
import { WasabiService } from '../src/modules/storage/wasabi.service.js';
import { AiBudgetService } from '../src/modules/openai/ai-budget.service.js';
import { MedicalModel } from '../src/modules/medical-scribe/medical-model.js';
import {
  sections,
  type Source,
} from '../src/modules/medical-scribe/clinical.js';
import { ReportModel } from '../src/modules/medical-report-trial/report-model.js';
import { sectionNames } from '../src/modules/medical-report-trial/report-schema.js';

// Phase 3.0.1 against a dedicated, migrated PostgreSQL database. The model is
// replaced by a fixed synthetic answer. No network calls.
const url = process.env.TEST_DATABASE_URL;
describe.runIf(!!url)('medical report trial', () => {
  let db: Awaited<ReturnType<typeof initializeDatabase>>;
  let app: INestApplication, base: string, dir: string;
  let cookie: string, other: string, owner: string;
  const turns = [
    'um the patient has fever for three days',
    'Take paracetamol 500 mg three times a day for five days.',
  ];
  const field = {
    value: null,
    label: 'NOT_MENTIONED',
    sourceRefs: [],
    evidence: [],
  };
  const answer = () => ({
    patientInformation: {
      name: field,
      age: field,
      gender: field,
      consultationDateTime: field,
    },
    ...Object.fromEntries(sectionNames.map((s) => [s, []])),
    chiefComplaints: [
      {
        text: 'Fever for three days.',
        speaker: 'PATIENT',
        label: 'STATED',
        sourceRefs: ['S1'],
        evidence: ['fever for three days'],
        note: null,
        symptom: 'fever',
        duration: 'three days',
        severity: null,
      },
    ],
    prescription: [
      {
        text: 'Paracetamol 500 mg three times daily for five days.',
        speaker: 'DOCTOR',
        label: 'STATED',
        sourceRefs: ['S2'],
        evidence: ['paracetamol 500 mg three times a day'],
        note: null,
        medicine: 'Paracetamol',
        strength: '500 mg',
        dosage: null,
        frequency: 'three times a day',
        duration: 'five days',
        route: null,
        instructions: null,
      },
      // Fabricated: no such segment. Must be removed, visibly.
      {
        text: 'Amoxicillin 500 mg.',
        speaker: 'DOCTOR',
        label: 'STATED',
        sourceRefs: ['S9'],
        evidence: ['amoxicillin'],
        note: null,
        medicine: 'Amoxicillin',
        strength: '500 mg',
        dosage: null,
        frequency: null,
        duration: null,
        route: null,
        instructions: null,
      },
    ],
    uncertainInformation: [],
  });
  const generate = vi.fn(async () => ({
    raw: answer() as unknown,
    usage: {
      requests: 1,
      inputTokens: 2000,
      outputTokens: 1500,
      reasoningTokens: 0,
      costUsd: 0.0032,
      latencyMs: 5,
    },
  }));
  async function launch() {
    const module = await Test.createTestingModule({
      imports: [RealtimeTranscriptionModule.withRecordings()],
    })
      .overrideProvider(getRepositoryToken(Recording))
      .useValue(db.getRepository(Recording))
      .overrideProvider(WasabiConfig)
      .useValue({ enabled: true, bucket: 'synthetic' })
      .overrideProvider(WasabiService)
      .useValue({
        uploadRecording: async () => {},
        recordingExists: async () => true,
      })
      .overrideProvider(AiBudgetService)
      .useValue(new AiBudgetService(db))
      .compile();
    module.get(ReportModel).generate = generate as never;
    app = module.createNestApplication({ logger: false });
    app.useWebSocketAdapter(new WsAdapter(app, realtimeAdapterOptions));
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  }
  beforeAll(async () => {
    if (!url || !new URL(url).pathname.endsWith('_test'))
      throw Error('Dedicated test database required.');
    dir = await mkdtemp(join(tmpdir(), 'report-trial-'));
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('RECORDING_DIR', dir);
    vi.stubEnv('OPENAI_REALTIME_ENABLED', 'false');
    vi.stubEnv('OPENAI_API_KEY', 'synthetic-only');
    vi.stubEnv('OPENAI_MEDICAL_SCRIBE_ENABLED', 'false');
    vi.stubEnv('MEDICAL_REPORT_TRIAL_ENABLED', 'true');
    vi.stubEnv('OPENAI_TRANSCRIPT_CORRECTION_ENABLED', 'true');
    vi.stubEnv('MEDICAL_REPORT_TRIAL_MODEL', 'gpt-4.1-mini');
    db = await initializeDatabase(
      databaseOptions(
        new ConfigService({
          DATABASE_URL: url,
          DATABASE_SSL: process.env.TEST_DATABASE_SSL ?? 'true',
        }),
      ),
    );
    await launch();
    const identity = async () =>
      (await request(base).get('/audio-test/').expect(200))
        .get('set-cookie')![0]
        .split(';')[0];
    cookie = await identity();
    other = await identity();
    owner = cookie.split('=')[1].split('.')[0];
  });
  afterAll(async () => {
    await app?.close();
    if (db?.isInitialized) {
      await db.query(
        'DELETE FROM medical_report_trials t WHERE NOT EXISTS (SELECT 1 FROM clinical_report_versions v WHERE v.trial_id=t.id)',
      );
      await db.query('DELETE FROM ai_usage_ledger');
      await db.destroy();
    }
    if (dir) await rm(dir, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });
  async function fixture(
    finish: 'completed' | 'interrupted' | null = 'completed',
  ) {
    const recordings = app.get(RecordingsService);
    const c = await recordings.start(owner, randomUUID());
    await recordings.append(c, 0, Buffer.alloc(12000, 12));
    await recordings.finish(c);
    const t = app.get(TranscriptStore);
    const id = randomUUID();
    await t.initialize(id, c.row.id, 'synthetic', new Date());
    await t.saveSegment(id, {
      providerSegmentId: 'a',
      previousSegmentId: null,
      text: turns[0],
      startTimeMs: 0,
      endTimeMs: 3000,
    });
    await t.saveSegment(id, {
      providerSegmentId: 'b',
      previousSegmentId: 'a',
      text: turns[1],
      startTimeMs: 3000,
      endTimeMs: 8000,
    });
    if (finish)
      await t.finalize(id, {
        status: finish,
        segmentIds: ['a', 'b'],
        transcript: turns.join(' '),
      });
    return c.row.id;
  }
  const at = (path: string, key = cookie) =>
    request(base).get(path).set('Cookie', key);
  const send = (path: string, body: Record<string, unknown>, key = cookie) =>
    request(base).post(path).set('Cookie', key).send(body);

  it('documents analysis routes and consent in Swagger', () => {
    const doc = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().addCookieAuth('scribe_recordings').build(),
    );
    expect(
      doc.paths['/recordings/{id}/report-trial'].post?.requestBody,
    ).toBeDefined();
    expect(
      doc.paths['/recordings/{id}/transcription-accuracy'].post?.requestBody,
    ).toBeDefined();
  });
  it('shows the free trial input without any AI request', async () => {
    const id = await fixture();
    await request(base)
      .get('/recordings/' + id + '/report-trial/input')
      .expect(401);
    await at('/recordings/' + id + '/report-trial/input', other).expect(404);
    const { body } = await at(
      '/recordings/' + id + '/report-trial/input',
    ).expect(200);
    expect(body.originalTranscript).toBe(turns.join(' '));
    expect(body.correctedTranscript).toBe(
      'the patient has fever for three days\nTake paracetamol 500 mg three times a day for five days.',
    );
    expect(body.segments.map((s: { ref: string }) => s.ref)).toEqual([
      'S1',
      'S2',
    ]);
    expect(body.finalized).toBe(true);
    expect(body.trial).toMatchObject({ enabled: true, model: 'gpt-4.1-mini' });
    expect(
      body.extractedMedicalInformation[1].entities.map(
        (e: { type: string }) => e.type,
      ),
    ).toContain('MEDICATION');
    expect(generate).not.toHaveBeenCalled();
  });

  it('generates once, removes unsupported items, never approves, and reuses the result', async () => {
    const id = await fixture();
    await send('/recordings/' + id + '/report-trial', {}).expect(400);
    await send('/recordings/' + id + '/report-trial', { consent: true }).expect(
      400,
    );
    const first = await send('/recordings/' + id + '/report-trial', {
      consent: true,
      synthetic: true,
    }).expect(202);
    expect(first.body).toMatchObject({
      status: 'PROCESSING',
      reviewStatus: 'REQUIRED',
      cached: false,
    });
    await vi.waitFor(async () =>
      expect(
        (await at('/report-trials/' + first.body.trialId).expect(200)).body
          .status,
      ).toBe('COMPLETED'),
    );
    const done = (await at('/report-trials/' + first.body.trialId)).body;
    expect(done.reportId).toBe(first.body.trialId);
    expect(done.transcript.segments[0]).toMatchObject({
      original: turns[0],
      startMs: 0,
      endMs: 3000,
    });
    expect(done.banner).toBe(
      'AI-generated clinical draft. Requires clinician verification and approval.',
    );
    expect(done.report.sections.prescription).toHaveLength(1);
    expect(done.clinicalSections[16].items[0]).toMatchObject({
      sourceSegmentIds: ['b'],
      sourceText: [turns[1]],
      speakerRole: null,
      reviewRequired: true,
    });
    await at(
      '/recordings/' + id + '/report-trial?transcriptionId=' + randomUUID(),
    ).expect(404);
    expect(done.report.removedItems[0]).toMatchObject({
      text: 'Amoxicillin 500 mg.',
    });
    expect(done.reportText).toContain('H. Medical Prescription');
    expect(done.transcript.segments[0].ref).toBe('S1');
    expect(done.usage.costUsd).toBe(0.0032);
    await at('/report-trials/' + first.body.trialId, other).expect(404);
    const again = await send('/recordings/' + id + '/report-trial', {
      consent: true,
      synthetic: true,
    }).expect(202);
    expect(again.body).toMatchObject({
      trialId: first.body.trialId,
      cached: true,
    });
    expect(generate).toHaveBeenCalledOnce();
    const regen = await send('/recordings/' + id + '/report-trial', {
      consent: true,
      synthetic: true,
      regenerate: true,
    }).expect(202);
    expect(regen.body).toMatchObject({ attempt: 2, cached: false });
    await vi.waitFor(async () =>
      expect(
        (await at('/recordings/' + id + '/report-trial')).body.latest.status,
      ).toBe('COMPLETED'),
    );
    expect(
      (await at('/recordings/' + id + '/report-trial')).body.attempts,
    ).toHaveLength(2);
    // The table has no approved state at all.
    await expect(
      db.query(
        "UPDATE medical_report_trials SET review_status='APPROVED' WHERE id=$1",
        [first.body.trialId],
      ),
    ).rejects.toThrow(/ck_report_trial_review/);
  });

  it('stores doctor edits beside the unchanged AI draft with optimistic locking', async () => {
    const id = await fixture();
    const { body } = await send('/recordings/' + id + '/report-trial', {
      consent: true,
      synthetic: true,
    }).expect(202);
    await vi.waitFor(async () =>
      expect((await at('/report-trials/' + body.trialId)).body.status).toBe(
        'COMPLETED',
      ),
    );
    const trial = (await at('/report-trials/' + body.trialId)).body;
    const sections = Object.fromEntries(
      Object.entries(
        trial.report.sections as Record<string, { id: string; text: string }[]>,
      ).map(([k, v]) => [k, v.map((i) => ({ id: i.id, text: i.text }))]),
    );
    sections.prescription[0].text =
      'Paracetamol 500 mg three times daily for five days after food.';
    const report = {
      patientInformation: { name: null },
      sections,
      doctorNote: 'Checked against audio.',
    };
    await request(base)
      .put('/report-trials/' + body.trialId + '/draft')
      .set('Cookie', cookie)
      .send({ editVersion: 0, report: { ...report, approved: true } })
      .expect(400);
    const saved = await request(base)
      .put('/report-trials/' + body.trialId + '/draft')
      .set('Cookie', cookie)
      .send({ editVersion: 0, report })
      .expect(200);
    expect(saved.body.editVersion).toBe(1);
    expect(saved.body.edited).toMatchObject({
      reviewStatus: 'REQUIRED',
      summary: { changed: 1, added: 0, removed: 0 },
    });
    expect(saved.body.report.sections.prescription[0].text).toBe(
      trial.report.sections.prescription[0].text,
    );
    await request(base)
      .put('/report-trials/' + body.trialId + '/draft')
      .set('Cookie', cookie)
      .send({ editVersion: 0, report })
      .expect(409);
    await request(base)
      .put('/report-trials/' + body.trialId + '/draft')
      .set('Cookie', other)
      .send({ editVersion: 1, report })
      .expect(404);
  });

  it('requires a finalized transcript and respects the spending limit', async () => {
    // Still recording: no transcript text exists yet.
    const pending = await fixture(null);
    await send('/recordings/' + pending + '/report-trial', {
      consent: true,
      synthetic: true,
    }).expect(404);
    // Text exists but the transcript did not complete.
    const interrupted = await fixture('interrupted');
    const r409 = await send('/recordings/' + interrupted + '/report-trial', {
      consent: true,
      synthetic: true,
    }).expect(409);
    expect(r409.body.message).toMatch(/not finalized/);
    expect(generate).toHaveBeenCalledTimes(3);
    const id = await fixture();
    const budget = app.get(AiBudgetService);
    const before = { enabled: budget.enabled, total: budget.limits.total };
    Object.assign(budget, { enabled: true });
    budget.limits.total = 0.000001;
    try {
      const r = await send('/recordings/' + id + '/report-trial', {
        consent: true,
        synthetic: true,
      }).expect(402);
      expect(r.body).toMatchObject({ code: 'BUDGET_LIMIT' });
    } finally {
      Object.assign(budget, { enabled: before.enabled });
      budget.limits.total = before.total;
    }
    await request(base)
      .get('/audio-test/report-trial.js')
      .expect(200)
      .expect('Content-Type', /javascript/);
  });
  it.runIf(process.env.DASHBOARD_BROWSER === 'yes')(
    'runs five modules with a real browser, local PostgreSQL and mock provider',
    async () => {
      const model = app.get(CorrectionModel);
      const suggest = vi.spyOn(model, 'suggest').mockResolvedValue({
        edits: [
          {
            segmentId: 'a',
            original: 'the patient',
            replacement: 'The patient',
            category: 'GRAMMAR',
            reason: 'Sentence case',
            uncertain: false,
          },
        ],
        unresolved: [],
        usage: {
          requests: 1,
          inputTokens: 24,
          outputTokens: 8,
          costUsd: null,
        },
      });
      const id = await fixture();
      const browser = await chromium.launch({
        channel: 'chrome',
        headless: true,
      });
      try {
        const page = await browser.newPage({
          viewport: { width: 1370, height: 950 },
        });
        const errors: string[] = [];
        page.on('pageerror', (e) => errors.push(e.message));
        page.on('dialog', (d) => void d.accept());
        page.setDefaultTimeout(8000);
        await page.context().addCookies([
          {
            name: 'scribe_recordings',
            value: cookie.split('=')[1],
            url: base,
          },
        ]);
        await page.goto(base + '/audio-test/');
        const root = page.locator('.analysis').first();
        const click = async (name: string) => {
          const scope = name === 'Analyze transcript' ? page : root;
          await scope
            .getByRole('button', { name, exact: true })
            .first()
            .click();
          await root
            .locator('.analysis-status[data-state=busy]')
            .waitFor({ state: 'hidden' });
        };
        await page.locator('.more-actions summary').first().click();
        await click('Analyze transcript');
        await click('Run quality review');
        await root.getByText('total segments', { exact: true }).waitFor();
        await click('Correct (Rules)');
        await click('Apply rules');
        await root
          .getByText('Rule-corrected transcript', { exact: true })
          .waitFor();
        await click('AI Correction');
        await click('Run AI correction');
        await click('Accept');
        await click('Reject');
        expect(suggest).toHaveBeenCalledOnce();
        const versions = (
          await at('/recordings/' + id + '/transcript-versions').expect(200)
        ).body.versions as { kind: string; text: string }[];
        expect(versions.filter((v) => v.kind === 'REVIEWED')).toHaveLength(2);
        expect(versions.find((v) => v.kind === 'REALTIME')?.text).toBe(
          turns.join(' '),
        );
        await click('Accuracy');
        await click('Compare');
        await root
          .getByText('Reference transcript required · similarity only')
          .waitFor();
        await root.getByRole('checkbox').check();
        await click('Save verified reference');
        await click('Compare');
        await root.getByText('Verified reference metrics').waitFor();
        if (process.env.DASHBOARD_CAPTURE)
          await root.screenshot({ path: '.tmp/accuracy.png' });
        await click('Report Trial');
        expect(
          await root
            .getByLabel('Report source')
            .locator('option:checked')
            .textContent(),
        ).toContain('human verified');
        await click('View Report Versions');
        expect(await root.locator('.analysis-status').textContent()).toContain(
          'No saved drafts for this transcript.',
        );
        await root.getByText(/Choose Generate Trial Report/).waitFor();
        await click('Generate Trial Report');
        await root.locator('.trial-banner').first().waitFor();
        expect(await root.locator('.sections > details').count()).toBe(20);
        await click('View JSON Response');
        await root.locator('pre').waitFor();
        await click('View JSON Response');
        await click('Edit Draft Report');
        await click('Save corrected draft');
        await root.getByText(/Doctor-corrected copy/).waitFor();
        await click('Regenerate Report');
        await root.getByText('Clinical report · attempt 2').waitFor();
        const download = page.waitForEvent('download');
        await click('Download JSON');
        expect((await download).suggestedFilename()).toMatch(/\.json$/);
        const selector = root.getByLabel('Report source');
        const verified = await selector.inputValue();
        await selector.selectOption({ index: 0 });
        await root
          .locator('.analysis-status[data-state=busy]')
          .waitFor({ state: 'hidden' });
        expect(await root.locator('.trial-banner').count()).toBe(0);
        await selector.selectOption(verified);
        await root
          .locator('.analysis-status[data-state=busy]')
          .waitFor({ state: 'hidden' });
        await root.getByText('Clinical report · attempt 2').waitFor();
        await click('View Report Versions');
        expect(await root.locator('.analysis-status').textContent()).toContain(
          '2 saved attempts for this transcript.',
        );
        await page.setViewportSize({ width: 390, height: 844 });
        expect(
          await root.evaluate((n) => n.scrollWidth <= n.clientWidth + 1),
        ).toBe(true);
        if (process.env.DASHBOARD_CAPTURE)
          await root.screenshot({ path: '.tmp/draft-mobile.png' });
        expect(errors).toEqual([]);
      } finally {
        await browser.close();
        suggest.mockRestore();
      }
    },
    65000,
  );

  it('shares the in-flight trial when a duplicate regeneration arrives', async () => {
    cookie = (await request(base).get('/audio-test/').expect(200))
      .get('set-cookie')![0]
      .split(';')[0];
    owner = cookie.split('=')[1].split('.')[0];
    const path = '/recordings/' + (await fixture()) + '/report-trial';
    const prior = generate.mock.calls.length;
    const model = generate.getMockImplementation()!;
    let release!: () => void;
    const lock = new Promise<void>((r) => {
      release = r;
    });
    generate.mockImplementationOnce(async () => {
      await lock;
      return model();
    });
    const body = { consent: true, synthetic: true, regenerate: true };
    try {
      const first = await send(path, body).expect(202);
      const second = await send(path, body).expect(202);
      expect(second.body).toMatchObject({
        reportId: first.body.reportId,
        cached: true,
        status: 'PROCESSING',
      });
      expect(generate.mock.calls.length).toBe(prior + 1);
    } finally {
      release();
    }
    await vi.waitFor(async () =>
      expect((await at(path)).body.latest.status).toBe('COMPLETED'),
    );
  });
  it('refuses incomplete recordings, missing sources and unauthorized status requests', async () => {
    cookie = (await request(base).get('/audio-test/').expect(200))
      .get('set-cookie')![0]
      .split(';')[0];
    owner = cookie.split('=')[1].split('.')[0];
    const id = await fixture();
    const path = '/recordings/' + id + '/report-trial';
    const consent = { consent: true, synthetic: true };
    const before = generate.mock.calls.length;
    await at('/recordings/' + id + '/report-options', other).expect(404);
    await send(path, { ...consent, transcriptionId: randomUUID() }).expect(404);
    await db.getRepository(Recording).update(id, { status: 'FAILED' });
    await send(path, consent).expect(409);
    expect((await at(path + '/input')).body.finalized).toBe(false);
    expect(generate.mock.calls.length).toBe(before);
  });

  it.runIf(process.env.DASHBOARD_BROWSER === 'yes')(
    'edits, reviews and approves a local report in the clinical UI',
    async () => {
      const recordingId = await fixture();
      const result = await send(
        '/recordings/' + recordingId + '/report-trial',
        { consent: true, synthetic: true },
      ).expect(202);
      const path = '/api/clinical-reports/' + result.body.trialId;
      await vi.waitFor(async () => expect((await at(path)).status).toBe(200), {
        timeout: 5000,
      });
      const browser = await chromium.launch({
        channel: 'chrome',
        headless: true,
      });
      try {
        const page = await browser.newPage({
          viewport: { width: 1370, height: 950 },
        });
        page.setDefaultTimeout(5500);
        const errors: string[] = [];
        page.on('pageerror', (e) => errors.push(e.message));
        await page
          .context()
          .addCookies([
            {
              name: 'scribe_recordings',
              value: cookie.split('=')[1],
              url: base,
            },
          ]);
        await page.goto(base + '/audio-test/');
        const click = async (name: string) =>
          page.getByRole('button', { name, exact: true }).click();
        const modal = page.locator('.cr-modal[open]');
        await click('View Medical Report');
        await click('Edit Report');
        await modal.getByLabel('Address', { exact: true }).fill('Imadol');
        await modal.getByLabel('Occupation', { exact: true }).fill('Teacher');
        await modal.getByLabel('Jump to section').selectOption('prescription');
        await modal.getByLabel('Dosage').fill('One synthetic unit');
        await modal.getByLabel('Quantity').fill('Example quantity');
        if (process.env.DASHBOARD_CAPTURE)
          await page.screenshot({ path: '.tmp/doctor-editor.png' });
        await click('Add medicine');
        await modal
          .getByRole('button', { name: 'Remove medicine' })
          .last()
          .click();
        await click('Add result');
        await modal
          .getByLabel('Investigation name')
          .last()
          .fill('Synthetic CBC');
        await modal.getByLabel('Result', { exact: true }).fill('Test result');
        await click('Save Draft');
        await page
          .locator('.cr-status')
          .getByText(/Revision 1/)
          .waitFor();
        await page.locator('.cr-data').getByText('Imadol').waitFor();
        if (process.env.DASHBOARD_CAPTURE)
          await page.screenshot({ path: '.tmp/doctor-overview.png' });
        await click('Review Alerts');
        await modal.locator('.cr-alert').first().waitFor();
        if (process.env.DASHBOARD_CAPTURE)
          await page.screenshot({ path: '.tmp/doctor-alerts.png' });
        await page.setViewportSize({ width: 390, height: 844 });
        expect(
          await modal.evaluate((n) => n.scrollWidth <= n.clientWidth + 1),
        ).toBe(true);
        await modal.locator('.cr-alert .doc-evidence summary').first().click();
        await modal
          .getByRole('button', { name: /Play from/ })
          .first()
          .waitFor();
        if (process.env.DASHBOARD_CAPTURE)
          await page.screenshot({ path: '.tmp/doctor-phone.png' });
        for (let i = 0; i < 9; i++) {
          const active = modal
            .locator('.cr-alert')
            .filter({ has: page.locator('.cr-critical') });
          if (!(await active.count())) break;
          const before = await active.count();
          await active
            .first()
            .getByLabel('Review note')
            .fill('Checked this synthetic entry.');
          await active
            .first()
            .getByRole('button', { name: 'Confirm', exact: true })
            .click();
          await vi.waitFor(
            async () => {
              expect(await modal.count()).toBe(1);
              expect(await active.count()).toBeLessThan(before);
            },
            { timeout: 5000 },
          );
        }
        await click('Return to report');
        await click('Approve Report');
        await modal.getByRole('checkbox').check();
        await click('Confirm approval');
        await page
          .locator('.cr-status')
          .getByText('Approved', { exact: true })
          .waitFor();
        await click('Close preview');
        await page.reload();
        await click('View Medical Report');
        await page
          .locator('.cr-status')
          .getByText('Approved', { exact: true })
          .waitFor();
        await click('Review History');
        await modal
          .getByText(/Revision .*Approved/)
          .first()
          .waitFor();
        expect((await at(path)).body.reviewStatus).toBe('APPROVED');
        expect(errors).toEqual([]);
      } finally {
        await browser.close();
      }
    },
    50000,
  );
  it.runIf(process.env.DASHBOARD_BROWSER === 'yes')(
    'previews real saved sections, evidence and versions across reload and Nest restart',
    async () => {
      const failedId = await fixture();
      await db.getRepository(Recording).update(failedId, { status: 'FAILED' });
      const id = await fixture();
      const browser = await chromium.launch({
        channel: 'chrome',
        headless: true,
      });
      try {
        const page = await browser.newPage({
          viewport: { width: 1370, height: 960 },
        });
        page.setDefaultTimeout(8000);
        const errors: string[] = [];
        page.on('pageerror', (e) => errors.push(e.message));
        page.on('dialog', (d) => void d.accept());
        await page.context().addCookies([
          {
            name: 'scribe_recordings',
            value: cookie.split('=')[1],
            url: base,
          },
        ]);
        await page.goto(base + '/audio-test/');
        await page.locator('#scribe-status[data-state=disabled]').waitFor();
        const row = page
          .locator('.record-card')
          .filter({ hasText: id.slice(0, 8) });
        const modal = page.getByRole('dialog');
        const click = async (name: string) =>
          modal.getByRole('button', { name, exact: true }).click();
        const view = async () => {
          await row
            .getByRole('button', { name: 'View Medical Report' })
            .click();
          await modal
            .getByText('Fever for three days.', { exact: true })
            .waitFor();
        };
        await row.getByRole('button', { name: 'View transcript' }).click();
        await row.locator('.saved-text .full-transcript').waitFor();
        expect(await row.locator('.full-transcript').textContent()).toBe(
          turns.join(' '),
        );
        await row.getByRole('button', { name: 'Hide transcript' }).click();
        if (process.env.DASHBOARD_CAPTURE)
          await row.screenshot({ path: '.tmp/history-card.png' });
        await row
          .getByRole('button', { name: 'Generate Medical Report' })
          .click();
        await click('Generate Medical Report');
        await modal
          .getByText('Fever for three days.', { exact: true })
          .waitFor();
        expect(await modal.locator('audio').count()).toBe(1);
        if (process.env.DASHBOARD_CAPTURE)
          await page.screenshot({ path: '.tmp/report-overview.png' });
        let count = 0;
        for (const tab of [
          'Overview',
          'Patient History',
          'Examination',
          'Investigations',
          'Diagnosis and Assessment',
          'Prescription',
          'Advice and Follow-up',
          'Review Warnings',
        ]) {
          await click(tab);
          count += await modal.locator('.doc-section').count();
          expect(await modal.textContent()).not.toContain('[object Object]');
        }
        expect(count).toBe(20);
        await click('Prescription');
        expect(await modal.locator('th').count()).toBe(8);
        expect(await modal.locator('table').textContent()).not.toContain(
          'Amoxicillin',
        );
        await modal.locator('.doc-evidence summary').click();
        const evidence = await modal.locator('.doc-evidence').textContent();
        expect(evidence).toContain('Segment b');
        expect(evidence).toContain('0:03.000');
        expect(evidence).toContain(turns[1]);
        await click('JSON Response');
        const report = JSON.parse((await modal.locator('pre').textContent())!);
        expect(report).toMatchObject({
          recordingId: id,
          attempt: 1,
          status: 'COMPLETED',
          reviewStatus: 'REQUIRED',
        });
        expect(
          (
            await db.query(
              'SELECT status FROM medical_report_trials WHERE id=$1',
              [report.trialId],
            )
          )[0].status,
        ).toBe('COMPLETED');
        const download = page.waitForEvent('download');
        await click('Download report JSON');
        expect((await download).suggestedFilename()).toBe(
          'clinical-draft-v1.json',
        );
        await page.evaluate(() =>
          Object.defineProperty(navigator, 'clipboard', {
            value: {
              writeText: async (text: string) => {
                if (!text.includes('Fever for three days.'))
                  throw Error('Unexpected draft');
              },
            },
          }),
        );
        await click('Copy report');
        await modal.getByText('Draft copied.').waitFor();
        await click('View source evidence');
        expect(await modal.locator('.doc-evidence').count()).toBeGreaterThan(0);
        await click('View original transcript');
        expect(await modal.textContent()).toContain(turns.join(' '));
        await click('Edit draft report');
        await click('Save corrected draft');
        await modal.getByText(/Doctor-corrected copy, version 1/).waitFor();
        await click('Regenerate report');
        await click('Regenerate Medical Report');
        await modal.getByText(/Clinical consultation report · v2/).waitFor();
        await click('Version History');
        await modal.getByRole('button', { name: /Report v1/ }).click();
        await modal.getByText(/Clinical consultation report · v1/).waitFor();
        await click('Close preview');
        await page.reload();
        await view();
        await page.setViewportSize({ width: 390, height: 844 });
        await click('Prescription');
        expect(
          await modal.evaluate((n) => n.scrollWidth <= n.clientWidth + 1),
        ).toBe(true);
        if (process.env.DASHBOARD_CAPTURE)
          await page.screenshot({ path: '.tmp/report-phone.png' });
        await click('Close preview');
        await app.close();
        vi.stubEnv('OPENAI_MEDICAL_SCRIBE_ENABLED', 'true');
        vi.stubEnv('MEDICAL_REPORT_TRIAL_ENABLED', 'false');
        await launch();
        const live = vi
          .spyOn(app.get(MedicalModel), 'analyze')
          .mockImplementation(async (payload) => {
            const first = (payload as { segments: Source[] }).segments[0];
            const regenerate = live.mock.calls.length > 1;
            return {
              patientInformation: null,
              ...Object.fromEntries(sections.map((k) => [k, []])),
              followUp: regenerate
                ? [
                    {
                      sourceSegmentId: first.id,
                      replacesSourceSegmentId: null,
                      polarity: 'STATED',
                      status: 'DOCUMENTED',
                      details: {
                        duration: null,
                        date: null,
                        investigations: null,
                        returnPrecautions: null,
                        instructions: 'unsupported model wording',
                      },
                    },
                  ]
                : [],
              chiefComplaint: [
                {
                  sourceSegmentId: first.id,
                  replacesSourceSegmentId: null,
                  polarity: 'STATED',
                  status: 'DOCUMENTED',
                  details: {
                    description: first.text,
                    secondary: null,
                    duration: null,
                    reason: null,
                  },
                },
              ],
            };
          });
        const liveId = await fixture();
        await page.goto(base + '/audio-test/');
        const checkPage = async (number: number, recordingId: string) => {
          const cards = page.locator('#records > .record-card');
          await cards.filter({ hasText: recordingId.slice(0, 8) }).waitFor();
          expect(await cards.count()).toBe(1);
          expect(await page.locator('#page').textContent()).toContain(
            'Page ' + number + ' of ',
          );
        };
        await checkPage(1, liveId);
        expect(await page.locator('#previous').isDisabled()).toBe(true);
        await page.locator('#next').click();
        await checkPage(2, id);
        await view();
        expect(await modal.textContent()).toContain('v2');
        await click('Close preview');
        await page.locator('#next').click();
        await checkPage(3, failedId);
        const failed = page
          .locator('.record-card')
          .filter({ hasText: failedId.slice(0, 8) })
          .first();
        expect(
          await failed
            .getByRole('button', { name: 'Generate Medical Report' })
            .isDisabled(),
        ).toBe(true);
        await page.locator('#previous').click();
        await checkPage(2, id);
        await page.locator('#refresh').click();
        await checkPage(1, liveId);
        const legacy = page
          .locator('.record-card')
          .filter({ hasText: liveId.slice(0, 8) });
        await legacy
          .getByRole('button', { name: 'Generate Medical Report' })
          .click();
        await click('Generate Medical Report');
        await modal.getByText(turns[0], { exact: true }).first().waitFor();
        await click('Regenerate report');
        await click('Regenerate Medical Report');
        await modal.getByText(/Clinical consultation report · v2/).waitFor();
        await modal.getByText(/Partial draft. Check Review Warnings/).waitFor();
        await click('Review Warnings');
        await modal
          .getByText(/Finding excluded. A detail did not match/)
          .waitFor();
        await click('JSON Response');
        const partial = JSON.parse((await modal.locator('pre').textContent())!);
        expect(partial.status).toBe('PARTIAL');
        expect(partial.clinicalData.followUp).toEqual([]);
        expect(partial.clinicalData.chiefComplaint).toHaveLength(1);
        expect(JSON.stringify(partial)).not.toContain(
          'unsupported model wording',
        );
        await click('Version History');
        await modal.getByRole('button', { name: /Live scribe v1/ }).click();
        await modal.getByText(/Clinical consultation report · v1/).waitFor();
        await click('Close preview');
        expect(live).toHaveBeenCalledTimes(2);
        expect(errors).toEqual([]);
      } finally {
        await browser.close();
      }
    },
    65000,
  );
});
