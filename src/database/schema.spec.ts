import { ConfigService } from '@nestjs/config';
import type { DataSource, QueryRunner } from 'typeorm';
import {
  databaseOptions,
  initializeDatabase,
} from './config/database.config.js';
import { AudioSession } from './entities/audio-session.entity.js';
import { Consultation } from './entities/consultation.entity.js';
import { PrescriptionDraft } from './entities/prescription-draft.entity.js';
import { Transcript } from './entities/transcript.entity.js';
import { SpeakerType } from './enums/speaker-type.enum.js';

const testUrl = process.env.TEST_DATABASE_URL;

// Opt in only with a dedicated, already migrated database. Never fall back to DATABASE_URL.
describe.skipIf(!testUrl)('PostgreSQL telemedicine schema', () => {
  let source: DataSource;
  let runner: QueryRunner;
  let consultationId: string;

  beforeAll(async () => {
    if (!testUrl || !new URL(testUrl).pathname.endsWith('_test')) {
      throw new Error(
        'TEST_DATABASE_URL must name a dedicated *_test database.',
      );
    }
    const config = new ConfigService({
      DATABASE_URL: testUrl,
      DATABASE_SSL: process.env.TEST_DATABASE_SSL ?? 'true',
    });
    source = await initializeDatabase(databaseOptions(config));
  });

  beforeEach(async () => {
    runner = source.createQueryRunner();
    await runner.startTransaction();
    const consultation = await runner.manager.save(Consultation, {
      doctorId: 'synthetic-doctor',
      patientId: 'synthetic-patient',
    });
    consultationId = consultation.id;
  });

  afterEach(async () => {
    try {
      if (runner.isTransactionActive) await runner.rollbackTransaction();
    } finally {
      await runner.release();
    }
  });

  afterAll(async () => {
    if (source?.isInitialized) await source.destroy();
  });

  it('loads both sides of the relationships and preserves text and numeric precision', async () => {
    const db = runner.manager;
    const fileSizeBytes = '9007199254740993';
    const estimatedCostUsd = '0.000123';
    const originalText = 'नमस्ते Hello';
    const speakerSegments = [
      {
        speaker: SpeakerType.DOCTOR,
        text: originalText,
        startMs: 0,
        endMs: 1200,
        languages: ['ne', 'en'],
      },
    ];
    for (const speakerType of [SpeakerType.DOCTOR, SpeakerType.PATIENT]) {
      await db.insert(AudioSession, {
        consultationId,
        speakerType,
        audioFormat: 'webm',
        fileSizeBytes,
      });
    }
    const transcript = await db.save(Transcript, {
      consultationId,
      originalText,
      speakerSegments,
      detectedLanguages: ['ne', 'en'],
    });
    const draft = await db.save(PrescriptionDraft, {
      consultationId,
      transcriptId: transcript.id,
      estimatedCostUsd,
    });
    const record = await db.findOneOrFail(Consultation, {
      where: { id: consultationId },
      relations: {
        audioSessions: true,
        transcripts: { prescriptionDraft: true },
        prescriptionDraft: { transcript: true, consultation: true },
      },
    });
    expect(record.audioSessions).toHaveLength(2);
    expect(record.audioSessions?.[0]).toMatchObject({
      fileSizeBytes,
      storageProvider: 'wasabi',
      totalChunks: 0,
    });
    expect(record.transcripts?.[0]).toMatchObject({
      originalText,
      speakerSegments,
      prescriptionDraft: { id: draft.id },
    });
    expect(record.prescriptionDraft).toMatchObject({
      consultation: { id: consultationId },
      transcript: { id: transcript.id },
      estimatedCostUsd,
      reviewRequired: true,
      reviewReasons: [],
      schemaVersion: '1.0',
      aiGeneratedData: null,
      doctorEditedData: null,
      approvedData: null,
    });
  });

  it('rejects a transcript from a different consultation', async () => {
    const db = runner.manager;
    const other = await db.save(Consultation, {
      doctorId: 'synthetic',
      patientId: 'other',
    });
    const transcript = await db.save(Transcript, { consultationId: other.id });
    await expect(
      db.insert(PrescriptionDraft, {
        consultationId,
        transcriptId: transcript.id,
      }),
    ).rejects.toMatchObject({
      code: '23503',
      constraint: 'fk_prescription_drafts_transcript_consultation',
    });
  });

  it('rejects a second unlinked legacy transcript', async () => {
    await runner.manager.insert(Transcript, { consultationId });
    await expect(
      runner.manager.insert(Transcript, { consultationId }),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('supports multiple recordings per consultation but only one transcript per recording', async () => {
    const db = runner.manager;
    const recording = {
      consultationId,
      speakerType: SpeakerType.MIXED,
      audioFormat: 'ogg',
    };
    const first = await db.save(AudioSession, { ...recording });
    const second = await db.save(AudioSession, { ...recording });
    for (const session of [first, second]) {
      await db.insert(Transcript, {
        consultationId,
        audioSessionId: session.id,
      });
    }
    expect(await db.countBy(Transcript, { consultationId })).toBe(2);
    await expect(
      db.insert(Transcript, { consultationId, audioSessionId: first.id }),
    ).rejects.toMatchObject({
      code: '23505',
      constraint: 'uq_transcripts_audio_session_id',
    });
  });

  it('rejects a recording linked to a different consultation', async () => {
    const db = runner.manager;
    const other = await db.save(Consultation, {
      doctorId: 'synthetic',
      patientId: 'other',
    });
    const session = await db.save(AudioSession, {
      consultationId,
      speakerType: SpeakerType.MIXED,
      audioFormat: 'ogg',
    });
    await expect(
      db.insert(Transcript, {
        consultationId: other.id,
        audioSessionId: session.id,
      }),
    ).rejects.toMatchObject({
      constraint: 'fk_transcripts_audio_consultation',
    });
  });

  it('restricts deletion of referenced consultations', async () => {
    await runner.manager.insert(Transcript, { consultationId });
    await expect(
      runner.manager.delete(Consultation, { id: consultationId }),
    ).rejects.toMatchObject({
      constraint: 'fk_transcripts_consultation',
      code: expect.stringMatching(/^(23001|23503)$/),
    });
  });

  it('rejects a second draft for the same transcript and consultation', async () => {
    const db = runner.manager;
    const transcript = await db.save(Transcript, { consultationId });
    const ids = { consultationId, transcriptId: transcript.id };
    await db.insert(PrescriptionDraft, { ...ids });
    await expect(db.insert(PrescriptionDraft, ids)).rejects.toMatchObject({
      code: '23505',
    });
  });

  it('rejects negative costs', async () => {
    const db = runner.manager;
    const transcript = await db.save(Transcript, { consultationId });
    await expect(
      db.insert(PrescriptionDraft, {
        consultationId,
        transcriptId: transcript.id,
        estimatedCostUsd: '-0.000001',
      }),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('rejects negative token counts', async () => {
    await expect(
      runner.manager.insert(Transcript, { consultationId, inputTokens: -1 }),
    ).rejects.toMatchObject({ code: '23514' });
  });
});
