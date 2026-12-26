# Phase 3.0.1 · Medical report generation trial

**AI-generated clinical draft. Requires clinician verification and approval.** Use synthetic conversations only in local development. See the [dashboard guide](transcript-dashboard.md) for the current workflow, models and API contracts.

The trial turns a finished doctor-patient transcript into a structured English draft report. A doctor can review the draft beside the transcript and correct it. The [English live scribe](phase-2.9.4.md) and trial share validation and evidence handling. The trial runs once, afterwards, on the final transcript.

## Workflow

| Step | What happens | Where |
|---|---|---|
| 1–2 | The consultation ends and the transcript is finalized. Select a completed human-verified, realtime, full-audio, reviewed or AI-corrected version | Existing pipeline |
| 3 | Segments are consolidated: duplicates and boundary overlaps are removed and unclear speech is marked | Phase 2.9.2 `consolidate` |
| 4 | Each segment gets the free rule correction, which never changes clinical entities, and a reference S1, S2 and so on | Phase 2.9.3 `correct` |
| 5–6 | One structured-output request returns sections A to J. Every item cites segments and quotes them verbatim | [report-model.ts](../src/modules/medical-report-trial/report-model.ts) |
| 6 | Deterministic checks compare every item with the cited segments | [report-validation.ts](../src/modules/medical-report-trial/report-validation.ts) |
| 7 | The page shows the original and corrected transcripts, extracted terms, the report, uncertain information and warnings | [dashboard.js](../public/audio-test/dashboard.js) |
| 8 | The doctor edits a copy. The AI draft is kept unchanged beside it | `PUT /report-trials/:id/draft` |

## Setup

```powershell
npm run migration:show
npm run migration:run
```

[Migration 1798500000000](../src/database/migrations/1798500000000-CreateMedicalReportTrials.ts) adds one table, `medical_report_trials`, and alters nothing else. A check constraint fixes `review_status` to `REQUIRED`, so the table has no approved state. Rollback refuses to drop a populated table.

| Setting | Default | Meaning |
|---|---|---|
| `MEDICAL_REPORT_TRIAL_ENABLED` | false | Allows paid generation. The free input view works either way |
| `MEDICAL_REPORT_TRIAL_MODEL` | `OPENAI_MEDICAL_MODEL`, then `gpt-5-mini` | Allowed: `gpt-6.3-astra`, `gpt-4.1-mini`, `gpt-4.1`, `gpt-5-mini`. Any other value stops startup when enabled. It is never replaced |
| `MEDICAL_REPORT_TRIAL_TIMEOUT_MS` | 180000 | Per request |
| `MEDICAL_REPORT_TRIAL_MAX_RETRIES` | 1 | For transient connection, rate limit and server errors. Timeouts and truncated or invalid paid output are not retried |
| `MEDICAL_REPORT_TRIAL_MAX_OUTPUT_TOKENS` | 16000 | Also sets the worst-case reservation |
| `MEDICAL_REPORT_TRIAL_MAX_INPUT_CHARACTERS` | 40000 | Longer transcripts are refused (`INPUT_LIMIT`) |

Model check on 22 December 2026: all four allowed IDs answered on `GET /v1/models/{id}` with this project's key. [GPT-6.3 Astra](https://developers.openai.com/api/docs/models/gpt-6.3-astra) lists Structured Outputs as supported and costs $8 per 1M input and $40 per 1M output tokens at standard rates below 272k context. That price was added to [the price table](../src/modules/openai/ai-pricing.ts). [GPT-5 mini](https://developers.openai.com/api/docs/models/gpt-5-mini) is also priced in the application. Budget enforcement requires a configured price for any unpriced model.

## API

All routes need the local test cookie, also work under `/api`, and return `Cache-Control: private, no-store`.

| Method | Path | Result |
|---|---|---|
| GET | `/recordings/:id/report-trial/input?source=HUMAN_VERIFIED` | Free. Original and corrected transcript, segments with references and unclear spans, dictionary entities and flags, model, and maximum reserved cost |
| POST | `/recordings/:id/report-trial` | Body: `{"consent":true,"synthetic":true,"source":"REALTIME","regenerate":false}`. Returns 202 `PROCESSING`. The same transcript, model, prompt version and dictionary return the stored trial with `cached: true` and no charge, unless `regenerate` is true |
| GET | `/recordings/:id/report-trial` | Latest trial and up to 50 attempts, optionally filtered by `transcriptionId` |
| GET | `/report-trials/:trialId` | Trial with `report`, `reportText`, the transcript it used, usage, latency, and any doctor edit |
| PUT | `/report-trials/:trialId/draft` | Body: `{"editVersion":0,"report":{"patientInformation":{},"sections":{},"doctorNote":null}}`. The schema is closed, so unknown keys such as `approved` are rejected (400). A stale `editVersion` returns 409 |

Errors: 400 for missing consent or invalid input, 401 without a cookie, 404 for another profile's recording or no transcript text yet, 409 for an unfinished transcript or a report in progress, 402 when the AI budget is reached, 429 for rate limits (10 generations, 30 edits and 60 input views per minute per profile), 503 when disabled.

## Report contract

[report-schema.ts](../src/modules/medical-report-trial/report-schema.ts) holds the instructions and the strict JSON Schema. The dashboard maps the provider fields into 20 clinical sections. Unsupported claims are excluded from the draft body and listed for review. Every item carries:

