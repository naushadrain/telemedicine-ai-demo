# Phase 2.8 saved transcripts

## Development setup

Use the [recording](recordings.md) and [live transcription](live-transcription.md) configuration. No new service credentials or npm dependencies are required. Verify that the destination is the intended development database and review every pending migration. Stop the development watcher before running the migration commands, which rebuild the application.

```powershell
npm run migration:show
npm run migration:run
npm run start:dev
```

Open [the microphone page](http://localhost:3000/audio-test/) directly in the same local browser profile. Select recording consent and the separate consent for external transcription and saving text. Select a language, start recording and use only synthetic speech. Stop and wait for all three results. **Recording saved** confirms the audio pipeline. **Complete** confirms the live result. **Saved · COMPLETED** confirms the transcript database transaction. Check the transcript ID, saved segments and word count. If saving is unconfirmed, use **Refresh recordings** before relying on it.

In history choose **View transcript**. Compare the assembled text and ordered turns with the live panel. **Copy transcript** and **Download TXT** export the assembled text. For an incomplete result, only the known contiguous text is exported. Any unplaced turns remain visible separately. Reload and repeat, then restart the backend using the same database and recording identity directory. Verify playback independently. An old recording with no transcript has a disabled View button. Earlier live-only results cannot be recovered from browser memory after the fact.

## Data model and lifecycle

Migration `1798100000000-CreateRecordingTranscripts.ts` adds two tables and a separate status enum. The existing file-upload `transcripts` table requires a consultation and is referenced by prescription drafts. Its columns, data, relationships and API are unchanged.

- `recordings.id` has zero or one `recording_transcripts` row through a unique, restrictive foreign key. The recording supplies session ID, owner, optional consultation and installation scope. The transcript stores provider, model, optional language, state, provider outcome, full text, counts and timestamps. Date and state/date indexes support listing.
- A transcript has many `transcript_segments` rows through a restrictive foreign key. Provider IDs and known sequence indexes are unique within each transcript. A predecessor link distinguishes the first turn from an unknown position. Language, speaker attribution and timing are never inferred from a hint or the database clock. Language and offsets remain null when unavailable.
- No PCM or WAV data enters either table. A populated transcript table blocks rollback. No existing records are deleted.

The existing gateway validates PCM and handles audio ACKs. The OpenAI stream remains independent. A consented live transcription creates a third, serialized writer per session. The writer accepts only provider finals. A final that precedes its commit acknowledgement can be saved immediately and linked later. Duplicate delivery checks the original text and predecessor. It cannot overwrite them. Partial deltas remain in memory only.

A session has one attempt UUID. The writer allows 64 pending operations and 256 KiB of pending text per session, bounded by the configured recording concurrency. Connection, transaction and lock errors classified as transient get up to two retries after 50 and 100 ms. Ambiguous commits reuse the same IDs. Overflow or exhausted write retries explicitly degrade persistence. The browser can still display live text and save audio. There is no automatic retranscription, replay or replacement attempt. A new capture has new identifiers.

Finalization drains outstanding writes, locks the transcript row, reconstructs the provider predecessor chain and writes zero-based indexes, counts, text and terminal state in one transaction. Completion requires exact agreement with the provider session's final ID sequence and assembled text. Individual segment text is stored verbatim. The full text matches the live view's trimmed, space-joined nonblank turns. Words are non-whitespace runs and characters are Unicode code points. These are display statistics.

| State | Meaning |
| --- | --- |
| TRANSCRIBING | Row exists and can receive finalized turns. |
| COMPLETED | Every required final was committed and the assembled text is nonempty. |
| EMPTY | A complete chain returned no nonblank text. |
| PARTIAL | Some segments survived but completeness could not be established. |
| INTERRUPTED | The session was interrupted without saved turns. |
| FAILED | No usable finalized turns were persisted after failure. |

On startup the service reconciles unfinished rows for its own installation in batches of 50. Confirmed segments survive restart. Unknown order is indicated by a null sequence index. Missing speech is never invented. A connection failure before creation may leave no row. A failed final transaction can leave TRANSCRIBING until restart after database access returns. Keep one process per installation directory. No distributed failover is provided.

## HTTP API

The local signed HttpOnly cookie is required. The following routes work both with and without the `/api` prefix. Responses use private, no-store caching. Unknown IDs, other owners and inaccessible consultations return 404. Invalid credentials return 401 and malformed filters or UUIDs return 400.

| Method and path | Result |
| --- | --- |
| GET `/recordings/:id/transcript` | Authorized detail by recording UUID. |
| GET `/transcripts/:id` | Same detail by transcript UUID. |
| GET `/transcripts?page=1&limit=10&sort=desc&status=COMPLETED` | Metadata only, ordered by creation time then ID. Optional `recordingId` and `consultationId` UUID filters, `asc` or `desc`, limit 1–50. |
| GET `/recordings` and `/recordings/:id` | Adds `transcriptId`, `transcriptAvailable`, `transcriptStatus`, `transcriptionStatus`, `savedSegments` and `transcriptError`. Audio history remains usable when transcript lookup is unavailable. |

Example detail with selected fields

```json
{
  "recordingId": "5a9ecd81-1bc3-4f53-a4eb-cbfd7e6a289b",
  "transcriptId": "c7ed5c36-eb16-460a-8ebb-5c4ee5aee00c",
  "sessionId": "9a79b0d6-1f8e-499c-bf85-36381291443e",
  "consultationId": null,
  "status": "COMPLETED",
  "providerStatus": "COMPLETED",
  "model": "gpt-live-transcribe",
  "language": null,
  "fullText": "Synthetic 0",
  "segmentCount": 1,
  "wordCount": 2,
  "characterCount": 11,
  "createdAt": "2026-12-22T10:00:00.000Z",
  "completedAt": "2026-12-22T10:00:01.000Z",
  "segments": [
    {"providerSegmentId":"turn","previousSegmentId":null,"sequenceIndex":0,"text":"Synthetic 0","language":null,"startTimeMs":null,"endTimeMs":null}
  ]
}
```

List responses contain `items`, `page`, `limit` and `total`. Detail queries require both the recording owner and, if linked, current consultation doctor access. Only the initiating socket receives live events.

## WebSocket

Use the existing `ws://localhost:3000/realtime-transcription` connection with the same local credential and consent as the page.

```json
{"event":"audio:start","data":{"persist":true,"consent":true,"transcriptionConsent":true,"language":"mixed"}}
```

Continue the existing chunk, ACK and stop protocol. When `audio:started.data.transcriptPersistence` is true, keep listening for a persistence terminal event in addition to audio storage and AI outcomes. Persistence messages carry session and recording IDs, model and a transcript ID once initialization succeeds.

| Event | Meaning |
| --- | --- |
| `transcript:saving` | TRANSCRIBING after creation, FINALIZING after draining, or DEGRADED on a write problem. |
| `transcript:segment-saved` | One unique segment committed. Includes segment ID and saved count. |
| `transcript:saved` | Terminal state committed with counts. Check status for EMPTY, FAILED, INTERRUPTED or PARTIAL as well as COMPLETED. |
| `transcript:save-failed` | Persistence failed or could not be confirmed. Check the safe code and retrieve current state by recording ID. |

## Verification

```powershell
npm run test:transcript-persistence
npm run test:audio-storage
npm run test:audio-transcription
npm run test:audio-reliability
npm test
npm run test:e2e
npm run typecheck
npm run lint
npm run build
```

Set `TEST_DATABASE_URL` to a dedicated, already migrated database whose name ends in `_test`. Use `TEST_DATABASE_SSL=false` only for a loopback database. Run `npm run test:transcript-persistence:integration`. This writes synthetic data to that test database and uses local OpenAI and Wasabi substitutes. No paid calls are required. The previous [OpenAI](live-transcription.md) and [Wasabi](recordings.md) live checks remain separate opt-ins.

Repeat the browser steps at 5, 30, 60 and 300 seconds using Nepali, English, Hindi and mixed synthetic conversation. Check concurrent tabs, a different browser profile, provider interruption, missing finals, persistence failures, independent upload failures and recovery. Confirm PCM counts, saved text, zero duplicate segments, TXT content and playback. Never include sensitive text or credentials in test reports.

### Local test report, 2026-12-22

The suite passed 162 unit tests, 84 end-to-end tests and 17 reliability scenarios. The separate paid OpenAI and real Wasabi checks were skipped. The 50-client scenario finished with 600 acknowledgements for 600 chunks. TypeScript, build, lint and the diff check passed.

The focused command includes the PostgreSQL test when `TEST_DATABASE_URL` is set. These are actual values from a separate isolated PostgreSQL 18 integration run with scripted provider events and a simulated private upload. The test also checked a second interrupted transcript, duplicate turns, current consultation access, pagination and backend restart.

```text
Recording ID                 5a9ecd81-1bc3-4f53-a4eb-cbfd7e6a289b
Session ID                   9a79b0d6-1f8e-499c-bf85-36381291443e
Transcript ID                c7ed5c36-eb16-460a-8ebb-5c4ee5aee00c
Duration                     375 ms
Audio received / ACK         2 / 2
Finals received / persisted  1 / 1
Duplicate saved segments     0
Words / characters           2 / 11
Wasabi upload                Mock verified
Recording / transcript       COMPLETED / COMPLETED
Retrieval                    PASS
Remaining active sessions    0
Result                       PASS
```

### Browser results

Four simultaneous Chrome tabs used a synthetic microphone and scripted multilingual final events. The first TXT checks timed out. After attaching the download link to the page and configuring a per-tab download path, all four passed live-to-database comparison, View, clipboard readback, UTF-8 TXT readback, playback progress, refresh and retrieval after Nest restarted. The database had no duplicate provider IDs. No audio, AI or database writer sessions or temporary WAVs remained. These tests used the real local PostgreSQL test database and mock storage and AI services. They do not measure speech recognition or audible quality.

| Target and script | Captured ms | Received / ACK | Finals / saved | Words | Characters |
| --- | ---: | ---: | ---: | ---: | ---: |
| 5 s Nepali | 5,045 | 21 / 21 | 1 / 1 | 4 | 21 |
| 30 s English | 30,064 | 121 / 121 | 2 / 2 | 10 | 35 |
| 60 s Hindi | 59,955 | 240 / 240 | 4 / 4 | 16 | 87 |
| 300 s mixed | 299,475 | 1,198 / 1,198 | 20 / 20 | 120 | 630 |

The five-minute result used recording `ce6397ba-5ce1-4b77-b5fb-739a7d93b48a`, session `d65494a1-6d5a-4585-8344-1705cf678bbf` and transcript `4dada163-f3a2-47fe-ba5b-a40a3ea7118b` in the temporary verification database.

## Changed files

- Database registration in `src/database/config/database.config.ts`, entities in `src/database/entities/recording-transcript.entity.ts` and migration in `src/database/migrations/1798100000000-CreateRecordingTranscripts.ts`.
- Under `src/modules/recordings/` the new `transcript-store.ts`, `transcript-persistence.ts` and `transcripts.controller.ts` work with `recordings.module.ts` and `recordings.controller.ts`.
- Under `src/modules/realtime-transcription/` the integration touches `openai-realtime.service.ts`, `transcription-session.ts` and `realtime-transcription.gateway.ts`.
- Under `public/audio-test/` the UI uses `index.html`, `styles.css`, `audio-test.js`, `audio-stream.js`, `live-transcript.js` and `history.js`.
- Tests in `src/modules/recordings/transcript-persistence.spec.ts`, `test/audio-storage.e2e-spec.ts`, `test/microphone-page.spec.js` and `test/recording-history.spec.js`. Commands and guides in `package.json`, `README.md`, `docs/live-transcription.md` and this file.

## Privacy and retention

The demo is local-development only. A browser profile is the local owner. Shared profile users share access. Clearing cookies or losing the private identity file can make saved data inaccessible. This is unsuitable for clinical deployment without real identity, authorization, auditing and a privacy review. Retain verified database TLS for remote services. Configure encryption at rest and encrypted backups in the database environment, limit role privileges and restrict access to the private recording directory. No application-level field encryption or healthcare certification is claimed.

There is no automatic deletion of transcripts in this phase. Before collecting sensitive data establish retention periods, legal holds, approved deletion and backup expiration. Coordinate removal of segments, transcript, private audio versions, metadata and backups under those policies. Clearing the UI does not delete stored data. Clipboard contents and TXT exports are independent copies. Keep them on approved devices and remove them according to policy.
