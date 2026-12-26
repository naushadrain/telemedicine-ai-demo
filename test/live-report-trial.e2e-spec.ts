import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OpenAiConfig } from '../src/modules/openai/openai.config.js';
import { AiBudgetService } from '../src/modules/openai/ai-budget.service.js';
import { consolidate } from '../src/modules/transcription-quality/consolidate.js';
import { MedicalLexicon } from '../src/modules/transcription-quality/medical-terms.js';
import {
  ReportModel,
  ReportTrialConfig,
  type Usage,
} from '../src/modules/medical-report-trial/report-model.js';
import {
  check,
  payload,
  prepare,
} from '../src/modules/medical-report-trial/report-validation.js';
import { render } from '../src/modules/medical-report-trial/report-render.js';
import {
  score,
  summarize,
  type CaseScore,
  type Expected,
} from '../src/modules/medical-report-trial/report-accuracy.js';

// Phase 3.0.1. PAID and opt-in, or offline rescoring of saved model output.
//   Live:    CONFIRM_REPORT_TRIAL_LIVE=yes REPORT_TRIAL_MAX_USD=<cap>
//   Offline: REPORT_TRIAL_RAW=<directory written by an earlier live run>
// Optional REPORT_TRIAL_CASES=id1,id2 and REPORT_TRIAL_OUTPUT=<directory>.
// The console shows aggregates and file paths only; case text stays in files.
const live =
  process.env.CONFIRM_REPORT_TRIAL_LIVE === 'yes' &&
  !!process.env.OPENAI_API_KEY &&
  !!process.env.REPORT_TRIAL_MAX_USD;
