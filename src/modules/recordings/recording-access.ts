import { Injectable, UnauthorizedException } from '@nestjs/common';
import {
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { join, resolve } from 'node:path';
import { isUUID } from 'class-validator';
import type { Response } from 'express';
import { isLocalDevelopmentRequest } from '../realtime-transcription/local-request.js';

function limit(name: string, fallback: number, max: number) {
  const n = Number(process.env[name] ?? fallback);
  if (!Number.isSafeInteger(n) || n < 1 || n > max)
    throw new Error('Invalid ' + name);
  return n;
}

const cookieName = 'scribe_recordings';
const lifetime = 30 * 86400_000;

// A local browser profile is the principal in this development-only application.
// No request field, query parameter or WebSocket payload can select another user.
@Injectable()
export class RecordingAccess {
  readonly root = resolve(process.env.RECORDING_DIR || '.recordings-local');
  readonly maxSeconds = limit('RECORDING_MAX_SECONDS', 3600, 14400);
  readonly maxBytes = Math.min(
    limit('RECORDING_MAX_PCM_BYTES', 172800000, 691200000),
    this.maxSeconds * 48000,
  );
  readonly maxActive = limit('RECORDING_MAX_ACTIVE', 64, 128);
  readonly timeout = limit('RECORDING_UPLOAD_TIMEOUT_MS', 30000, 120000);
  readonly retention = limit('RECORDING_RETRY_HOURS', 24, 168) * 3600000;
  readonly installationId: string;
  private readonly secret: Buffer;

  constructor() {
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    const dir = lstatSync(this.root);
    if (
      !dir.isDirectory() ||
      (process.platform !== 'win32' && dir.mode & 0o077)
    )
      throw new Error('Recording directory must be private.');
    const path = join(this.root, 'identity');
    try {
      writeFileSync(
        path,
        randomUUID() + '.' + randomBytes(32).toString('hex'),
        { mode: 0o600, flag: 'wx' },
      );
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    if (!lstatSync(path).isFile())
      throw new Error('Invalid local identity file.');
    const [id, key] = readFileSync(path, 'utf8').split('.');
    if (!isUUID(id, '4') || !/^[a-f0-9]{64}$/.test(key))
      throw new Error('Invalid local identity.');
    this.installationId = id;
    this.secret = Buffer.from(key, 'hex');
  }

  private sign(value: string) {
    return createHmac('sha256', this.secret).update(value).digest('base64url');
  }

  read(req?: IncomingMessage) {
    if (!req || !isLocalDevelopmentRequest(req)) return;
    const value = req.headers.cookie
      ?.split(/;\s*/)
      .find((part) => part.startsWith(cookieName + '='))
      ?.slice(cookieName.length + 1);
    const [id, exp, signature, extra] = (value ?? '').split('.');
    if (
      extra !== undefined ||
      !isUUID(id, '4') ||
      !/^\d{13}$/.test(exp) ||
      Number(exp) <= Date.now() ||
      !/^[a-zA-Z0-9_-]{43}$/.test(signature)
    )
      return;
    if (
      timingSafeEqual(
        Buffer.from(signature),
        Buffer.from(this.sign(id + '.' + exp)),
      )
    )
      return id;
  }

  issue(req: IncomingMessage, res: Response) {
    const id = this.read(req) ?? randomUUID();
    const payload = id + '.' + (Date.now() + lifetime);
    res.cookie(cookieName, payload + '.' + this.sign(payload), {
      httpOnly: true,
      sameSite: 'strict',
      path: '/',
      maxAge: lifetime,
    });
  }

  require(req: IncomingMessage) {
    const id = this.read(req);
    if (!id)
      throw new UnauthorizedException(
        'Open the local microphone page to establish a recording session.',
      );
    return id;
  }
}
