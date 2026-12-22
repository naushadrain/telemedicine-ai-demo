# Phase 2.6 local recording storage

## Prepare the development application

Use a separate development PostgreSQL database, private Wasabi bucket and non-sensitive test speech. Keep the existing application settings. The live recording feature is registered only in development. No new npm dependencies are needed.

1. Set `NODE_ENV=development`, `PORT=3000`, `DATABASE_URL` and the existing `DATABASE_SSL` and `DATABASE_POOL_SIZE` settings. Keep credentials out of source control.
2. Configure `WASABI_ACCESS_KEY_ID`, `WASABI_SECRET_ACCESS_KEY`, `WASABI_REGION`, `WASABI_BUCKET_NAME` and the regional HTTPS `WASABI_ENDPOINT`. Keep the bucket private. Grant only the required object read, HEAD and write access under `recordings/`. Missing keys must be distinguishable from denied requests. The service sends a private ACL, so the credentials must allow it. Verify that the bucket accepts conditional PUT, server-side encryption, user metadata and range reads.
3. Review the target and pending migrations before running the following commands. The migration command applies all pending migrations for that database.

```bash
npm run migration:show
npm run migration:run
npm run start:dev
```

4. Open [the microphone page](http://localhost:3000/audio-test/) directly. Always use the same host and browser profile. Check the consent box before each run, click **Start recording**, grant microphone permission and wait for **Recording**. Click **Stop recording** and wait for **PASS**. Click **Play** in history, then use the native audio controls for pause, position, time and volume. **Refresh recordings** fetches the newest page.

### Limits and settings

| Variable | Default | Meaning |
| --- | ---: | --- |
| `RECORDING_DIR` | `.recordings-local` | Persistent private directory outside the served files. Stores a local identity key and transient WAVs. |
| `RECORDING_MAX_SECONDS` | 3600 | Maximum sample duration. A separate wall-clock deadline includes 10 seconds of transport grace. Maximum 14,400. |
| `RECORDING_MAX_PCM_BYTES` | 172800000 | Maximum PCM bytes, also capped at duration × 48,000. Maximum 691,200,000. |
| `RECORDING_MAX_ACTIVE` | 64 | Maximum concurrent recording and finalization jobs per process. Maximum 128. |
| `RECORDING_UPLOAD_TIMEOUT_MS` | 30000 | Shared deadline for the recording upload and verification attempts. Maximum 120,000. |
| `RECORDING_RETRY_HOURS` | 24 | Retry window for sealed failed WAVs. Maximum 168 hours. |
| `WASABI_SIGNED_URL_EXPIRY` | 300 | Playback links for live recordings are capped at 300 seconds. |
| `WS_MAX_MESSAGE_BYTES` / `WS_MAX_AUDIO_CHUNK_BYTES` | 16384 / 12000 | Existing message and decoded payload limits. |

Use one backend process per development recording directory. Restrict the directory to the service account. The application requests mode 0700 for directories and 0600 for files. On Windows use a private directory with an appropriate NTFS ACL. Use an encrypted local volume, monitor free space and exclude this directory from sync, source control and public serving. Changing the directory or losing its identity file prevents old profile cookies from being verified.

## Ownership and consent

The existing demo has no sign-in system. A local GET of the test page issues or renews a signed 30-day HttpOnly, SameSite=Strict cookie. The server verifies the signature and expiry for recordings requests and at socket connection time. The profile UUID comes from the credential. In a shared browser profile, users share the history. Clearing cookies, switching hosts, expiry or using a different profile creates a separate identity. A new browser profile cannot claim a previous identity by submitting a user ID. Only a consultation whose doctor ID matches the local owner can be linked. Leave the consultation field absent for ordinary development tests.

This is a local developer identity. It does not establish a clinician or patient identity. Do not use actual patient data. Before deploying beyond local testing, integrate application account authentication, account and consultation authorization, consent evidence, audit controls and a reviewed retention process. The page, recording APIs and gateway remain unavailable in production.

## Transport and persistence

The browser sends this opt-in message on the existing socket.

```json
{"event":"audio:start","data":{"persist":true,"consent":true}}
```

A valid local credential and consent are both required. The server creates a UUID-named private file and a PostgreSQL row. The usual `audio:started` includes `recordingId` and `recordingStatus`. Legacy `audio:start` with empty data stays transport-only. That path never creates a recording. The existing audio upload and transcription tables remain separate.

1. Each `audio:chunk` carries the original session ID, ordered zero-based index and canonical Base64 in `audioBase64`. The format is signed PCM16 little-endian, mono at 24,000 Hz. Send 12,000-byte chunks and optionally one shorter, even-length final chunk. Unframed PCM has no metadata to identify a source that sends the wrong signal at the correct byte length.
2. The adapter serializes work per socket. `audio:ack` confirms validation and a successful temporary file write for persisted sessions. It does not guarantee a disk flush, cloud storage or a completed database transaction.
3. `audio:stop` returns `audio:stopped` with transport counters. The client stays connected. `recording:processing` patches and syncs the 44-byte WAV header. Sample duration is rounded to the nearest millisecond from PCM bytes divided by 48. The transport duration remains wall-clock time.
4. `recording:uploading` follows the database update. A streamed single PUT writes `recordings/YYYY/MM/<recordingId>.wav` using AES256, Content-MD5, a SHA-256 metadata fingerprint and a conditional write. The service checks length, content type and fingerprint by HEAD and reuses matching objects. There are at most two outer attempts under one timeout. No multipart uploads are started.
5. Only a verified object and a successful database completion update produce `recording:completed`. A failure emits `recording:failed` with a safe code when connected. The browser displays failure if confirmation is missing. Refresh history after a disconnect during finalization. A disconnect during active capture interrupts the recording. The client never silently restarts a microphone.

### Schema and recovery

Migration `1798000000000-CreateRecordings.ts` creates the `recording_status` enum and the `recordings` table. The table has a random UUID primary key, unique session ID, unique bucket/key pair, owner and installation IDs, optional consultation FK, consent and lifecycle timestamps, format, counters, checksum and sanitized errors. Owner/date, owner/status, consultation and recovery indexes support retrieval. Check constraints protect the PCM format, nonnegative counters and completion metadata. Audio bytes stay out of PostgreSQL. Schema synchronization is disabled. The down migration refuses to drop a populated table.

The normal lifecycle is `RECORDING → PROCESSING → UPLOADING → COMPLETED`. Disconnects during capture become `INTERRUPTED`. Invalid or empty captures and finalization errors become `FAILED`. Duplicate stops cannot start another upload. Retry claims a failed row with an owner-scoped conditional update.

On startup the backend checks its own installation's unfinished rows. Incomplete unsealed captures are interrupted and discarded. A sealed WAV found after a lost processing update can be retried. If an upload may have succeeded, a verified existing object can complete the database update without another PUT. The service keeps an uncertain result unconfirmed. Restart after restoring database or storage availability to reconcile outstanding state.

Successful uploads and incomplete captures release temporary audio. Sealed failed files can be retried during the retention window. Cleanup runs on startup and hourly, so removal may occur up to one sweep after expiry while running. The local identity file must remain. Completed objects and database rows have no automatic deletion in this phase. Define a retention window for the private bucket, object versions and backups, and coordinate approved deletion of the object and corresponding metadata or a tombstone. Avoid expiring objects behind still-playable history rows. No public delete endpoint or bulk deletion job is included.

## REST API

The API supports both `/recordings` and `/api/recordings`. Use the same cookie jar as the microphone page. All responses use owner-scoped queries. Requests with missing or invalid credentials get 401. Unknown or foreign IDs get 404. Invalid filters and malformed UUIDs get 400. Playback and retry in an ineligible state return 409.

| Method and route | Result |
| --- | --- |
| `GET /recordings?page=1&limit=10&sort=desc&status=COMPLETED` | Newest first by default. Limit 1–50. Optional `sort=asc`, status enum or `consultationId` UUID. |
| `GET /recordings/:id` | Recording metadata, excluding storage location, checksum, owner credential and signing key. |
| `GET /recordings/:id/playback` | A short-lived private GET URL for completed recordings. The HTML player can issue range requests directly and renew an expired link. Never log or share the link. |
| `POST /recordings/:id/retry` | Empty body. Returns updated metadata if an eligible failed recording is recovered. Requires an intact local file and the original owner. |

Example list response with selected metadata fields. Details and successful retry return the item directly.

```json
{
  "page": 1, "limit": 10, "total": 1,
  "items": [{
    "id": "b8240e11-3bcd-4479-a99e-f43bb69d90d7",
    "sessionId": "8f44bded-7d6e-45e5-aabd-ed977f2e9d01",
    "fileName": "b8240e11-3bcd-4479-a99e-f43bb69d90d7.wav",
    "consultationId": null, "status": "COMPLETED", "mimeType": "audio/wav",
    "sampleRate": 24000, "channels": 1, "bitDepth": 16,
    "totalChunks": 20, "pcmBytes": 240000, "fileSizeBytes": 240044,
    "durationMs": 5000, "startedAt": "2026-12-22T08:00:00.000Z"
  }]
}
```

Example playback response with the capability redacted.

```json
{"url":"<short-lived signed HTTPS URL>","expiresIn":300,"expiresAt":"2026-12-22T08:05:15.000Z"}
```

## Verification

```bash
npm run test:audio-storage
npm run test:audio-reliability
npm test
npm run test:e2e
npm run typecheck
npm run lint
npm run build
```

The storage suite uses deterministic mocks by default and reports a synthetic round trip. Set `TEST_DATABASE_URL` to an already migrated dedicated database ending in `_test` to also run a real PostgreSQL restart check with mock storage. Set `TEST_DATABASE_SSL=false` only for a local test cluster.

For a real integration test, explicitly confirm a development-only database and private test bucket. Apply migrations first. This opt-in test creates one synthetic WAV and metadata record and leaves them in place. It checks private upload, metadata, signed download and byte ranges. It uses a separate test identity and does not play audio through a browser. Run in PowerShell with development settings in the project environment.

```powershell
$env:CONFIRM_DEV_RECORDINGS = 'yes'
npm run test:audio-storage:live
Remove-Item Env:CONFIRM_DEV_RECORDINGS
```

### History, playback and restart checklist

For each of 5 seconds, 30 seconds, 60 seconds and 5 minutes, use a fresh consent action. Also run two tabs simultaneously.

- Check distinct session and recording IDs. Confirm all sent chunks were acknowledged and the missing, duplicate and unexpected counts are zero.
- Wait for **COMPLETED**, verified upload and committed metadata. Confirm the date, file name, bytes and status in history. Compare the private bucket object and database row. WAV size must equal PCM bytes plus 44.
- In the foreground tab click **Play**, confirm audio, pause and resume, seek and change volume. Compare duration to decoded sample count. Leave the player idle beyond link expiry and verify renewal.
- Reload the page and repeat playback. Restart the application with the same private directory and database, refresh and play again. Another browser profile should have a different history and no access to the first profile's IDs.
- Test interruption, consent refusal and temporary-file cleanup using the [microphone checks](microphone-test.md). Never share real credentials or signed URLs in reports.

### Local verification on 2026-12-22

Headless Chrome used a synthetic microphone with concurrent tabs, the Nest gateway, a migrated isolated PostgreSQL 18 database and a local storage substitute supporting HTTP ranges. The five-minute run used elapsed wall time. Each completed recording appeared in history and supported playback and seeking across page refresh and Nest restart. The storage substitute remained available across the restart. The first 5 s and 30 s playback checks timed out in background tabs and passed in the foreground. Durations below use captured sample counts. All runs had zero missing, duplicate or unexpected ACKs.

| Target | Captured ms | Sent / acknowledged | PCM bytes | WAV bytes |
| --- | ---: | ---: | ---: | ---: |
| 5 s | 5,059 | 21 / 21 | 242,816 | 242,860 |
| 30 s | 30,109 | 121 / 121 | 1,445,248 | 1,445,292 |
| 60 s | 59,936 | 240 / 240 | 2,876,928 | 2,876,972 |
| 5 min | 299,645 | 1,199 / 1,199 | 14,382,976 | 14,383,020 |

The browser check measured playback progress and seeking. Physical microphone capture, listening quality and actual Wasabi behavior still need a live development check. The isolated database was removed after verification.

The focused storage command printed this report for the PostgreSQL round trip. The elapsed time covers mock upload and database commit.

```text
Recording ID     5a1e096c-7570-401c-9e90-1509403c4f89
Session ID       66108749-e3d3-401b-9184-de5da65d7832
Duration         375 ms
Chunks           2 received, 2 acknowledged
PCM / WAV        18,000 / 18,044 bytes
WAV validation   PASS
Upload           Mock storage verified
Upload + commit  3.12 ms
Database         PostgreSQL committed
Listing          PASS
Playback URL     PASS
Temporary files  0
Active sessions  0
Result           PASS
```
