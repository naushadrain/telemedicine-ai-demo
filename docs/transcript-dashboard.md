# Transcript analysis dashboard

**AI-generated clinical draft. Requires clinician verification and approval.**

Use only synthetic conversations on a local development machine. Open a finished recording in **Recording history → More Actions → Analyze transcript** at [the local audio test page](http://127.0.0.1:3000/audio-test/). The existing recording, playback, WebSocket and full-audio flows remain available. The player follows the analysis panel. English and Devanagari fonts are served locally.

## Setup

1. Install the locked dependencies with `npm ci`. Configure the existing PostgreSQL and recording settings from [the environment template](../.env.example). Use a private local recording directory. The existing capture workflow also needs its own Wasabi and transcription configuration.
2. Check the target development database. Run `npm run migration:show`, then `npm run migration:run`. Start the server with `npm run start:dev`. Development binds to loopback. Use the same host, port and browser profile for recording, analysis and [Swagger](http://127.0.0.1:3000/docs).
3. Quality, rules, reference editing and comparison use no OpenAI requests. AI correction and trial generation default to disabled. To try them on synthetic text, supply `OPENAI_API_KEY` through the server environment, enable the features explicitly and restart. Check the spend limit first. Capturing or transcribing new audio may incur separate costs.

A sample local configuration for paid testing follows. Keep secrets out of the browser, logs and source control.

```dotenv
NODE_ENV=development
OPENAI_TRANSCRIPT_CORRECTION_ENABLED=true
OPENAI_TRANSCRIPT_CORRECTION_MODEL=gpt-5-mini
OPENAI_TRANSCRIPT_CORRECTION_TIMEOUT_MS=60000
OPENAI_TRANSCRIPT_CORRECTION_BATCH_CHARACTERS=6000
OPENAI_TRANSCRIPT_CORRECTION_MAX_RETRIES=1
MEDICAL_REPORT_TRIAL_ENABLED=true
MEDICAL_REPORT_TRIAL_MODEL=gpt-5-mini
MEDICAL_REPORT_TRIAL_TIMEOUT_MS=180000
MEDICAL_REPORT_TRIAL_MAX_RETRIES=1
MEDICAL_REPORT_TRIAL_MAX_OUTPUT_TOKENS=16000
MEDICAL_REPORT_TRIAL_MAX_INPUT_CHARACTERS=40000
AI_BUDGET_ENABLED=true
AI_BUDGET_TOTAL_USD=6
```

The project uses the [Responses API with strict Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs/). [GPT-5 mini](https://developers.openai.com/api/docs/models/gpt-5-mini) is the economical default for corrections and the final fallback for reports. The trial first honors `MEDICAL_REPORT_TRIAL_MODEL`, then `OPENAI_MEDICAL_MODEL`. The existing medical model setting on this machine selects [GPT-6.3 Astra](https://developers.openai.com/api/docs/models/gpt-6.3-astra) when the trial override is blank. Both support Structured Outputs. Published standard prices used here are USD 0.25 input and 2 output per million tokens for GPT-5 mini, and USD 8 input and 40 output per million for Astra at standard short context. See [the price table](../src/modules/openai/ai-pricing.ts) and `AI_PRICING_JSON` for overrides. Unknown prices block a request under budget enforcement. Account metadata checks succeeded for these models. Metadata access alone cannot establish generation quality, latency or account quota.

## Walkthrough and interpretation

1. **Review Quality** — choose an original realtime or full-audio pass and run the review. Expand a finding to see its severity, explanation, source ID, original wording and next action. Look for empty or incomplete turns, unusual script or Unicode, repeats, unclear names, terminology, missing numbers, time expressions, contradictory mentions, missing speakers and possible truncation. These are heuristic review flags. Script checks cannot reliably distinguish Hindi from Nepali.
2. **Correct (Rules)** — apply deterministic NFC, spacing, punctuation and recognized number/unit formatting. Inspect the original beside the copy. Removed display turns, boundary changes and individual edits carry reasons. Uncertain wording and abnormal repetitions remain visible for review. Exact dictionary and expression matches include English and Nepali tests, symptoms and intervals such as दिनमा दुई पटक and दुई हप्तापछि. A match is a text observation only.
3. **AI Correction** — confirm consent for sending synthetic text. The model receives segments, never audio. It proposes quoted edits in Nepali, English, Hindi or mixed speech. The server checks the quote, location, numbers, dates, negation, names, script and clinical terms. Automatic application is limited to tightly constrained transpositions in ordinary English prose. Other valid suggestions require a decision. Review unresolved wording even when no change is proposed. Accepting or rejecting an edit creates an unverified snapshot. The AI copy and the original stay intact.
4. **Accuracy** — compare two different versions. Before verification the page displays **Reference transcript required**, similarity and word differences. Listen to the recording, correct the reference in the editor, optionally label exact phrases and explicitly confirm it. Compare again with that saved reference as the baseline. Inspect insertions, deletions, substitutions, charts and the medical comparison. A verified transcript confirms the wording only.
5. **Report Trial** — check the selected version and the evidence preview. The newest verified reference is preferred. Generate with separate synthetic-data confirmation and consent. Inspect all 20 sections, source quotes, unsupported items, medication warnings, and the review list. Edit a separate draft, toggle JSON, copy the AI draft, download the response or load a prior attempt. Regeneration explicitly requests another potentially billable attempt. Switching the source changes the draft history. Missing information stays empty. No approval, signing, ordering, distribution or PDF action exists.

The timeline records browser requests, completions and failures, including polling time. Report validation timing comes from the server. The saved event uses the database update timestamp and total job duration. The browser total sums observed operations in the open panel. A cached job retains its historical usage. Cached retrieval adds zero model requests. Local operations show zero requests and unavailable tokens as a dash. The workers start work immediately after persisting a processing row. The UI handles queued status if supplied and never fabricates a wait or a progress percentage.

### Evaluation rules

Word differences use whitespace tokens. Display similarity uses the existing word alignment. For verified WER, text is NFC-normalized, split on whitespace and lowercased. Non-numeric words keep Unicode letters, combining marks and digits. Numeric tokens keep internal punctuation and lose trailing sentence punctuation. Nepali vowel marks are preserved. There is no transliteration. WER is substitutions plus deletions plus insertions divided by the reference word count. CER uses Levenshtein distance on Unicode code points after joining the normalized words with one space, divided by the reference code point count. Both rates can exceed 100% when many insertions occur. Large alignments are bounded.

Category recognition measures recall of reference annotations. Quote names explicitly. Without annotations the other categories fall back to dictionary entities, recognized dates and durations, numbers and doses, follow-up cues or negated concepts. An empty denominator produces no score. These measurements depend on the reference and coverage of the dictionaries. They cannot establish clinical correctness. See [evaluation](../src/modules/transcription-quality/evaluation.service.ts) and [alignment](../src/modules/transcription-quality/accuracy.ts).

## REST API

The development server publishes [Swagger UI](http://127.0.0.1:3000/docs) and [OpenAPI JSON](http://127.0.0.1:3000/docs-json). Open the test page first for the signed `scribe_recordings` cookie. Use the paths below relative to `/recordings/{id}/` with the recording UUID. The `/api` aliases also work. For original sources, pass `source` as `REALTIME` or `FULL_AUDIO` and optionally `transcriptionId` for the exact pass.

| Method and suffix | Request and result |
| --- | --- |
| GET `transcript-versions` | Available original, rule, AI, reviewed and human versions with identifiers and correction configuration |
| GET `analysis` | Versions and up to 100 most recent saved analysis summaries |
| GET `transcription-quality` | Read-only preview with source query parameters |
| POST `review-quality` | Original source body. Returns findings and a persisted analysis ID |
| POST `transcription-correction` | Original source and `"ai":false` for local rules or `"ai":true,"consent":true` for text correction. HTTP 202 with current state |
| GET `transcription-correction?correctionId={uuid}` | Poll status, usage, proposed edits and latest decision snapshot |
| PATCH `transcription-correction/{correctionId}/changes/{changeId}` | `{"decision":"ACCEPT","previousId":null}` or `REJECT`. After the first decision pass the most recent review analysis ID |
| POST `transcriptions/verify` | `{"text":"Synthetic reference","confirmed":true,"annotations":{}}`. Each optional annotation is a list of exact quotations under `patientName`, `medication`, `investigation`, `number`, `dateDuration`, `followUp` or `negation` |
| POST `transcription-accuracy` | `baselineId` and `candidateId` UUIDs. Only a human-verified baseline enables reference metrics. The candidate must be a different, non-reference version |
| GET `transcription-accuracy` | Existing batch evaluation against the latest reference |
| GET `report-trial/input` | Preview the selected source, evidence, warnings, model and reservation. Query by `source` and `transcriptionId`. Also accepts `HUMAN_VERIFIED`, `AI_CORRECTED` and `REVIEWED` |
| POST `report-trial` | `{"source":"HUMAN_VERIFIED","synthetic":true,"consent":true,"regenerate":false}`. Optional `transcriptionId`. HTTP 202 with trial ID |
| GET `report-trial?transcriptionId={uuid}` | Latest and up to 50 attempts. Omit the filter for the recording |
| GET `report` | Existing live scribe report, separate from draft trials |

Use `GET /report-trials/{trialId}` to poll or inspect a draft. Use `PUT /report-trials/{trialId}/draft` with `{"editVersion":0,"report":{"patientInformation":{},"sections":{},"doctorNote":null}}` and the latest edit version for subsequent saves. `GET /ai-usage` shows application-wide budget totals. Clients should handle invalid input (400), absent identity (401), budget blocks (402), unavailable or other-owner resources (404), stale or competing updates (409), size limits (413), rate limits (429) and disabled features (503). Check terminal job status and error code even when polling succeeds.

## Structured outputs and persistence

The exported [correction schema](correction.schema.json) and [report schema](report.schema.json) are the strict provider contracts. Their sources are [correction-model.ts](../src/modules/transcription-quality/correction-model.ts) and [report-schema.ts](../src/modules/medical-report-trial/report-schema.ts). Ajv validates responses before use. IDs, timestamps, model usage, evidence mappings and verification state come from the application.

- A finding carries `issueId`, `segmentId`, `originalText`, `issueType`, `severity`, `explanation`, `suggestedAction` and `reviewRequired`. A rule entry carries `segmentId`, `before`, `after`, `ruleName`, `explanation` and `reviewRequired`.
- The AI result includes `originalTranscriptId`, `correctionVersionId`, `correctedText`, `changes`, `unresolvedIssues`, `medicalTerms`, `reviewRequired`, `provider`, `model`, `processingTimeMs`, `inputTokens` and `outputTokens`. Each change has a stable ID, segment ID, original and suggested text, change type, explanation, evidence, review state, reason codes and decision.
- Reports include `report`, `clinicalSections`, `transcript`, `validation`, `usage`, `attempt`, `reviewStatus`, `edited` and `editVersion`. [Clinical mapping](../src/modules/medical-report-trial/clinical-sections.ts) separates history categories, investigations and results, assessment and diagnosis, and review warnings. Every clinical item carries `value`, `sourceSegmentIds`, `sourceText`, `speakerRole`, `verificationStatus` and `reviewRequired`. New reports use track or aligned speaker metadata. Without a supported role, `speaker` is UNKNOWN and the legacy `speakerRole` stays null. A free-text reference can supply only a version-level source. Recording metadata is labeled separately.

[Migration 1798600000000](../src/database/migrations/1798600000000-TranscriptAnalysis.ts) follows the existing quality and report migrations. It adds `transcript_analysis` with a UUID primary key, restrictive recording and optional correction foreign keys, a source UUID, JSONB output, timestamps, a history index and unique recording/fingerprint pairs. Source IDs span existing tables and are checked against the owned recording by the service. Operations are `QUALITY`, `RULES`, `REVIEW` and `EVALUATION`. The report source constraint now permits AI, human and reviewed versions. Existing originals and segment rows are untouched. `npm run migration:revert` refuses to discard populated analysis data or dependent report provenance.

Existing correction, transcription version, trial and AI usage tables retain the model jobs, verified references, report attempts and spend ledger. Duplicate generation uses source and configuration fingerprints. Database constraints and locks protect concurrent requests. Each trial retains its original AI output and its latest editable copy. The edit counter rejects stale writes. Individual draft edits do not create separate report attempts.

## Limits and safeguards

The local signed browser identity, loopback and origin checks, ownership checks, throttling and explicit consent protect the development workflow. They do not prove professional credentials or verify that submitted content really is synthetic. There is no production identity provider, clinical role verification or automatic de-identification. Keep the database, recording directory, clipboard and JSON downloads private. Server logs use event names, counts and error codes. Analysis rows and usage records provide local history. They are not a compliance audit system.

Model instructions and transcript data are separate. Requests disable provider response storage and use no tools. Check quotations, negations, dates, drug names, ingredients and dose associations manually. Deterministic checks exclude detected unsupported claims and flag ambiguity or possible duplicates. They cannot prove every paraphrase or reliably separate speakers. A human may accept a poor suggestion. A resulting copy remains unverified until an explicit reference save. This demo has no clinical authorization workflow. Background workers and rate counters run inside the local application process.

## Files changed for the dashboard

This list covers work in an existing checkout that already contained changes. The two previous migrations and earlier trial datasets remain prerequisites.

```text
public/audio-test/
  dashboard.js, dashboard.css                               new dashboard and timeline
  history.js, index.html, quality.js, report-trial.js,
  scribe.js                                                  page integration and draft displays
src/
  main.ts                                                    development OpenAPI
  database/
    config/database.config.ts                               entity registration
    entities/transcript-analysis.entity.ts                   new analysis entity
    entities/medical-report-trial.entity.ts                  expanded report source kinds
    migrations/1798600000000-TranscriptAnalysis.ts            new migration
  modules/
    transcription-quality/
      review.ts, review.spec.ts, evaluation.service.ts        new checks, decisions and scoring
      transcription-quality.{module,controller,service}.ts    endpoints and version handling
      accuracy.ts, consolidate.ts, text-correction.ts,
      medical-dictionary.ts, medical-terms.ts,
      correction-model.ts, correction-model.spec.ts          language rules and model validation
    medical-report-trial/
      clinical-sections.ts                                   new mapping and exclusions
      report-model.ts, report-render.ts, report-schema.ts,
      report-validation.ts, report-trial.controller.ts,
      report-trial.service.ts, report-trial.spec.ts           evidence, draft lifecycle and tests
    openai/
      ai-budget.service.ts, ai-budget.spec.ts, ai-pricing.ts  reservations and cost estimates
    transcription-optimization/
      transcription-comparison.service.ts, transcription-store.ts,
      transcriptions.controller.ts, transcription-job.service.ts,
      transcription-optimization.module.ts, full-audio-transcription.service.ts,
      full-audio-transcription.spec.ts                       comparisons and full-audio integration
    realtime-transcription/
      audio-test.controller.ts, openai-realtime.service.ts,
      transcription-session.ts, transcription-session.spec.ts  assets and realtime integration
test/
  transcription-quality.e2e-spec.ts, report-trial.e2e-spec.ts  PostgreSQL, Swagger and Chrome
docs/
  transcript-dashboard.md, correction.schema.json, report.schema.json   new guide and contracts
  transcription-quality.md, report-trial.md                   updated existing guides
.env.example, README.md, package.json, package-lock.json       settings, fonts and browser runner
```

## Reproduce the checks

Use a disposable PostgreSQL database whose name ends in `_test`. Integration fixtures write and clear test data. In a fresh PowerShell session set `TEST_DATABASE_URL` to that database, and `TEST_DATABASE_SSL` to match it. The sample below assumes a local database without TLS. Do not run against a shared database. Leave all live confirmation flags unset.

```powershell
$env:TEST_DATABASE_URL = 'postgresql://localhost/dashboard_test'
$env:TEST_DATABASE_SSL = 'false'
$env:DATABASE_URL = $env:TEST_DATABASE_URL
$env:DATABASE_SSL = $env:TEST_DATABASE_SSL
npm run migration:run
npm run migration:show
npm run typecheck
npm run build
npm run lint
npm test -- --maxWorkers=3 --testTimeout=20000
npm run test:e2e -- --no-file-parallelism --testTimeout=20000
npm run test:audio-reliability
$env:DASHBOARD_BROWSER = 'yes'
$env:DASHBOARD_CAPTURE = 'yes'
npm run test:dashboard
```

The last command needs installed Google Chrome. The test uses Playwright Core, Nest, a real local PostgreSQL database, synthetic segments and mocked AI and storage. The optional capture setting writes `.tmp/accuracy.png` and `.tmp/draft-mobile.png`. The test opens the recording, reviews quality, applies rules, requests corrections, accepts and rejects edits, checks the original, compares with and without a verified reference, generates a report, checks 20 sections, opens JSON, edits the draft, regenerates, downloads JSON, switches sources and checks the 390-pixel layout.

Paid integration runs are separate. Use an isolated shell with a server-side key and explicit budget caps. For the synthetic speech dataset install eSpeak NG, set `CONFIRM_ACCURACY_LIVE=yes` and `AI_BUDGET_TOTAL_USD`, optionally set `CONFIRM_ACCURACY_CORRECTION=yes`, then run `npm run test:transcription-quality:integration`. For synthetic reports set `CONFIRM_REPORT_TRIAL_LIVE=yes` and `REPORT_TRIAL_MAX_USD`, then run `npm run test:report-trial:integration`. Inspect the configured medical model and price before opting in.

## Verification on 23–24 December 2026

| Check | Observed result |
| --- | --- |
| TypeScript and Nest build | Both passed |
| PostgreSQL 18 | All nine migrations applied to an isolated database. The populated rollback guard refused to drop analysis data inside a rolled-back test transaction |
| Unit and dataset suite | 397 passed in 32 files, 21.32 seconds |
| End-to-end suite | 103 passed, seven skipped, 45.53 seconds. The browser case ran separately |
| Headless Chrome and report API | Six passed, 14.86 seconds. Five API cases overlap the end-to-end suite |
| WebSocket audio reliability | 17 passed in 68.69 seconds, including reconnects, delayed acknowledgements, overflow and 50 simultaneous clients |
| Schema consistency | Both published JSON files deep-equal their compiled exports |
| Lint | Standard `node node_modules/oxlint/bin/oxlint src/ test/ scripts/ public/audio-test/` passed. `npm run lint` could not launch the type-aware `tsgolint.exe` under Windows Application Control |
| Live services | Model metadata queried only. No paid inference, remote storage or live microphone test in this verification |

Across repeated local synthetic runs, `processingTimeMs` in the isolated database ranged from 4–56 ms for 10 quality records, 5–18 ms for 11 rule records and 7–155 ms for 12 comparison records. These are local service timings before the final persistence call. They exclude browser polling and depend on fixture size. All three operations used zero OpenAI requests. The browser fixture pins a legacy model identifier. Its mock token and cost figures exercise accounting only. There are no live AI latency, token, accuracy or cost measurements for this run.
