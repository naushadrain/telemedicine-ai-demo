# Phase 2.9.3 · Medical Report Preview

**Use synthetic data only. All generated reports are unapproved drafts requiring clinician verification.** The local browser profile identifies the recording owner. Keep the same hostname, browser profile, installation identity and database after restarting Nest. The application has no signing, approval or PDF workflow.

[Desktop preview](report-preview/overview.png) · [Mobile prescription](report-preview/phone.png) · [Recording card](report-preview/history.png)

## Why the preview was missing

The history buttons used the realtime scribe endpoints exclusively. The local configuration enabled the separate saved-transcript report trial. Its results were visible only in the analysis panel. The live scribe flag was absent and defaulted to false. The page initially showed “Analysis off” without reading service availability. The WebSocket handshake also echoed the requested scribe consent even if the backend could not run the scribe.

History now checks both stores and opens the latest result. Version History distinguishes scribe versions from saved trial attempts. A scribe version can be an intermediate batch. A trial attempt is a separate document tied to a specific transcript version. The trial supports a separate editable copy. Its original AI draft remains unchanged. The configured database contained all relevant table names. No application database migrations were applied for this change.

## Local settings

| Setting | Effect |
| --- | --- |
| `NODE_ENV=development` | Local testing routes and trial generation |
| `OPENAI_API_KEY` | Server-only credential. Readiness checks presence. They do not call the provider. |
| `OPENAI_REALTIME_ENABLED=true` | Enables live transcription with explicit consent |
| `OPENAI_MEDICAL_SCRIBE_ENABLED=true` | Enables the scribe with separate consent. Added only in the local development environment. The example remains off. |
| `OPENAI_MEDICAL_SCRIBE_MODEL` | Defaults to `gpt-4.1-mini` |
| `MEDICAL_REPORT_TRIAL_ENABLED=true` | Enables draft generation from a saved transcript independently of live analysis |
| `MEDICAL_REPORT_TRIAL_MODEL` | Falls back to `OPENAI_MEDICAL_MODEL`, then `gpt-5-mini`. The running development instance selected `gpt-6.3-astra`. |
| `AI_BUDGET_ENABLED`, `AI_BUDGET_TOTAL_USD` | Existing application budget checks retained |
| `OPENAI_FULL_AUDIO_TRANSCRIPTION_ENABLED` | Remains disabled locally. Existing full-audio versions are still readable. |

## Browser walkthrough