const offline = !!process.env.REPORT_TRIAL_RAW;
describe.runIf(live || offline)(
  'medical report trial on the synthetic dataset',
  () => {
    it('generates, checks and scores every selected case', async () => {
      const dataset = JSON.parse(
        await readFile(
          new URL('./fixtures/report-trial/dataset.json', import.meta.url),
          'utf8',
        ),
      ) as {
        cases: {
          id: string;
          language: string;
          categories: string[];
          segments: string[];
          expectedReport: string;
          expected: Expected;
        }[];
      };
      const only = process.env.REPORT_TRIAL_CASES?.split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const cases = dataset.cases.filter(
        (c) => !only?.length || only.includes(c.id),
      );
      expect(cases.length).toBeGreaterThan(0);
      const out =
        process.env.REPORT_TRIAL_OUTPUT ??
        join(
          tmpdir(),
          'report-trial-' + new Date().toISOString().replace(/[:.]/g, '-'),
        );
      await mkdir(out, { recursive: true });
      // The cap is the only spending limit for this process. It is enforced
      // before each request, including what is still in flight.
      if (live) {
        process.env.AI_BUDGET_ENABLED = 'true';
        process.env.AI_BUDGET_TOTAL_USD = process.env.REPORT_TRIAL_MAX_USD;
        delete process.env.AI_BUDGET_DAILY_USD;
        delete process.env.AI_BUDGET_MONTHLY_USD;
      }
      const budget = new AiBudgetService();
      const config = new ReportTrialConfig();
      const model = new ReportModel(new OpenAiConfig(), config, budget);
      const lexicon = new MedicalLexicon();
      const scores: CaseScore[] = [];
      const rows: Record<string, unknown>[] = [];
      for (const c of cases) {
        const input = prepare(
          consolidate(c.segments.map((text) => ({ text }))),
          lexicon,
        );
        let raw: unknown;
        let usage: Usage | null = null;
        let error: string | null = null;
        if (offline) {
          const saved = JSON.parse(
            await readFile(
              join(process.env.REPORT_TRIAL_RAW!, c.id + '.raw.json'),
              'utf8',
            ),
          ) as { raw: unknown; usage: Usage | null; error: string | null };
          ({ raw, usage, error } = saved);
        } else {
          try {
            ({ raw, usage } = await model.generate(
              payload(input),
              null,
              AbortSignal.timeout(config.timeout * 2),
            ));
          } catch (e) {
            error = e instanceof Error ? e.message : 'UNKNOWN';
            usage = (e as { usage?: Usage }).usage ?? null;
          }
          await writeFile(
            join(out, c.id + '.raw.json'),
            JSON.stringify({ model: config.model, raw, usage, error }, null, 2),
          );
        }
        if (error) {
          rows.push({ id: c.id, error, usage });
          if (
            ['BUDGET_LIMIT', 'PRICE_UNKNOWN', 'AUTHENTICATION'].includes(error)
          )
            break;
          continue;
        }
        try {
          const report = check(raw, input, lexicon, {
            consultationDateTime: null,
          });
          const s = score(report, c.expected, lexicon);
          scores.push(s);
          await writeFile(
            join(out, c.id + '.report.txt'),
            [
              'CASE ' + c.id,
              '',
              'TRANSCRIPT (corrected, as sent)',
              ...input.segments.map((x) => x.ref + ': ' + x.text),
              '',
              render(report),
              '',
              'EXPECTED (manual)',
              c.expectedReport,
            ].join('\n'),
          );
          rows.push({
            id: c.id,
            language: c.language,
            categories: c.categories,
            usage,
            counts: report.counts,
            score: s,
          });
        } catch (e) {
          rows.push({
            id: c.id,
            error: e instanceof Error ? e.message : 'CHECK_FAILED',
            usage,
          });
        }
      }
      const summary = summarize(scores);
      const spent = rows.reduce(
        (n, r) => n + ((r.usage as Usage | null)?.costUsd ?? 0),
        0,
      );
      const latency = rows
        .map((r) => (r.usage as Usage | null)?.latencyMs)
        .filter((v): v is number => typeof v === 'number');
      const result = {
        model: config.model,
        mode: offline ? 'OFFLINE_RESCORE' : 'LIVE',
        cases: rows.length,
        scored: scores.length,
        failed: rows
          .filter((r) => r.error)
          .map((r) => ({ id: r.id, error: r.error })),
        costUsd: spent,
        latencyMs: latency.length
          ? {
              min: Math.min(...latency),
              max: Math.max(...latency),
              mean: latency.reduce((a, b) => a + b, 0) / latency.length,
            }
          : null,
        tokens: rows.reduce<{
          input: number;
          output: number;
          reasoning: number;
        }>(
          (n, r) => {
            const u = r.usage as Usage | null;
            return {
              input: n.input + (u?.inputTokens ?? 0),
              output: n.output + (u?.outputTokens ?? 0),
              reasoning: n.reasoning + (u?.reasoningTokens ?? 0),
            };
          },
          { input: 0, output: 0, reasoning: 0 },
        ),
        summary,
        rows,
      };
      await writeFile(
        join(out, 'results.json'),
        JSON.stringify(result, null, 2),
      );
      const pct = (r: { rate: number | null } | null) =>
        r?.rate == null ? 'n/a' : (100 * r.rate).toFixed(1) + '%';
      console.log(
        [
          'Report trial · ' +
            result.mode +
            ' · ' +
            config.model +
            ' · ' +
            scores.length +
            '/' +
            rows.length +
            ' cases scored',
          'General extraction ' +
            pct(summary.generalExtraction) +
            ' · patient ' +
            pct(summary.patientInformation) +
            ' · symptoms ' +
            pct(summary.symptoms) +
            ' · history ' +
            pct(summary.medicalHistory) +
            ' · allergies ' +
            pct(summary.allergies),
          'Labs ' +
            pct(summary.laboratory) +
            ' · medicine names ' +
            pct(summary.medicationNames) +
            ' · dose/frequency ' +
            pct(summary.dosageAndFrequency) +
            ' · follow-up ' +
            pct(summary.followUp),
          'Missing ' +
            pct({ rate: summary.missingInformationRate }) +
            ' · unsupported ' +
            pct({ rate: summary.unsupportedInformationRate }) +
            ' · critical unsupported ' +
            summary.criticalUnsupported +
            ' (unflagged ' +
            summary.criticalUnsupportedNotFlagged +
            ') · flags ' +
            summary.ambiguityFlags.matched +
            '/' +
            summary.ambiguityFlags.total +
            ' · forbidden ' +
            summary.forbiddenContent,
          'Cost $' +
            spent.toFixed(4) +
            ' · latency ' +
            JSON.stringify(result.latencyMs) +
            ' · failed ' +
            JSON.stringify(result.failed),
          'Output ' + out,
        ].join('\n'),
      );
    }, 3_600_000);
  },
);
