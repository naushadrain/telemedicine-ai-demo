import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { wavHeader } from '../src/modules/recordings/wav.js';
import { OpenAiConfig } from '../src/modules/openai/openai.config.js';
import { AiBudgetService } from '../src/modules/openai/ai-budget.service.js';
import { FullAudioConfig } from '../src/modules/transcription-optimization/full-audio.config.js';
import { FullAudioTranscriptionService } from '../src/modules/transcription-optimization/full-audio-transcription.service.js';
import { consolidate } from '../src/modules/transcription-quality/consolidate.js';
import { MedicalLexicon } from '../src/modules/transcription-quality/medical-terms.js';
import {
  correct,
  ruleCorrections,
  segmentsOf,
} from '../src/modules/transcription-quality/text-correction.js';
import {
  CorrectionConfig,
  CorrectionModel,
} from '../src/modules/transcription-quality/correction-model.js';
import {
  aggregate,
  evaluate,
  type Evaluation,
} from '../src/modules/transcription-quality/accuracy.js';
import { synthesize, noisy } from './transcription-accuracy-audio.js';

// Phase 2.9.5. PAID and opt-in. Synthesizes each authored script, sends it to
// the configured file model, and scores raw, consolidated, rule-corrected
// and (optionally) AI-corrected text against the same script.
// Requires CONFIRM_ACCURACY_LIVE=yes and AI_BUDGET_TOTAL_USD as a hard cap.
const live =
  process.env.CONFIRM_ACCURACY_LIVE === 'yes' &&
  !!process.env.OPENAI_API_KEY &&
  !!process.env.AI_BUDGET_TOTAL_USD;
describe.runIf(live)('live transcription accuracy on synthetic speech', () => {
  it('measures every dataset case and writes a local report', async () => {
    process.env.AI_BUDGET_ENABLED = 'true';
    const dataset = JSON.parse(
      await readFile(
        new URL('./fixtures/transcription-eval/dataset.json', import.meta.url),
        'utf8',
      ),
    ) as {
      cases: {
        id: string;
        language: 'en' | 'ne' | 'ne-en';
        categories: string[];
        reference: string;
        conditions: string[];
        rate: number;
      }[];
    };
    const budget = new AiBudgetService();
    const config = new FullAudioConfig();
    const provider = new FullAudioTranscriptionService(
      new OpenAiConfig(),
      config,
    );
    const lexicon = new MedicalLexicon();
    const withAi = process.env.CONFIRM_ACCURACY_CORRECTION === 'yes';
    const corrector = withAi
      ? new CorrectionModel(new OpenAiConfig(), new CorrectionConfig(), budget)
      : null;
    const mode = process.env.ACCURACY_LANGUAGE === 'auto' ? 'auto' : 'hinted';
    const vocabulary = process.env.ACCURACY_VOCABULARY === 'true';
    const dir = await mkdtemp(join(tmpdir(), 'accuracy-'));
    const rows: Record<string, unknown>[] = [];
    const byVariant = new Map<string, Evaluation[]>();
    try {
      for (const c of dataset.cases) {
        const clean = await synthesize(
          c.reference,
          c.language === 'en' ? 'en' : 'ne',
          c.rate,
        );
        for (const condition of c.conditions) {
          const pcm = condition === 'noisy' ? noisy(clean) : clean;
          const path = join(dir, c.id + '-' + condition + '.wav');
          await writeFile(path, Buffer.concat([wavHeader(pcm.length), pcm]));
          const profile = config.profile({
            model: config.model,
            language: mode === 'auto' ? 'auto' : c.language,
            vocabulary,
          });
          const hold = await budget.reserve(
            'FILE_TRANSCRIPTION',
            profile.model,
            budget.audio(profile.model, pcm.length / 48000),
          );
          const started = performance.now();
          const result = await provider.transcribe(
            path,
            pcm.length,
            profile,
            AbortSignal.timeout(180000),
          );
          const latencyMs = Math.round(performance.now() - started);
          await budget.commit(hold, {
            audioMs: Math.round(pcm.length / 48),
            costUsd: budget.audio(
              profile.model,
              (pcm.length / 48000) * result.attempts,
            ),
          });
          const consolidated = consolidate([{ text: result.text }], {
            rawText: result.text,
          }).text;
          const variants: [string, string][] = [
            ['RAW', result.text],
            ['CONSOLIDATED', consolidated],
            ['RULE_CORRECTED', correct(consolidated, lexicon).text],
          ];
          if (corrector) {
            const segments = segmentsOf(ruleCorrections(consolidated).text);
            const { edits } = await corrector.suggest(
              segments,
              c.id,
              AbortSignal.timeout(120000),
            );
            variants.push([
              'AI_CORRECTED',
              correct(consolidated, lexicon, { segments, edits }).text,
            ]);
          }
          for (const [variant, text] of variants) {
            const e = await evaluate(c.reference, text, lexicon, {
              latencyMs,
              clearAudio: condition === 'clean',
            });
            byVariant.set(variant, [...(byVariant.get(variant) ?? []), e]);
            rows.push({
              id: c.id,
              condition,
              language: c.language,
              categories: c.categories,
              variant,
              text,
              evaluation: e,
            });
          }
        }
      }
      const summary = Object.fromEntries(
        [...byVariant].map(([k, v]) => [k, aggregate(v)]),
      );
      const usage = await budget.status();
      const report = {
        generatedAt: new Date().toISOString(),
        model: config.model,
        languageMode: mode,
        vocabulary,
        aiCorrection: withAi,
        audio: 'eSpeak NG synthetic speech',
        summary,
        spentUsd: usage.spent.total,
        byCategory: usage.byCategory,
        cases: rows,
      };
      const out =
        process.env.ACCURACY_REPORT ||
        join(tmpdir(), 'transcription-accuracy-report.json');
      await writeFile(out, JSON.stringify(report, null, 2));
      // Aggregates only. Case text stays in the local report file.
      console.log(
        JSON.stringify(
          { report: out, summary, spentUsd: usage.spent.total },
          null,
          2,
        ),
      );
      expect(rows.length).toBeGreaterThan(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 900000);
});
