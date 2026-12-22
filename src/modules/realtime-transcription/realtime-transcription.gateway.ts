import { Logger } from '@nestjs/common';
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

interface ActiveSession {
  sessionId: string;
  startTimeMs: number;
  totalChunks: number;
  totalBytes: number;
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

function decodedChunkSize(value: unknown) {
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
  return bytes.length;
}

export function isLocalDevelopmentRequest(req: IncomingMessage) {
  const { host, origin, forwarded } = req.headers;
  return (
    process.env.NODE_ENV === 'development' &&
    ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(
      req.socket.remoteAddress ?? '',
    ) &&
    /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(host ?? '') &&
    (origin === undefined || origin === 'http://' + host) &&
    forwarded === undefined &&
    req.headers['x-forwarded-for'] === undefined
  );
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
  private activeCount = 0;

  get activeSessionCount() {
    return this.activeCount;
  }

  private release(client: WebSocket) {
    if (this.sessions.delete(client)) this.activeCount--;
  }

  handleConnection(client: WebSocket) {
    this.logger.log('Local WebSocket connected.');
    client.send(
      JSON.stringify({
        event: 'connected',
        data: {
          success: true,
          message: 'WebSocket connected.',
          timestamp: new Date().toISOString(),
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
    this.release(client);
    this.logger.log('Local WebSocket disconnected.');
  }

  @SubscribeMessage('audio:start')
  startAudio(@ConnectedSocket() client: WebSocket) {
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
    // Measure elapsed time independently of wall-clock adjustments.
    this.sessions.set(client, {
      sessionId,
      startTimeMs: performance.now(),
      totalChunks: 0,
      totalBytes: 0,
    });
    this.activeCount++;
    return {
      event: 'audio:started',
      data: { success: true, sessionId, status: 'ACTIVE', startedAt },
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
  audioChunk(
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
    const chunkBytes = decodedChunkSize(data?.audioBase64);
    if (typeof chunkBytes !== 'number') return chunkBytes;

    session.totalChunks++;
    session.totalBytes += chunkBytes;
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
    return {
      event: 'audio:stopped',
      data: {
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
