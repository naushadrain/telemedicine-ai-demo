# Phase 2.9 medical drafts

See [Phase 2.9.4 validation and replay results](phase-2.9.4.md) for the English report contract and the synthetic benchmark.

**AI-generated clinical draft. Requires clinician review. Not a finalized medical record or prescription.**

Use synthetic speech only. This feature runs in the existing local development application. It does not approve reports, issue prescriptions, place orders, create PDFs or print records.

## Run locally

Use the project's supported Node version with PostgreSQL, the existing private development Wasabi bucket and the same server-side `OPENAI_API_KEY`. Run these commands against the intended development database after reviewing pending migrations.

```powershell
npm ci
npm run migration:show
npm run migration:run
npm run migration:show
npm run start:dev
```

Set `NODE_ENV=development`, `OPENAI_REALTIME_ENABLED=true` and `OPENAI_MEDICAL_SCRIBE_ENABLED=true` for a live demonstration. Restart Nest after changing environment settings. The scribe is off by default. The saved-transcript REST flow does not require a running transcription connection. No key is embedded in browser scripts.

Open [Microphone test](http://localhost:3000/audio-test/) in a dedicated browser profile. Check recording, transcription and scribe consent separately. Choose the speech language. Generated reports use English. Start recording and pause between synthetic turns so the transcription provider can finalize them. Only committed turns trigger analysis. Expand the highlighted cards, check the evidence and warnings, then stop. Wait for the three independent results for audio storage, transcript persistence and report persistence. Audio PASS alone does not establish scribe success.

### Configuration

Use the prefix `OPENAI_MEDICAL_SCRIBE_` on each setting. See [the environment template](../.env.example) and [validation](../src/modules/medical-scribe/scribe.config.ts).

| Setting | Default | Meaning |
|---|---|---|
| ENABLED | false | Explicit deployment opt-in |
| MODEL | gpt-4.1-mini | Also allows gpt-4.1 or gpt-5-mini, subject to project access |
| LANGUAGE | en | Legacy en, ne and original inputs remain accepted. Output is always en |
| BATCH_INTERVAL_MS | 20000 | Delay after the minimum committed count for subsequent batches, 1000–120000. The first eligible batch waits 1000 ms |
| MIN_NEW_SEGMENTS | 1 | Up to MAX_BATCH_SIZE |
| MAX_BATCH_SIZE | 12 | Up to MAX_PENDING_SEGMENTS |
| MAX_PENDING_SEGMENTS | 100 | 1–500, overflow fails only the scribe |
| REQUEST_TIMEOUT_MS | 30000 | Per attempt, 1000–120000 |
| MAX_RETRIES | 2 | 0–4, exponential delays for transient failures |
| FINALIZATION_TIMEOUT_MS | 60000 | Includes outstanding batch work, 1000–150000 |
| RETENTION_DAYS | 0 | 0 disables expiration. Otherwise 1–3650 days from first creation |
| DELETION_GRACE_DAYS | 30 | 0–3650 days after expiration before eligibility for supervised disposal |

Expiration hides the report and versions from API reads. The database stores the deletion eligibility date. No scheduled or automatic deletion occurs. Review eligible rows using `SELECT count(*) FROM medical_reports WHERE delete_after <= now()`. Establish separate policies for database backups, source transcripts, private objects, temporary audio, downloads and clipboard copies.

## Pipeline boundaries

1. The existing gateway validates 24 kHz PCM chunks and acknowledges them. RecordingsService writes the WAV and handles private Wasabi upload and recording metadata.
2. OpenAIRealtimeService streams consented audio independently. Partial and final transcription events keep their existing contracts.
3. TranscriptPersistence serializes writes of final turns. TranscriptStore links predecessor IDs, assigns sequence positions and verifies the completed text.
4. MedicalScribeService listens for successful write notifications. Each job tracks a count and timer. PostgreSQL holds the text. One request at a time runs per consultation, or per recording when unlinked. Up to eight active jobs run per process. A batch includes new ordered segments, up to two preceding turns and up to two recent findings from each populated section. No model call is made for empty batches or audio ACKs.
5. After transcript finalization the worker waits for an in-flight batch, rereads the saved ordered source and compares its prefix hash. It processes remaining segments in bounded batches. A changed prefix or a previously unsupported quote followed by new evidence triggers reprocessing. Unchanged completed batches can finalize without another request. Saved generation requires a completed recording and a finalized, nonempty transcript. A live session cannot finalize from a partial transcript. If the browser leaves, the existing transcription interruption handling determines the saved source state. Report work can finish without a socket.
6. ReportStore atomically updates the current snapshot and appends a version. The worker emits saved only after commit. A failure preserves previous snapshots. Retrieve history after reconnecting. A restart with the feature enabled marks unfinished jobs from this installation INTERRUPTED. Regeneration always requires fresh consent.

## Clinical contract

[clinical.ts](../src/modules/medical-scribe/clinical.ts) exports the exact system instructions and strict JSON Schema shared by the Responses API and Ajv. To inspect them locally after building, run the following command. No AI request is made.

```powershell
node --input-type=module -e "import {wireSchema as schema,instructions} from './dist/modules/medical-scribe/clinical.js'; console.log(instructions, JSON.stringify(schema,null,2))"
```

The provider returns compact facts and segment annotations. The server expands them and checks all 20 keys against the existing extraction schema. Patient information comes from server metadata and explicit, unverified transcript statements. The server supplies patient ID, consultation ID, doctor ID and date from the authorized consultation where available. Ambiguous or conflicting demographics stay blank and retain references for review. BMI is accepted only when explicitly documented. Generic medication names are never guessed.

A successful model request can still return an unsupported finding. Provider failure metrics only count errors in the request and response handling stage. The scribe checks each finding against one cited segment before merging it or applying a correction. If the ID is unknown, every detail is null, or a quote fails the exact wording and number boundaries, the whole finding is excluded. The worker continues without an extra model call. The review warning includes the section, `UNSUPPORTED_EVIDENCE`, a reason (`UNKNOWN_SEGMENT`, `EMPTY_FINDING` or `QUOTE_MISMATCH`) and only a validated segment ID when available. Rejected text and invented IDs stay out of the saved draft.

A final extraction with exclusions or missing earlier evidence is saved as `PARTIAL` with clinician review required. A warning-only partial report may contain no supported clinical findings. Review **Review Warnings**, source evidence and prior versions. Invalid JSON or a malformed response fails the request. The worker excludes individually unsupported claims and records the reasons. Older failed attempts are unchanged. For a completed synthetic transcript, use **Recording history → More Actions → Regenerate Medical Report** after review and consent. This can incur a new charge.

The other 19 keys are arrays. Each finding has a source segment UUID, nullable replacement UUID, polarity, status and a closed object of nullable field values. The system instructions require literal evidence, original meaning, negation and uncertainty, separate existing and new medications, explicit corrections and no autonomous clinical decisions. The backend checks IDs and verbatim spans, rejects truncated numbers and unsupported statuses or assertions, merges exact duplicates and attaches evidence and review flags. The stored form includes sourceSegmentIds, evidence, speaker, verificationStatus, details, status and polarity. DOCTOR and PATIENT require matching audio metadata. The mono microphone normally yields UNKNOWN. No confirmed diagnosis is inferred.

| Section | Structured contents |
|---|---|
| Patient information | Verified identifiers and date, nullable demographics |
| Chief complaint | Description, secondary complaints, duration and reason |
| History of present illness | Onset, duration, location, severity, character, frequency, associated symptoms, aggravating or relieving factors, progression |
| Past medical history | Diseases, chronic conditions, hospitalization and treatment |
| Surgical history | Surgery and date |
| Medication history | Current or previous medication, adherence, dose and explicit absence |
| Allergies | Medication, food, other, reaction, history and verification. Empty remains UNKNOWN |
| Family history | Disease and hereditary conditions |
| Social history | Smoking, alcohol, diet, exercise, occupation and lifestyle |
| Review of systems | Positive, negative, uncertain or unassessed |
| Vital signs | Blood pressure, heart rate, temperature, respiratory rate, oxygen saturation, height, weight and BMI |
| Physical examination | Appearance, finding, system and observation |
| Investigations requested | Name, lab, imaging, procedure, reason and RECOMMENDED, ORDERED, PENDING, COMPLETED, CANCELLED or UNKNOWN |
| Investigation results | Name, result, unit, reference range, date and interpretation |
| Clinical assessment | Assessment, observations, differential and uncertainty |
| Diagnosis | Quoted statement with conservative status |
| Prescription | New draft wording, strength, dosage, route, frequency, duration, timing, instructions and verification |
| Medical advice | Quoted diet, lifestyle, hydration, rest and instructions |
| Follow-up | Duration, date, investigations, return precautions and instructions |
| Review required | Ambiguities, missing details, conflicts, unknown speakers and incomplete sources |

New reports use English labels and descriptions. The evidence retains original wording, a corrected copy and an unverified English translation when supported. Exact text matches cannot establish clinical truth, speaker identity, negation scope or the correct relationship between numbers and medications. Heuristic flags may miss or overflag statements. Review the complete source before any use.

## Persistence

[Migration 1798200000000](../src/database/migrations/1798200000000-CreateMedicalReports.ts) adds two tables. The existing recording, consultation, transcript and audio schemas are unchanged. The rollback refuses populated reports.

- `medical_reports` has a unique restricted FK to recording_transcripts, the scope and attempt UUIDs, status, mandatory REQUIRED review state, version, JSONB snapshot, sanitized error code, timestamps and retention dates. Recording and ownership come from the transcript relationship. A partial unique index prevents competing active attempts in one scope. A status and date index supports queries.
- `medical_report_versions` has a restricted report FK, status, JSONB snapshot, UUID and timestamps. The unique pair of report ID and version protects history. Each committed batch, final pass or regeneration gets its own version.
- Each snapshot includes structured data, ordered source IDs, recording IDs, a hash of the ordered evidence, provider, model, schema version, generation type and metrics. The update compares run UUID, expected version and GENERATING status. Older work cannot replace a newer attempt. Every version is an unapproved draft, including intermediate GENERATING versions.

## REST

Use the signed HttpOnly SameSite browser cookie issued by GET /audio-test/ on the same localhost origin. The routes also accept the /api prefix. Responses are private and uncached. Use JSON request bodies. The service returns the object directly.

| Method | Path | Behavior |
|---|---|---|
| POST | /recordings/:id/report | 202 after reserving work, poll GET for the outcome |
| GET | /recordings/:id/report | Latest status, reportId, recordingId, transcriptId, consultationId, reviewStatus, version, snapshot fields and errorCode |
| GET | /medical-reports | Authorized summaries with page, limit, total and items |
| GET | /medical-reports/:id | Latest report by report UUID |
| GET | /medical-reports/:id/versions | Newest first, paginated snapshots |
| POST | /medical-reports/:id/regenerate | 202, retain earlier evidence and versions |

Example generation body follows.

```json
{"consent":true,"language":"en"}
```

For a subsequent result, add `"additionalRecordingIds":["<recording UUID>"]` when regenerating. The consent covers all combined sources. Only recordings belonging to the same authorized non-null consultation can be added, up to five recordings in total. Sources remain cumulative. A recording without a consultation cannot be combined. The UI regenerates existing sources. Use REST to attach new ones.

The list accepts recordingId, consultationId, patientId, status, sort (asc or desc), page (1–100000) and limit (1–25). Versions accept page and limit. Status values are PENDING, GENERATING, DRAFT, PARTIAL, FAILED and INTERRUPTED. Invalid inputs return 400, missing credentials 401, inaccessible reports 404, duplicate work 409, excess generation attempts 429 and disabled generation 503. Reuse a previous report through the explicit regenerate route. The local rate limit is ten starts per minute per signed identity.

## WebSocket

Use the existing local socket at `ws://localhost:3000/realtime-transcription` with the same authenticated profile. Start a session with the following message.

```json
{"event":"audio:start","data":{"persist":true,"consent":true,"transcriptionConsent":true,"language":"mixed","scribeConsent":true,"reportLanguage":"en"}}
```

Continue using the existing audio:chunk and audio:stop formats on that connection. Optional consultationId on audio:start must pass the existing ownership check. The report channel uses the prefix `medical-report:` and sends only to the originating socket.

| Event suffix | Data |
|---|---|
| started | Claimed report, transcript, recording and session IDs |
| analyzing | Batch or final request, metrics |
| section-updated | Section name, data, version, sourceSegmentIds, language, reviewRequired |
| review-required | Version and warnings with references |
| finalizing | Transcript terminal event received |
| saved | Committed DRAFT or PARTIAL status, version and metrics |
| failed | Sanitized code. May precede report creation |

The browser discards mismatched session IDs and stale versions. Under socket pressure the scribe can skip notifications. Refresh Recording History for authoritative results. View Medical Report, View Report Versions, Copy Report and Download Report JSON are available on stored reports. Download and copy operate on the selected version.

## OpenAI, cost and privacy

The [Responses API](https://developers.openai.com/api/reference/resources/responses/methods/create) uses server-side credentials, instructions separate from untrusted JSON input, no tools, store disabled, and [strict Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs). [GPT-4.1 mini](https://developers.openai.com/api/docs/models/gpt-4.1-mini) supports this format. The worker rejects refusals, incomplete responses, invalid JSON and schema violations. It limits serialized input to 96,000 bytes, output to 10,000 tokens, arrays to 50 items per section and the draft to 192 KiB. Large consultations may require splitting. Finalization can reuse committed findings when the ordered source matches.

The service counts attempts, failed provider calls, committed segments, queue size, last batch time, first extraction latency, final analysis latency and reported input/output tokens. Latencies are measured before the database commit. Tokens from mocks are not billing estimates. Check actual usage and project-specific [rate limits](https://developers.openai.com/api/docs/guides/rate-limits). Authentication and request errors stop immediately. Transient connection errors, timeouts, 429 and server errors have bounded retries. See [error handling](https://developers.openai.com/api/docs/guides/error-codes).

The server logs operations and sanitized codes only. It uses the existing local profile credential and consultation ownership checks. This demo has no production tenant directory or verified clinician login. Production access stays disabled. Require proper identity and tenant boundaries, TLS/WSS, encrypted database and object storage, restricted backups, reviewed audit controls and applicable privacy and contractual safeguards before processing real information. OpenAI's [data controls](https://developers.openai.com/api/docs/guides/your-data) describe default abuse monitoring retention of up to 30 days subject to exceptions even with store disabled. No compliance determination has been made.

## Verification

```powershell
npm run typecheck
npm run build
npm run lint
npm test
npm run test:e2e
npm run test:audio-reliability
npm run test:medical-scribe
```

For PostgreSQL tests, configure TEST_DATABASE_URL for an isolated migrated database whose name ends in _test. TEST_DATABASE_SSL defaults to true. To migrate it, run migration:run in a separate shell with DATABASE_URL and DATABASE_SSL set to those test values. The tests create synthetic rows. They skip PostgreSQL checks when TEST_DATABASE_URL is absent.

To explicitly opt into one billable synthetic extraction in a dedicated shell, set `CONFIRM_SCRIBE_LIVE=yes` and run `npm run test:medical-scribe:integration`. This requires an enabled scribe and a server key. Ordinary tests do not initiate this request.

Repeat the browser procedure in separate profiles for 30 seconds, one minute, five minutes and ten minutes in English, Nepali, Hindi and mixed modes. Use a fictional symptom and duration, correct the duration, deny prior medication, mention a CBC recommendation, then pending results, then a fictional value with unit. Use only a fictional medication label and leave a field unclear. End with an explicit follow-up statement. Compare every value with its highlighted source. Check unknowns and flags. Verify saved audio playback, transcript retrieval and JSON after refreshing. Regenerate, view the older version and restart the server with the same private recording directory. Try a different profile and confirm that direct access fails. Disconnect during recording and inspect the partial outcome. A simulated provider failure should leave audio and transcription independent.

See the [execution report](medical-scribe-results.md) for measured results and limitations.