1. Start Nest with `npm run start:dev` if needed. Visit [the local workspace](http://127.0.0.1:3000/audio-test/) in the browser that created your recordings. Refresh after a configuration change and restart Nest for environment changes.
2. For a new live test, select recording consent, live transcription consent and scribe consent. Use synthetic speech. Automatic full-audio transcription and live scribing are mutually exclusive. Wait for finalized speech and stop recording. The scribe updates individual sections and fetches the persisted version on completion or disconnection.
3. For a saved test, open **Recording history**, choose a completed recording and inspect **View transcript**. **Generate Medical Report** opens a source preview. Select a completed version, read the text and confirm only if the data is synthetic. Sending text, live audio and regeneration can incur charges.
4. Open **View Medical Report** and use the ten tabs. Compare evidence with the original words and audio. Unknown details show “Not documented”. A source marked as human verified confirms wording only. A transcript may have no segment timestamps. A consultation ID may be absent on standalone recordings.
5. Check **JSON Response**, download the draft or copy it. For trial reports, **Edit draft report** stores a separate copy using the current edit version. Regeneration creates another draft. Reopen the earlier one in **Version History**. Refresh and restart Nest to confirm persistence.
6. Failed, missing or incomplete transcripts cannot generate a report. A separate completed full-audio version or human-verified reference can be selected if available. **More Actions** contains the additional transcript and report controls. No background paid retry runs.

## API and storage

All requests use the existing recording cookie. Responses containing report data use private, uncached routes. IDs in the examples are placeholders.

| Request | Response |
| --- | --- |
| `GET /audio-test/settings/reports` | Live, scribe, trial, full-audio and comparison flags, model names and disabled reason. No credential. |
| `GET /recordings/:id/report-options` | Owned recording status, latest live and trial metadata, full-audio and reference version availability. No clinical text. |
| `POST /recordings/:id/report-trial` | HTTP 202 with trial ID, source, attempt and state. Repeated identical generation reuses an existing draft. Concurrent matching requests share the in-flight attempt. |
| `GET /report-trials/:trialId` | Structured report, 20 clinical sections, evidence, validation, usage and any edited copy |
| `GET /recordings/:id/report-trial` | Latest result and up to 50 recent trial attempts. Optional `transcriptionId` filter. |
| `PUT /report-trials/:trialId/draft` | Updated copy. A stale edit version returns 409. |
| `POST` or `GET /recordings/:id/report` | Starts or retrieves the scribe draft. The initial 202 response includes `reportId`, `recordingId`, `GENERATING` and required review. |
| `POST /medical-reports/:id/regenerate` | Starts a new scribe version |
| `GET /medical-reports/:id/versions?page=1` | Paginated scribe snapshots |

A saved trial request includes the explicit source and both confirmations.

```json
{"source":"REALTIME","transcriptionId":"<transcript UUID>","synthetic":true,"consent":true,"regenerate":false}
```

Selected fields in a new response are shown below. The trial and report IDs identify the same saved row.

```json
{"reportId":"<trial UUID>","trialId":"<trial UUID>","recordingId":"<recording UUID>","status":"PROCESSING","reviewStatus":"REQUIRED","attempt":1,"cached":false}
```

The trial service requests strict structured JSON, validates the schema and evidence, quarantines unsupported items and persists the result in `medical_report_trials`. A completed result has `status=COMPLETED` and `reviewStatus=REQUIRED`. The scribe uses `medical_reports` and `medical_report_versions`, with final status `DRAFT`. Failed attempts expose an error code. Invalid consent returns 400, missing or inaccessible sources 404, incomplete recordings or transcripts 409, and a blocked budget 402. Availability does not guarantee model access or sufficient quota.

## Verification on 24 December 2026

The test setup used a separate local PostgreSQL 18 cluster with all nine migrations, synthetic consultations, a real Nest server and headless Chrome. OpenAI and Wasabi were test doubles. The clipboard assertion checked the text passed to a browser test double. The download used Chrome's actual download event. Live service calls, microphone capture and transcription accuracy were not measured. No paid generation ran.

| Check | Observed result |
| --- | --- |
| TypeScript and Nest build | Passed |
| Unit and dataset tests | 397 passed across 32 files |
| End-to-end tests including Chrome | 108 passed, 6 skipped |
| WebSocket audio reliability | 17 passed, including 50 simultaneous clients |
| Standard project lint | Windows Application Control blocked the native Oxlint binding in both sandboxed and unsandboxed runs |
| Alternative lint | ESLint 9 passed for the changed JavaScript and TypeScript files with recommended rules and the TypeScript floating-promise check. Unused underscore parameters and destructuring exclusions were allowed. |
| Whitespace | `git diff --check` passed |

Chrome covered a saved transcript with live scribing disabled, all 20 sections, the prescription table, source IDs and timings, a rejected unsupported item, edits, regeneration, version history, mobile layout, refresh and a Nest restart. With the trial disabled after restart, the same browser could reopen prior trial drafts and use scribe generation on another recording. A dedicated WebSocket test compared a section update with the persisted REST result. Separate checks covered authorization, duplicate in-flight regeneration, incomplete sources, failed recordings and budget rejection.

For a repeat run use the isolated database setup in the [dashboard guide](transcript-dashboard.md#reproduce-the-checks). Keep live confirmation flags unset. Set `DASHBOARD_BROWSER=yes` and optionally `DASHBOARD_CAPTURE=yes` in the test shell before running the end-to-end suite. The browser tests require installed Chrome.

```powershell
npm.cmd run typecheck
npm.cmd run build
npm.cmd run lint
npm.cmd test -- --maxWorkers=3 --testTimeout=20000
$env:DASHBOARD_BROWSER='yes'
$env:DASHBOARD_CAPTURE='yes'
npm.cmd run test:e2e -- --no-file-parallelism --testTimeout=20000
npm.cmd run test:audio-reliability
```

## Files touched for this fix

The private, ignored `.env` received only the live scribe switch. The following list includes the implementation, tests and documentation. Several files were already modified or untracked before the fix.

```text
.env.example
README.md
docs/report-preview.md
docs/report-preview/history.png
docs/report-preview/overview.png
docs/report-preview/phone.png
docs/transcript-dashboard.md
public/audio-test/audio-stream.js
public/audio-test/audio-test.js
public/audio-test/dashboard.js
public/audio-test/full-audio.js
public/audio-test/history.js
public/audio-test/index.html
public/audio-test/report-preview.css
public/audio-test/report-preview.js
public/audio-test/report-trial.js
public/audio-test/scribe.js
src/modules/medical-report-trial/clinical-sections.ts
src/modules/medical-report-trial/report-model.ts
src/modules/medical-report-trial/report-trial.controller.ts
src/modules/medical-report-trial/report-trial.module.ts
src/modules/medical-report-trial/report-trial.service.ts
src/modules/medical-report-trial/report-validation.ts
src/modules/medical-scribe/medical-scribe.service.spec.ts
src/modules/medical-scribe/medical-scribe.service.ts
src/modules/realtime-transcription/audio-test.controller.ts
src/modules/realtime-transcription/openai-realtime.service.ts
src/modules/realtime-transcription/realtime-transcription.gateway.ts
src/modules/recordings/recordings.module.ts
src/modules/recordings/transcript-store.ts
src/modules/transcription-optimization/transcription-optimization.module.ts
src/modules/transcription-quality/transcription-quality.service.ts
test/audio-storage.e2e-spec.ts
test/medical-scribe-page.spec.js
test/medical-scribe.e2e-spec.ts
test/recording-history.spec.js
test/report-trial.e2e-spec.ts
```
