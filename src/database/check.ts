import { NestFactory } from '@nestjs/core';
import { DatabaseModule } from './database.module.js';

try {
  const app = await NestFactory.createApplicationContext(DatabaseModule, {
    abortOnError: false,
    logger: false,
  });
  await app.close();
  console.log('SUCCESS - Neon PostgreSQL responded to SELECT 1.');
} catch (error) {
  console.error(
    'FAILED -',
    error instanceof Error ? error.message : 'Database check failed.',
  );
  process.exitCode = 1;
}
