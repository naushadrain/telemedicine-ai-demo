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
import type { WebSocket, VerifyClientCallbackAsync } from 'ws';

interface ActiveSession {
  sessionId: string;
  startTimeMs: number;
}

function sessionError(code: string, message: string) {
  return { event: 'error', data: { success: false, code, message } };
}

// Reject non-local requests before the HTTP connection is upgraded.
const verifyClient: VerifyClientCallbackAsync = ({ req }, done) => {
  const { host, origin, forwarded } = req.headers;
  const local =
    process.env.NODE_ENV === 'development' &&
    ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(
      req.socket.remoteAddress ?? '',
    ) &&
    /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(host ?? '') &&
    (origin === undefined || origin === 'http://' + host) &&
    forwarded === undefined &&
    req.headers['x-forwarded-for'] === undefined;
  if (local) done(true);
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

@WebSocketGateway({
  path: '/realtime-transcription',
  maxPayload: 16 * 1024,
  verifyClient,
})
export class RealtimeTranscriptionGateway
  implements OnGatewayConnection<WebSocket>, OnGatewayDisconnect<WebSocket>
{
  private readonly logger = new Logger(RealtimeTranscriptionGateway.name);
  private readonly sessions = new WeakMap<WebSocket, ActiveSession>();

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
    this.sessions.delete(client);
    this.logger.log('Local WebSocket disconnected.');
  }

  @SubscribeMessage('audio:start')
  startAudio(@ConnectedSocket() client: WebSocket) {
    if (this.sessions.has(client)) {
      return sessionError(
        'SESSION_ALREADY_ACTIVE',
        'Stop the active session before starting another.',
      );
    }

    const sessionId = randomUUID();
    const startedAt = new Date().toISOString();
    // Measure elapsed time independently of wall-clock adjustments.
    this.sessions.set(client, { sessionId, startTimeMs: performance.now() });
    return {
      event: 'audio:started',
      data: { success: true, sessionId, status: 'ACTIVE', startedAt },
    };
  }

  @SubscribeMessage('audio:stop')
  stopAudio(
    @ConnectedSocket() client: WebSocket,
    @MessageBody() data: unknown,
  ) {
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

    this.sessions.delete(client);
    return {
      event: 'audio:stopped',
      data: {
        success: true,
        sessionId: session.sessionId,
        status: 'STOPPED',
        durationMs: Math.round(performance.now() - session.startTimeMs),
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
        message:
          'Send a JSON text message with event "ping", "audio:start" or "audio:stop".',
      },
    };
  }
}
