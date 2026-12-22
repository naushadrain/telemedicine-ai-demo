import { ConfigService } from '@nestjs/config';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  databaseOptions,
  initializeDatabase,
} from '../../database/config/database.config.js';
import { Consultation } from '../../database/entities/consultation.entity.js';
import { AudioSession } from '../../database/entities/audio-session.entity.js';
import { SpeakerType } from '../../database/enums/speaker-type.enum.js';
import { WasabiConfig } from '../storage/wasabi.config.js';
import { WasabiService } from '../storage/wasabi.service.js';
import { AudioService } from './audio.service.js';

const testUrl = process.env.TEST_DATABASE_URL;
describe.skipIf(!testUrl)('Audio service with PostgreSQL', () => {
  it('persists the upload lifecycle and the exact metadata on the migrated schema', async () => {
    if (!testUrl || !new URL(testUrl).pathname.endsWith('_test'))
      throw new Error('A dedicated *_test database is required.');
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
      const consultations = runner.manager.getRepository(Consultation);
      const sessions = runner.manager.getRepository(AudioSession);
      const { id } = await consultations.save({
        doctorId: 'synthetic-doctor',
        patientId: 'synthetic-patient',
      });
      const upload = vi.fn(async () => {
        const row = await sessions.findOneByOrFail({ consultationId: id });
        expect(row).toMatchObject({
          status: 'UPLOADING',
          endedAt: null,
          totalChunks: 0,
        });
      });
      const storage = { upload, delete: vi.fn() } as unknown as WasabiService;
      const config = {
        prefix: 'audio',
        bucket: 'test-audio',
        maxBytes: 52428800,
      } as WasabiConfig;
      const service = new AudioService(
        consultations,
        sessions,
        storage,
        config,
      );
      const path = resolve('test/fixtures/silence.wav');
      const file = {
        path,
        size: readFileSync(path).length,
      } as Express.Multer.File;
      const dto = { consultationId: id, speakerType: SpeakerType.DOCTOR };
      const result = await service.upload(dto, file);
      const complete = await sessions.findOneByOrFail({ id: result.data.id });
      expect(complete).toMatchObject({
        status: 'COMPLETED',
        storageKey: result.data.storageKey,
        fileSizeBytes: '32044',
        sampleRate: 16000,
        durationSeconds: 1,
        channels: 1,
        createdAt: expect.any(Date),
        updatedAt: expect.any(Date),
        endedAt: expect.any(Date),
      });
      upload.mockRejectedValueOnce(new Error('private connection details'));
      await expect(service.upload(dto, file)).rejects.toThrow(
        'Audio storage unavailable.',
      );
      const list = await service.list(id);
      expect(list.map((row) => row.status).sort()).toEqual([
        'COMPLETED',
        'FAILED',
      ]);
    } finally {
      if (runner.isTransactionActive) await runner.rollbackTransaction();
      await runner.release();
      await source.destroy();
    }
  });
});
