import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import {
  TranscriptionComparisonService,
  annotationRecall,
} from '../transcription-optimization/transcription-comparison.service.js';
import { MedicalTerminology, entityKey, type Entity } from './medical-terms.js';
import { evaluate, recall } from './accuracy.js';

type Saved = {
  id: string;
  text: string;
  kind: string;
  status: string;
  annotations?: Record<string, string[]>;
};
function dates(text: string) {
  return (
    text
      .normalize('NFC')
      .match(/[0-9०-९]{1,4}[-/.][0-9०-९]{1,2}[-/.][0-9०-९]{1,4}/gu) ?? []
  ).map((v) => v.replace(/[०-९]/gu, (d) => String(d.charCodeAt(0) - 0x966)));
}
@Injectable()
export class EvaluationService {
  constructor(
    @Inject(TranscriptionComparisonService)
    private readonly comparison: TranscriptionComparisonService,
    @Inject(MedicalTerminology) private readonly lexicon: MedicalTerminology,
  ) {}
  async compare(baseline: Saved, candidate: Saved) {
    const comparison = await this.comparison.compare(
      baseline.text,
      candidate.text,
    );
    const verified =
      baseline.kind === 'HUMAN_VERIFIED' && baseline.status === 'COMPLETED';
    const ref = this.lexicon.entities(baseline.text),
      hyp = this.lexicon.entities(candidate.text);
    let metrics = null;
    if (verified) {
      const base = await evaluate(
        baseline.text,
        candidate.text,
        this.lexicon,
      ).catch(() => {
        throw new BadRequestException(
          'Reference empty or too large to evaluate.',
        );
      });
      const accuracy = annotationRecall(
        candidate.text,
        baseline.annotations ?? {},
      );
      const keys = (list: Entity[], type: string) =>
        list.filter((e) => e.type === type).map(entityKey);
      const match = (type: string) => recall(keys(ref, type), keys(hyp, type));
      const intervals = (list: Entity[], text: string) => [
        ...keys(list, 'DURATION'),
        ...dates(text),
      ];
      const followUp = (list: Entity[]) =>
        list
          .filter(
            (x) =>
              x.type === 'FOLLOW_UP' ||
              (x.type === 'DURATION' && /पछि/u.test(x.text)),
          )
          .map(entityKey);
      metrics = {
        ...base,
        recognition: {
          patientName: accuracy.patientName,
          medication: accuracy.medication ?? match('MEDICATION'),
          investigation: accuracy.investigation ?? match('INVESTIGATION'),
          number: accuracy.number ?? base.numberAndDosageAccuracy,
          dateDuration:
            accuracy.dateDuration ??
            recall(
              intervals(ref, baseline.text),
              intervals(hyp, candidate.text),
            ),
          followUp: accuracy.followUp ?? recall(followUp(ref), followUp(hyp)),
          negation:
            accuracy.negation ?? base.contextPreservation.negationRecall,
        },
      };
    }
    const count = (type: string) =>
      comparison.differences.filter((d) => d.type === type).length;
    return {
      ...comparison,
      reviewReasons: comparison.reviewRequired,
      reviewRequired: !verified || comparison.differences.length > 0,
      baselineId: baseline.id,
      candidateId: candidate.id,
      verified,
      metrics,
      medical: { baseline: ref, candidate: hyp },
      added: count('ADDED'),
      removed: count('MISSING'),
      changed: count('CHANGED'),
      unresolvedDiscrepancies: comparison.differences.length,
      requests: 0,
      algorithm: 'Levenshtein alignment and dictionary recall',
    };
  }
}
