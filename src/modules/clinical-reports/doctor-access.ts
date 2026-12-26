import {
  Injectable,
  Optional,
  Inject,
  UnauthorizedException,
  ForbiddenException,
} from '@nestjs/common';
import type { Request } from 'express';
import { importSPKI, jwtVerify } from 'jose';
import { isUUID } from 'class-validator';
import { RecordingAccess } from '../recordings/recording-access.js';

export type Actor =
  | { kind: 'LOCAL_SIMULATION'; id: string; installation: string }
  | { kind: 'DOCTOR'; id: string };
@Injectable()
export class DoctorAccess {
  constructor(
    @Optional()
    @Inject(RecordingAccess)
    private readonly local?: RecordingAccess,
  ) {}
  async require(req: Request): Promise<Actor> {
    if (
      process.env.NODE_ENV === 'development' &&
      this.local &&
      !req.headers.authorization
    ) {
      return {
        kind: 'LOCAL_SIMULATION',
        id: this.local.require(req),
        installation: this.local.installationId,
      };
    }
    const {
      CLINICAL_TOKEN_ISSUER: issuer,
      CLINICAL_TOKEN_AUDIENCE: audience,
      CLINICAL_TOKEN_PUBLIC_KEY: key,
    } = process.env;
    const token = req.headers.authorization?.match(/^Bearer ([^\s]+)$/iu)?.[1];
    if (!token || !issuer || !audience || !key)
      throw new UnauthorizedException('Doctor authentication required.');
    let payload;
    try {
      const result = await jwtVerify(
        token,
        await importSPKI(key.replace(/\\n/g, '\n'), 'RS256'),
        {
          issuer,
          audience,
          algorithms: ['RS256'],
          requiredClaims: ['sub', 'exp', 'iat'],
          maxTokenAge: '15m',
        },
      );
      payload = result.payload;
    } catch {
      throw new UnauthorizedException('Invalid or expired doctor credentials.');
    }
    if (payload.role !== 'DOCTOR' || !payload.sub || !isUUID(payload.sub))
      throw new ForbiddenException();
    return { kind: 'DOCTOR', id: payload.sub };
  }
}
