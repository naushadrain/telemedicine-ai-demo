# Phase 2.9.4 · English clinical drafts and evidence validation

All generated material remains an **unapproved draft**. Use synthetic consultations only. No approval, prescription issuance, PDF generation or deployment is part of this change.

## Findings and implementation

| What failed | Change |
| --- | --- |
| Live extraction required exact source wording in every displayed field. Translating a quote could trigger UNSUPPORTED_EVIDENCE. | The [live provider contract](scribe.schema.json) separates quotes and English fields. A translated field must also appear in its source segment's checked translation. The server expands compact facts to the existing 20-section structure and validates that structure with Ajv. |
| A correctly quoted value could be put in the wrong field. A question could survive as a finding. | Shared validation checks context, questions, uncertainty, measurement labels and units, medication history and instructions, explicit diagnosis language, follow-up and dates. The saved-report path also checks each cited segment for a supporting quote. |
| The live path hardcoded UNKNOWN while the saved-report prompt inferred roles from wording. | The authorized recording is matched by consultation, storage bucket and object key to one audio session. A dedicated role takes priority. Otherwise a role-labelled time span must cover the entire turn without conflicting overlap. Missing timing, missing metadata or ambiguous matches yield UNKNOWN. |
| Whole transcript replay, verbose schemas and repeated prior fields increased input size. | One request handles extraction, translation and proposed edits. The first eligible batch waits one second. Later calls send new turns, up to two preceding turns and up to two recent facts per populated section. A hash checks the committed prefix, including timestamps and role, before reuse. |
| The provider request count did not show whether evidence passed validation. | Validated facts, warning codes, unverified evidence, request metrics and source references stay together in the version snapshot. The review queue includes unresolved wording, unsupported edits, missing evidence, unknown speakers, duplicates and conflicts. |

### Data flow

1. The browser captures one microphone track with getUserMedia. The existing PCM WebSocket transport, provider turn ordering and PostgreSQL transcript writes remain in use. There is no separate WebRTC peer connection or automatic voice identification in this recorder. Separate audio metadata and the existing speakerSegments format are consumed when available.
2. The model receives bounded source text and references as untrusted input. The backend checks the response against the provider and normalized contracts. Existing rules and the medical lexicon run on a copy. Risky edits become suggestions or warnings. Clear English uses the corrected text as the English copy. For multilingual turns, a missing or unsafe translation stays null and requires review.
3. The server keeps original evidence, timestamps, detected source languages, speaker and verification state by segment. Patient IDs come only from authorized consultation metadata. Explicit patient statements can populate unverified demographics. Inconsistent claims keep their evidence and leave the disputed value unset. A recording timestamp is identified as metadata.
4. A single worker per scope serializes calls. Duplicate segment counts and duplicate terminal notifications are ignored. Finalization rereads the persisted order. A matching complete prefix needs no new model call. A changed prefix or unsupported evidence followed by more turns can trigger reprocessing. Version and run ID checks protect the transactional append. Section changes are emitted after commit.
5. The [saved report contract](report.schema.json) uses the same segment annotations and a new prompt version, so older cached generations remain separate. The preview shows original, corrected and English views with source links. Historical versions retain their original data.

## API and review semantics

Example excerpt from `GET /medical-reports/:id` for a synthetic tagged recording. Other sections, identifiers and metrics are omitted here.

```json
{
  "schemaVersion": 2,
  "version": 1,
  "status": "DRAFT",
  "reviewStatus": "REQUIRED",
  "reviewRequired": true,
  "clinicalData": {
    "reportLanguage": "en",
    "language": "en",
    "detectedLanguages": ["ne"],
    "chiefComplaint": [
      {
        "details": { "description": "fever", "secondary": null, "duration": null, "reason": null },
        "polarity": "STATED",
        "status": "DOCUMENTED",
        "speaker": "PATIENT",
        "verificationStatus": "UNVERIFIED",
        "sourceSegmentIds": ["bc72e94b-73d7-437a-9ff6-dd6a5fa8b775"],
        "evidence": ["मलाई ज्वरो छ।"],
        "replacesSourceSegmentId": null
      }
    ],
    "sourceSegments": [
      {
        "sourceSegmentId": "bc72e94b-73d7-437a-9ff6-dd6a5fa8b775",
        "speaker": "PATIENT",
        "speakerSource": "TRACK",
        "detectedLanguages": ["ne"],
        "original": "मलाई ज्वरो छ।",
        "corrected": "मलाई ज्वरो छ।",
        "english": "I have fever.",
        "startMs": null,
        "endMs": null,
        "issues": [],
        "suggestions": [],
        "verificationStatus": "UNVERIFIED"
      }
    ],
    "reviewRequired": [],
    "warnings": []
  }
}
```

