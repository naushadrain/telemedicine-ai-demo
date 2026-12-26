import { CHUNK_BYTES, MAX_PENDING } from './pcm.js';

const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function counters() {
  return {
    sent: 0,
    ack: 0,
    sentBytes: 0,
    ackBytes: 0,
    queue: 0,
    peakQueue: 0,
    average: 0,
    maximum: 0,
    missing: 0,
    duplicates: 0,
    unexpected: 0,
    captured: 0,
    capturedBytes: 0,
    sessionId: '',
    recordingId: '',
  };
}

// One instance owns one socket. Microphone capture cannot rewind or retry.
export class AudioStream {
  constructor(socket, hooks) {
    this.socket = socket;
    this.hooks = hooks;
    this.stats = counters();
    this.aiPending = !!hooks.transcribe;
    this.queue = [];
    this.phase = 'connecting';
    socket.onmessage = ({ data }) => this.receive(data);
    socket.onerror = () => this.finish('SOCKET_ERROR');
    socket.onclose = () => this.finish('DISCONNECTED');
    this.wait('CONNECT_TIMEOUT');
  }

  wait(code, timeout = 5000) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.finish(code), timeout);
  }

  send(event, data, timeout) {
    try {
      if (this.socket.readyState !== 1) return this.finish('DISCONNECTED');
      this.socket.send(JSON.stringify({ event, data }));
      this.wait(
        timeout,
        event === 'audio:start' && this.hooks.persist ? 20000 : 5000,
      );
    } catch {
      this.finish('SOCKET_ERROR');
    }
  }

  receive(frame) {
    if (this.phase === 'closed') return;
    let message;
    try {
      message = JSON.parse(frame);
    } catch {
      return this.finish('INVALID_MESSAGE');
    }
    const { event, data } = message ?? {};
    if (event === 'error') {
      const code = [
        'SESSION_ALREADY_ACTIVE',
        'INVALID_SESSION_ID',
        'SESSION_NOT_FOUND',
        'INVALID_BASE64',
        'INVALID_CHUNK_INDEX',
        'DUPLICATE_CHUNK',
        'OUT_OF_ORDER_CHUNK',
        'CHUNK_TOO_LARGE',
        'UNAUTHORIZED',
        'CONSENT_REQUIRED',
        'RECORDING_BUSY',
        'RECORDINGS_MIGRATION_REQUIRED',
        'DATABASE_UNAVAILABLE',
        'STORAGE_UNAVAILABLE',
        'TEMP_UNAVAILABLE',
        'TEMP_WRITE_FAILED',
        'RECORDING_LIMIT',
        'INVALID_PCM',
      ].includes(data?.code)
        ? data.code
        : 'SERVER_REJECTED';
      return this.finish(code);
    }
    const s = this.stats;
    if (event === 'audio:ack') return this.acknowledge(data);
    if (
      typeof event === 'string' &&
      (event.startsWith('full-transcription:') ||
        event === 'transcription-comparison:completed')
    ) {
      if (
        data?.recordingId === s.recordingId &&
        data?.sessionId === s.sessionId
      )
        this.hooks.fullEvent?.(event, data);
      return;
    }
    if (typeof event === 'string' && event.startsWith('medical-report:')) {
      if (
        !this.reportPending ||
        data?.sessionId !== s.sessionId ||
        data.recordingId !== s.recordingId
      )
        return;
      const kind = event.slice('medical-report:'.length);
      if (kind === 'failed' || kind === 'saved') this.reportPending = false;
      this.hooks.report(kind, data);
      return this.settle();
    }
    if (typeof event === 'string' && event.startsWith('transcript:')) {
      if (
        !this.savePending ||
        data?.sessionId !== s.sessionId ||
        data.recordingId !== s.recordingId
      )
        return;
      const kind = event.slice('transcript:'.length);
      if (kind === 'saved' || kind === 'save-failed') this.savePending = false;
      this.hooks.persistence(kind, data);
      return this.settle();
    }
    if (typeof event === 'string' && event.startsWith('transcription:')) {
      if (
        !this.aiPending ||
        !s.recordingId ||
        data?.recordingId !== s.recordingId ||
        data.sessionId !== s.sessionId
      )
        return;
      const kind = event.slice('transcription:'.length);
      if (['completed', 'failed', 'interrupted'].includes(kind))
        this.aiPending = false;
      this.hooks.transcript(kind, data);
      return this.settle();
    }
    if (typeof event === 'string' && event.startsWith('recording:')) {
      if (
        !s.recordingId ||
        data?.recordingId !== s.recordingId ||
        data.sessionId !== s.sessionId
      )
        return this.finish('INVALID_MESSAGE');
      if (event === 'recording:failed') {
        const code = [
          'DATABASE_UNAVAILABLE',
          'UPLOAD_FAILED',
          'UPLOAD_TIMEOUT',
          'TEMP_WRITE_FAILED',
          'EMPTY_RECORDING',
          'RECORDING_LIMIT',
          'INVALID_WAV',
        ].includes(data.code)
          ? data.code
          : 'RECORDING_FAILED';
        this.recordingResult = code;
        this.hooks.progress('FAILED', s.recordingId);
        if (this.phase !== 'saving' && code !== 'TEMP_WRITE_FAILED')
          return this.finish(code);
        return this.settle();
      }
      if (
        this.phase !== 'saving' ||
        data.success !== true ||
        event !== 'recording:' + String(data.status).toLowerCase()
      )
        return this.finish('INVALID_MESSAGE');
      if (data.status === 'COMPLETED') {
        if (this.lastStatus !== 'UPLOADING')
          return this.finish('INVALID_MESSAGE');
        this.hooks.progress(data.status, s.recordingId);
        this.recordingResult = '';
        this.hooks.fullSaved?.(s.recordingId);
        return this.settle();
      }
      if (
        data.status !==
          (this.lastStatus === 'PROCESSING' ? 'UPLOADING' : 'PROCESSING') ||
        this.lastStatus === 'UPLOADING'
      )
        return this.finish('INVALID_MESSAGE');
      this.lastStatus = data.status;
      this.hooks.progress(data.status, s.recordingId);
      return;
    }
    if (data?.success !== true) return this.finish('INVALID_MESSAGE');
    if (event === 'connected' && this.phase === 'connecting') {
      this.phase = 'starting';
      this.send(
        'audio:start',
        this.hooks.persist
          ? {
              persist: true,
              consent: true,
              ...(this.hooks.fullAudio && { fullAudio: this.hooks.fullAudio }),
              ...(this.aiPending && {
                transcriptionConsent: true,
                ...(this.hooks.scribeConsent && {
                  scribeConsent: true,
                  reportLanguage: this.hooks.reportLanguage,
                }),
                language: this.hooks.language || 'auto',
              }),
            }
          : {},
        'START_TIMEOUT',
      );
    } else if (event === 'audio:started' && this.phase === 'starting') {
      if (
        data.status !== 'ACTIVE' ||
        typeof data.sessionId !== 'string' ||
        !uuid.test(data.sessionId)
      ) {
        return this.finish('INVALID_SESSION_ID');
      }
      clearTimeout(this.timer);
      this.phase = 'active';
      s.sessionId = data.sessionId;
      if (this.hooks.persist) {
        if (
          !uuid.test(data.recordingId) ||
          data.recordingStatus !== 'RECORDING'
        )
          return this.finish('RECORDING_FAILED');
        s.recordingId = data.recordingId;
        this.reportPending =
          this.hooks.scribeConsent && data.medicalScribe === true;
        if (this.hooks.scribeConsent && !this.reportPending)
          this.hooks.report('disabled', { recordingId: s.recordingId });
        this.savePending =
          this.aiPending && data.transcriptPersistence === true;
        this.hooks.progress('RECORDING', s.recordingId);
      }
      this.hooks.started();
    } else if (event === 'audio:stopped' && this.phase === 'stopping') {
      if (
        data.status !== 'STOPPED' ||
        data.sessionId !== s.sessionId ||
        data.totalChunks !== s.ack ||
        data.totalBytes !== s.ackBytes ||
        s.ackBytes !== s.capturedBytes ||
        s.ack !== s.captured
      ) {
        return this.finish('STOP_MISMATCH');
      }
      if (this.hooks.persist) {
        if (data.recordingId !== s.recordingId)
          return this.finish('STOP_MISMATCH');
        this.phase = 'saving';
        this.wait('SAVE_TIMEOUT', 180000);
        this.settle();
      } else this.finish(s.ack ? '' : 'NO_AUDIO');
    } else {
      this.finish('INVALID_MESSAGE');
    }
  }

  settle() {
    if (
      this.phase === 'saving' &&
      !this.aiPending &&
      !this.reportPending &&
      !this.savePending &&
      this.recordingResult !== undefined
    )
      this.finish(this.recordingResult);
  }

  enqueue(buffer, index) {
    const s = this.stats;
    if (
      this.phase !== 'active' ||
      !(buffer instanceof ArrayBuffer) ||
      !buffer.byteLength ||
      buffer.byteLength > CHUNK_BYTES ||
      buffer.byteLength % 2 ||
      index !== s.captured ||
      s.capturedBytes !== index * CHUNK_BYTES
    ) {
      return this.finish('CAPTURE_INTERRUPTED');
    }
    if (s.captured - s.ack >= MAX_PENDING) return this.finish('QUEUE_OVERFLOW');
    this.queue.push(buffer);
    s.captured++;
    s.capturedBytes += buffer.byteLength;
    this.pump();
    this.update();
  }

  flushed(chunks, bytes) {
    if (
      this.phase !== 'active' ||
      chunks !== this.stats.captured ||
      bytes !== this.stats.capturedBytes
    ) {
      return this.finish('CAPTURE_INTERRUPTED');
    }
    this.phase = 'draining';
    this.drainTimer = setTimeout(() => this.finish('DRAIN_TIMEOUT'), 15000);
    this.pump();
  }

  pump() {
    if (this.phase === 'closed' || this.pending || this.retry) return;
    const s = this.stats;
    if (this.queue.length === 0) {
      if (this.phase === 'draining') {
        clearTimeout(this.drainTimer);
        this.phase = 'stopping';
        this.send('audio:stop', { sessionId: s.sessionId }, 'STOP_TIMEOUT');
      }
      return;
    }
    if (this.socket.bufferedAmount > 0) {
      if (!this.blocked) {
        this.blocked = true;
        this.wait('BACKPRESSURE_TIMEOUT');
      }
      this.retry = setTimeout(() => {
        this.retry = undefined;
        this.pump();
      }, 20);
      return;
    }
    this.blocked = false;
    const chunk = this.queue.shift();
    const audioBase64 = btoa(String.fromCharCode(...new Uint8Array(chunk)));
    const chunkIndex = s.sent++;
    s.sentBytes += chunk.byteLength;
    this.pending = { bytes: chunk.byteLength, at: performance.now() };
    this.send(
      'audio:chunk',
      { sessionId: s.sessionId, chunkIndex, audioBase64 },
      'ACK_TIMEOUT',
    );
  }

  acknowledge(data) {
    const s = this.stats;
    if (
      data?.sessionId === s.sessionId &&
      Number.isSafeInteger(data.chunkIndex) &&
      data.chunkIndex >= 0 &&
      data.chunkIndex < s.ack
    ) {
      s.duplicates++;
      return this.finish('DUPLICATE_ACK');
    }
    if (
      !this.pending ||
      data?.success !== true ||
      data.sessionId !== s.sessionId ||
      data.chunkIndex !== s.ack ||
      data.chunkBytes !== this.pending.bytes ||
      data.totalChunks !== s.sent ||
      data.totalBytes !== s.sentBytes ||
      data.expectedChunkIndex !== s.sent
    ) {
      s.unexpected++;
      return this.finish('INVALID_ACK');
    }
    clearTimeout(this.timer);
    const latency = performance.now() - this.pending.at;
    this.pending = undefined;
    s.ack++;
    s.ackBytes = s.sentBytes;
    s.average += (latency - s.average) / s.ack;
    s.maximum = Math.max(s.maximum, latency);
    this.hooks.ack();
    this.pump();
    this.update();
  }

  update() {
    if (this.phase === 'closed') return;
    const s = this.stats;
    s.queue = this.queue.length;
    s.peakQueue = Math.max(s.peakQueue, s.queue);
    this.hooks.change(s);
  }

  finish(code) {
    if (this.phase === 'closed') return;
    if (this.reportPending) {
      this.reportPending = false;
      this.hooks.report('disconnected', {
        recordingId: this.stats.recordingId,
      });
    }
    if (this.savePending) {
      this.savePending = false;
      this.hooks.persistence('save-failed', {
        status: 'UNCONFIRMED',
        code: 'CONNECTION_ENDED',
      });
    }
    if (this.aiPending) {
      this.aiPending = false;
      this.hooks.transcript('interrupted', { code: 'INCOMPLETE' });
    }
    if (this.phase === 'saving' && this.recordingResult !== undefined)
      code = this.recordingResult;
    this.phase = 'closed';
    clearTimeout(this.timer);
    clearTimeout(this.drainTimer);
    clearTimeout(this.retry);
    this.stats.missing = this.stats.sent - this.stats.ack;
    this.stats.queue = this.queue.length;
    this.queue.length = 0;
    this.pending = undefined;
    this.socket.onclose = this.socket.onerror = this.socket.onmessage = null;
    this.socket.close();
    this.hooks.done(code, this.stats);
  }
}