| Field | Meaning |
|---|---|
| `text` | One professional English sentence |
| `speaker` | `DOCTOR`, `PATIENT` or `UNKNOWN` from audio metadata. Legacy versions may have inferred roles |
| `label` | `STATED`, `UNCLEAR_INFORMATION`, `CONFLICTING_INFORMATION` or `REQUIRES_DOCTOR_VERIFICATION`. An empty field or section is shown as Not Mentioned |
| `sourceRefs`, `evidence` | Cited segments and short verbatim quotes in the original language |
| Section fields | Symptom, duration and severity; history category with `negated`; finding name, value and unit; test state (`RECOMMENDED`, `PENDING`, `COMPLETED`) and result type (`NUMERIC_VALUE`, `REPORTED_NORMAL`, `REPORTED_ABNORMAL`, `DESCRIPTIVE`, `NONE`); diagnosis, provisional diagnosis or observation; medicine, strength, dosage, frequency, duration, route and instructions; advice category; follow-up category and value |

Patient name, age, gender and date must be quoted from the transcript or they are dropped. If no date was spoken, the recording start time is shown and labelled as recording metadata.

## Deterministic checks

These run on every model answer. They can only make a label more cautious. They never add content or upgrade a label.

| Check | Effect |
|---|---|
| Schema invalid, truncated or not JSON | Trial fails (`INVALID_SCHEMA`, `OUTPUT_LIMIT`, `INVALID_JSON`). No automatic paid retry |
| No valid segment reference, or a patient detail without a verbatim quote | Item is removed from the body and listed under "Removed for lack of a transcript source" |
| Unknown reference, missing or non-verbatim quote | `INVALID_SOURCE_REFERENCE`, `NO_EVIDENCE_QUOTE`, `EVIDENCE_NOT_VERBATIM` |
| A number in strength, dose, frequency, duration, result, value or age was never spoken in a cited segment | `NUMBER_NOT_IN_SOURCE`. Devanagari digits and English and Nepali number words count, for example "पाँच सय" as 500 |
| Medicine not found in the cited segments | `MEDICINE_NOT_IN_SOURCE` (known to the dictionary) or `MEDICINE_NAME_UNVERIFIED` (unknown). The model's spelling is never mapped to a generic |
| Sound-alike, near-miss or unit-less dose in the source | `SOUND_ALIKE_MEDICATION`, `POSSIBLE_MEDICATION_MISRECOGNITION`, `DOSE_UNIT_MISSING` |
| Prescription without a dose amount, frequency or duration | `MISSING_DOSE`, `MISSING_FREQUENCY`, `MISSING_DURATION` |
| Prescription or diagnosis not attributed to the doctor | `SPEAKER_NOT_DOCTOR` |
| Route not supported by the wording | `ROUTE_NOT_IN_SOURCE`. The Nepali verb खानु ("take by mouth") counts as oral |
| Diagnosis in hedged wording ("I think", "looks like", लाग्छ, जस्तो देखिन्छ) | Forced to provisional, `DIAGNOSIS_HEDGED_IN_SOURCE` |
| Disease name not in the cited segment | `DIAGNOSIS_TERM_NOT_IN_SOURCE` |
| Result next to pending wording, a result for a recommended test, or a normal result without normal wording | `RESULT_MAY_BE_PENDING`, `RESULT_FOR_RECOMMENDED_TEST`, `RESULT_WORDING_NOT_IN_SOURCE` |
| History polarity differs from the quote | `NEGATION_CHECK` |
| Same medicine with different instructions | Both items become Conflicting Information |
| Cited segment contains instruction-like text | `CITES_UNTRUSTED_TEXT`, plus a report warning |
| Medicine or allergy in the transcript but not in the report | `POSSIBLY_OMITTED_MEDICATION`, `ALLERGY_MENTION_NOT_IN_REPORT` |

## Cost and privacy

- **Budget:** every request reserves its worst case (input bytes as tokens plus the full output allowance) under `MEDICAL_REPORT_TRIAL` in the Phase 2.9.6 budget and then records the reported usage. Requests still running count against all limits.
- **Duplicates:** identical requests are answered from the stored trial at no charge.
- **Provider:** the request uses `store: false` and no tools. The transcript is sent as JSON data, separate from the instructions.
- **Logs:** they contain counts and codes only. A check of the demo server log found no transcript or report text.

## Evaluation

[The dataset](../test/fixtures/report-trial/dataset.json) holds 15 synthetic consultations with manually written expected reports, structured as expected facts, prescriptions, ambiguities to flag and forbidden content. [report-accuracy.ts](../src/modules/medical-report-trial/report-accuracy.ts) scores reports with deterministic phrase and number matching. It uses no model and no confidence scores.

```powershell
npm run test:report-trial                     # free: unit, dataset integrity, PostgreSQL API
$env:CONFIRM_REPORT_TRIAL_LIVE='yes'; $env:REPORT_TRIAL_MAX_USD='1.50'
npm run test:report-trial:integration         # PAID: one request per case, hard cap
$env:REPORT_TRIAL_RAW='<output folder>'       # free: rescore saved model output
npm run test:report-trial:integration
```

The live run writes raw output, rendered reports and `results.json` to a temporary folder and prints only aggregates. `REPORT_TRIAL_CASES=id1,id2` selects cases.

## Limitations

- Speaker roles require a matching audio session or aligned, role-labelled segments. Ordinary single-microphone recordings remain UNKNOWN.
- Checks are heuristic. They can over-flag, for example the dictionary's document-level conflict warnings, and they cannot prove clinical correctness.
- The dictionary misses some Nepali spellings, for example "ग्यास्ट्राइटिस". Add local terms through `MEDICAL_DICTIONARY_PATH`.
- Doctor edits keep only the latest corrected copy beside the immutable AI draft, not every intermediate edit. The editor identity is the unverified local test profile.
- One request per transcript. Very long consultations exceed `MAX_INPUT_CHARACTERS`.
