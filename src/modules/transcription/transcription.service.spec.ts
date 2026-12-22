import { ConfigService } from '@nestjs/config';
import { copyFile, stat } from 'node:fs/promises';
import {
  databaseOptions,
  initializeDatabase,
} from '../../database/config/database.config.js';
import { AudioSession } from '../../database/entities/audio-session.entity.js';
import { Consultation } from '../../database/entities/consultation.entity.js';
import { Transcript } from '../../database/entities/transcript.entity.js';
import { AudioStatus } from '../../database/enums/audio-status.enum.js';
import { SpeakerType } from '../../database/enums/speaker-type.enum.js';
import { OpenAiConfig } from '../openai/openai.config.js';
import type { OpenAiService } from '../openai/openai.service.js';
import type { WasabiConfig } from '../storage/wasabi.config.js';
import type { WasabiService } from '../storage/wasabi.service.js';
import { TranscriptionService } from './transcription.service.js';

const testUrl = process.env.TEST_DATABASE_URL;
it.skipIf(!testUrl)(
  'persists failed and completed attempts on one PostgreSQL row per recording',
  async () => {
    if (!testUrl || !new URL(testUrl).pathname.endsWith('_test'))
      throw new Error('Dedicated *_test database required.');
    const source = await initializeDatabase(
      databaseOptions(
        new ConfigService({
          DATABASE_URL: testUrl,
          DATABASE_SSL: process.env.TEST_DATABASE_SSL ?? 'true',
        }),
      ),
    );
    const runner = source.createQueryRunner();
    try {
      await runner.startTransaction();
      const db = runner.manager;
      const { id: consultationId } = await db.save(Consultation, {
        doctorId: 'synthetic-doctor',
        patientId: 'synthetic-patient',
      });
      const file = 'test/fixtures/silence.ogg';
      const { id } = await db.save(AudioSession, {
        consultationId,
        speakerType: SpeakerType.MIXED,
        storageBucket: 'test',
        storageKey: 'test.ogg',
        audioFormat: 'ogg',
        fileSizeBytes: String((await stat(file)).size),
        status: AudioStatus.COMPLETED,
      });
      const download = vi.fn(async (_key: string, path: string) => {
        const row = await db.findOneByOrFail(Transcript, {
          audioSessionId: id,
        });
        expect(row.status).toBe('PROCESSING');
        await copyFile(file, path);
        return (await stat(path)).size;
      });
      const transcribe = vi
        .fn()
        .mockRejectedValueOnce(new Error('sensitive information'))
        .mockResolvedValue({
          originalText: 'नमस्ते Hello',
          detectedLanguages: ['ne', 'en'],
          inputTokens: null,
          outputTokens: null,
        });
      const service = new TranscriptionService(
        db.getRepository(AudioSession),
        db.getRepository(Consultation),
        db.getRepository(Transcript),
        { download } as unknown as WasabiService,
        { bucket: 'test' } as WasabiConfig,
        { transcribe } as unknown as OpenAiService,
        { apiKey: 'test', model: 'gpt-transcribe' } as OpenAiConfig,
      );
      await expect(service.generate(id)).rejects.toMatchObject({ status: 500 });
      const failed = await db.findOneByOrFail(Transcript, {
        audioSessionId: id,
      });
      expect(failed.status).toBe('FAILED');
      expect(failed.errorMessage).not.toContain('sensitive');
      const result = await service.generate(id);
      expect(result).toMatchObject({
        id: failed.id,
        consultationId,
        audioSessionId: id,
        status: 'COMPLETED',
        originalText: 'नमस्ते Hello',
        inputTokens: null,
        outputTokens: null,
        detectedLanguages: ['ne', 'en'],
        speakerSegments: [],
        errorMessage: null,
        completedAt: expect.any(Date),
      });
      expect(await service.generate(id)).toEqual(result);
      expect(transcribe).toHaveBeenCalledTimes(2);
      expect(await service.list(consultationId)).toHaveLength(1);
    } finally {
      if (runner.isTransactionActive) await runner.rollbackTransaction();
      await runner.release();
      await source.destroy();
    }
  },
);
