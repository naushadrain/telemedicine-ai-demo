import { Logger, Inject, Optional } from '@nestjs/common';
import { TranscriptionJobService } from '../transcription-optimization/transcription-job.service.js';
import {
  ConnectedSocket,
  MessageBody,
  SubscribeMessage,
  WebSocketGateway,
  type OnGatewayConnection,
  type OnGatewayDisconnect,
} from '@nestjs/websockets';
import { isUUID } from 'class-validator';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import {
  WebSocket as Socket,
  type WebSocket,
  type VerifyClientCallbackAsync,
} from 'ws';
import { limits } from './realtime-transcription.config.js';
import { OpenAIRealtimeService } from './openai-realtime.service.js';
import type { TranscriptionSession } from './transcription-session.js';
import { isLocalDevelopmentRequest } from './local-request.js';
import {
  RecordingsService,
  RecordingFailure,
  type Capture,
} from '../recordings/recordings.service.js';

interface ActiveSession {
  sessionId: string;
  startTimeMs: number;
  totalChunks: number;
  totalBytes: number;
  capture?: Capture;
  fullAudio?: Record<string, unknown>;
  transcription?: TranscriptionSession;
  storageFailed?: boolean;
  deadline?: NodeJS.Timeout;
}

function sessionError(
  code: string,
  message: string,
  expectedChunkIndex?: number,
) {
  return {
    event: 'error',
    data: {
      success: false,
      code,
      message,
      ...(expectedChunkIndex !== undefined && { expectedChunkIndex }),
    },
  };
}

function decodedChunk(value: unknown) {
  if (typeof value !== 'string' || !value.length || value.length % 4 !== 0) {
    return sessionError(
      'INVALID_BASE64',
      'Provide nonempty standard Base64 in data.audioBase64.',
    );
  }
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  if ((value.length / 4) * 3 - padding > limits.chunkBytes) {
    return sessionError(
      'CHUNK_TOO_LARGE',
      'Decoded audio exceeds ' + limits.chunkBytes + ' bytes.',
    );
  }
  // Node's decoder tolerates whitespace, URL-safe characters and incorrect
  // padding. Only accept the exact canonical encoding of the decoded bytes.
  const bytes = Buffer.from(value, 'base64');
  if (bytes.toString('base64') !== value) {
    return sessionError(
      'INVALID_BASE64',
      'Use standard Base64 with correct padding and no whitespace.',
    );
  }
  return bytes;
}

// Reject non-local requests before the HTTP connection is upgraded.
const verifyClient: VerifyClientCallbackAsync = ({ req }, done) => {
  if (isLocalDevelopmentRequest(req)) done(true);
  else done(false, 403, 'Local development only');
};

// The native adapter silently drops malformed or unknown events by default.
export function parseRealtimeMessage(frame: unknown) {
  if (typeof frame === 'string') {
    try {
      const message: unknown = JSON.parse(frame);
      if (
        message &&
        typeof message === 'object' &&
        'event' in message &&
        (message.event === 'ping' ||
          message.event === 'audio:start' ||
          message.event === 'audio:chunk' ||
          message.event === 'audio:stop')
      ) {
        return {
          event: message.event,
          data: 'data' in message ? message.data : null,
        };
      }
    } catch {
      // Never log or reflect the invalid frame.
    }
  }
  return { event: 'invalid', data: null };
}

// WsAdapter applies these bounds separately to each connection. The next
// handler waits for the previous one, including any asynchronous interceptors.
export const realtimeAdapterOptions = {
  messageParser: parseRealtimeMessage,
  maxConcurrentMessages: 1,
  maxSendBufferSize: 1024 * 1024,
};

