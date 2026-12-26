import { BadRequestException } from '@nestjs/common';
import { Ajv } from 'ajv';
import { sections } from '../medical-scribe/clinical.js';
export const keys = ['patientInformation' as const, ...sections];
export type Key = (typeof keys)[number];
export interface Change {
  section: Key;
  id?: string;
  fields?: Record<string, string>;
  remove?: true;
}
interface Base {
  reportVersion: number;
  sourceVersion: number;
  requestId: string;
}
export type SaveDto = Base & { changes: Change[] };
export type ResolutionDto = Base & {
  decision: 'CONFIRM' | 'DISMISS' | 'CORRECT';
  note: string;
  changes?: Change[];
};
export type ApprovalDto = Base & { reviewed: true };
export type Command =
  | { action: 'SAVE'; body: SaveDto }
  | { action: 'RESOLVE'; body: ResolutionDto; warningId: string }
  | { action: 'APPROVE'; body: ApprovalDto };
const common = {
  reportVersion: { type: 'integer', minimum: 0, maximum: 2147483647 },
  sourceVersion: { type: 'integer', minimum: 1, maximum: 2147483647 },
  requestId: {
    type: 'string',
    pattern:
      '^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-4[a-fA-F0-9]{3}-[89aAbB][a-fA-F0-9]{3}-[a-fA-F0-9]{12}$',
  },
};
const changes = {
  type: 'array',
  minItems: 1,
  maxItems: 200,
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['section'],
    properties: {
      section: { type: 'string', enum: keys },
      id: { type: 'string', maxLength: 80, pattern: '^[a-zA-Z0-9-]+$' },
      remove: { const: true },
      fields: {
        type: 'object',
        minProperties: 1,
        maxProperties: 20,
        additionalProperties: { type: 'string', maxLength: 2000 },
      },
    },
  },
};
const ajv = new Ajv();
function dto(extra: Record<string, unknown>, required = Object.keys(extra)) {
  return ajv.compile({
    type: 'object',
    properties: { ...common, ...extra },
    required: [...Object.keys(common), ...required],
    additionalProperties: false,
  });
}
const validation = {
  SAVE: dto({ changes }),
  RESOLVE: dto(
    {
      decision: { enum: ['CONFIRM', 'DISMISS', 'CORRECT'] },
      note: { type: 'string', maxLength: 1000, pattern: '\\S' },
      changes,
    },
    ['decision', 'note'],
  ),
  APPROVE: dto({ reviewed: { const: true } }),
};
export function validateCommand(command: Command) {
  if (
    !validation[command.action](command.body) ||
    Buffer.byteLength(JSON.stringify(command)) > 95000
  )
    throw new BadRequestException('Invalid clinical review request.');
  if (
    command.action === 'RESOLVE' &&
    (command.body.decision === 'CORRECT') !== !!command.body.changes
  )
    throw new BadRequestException('Corrections require field changes.');
}
