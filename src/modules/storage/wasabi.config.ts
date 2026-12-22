import { Injectable, Logger } from '@nestjs/common';

function numberSetting(name: string, fallback: number, max: number) {
  const raw = process.env[name] ?? String(fallback);
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || value < 1 || value > max) {
    throw new Error(name + ' must be an integer between 1 and ' + max);
  }
  return value;
}

@Injectable()
export class WasabiConfig {
  readonly accessKeyId = process.env.WASABI_ACCESS_KEY_ID?.trim() ?? '';
  readonly secretAccessKey = process.env.WASABI_SECRET_ACCESS_KEY?.trim() ?? '';
  readonly bucket = process.env.WASABI_BUCKET_NAME?.trim() ?? '';
  readonly region = process.env.WASABI_REGION?.trim() ?? '';
  readonly endpoint = process.env.WASABI_ENDPOINT?.trim() ?? '';
  readonly enabled: boolean;
  readonly expiry = numberSetting('WASABI_SIGNED_URL_EXPIRY', 300, 604800);
  readonly maxBytes = numberSetting(
    'MAX_AUDIO_FILE_SIZE',
    52428800,
    5 * 1024 ** 3,
  );
  readonly prefix = process.env.WASABI_AUDIO_PREFIX ?? 'audio';

  constructor() {
    if (
      this.prefix.length > 800 ||
      !this.prefix.split('/').every((part) => /^[a-zA-Z0-9_-]+$/.test(part))
    ) {
      throw new Error('Invalid WASABI_AUDIO_PREFIX.');
    }
    const settings = {
      WASABI_ACCESS_KEY_ID: this.accessKeyId,
      WASABI_SECRET_ACCESS_KEY: this.secretAccessKey,
      WASABI_BUCKET_NAME: this.bucket,
      WASABI_REGION: this.region,
      WASABI_ENDPOINT: this.endpoint,
    };
    this.enabled = Object.values(settings).some(Boolean);
    if (!this.enabled && process.env.NODE_ENV === 'development') {
      Logger.warn(
        'Wasabi is unconfigured. Audio routes are disabled. See .env.example.',
        WasabiConfig.name,
      );
      return;
    }
    const missing = Object.entries(settings)
      .filter(([, value]) => !value)
      .map(([name]) => name);
    if (missing.length) {
      throw new Error(
        'Missing required Wasabi settings: ' + missing.join(', '),
      );
    }
    const url = URL.parse(this.endpoint);
    if (
      !url ||
      url.protocol !== 'https:' ||
      !url.hostname.endsWith('.wasabisys.com') ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== '/'
    ) {
      throw new Error('WASABI_ENDPOINT must be an HTTPS Wasabi service URL.');
    }
    if (
      !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(this.bucket) ||
      this.bucket.includes('..') ||
      /^\d+\.\d+\.\d+\.\d+$/.test(this.bucket)
    )
      throw new Error('Invalid WASABI_BUCKET_NAME.');
    if (!/^[a-z0-9-]+$/.test(this.region))
      throw new Error('Invalid WASABI_REGION.');
  }
}