@WebSocketGateway({
  path: '/realtime-transcription',
  maxPayload: limits.messageBytes,
  verifyClient,
})
export class RealtimeTranscriptionGateway
  implements OnGatewayConnection<WebSocket>, OnGatewayDisconnect<WebSocket>
{
  private readonly logger = new Logger(RealtimeTranscriptionGateway.name);
  private readonly sessions = new WeakMap<WebSocket, ActiveSession>();
  private readonly owners = new WeakMap<WebSocket, string>();
  constructor(
    @Optional()
    @Inject(RecordingsService)
    private readonly recordings?: RecordingsService,
    @Optional()
    @Inject(OpenAIRealtimeService)
    private readonly ai?: OpenAIRealtimeService,
    @Optional()
    @Inject(TranscriptionJobService)
    private readonly full?: TranscriptionJobService,
  ) {}
  private activeCount = 0;

  get activeSessionCount() {
    return this.activeCount;
  }

  private release(client: WebSocket) {
    clearTimeout(this.sessions.get(client)?.deadline);
    if (this.sessions.delete(client)) this.activeCount--;
  }

  handleConnection(client: WebSocket, request?: IncomingMessage) {
    const owner = this.recordings?.access.read(request);
    if (owner) this.owners.set(client, owner);
    this.logger.log('Local WebSocket connected.');
    client.send(
      JSON.stringify({
        event: 'connected',
        data: {
          success: true,
          message: 'WebSocket connected.',
          timestamp: new Date().toISOString(),
          ...(owner &&
            this.ai && {
              transcriptionEnabled: this.ai.config.enabled,
              transcriptionModel: this.ai.config.model,
            }),
        },
      }),
      (error) => {
        if (error) {
          this.logger.warn('Could not send the connection event.');
          client.terminate();
        }
      },
    );
  }

  handleDisconnect(client: WebSocket) {
    this.owners.delete(client);
    this.abort(client, 'DISCONNECTED');
    this.logger.log('Local WebSocket disconnected.');
  }

  private abort(client: WebSocket, code: string) {
    const capture = this.sessions.get(client)?.capture;
    this.sessions
      .get(client)
      ?.transcription?.fail(
        code === 'DISCONNECTED' ? 'BROWSER_DISCONNECTED' : code,
      );
    this.release(client);
    if (capture && !capture.terminal)
      void this.recordings!.finish(capture, undefined, code).catch(() => {});
  }

  private notify(
    client: WebSocket,
    capture: Capture,
    status: string,
    code?: string,
  ) {
    if (client.readyState !== Socket.OPEN) return;
    const { id, sessionId } = capture.row;
    client.send(
      JSON.stringify({
        event: 'recording:' + status.toLowerCase(),
        data: {
          sessionId,
          recordingId: id,
          status,
          success: status !== 'FAILED',
          code,
        },
      }),
      (error) => {
        if (error) client.terminate();
      },
    );
  }

  @SubscribeMessage('audio:start')
  async startAudio(
    @ConnectedSocket() client: WebSocket,
    @MessageBody()
    data?: {
      persist?: boolean;
      consent?: boolean;
      consultationId?: unknown;
      transcriptionConsent?: boolean;
      fullAudio?: Record<string, unknown>;
      scribeConsent?: boolean;
      reportLanguage?: unknown;
      language?: unknown;
    },
  ) {
    if (client.readyState !== Socket.OPEN) {
      return sessionError('CONNECTION_CLOSED', 'Connection is no longer open.');
    }
    if (this.sessions.has(client)) {
      return sessionError(
        'SESSION_ALREADY_ACTIVE',
        'Stop the active session before starting another.',
      );
    }

    const sessionId = randomUUID();
    const startedAt = new Date().toISOString();
    let capture: Capture | undefined;
    if (data?.persist === true) {
      const owner = this.owners.get(client);
      if (!this.recordings || !owner)
        return sessionError(
          'UNAUTHORIZED',
          'Open the local microphone page first.',
        );
      if (data.consent !== true)
        return sessionError(
          'CONSENT_REQUIRED',
          'Recording consent is required.',
        );
      try {
        capture = await this.recordings.start(
          owner,
          sessionId,
          data.consultationId,
        );
      } catch (error) {
        return sessionError(
          error instanceof RecordingFailure
            ? error.code
            : 'DATABASE_UNAVAILABLE',
          'Recording could not start.',
        );
      }
      if (client.readyState !== Socket.OPEN || !this.owners.has(client)) {
        await this.recordings
          .finish(capture, undefined, 'DISCONNECTED')
          .catch(() => {});
        return sessionError(
          'CONNECTION_CLOSED',
          'Connection closed during setup.',
        );
      }
    }
    const active: ActiveSession = {
      sessionId,
      capture,
      startTimeMs: performance.now(),
      totalChunks: 0,
      totalBytes: 0,
      fullAudio: data?.fullAudio?.consent === true ? data.fullAudio : undefined,
    };
    const liveScribe =
      data?.scribeConsent === true && !active.fullAudio && this.ai?.scribeReady;
    if (capture) {
      if (data?.transcriptionConsent === true && this.ai)
        active.transcription = this.ai.start(
          client,
          sessionId,
          capture.row.id,
          data.language ?? 'auto',
          liveScribe
            ? { owner: capture.row.userId, language: data.reportLanguage }
            : undefined,
        );
      active.deadline = setTimeout(
        () => {
          if (this.sessions.get(client) !== active) return;
          this.abort(client, 'RECORDING_LIMIT');
          this.notify(client, capture, 'FAILED', 'RECORDING_LIMIT');
        },
        this.recordings!.access.maxSeconds * 1000 + 10000,
      );
      active.deadline.unref();
    }
    this.sessions.set(client, active);
    this.activeCount++;
    return {
      event: 'audio:started',
      data: {
        success: true,
        sessionId,
        status: 'ACTIVE',
        startedAt,
        ...(capture && {
          recordingId: capture.row.id,
          recordingStatus: 'RECORDING',
          ...(active.transcription && {
            transcriptPersistence: true,
            ...(liveScribe && { medicalScribe: true }),
          }),
        }),
      },
    };
  }

  private activeSession(client: WebSocket, data: unknown) {
    const sessionId =
      data && typeof data === 'object' && 'sessionId' in data
        ? data.sessionId
        : undefined;
    if (typeof sessionId !== 'string' || !isUUID(sessionId, '4')) {
      return sessionError(
        'INVALID_SESSION_ID',
        'Provide a valid session UUID in data.sessionId.',
      );
    }

    // Never search other sockets or reveal whether a supplied ID belongs to one.
    const session = this.sessions.get(client);
    if (!session || session.sessionId !== sessionId.toLowerCase()) {
      return sessionError(
        'SESSION_NOT_FOUND',
        'No matching active session on this connection.',
      );
    }

    return session;
  }

  @SubscribeMessage('audio:chunk')
  async audioChunk(
    @ConnectedSocket() client: WebSocket,
    @MessageBody()
    data: {
      sessionId?: unknown;
      chunkIndex?: unknown;
      audioBase64?: unknown;
    } | null,
  ) {
    const session = this.activeSession(client, data);
    if ('event' in session) return session;

    // With zero-based contiguous chunks, the count is also the next index.
    const expected = session.totalChunks;
    const index = data?.chunkIndex;
    if (
      typeof index !== 'number' ||
      !Number.isSafeInteger(index) ||
      index < 0
    ) {
      return sessionError(
        'INVALID_CHUNK_INDEX',
        'chunkIndex must be a non-negative integer.',
        expected,
      );
    }
    if (index < expected) {
      return sessionError(
        'DUPLICATE_CHUNK',
        'Chunk already accepted.',
        expected,
      );
    }
    if (index > expected) {
      return sessionError(
        'OUT_OF_ORDER_CHUNK',
        'Send the next expected chunk first.',
        expected,
      );
    }
    const bytes = decodedChunk(data?.audioBase64);
    if (!Buffer.isBuffer(bytes)) return bytes;
    const chunkBytes = bytes.length;
    if (
      session.storageFailed &&
      (chunkBytes % 2 ||
        chunkBytes > 12000 ||
        session.totalBytes !== index * 12000 ||
        session.totalBytes + chunkBytes > this.recordings!.access.maxBytes)
    ) {
      this.abort(client, 'INVALID_PCM');
      return sessionError('INVALID_PCM', 'Recording chunk was not accepted.');
    }
    if (session.capture && !session.storageFailed) {
      try {
        await this.recordings!.append(session.capture, index, bytes);
      } catch (error) {
        const code =
          error instanceof RecordingFailure ? error.code : 'TEMP_WRITE_FAILED';
        if (code !== 'TEMP_WRITE_FAILED' || !session.transcription?.active) {
          this.abort(client, code);
          return sessionError(code, 'Recording chunk was not accepted.');
        }
        // A failed local file cannot be finalized. Continue only with explicit
        // transport-only ACKs for the separately consented live transcript.
        session.storageFailed = true;
        this.notify(client, session.capture, 'FAILED', code);
        void this.recordings!.finish(session.capture, undefined, code).catch(
          () => {},
        );
      }
      if (this.sessions.get(client) !== session)
        return sessionError('SESSION_NOT_FOUND', 'Session closed.');
    }

    session.totalChunks++;
    session.totalBytes += chunkBytes;
    session.transcription?.append(bytes);
    return {
      event: 'audio:ack',
      data: {
        success: true,
        sessionId: session.sessionId,
        chunkIndex: index,
        chunkBytes,
        totalChunks: session.totalChunks,
        totalBytes: session.totalBytes,
        expectedChunkIndex: session.totalChunks,
        ...(session.storageFailed && { recordingAccepted: false }),
      },
    };
  }

  @SubscribeMessage('audio:stop')
  stopAudio(
    @ConnectedSocket() client: WebSocket,
    @MessageBody() data: unknown,
  ) {
    const session = this.activeSession(client, data);
    if ('event' in session) return session;
    this.release(client);
    const capture = session.capture;
    if (session.transcription)
      setImmediate(() => session.transcription!.stop());
    if (capture && !session.storageFailed) {
      // Let WsAdapter send the transport totals before persistence events.
      setImmediate(() => {
        void this.recordings!.finish(capture, (status) =>
          this.notify(client, capture, status),
        )
          .then(() => {
            this.notify(client, capture, 'COMPLETED');
            if (!session.fullAudio || !this.full) return;
            const { id, sessionId, userId } = capture.row;
            const send = (event: string, info: Record<string, unknown>) => {
              if (
                client.readyState === Socket.OPEN &&
                client.bufferedAmount < 512 * 1024
              )
                client.send(
                  JSON.stringify({
                    event,
                    data: { ...info, sessionId, recordingId: id },
                  }),
                  () => {},
                );
            };
            void this.full
              .start(userId, id, session.fullAudio, false, send)
              .catch(() =>
                send('full-transcription:failed', {
                  status: 'FAILED',
                  errorCode: 'NOT_QUEUED',
                }),
              );
          })
          .catch((error) =>
            this.notify(
              client,
              capture,
              'FAILED',
              error instanceof RecordingFailure
                ? error.code
                : 'DATABASE_UNAVAILABLE',
            ),
          );
      });
    }
    return {
      event: 'audio:stopped',
      data: {
        ...(capture && {
          recordingId: capture.row.id,
          recordingStatus: session.storageFailed ? 'FAILED' : 'PROCESSING',
        }),
        success: true,
        sessionId: session.sessionId,
        status: 'STOPPED',
        durationMs: Math.round(performance.now() - session.startTimeMs),
        totalChunks: session.totalChunks,
        totalBytes: session.totalBytes,
      },
    };
  }

  @SubscribeMessage('ping')
  ping(@MessageBody() data: unknown) {
    return {
      event: 'pong',
      data: {
        success: true,
        message: 'Pong',
        receivedData: data ?? null,
        timestamp: new Date().toISOString(),
      },
    };
  }

  @SubscribeMessage('invalid')
  invalidMessage() {
    return {
      event: 'error',
      data: {
        success: false,
        code: 'INVALID_MESSAGE',
        message:
          'Send a JSON text message with event "ping", "audio:start", "audio:chunk" or "audio:stop".',
      },
    };
  }
}