The envelope's `reviewRequired` is a boolean. The existing `clinicalData.reviewRequired` is the twentieth section, an array of findings. Warnings are separate, machine-readable review reasons. The UI combines both. Empty arrays never imply approval. A successful provider response can still yield a partial live draft. Saved-trial status COMPLETED describes generation only. The model has no approval authority.

## Configuration and database

- No new credentials, model selection or database migration are required. Existing JSONB snapshots and report versions store the additive evidence and metrics. Earlier rows are untouched. Production generation requires an authorized consultation with patient and doctor mappings.
- `OPENAI_MEDICAL_SCRIBE_BATCH_INTERVAL_MS` now defaults to 20000 for subsequent eligible batches. An explicit deployment setting still overrides it. The first eligible batch waits up to 1000 ms. Increasing the interval trades slower intermediate updates for fewer requests. The existing minimum segment count still applies.
- The legacy language setting and requests accept en, ne and original. Generated reports use English. The speech language selector remains independent. Existing consent, usage limits, recording authorization and model choices remain in force. No local secrets were changed.

## Results from the same synthetic inputs

The supplied live run reported 14 segments, 7 AI requests, 28,136 input tokens, 2,240 output tokens, a 27.77 s first update and 10.09 s finalization. I used local fixtures for the comparison and made no paid provider calls. The following measurements use a separate, repeatable local replay.

| Measure | Before edits | After edits |
| --- | ---: | ---: |
| Correct mapping decisions on 12 fixed examples | 7/12 | 12/12 |
| Supported findings retained in the 14-turn replay | 14/14 | 14/14 |
| Model calls | 7 | 5 |
| Locally counted input tokens | 32,676 | 7,121 |
| Locally counted output tokens | 2,255 | 924 |
| First update, simulated clock | 12 s | 3 s |
| Finalization, simulated clock | 2 s | 2 s |

The five corrected decisions were an age question filed as BMI, Imadol filed as an occupation, a symptom question, unintelligible speech and a pending lab result. These are targeted regression cases. They do not estimate clinical accuracy on unseen speech.

The [replay test](../test/scribe-replay.spec.ts) feeds one synthetic turn every six seconds, duplicates each delivery and the stop event, and uses fixed two-second responses. It runs the real worker with mocked persistence and provider output. The last turn arrived at stop, so finalization still needed a request. Thirteen prior turns were reused. A separate worker test checks the no-new-turn path. Latencies exclude the final database commit and network delivery.

To repeat the local measurement, set `SCRIBE_REPLAY=1` and run `npm test -- test/scribe-replay.spec.ts`. The test writes synthetic request strings to `.tmp/replay.json`. Sum the encoded lengths of each input and output separately using gpt-tokenizer 4.1.2 with o200k_base. Inputs include instructions, schema and payload. Outputs use fixed response fixtures. Counts exclude provider framing and billing adjustments. The before column was captured before modifying the worker.

## Verification and limitations

- TypeScript compilation and the Nest/Tailwind build passed. Vitest passed 416 tests across 34 unit files. PostgreSQL and browser integration passed 109 tests across nine files with six opt-in tests skipped. The tests used an isolated local database, synthetic consultations and mocked external services.
- Windows Application Control blocked the native Oxlint binding. ESLint passed on all TypeScript and JavaScript files changed for this phase. A repository-wide ESLint run reported one pre-existing no-control-regex finding in the deliberate control-character filter in transcription-quality/consolidate.ts.
- Language detection, translation checks, negation scope, time alignment and field matching are conservative heuristics. They can miss errors or withhold valid facts, especially for Romanized speech, overlapping speakers, unrecognized terms and non-ISO dates. A clinician must check the original evidence. Real model quality, provider latency, token billing and real microphone accuracy remain unmeasured for this revision.
- Single-channel audio carries no reliable clinical role by itself. No new diarization model was added. Older snapshots can lack translated evidence. Unverified corrections never replace the persisted original transcript.

## Files changed for this phase

- `src/modules/medical-scribe/` — clinical.ts, evidence.ts, field-validation.ts, numbers.ts, speaker.ts, medical-model.ts, medical-scribe.service.ts, report-store.ts, scribe.config.ts, accuracy.spec.ts, clinical.spec.ts and medical-scribe.service.spec.ts.
- `src/modules/medical-report-trial/` — report-schema.ts, report-model.ts, report-validation.ts, clinical-sections.ts, report-render.ts, report-trial.service.ts and report-trial.spec.ts.
- `src/modules/recordings/transcript-store.ts` and `src/database/entities/medical-report.entity.ts`.
- `public/audio-test/` — index.html, scribe.js and report-preview.js.
- `test/` — scribe-replay.spec.ts, medical-scribe.e2e-spec.ts and medical-scribe-page.spec.js.
- `.env.example`, README.md, docs/medical-scribe.md, docs/report-trial.md, docs/transcript-dashboard.md, docs/phase-2.9.4.md, docs/report.schema.json and docs/scribe.schema.json.
