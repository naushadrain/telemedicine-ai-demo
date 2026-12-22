import type { IncomingMessage } from 'node:http';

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
