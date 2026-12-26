<p align="center">
  <a href="http://nestjs.com/" target="blank"><img src="https://nestjs.com/img/logo-small.svg" width="120" alt="Nest Logo" /></a>
</p>

[circleci-image]: https://img.shields.io/circleci/build/github/nestjs/nest/master?token=abc123def456
[circleci-url]: https://circleci.com/gh/nestjs/nest

  <p align="center">A progressive <a href="http://nodejs.org" target="_blank">Node.js</a> framework for building efficient and scalable server-side applications.</p>
    <p align="center">
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/v/@nestjs/core.svg" alt="NPM Version" /></a>
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/l/@nestjs/core.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/dm/@nestjs/common.svg" alt="NPM Downloads" /></a>
<a href="https://circleci.com/gh/nestjs/nest" target="_blank"><img src="https://img.shields.io/circleci/build/github/nestjs/nest/master" alt="CircleCI" /></a>
<a href="https://discord.gg/G7Qnnhy" target="_blank"><img src="https://img.shields.io/badge/discord-online-brightgreen.svg" alt="Discord"/></a>
<a href="https://opencollective.com/nest#backer" target="_blank"><img src="https://opencollective.com/nest/backers/badge.svg" alt="Backers on Open Collective" /></a>
<a href="https://opencollective.com/nest#sponsor" target="_blank"><img src="https://opencollective.com/nest/sponsors/badge.svg" alt="Sponsors on Open Collective" /></a>
  <a href="https://paypal.me/kamilmysliwiec" target="_blank"><img src="https://img.shields.io/badge/Donate-PayPal-ff3f59.svg" alt="Donate us"/></a>
    <a href="https://opencollective.com/nest#sponsor"  target="_blank"><img src="https://img.shields.io/badge/Support%20us-Open%20Collective-41B883.svg" alt="Support us"></a>
  <a href="https://twitter.com/nestframework" target="_blank"><img src="https://img.shields.io/twitter/follow/nestframework.svg?style=social&label=Follow" alt="Follow us on Twitter"></a>
</p>
  <!--[![Backers on Open Collective](https://opencollective.com/nest/backers/badge.svg)](https://opencollective.com/nest#backer)
  [![Sponsors on Open Collective](https://opencollective.com/nest/sponsors/badge.svg)](https://opencollective.com/nest#sponsor)-->

## Description

NestJS backend for the telemedicine AI demo.

## PostgreSQL setup

Use Node.js 24 or newer and a UTF-8 PostgreSQL database with `gen_random_uuid()`
and the default `public` schema. The database tests ran on PostgreSQL 18.
Install the locked dependencies with `npm ci`. If you have no local `.env` file,
copy `.env.example` to `.env` and configure it before starting the app.
Keep credentials in a secret manager or the Git-ignored local file.

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | Required PostgreSQL connection URL. Use the pooled endpoint for the app on Neon and a direct connection for migration jobs. |
| `DATABASE_SSL` | Defaults to `true` with certificate and hostname verification. Set `false` for a local server without TLS. Overrides the URL's `sslmode`. Neon hosts ending in `.neon.tech` always use verified TLS. |
| `DATABASE_POOL_SIZE` | Maximum connections per process, default 10. |
| `NODE_ENV` | Only `development` logs SQL operation names. Query text, values and parameters are omitted. |

The local start and database scripts load `.env`. Production commands read the
process environment. Nest uses `ConfigModule` and `TypeOrmModule.forRootAsync`.
Startup verifies connectivity and shutdown closes the pool. Schema
synchronization, schema dropping, automatic migrations and automatic extension
installation are disabled.

### Migration workflow

Run `npm run db:check` for a read-only connectivity probe. Verify the database
target before using the migration commands. Use a confirmed development or test
database for generation and initial verification. TypeORM stores its migration
history in a separate `migrations` table.

| Command | Purpose |
| --- | --- |
| `npm run migration:show` | List applied and pending migrations. |
| `npm run migration:run` | Build and apply reviewed pending migrations transactionally. |
| `npm run migration:create -- src/database/migrations/ChangeName` | Create an empty migration for a manual change. |
| `npm run migration:generate -- src/database/migrations/ChangeName` | Compare the entity definitions with a migrated development database and generate SQL. Review both directions before running it. |
| `npm run migration:generate -- src/database/migrations/CheckSchema --check` | Check for differences without writing a migration. |
| `npm run migration:revert` | Undo the latest migration on an isolated test database only. The initial migration refuses to remove populated tables. |
| `npm run migration:run:prod` | Run the compiled migrations from an already built artifact in a single authorized release job. Supply credentials through the environment. |

The initial migration is included. For a fresh development database, inspect
`src/database/migrations/`, run `npm run migration:run`, and confirm the result
with `npm run migration:show`. To test reversibility on a separate empty test
database, run the migration, revert once, then run it again. Use
`npm run build` to produce the ESM data source in `dist/database/data-source.js`.
Register future entities in the shared configuration so the CLI sees them.

### Database relationships

```mermaid
erDiagram
    consultations ||--o{ audio_sessions : records
    consultations ||--o{ transcripts : produces
    audio_sessions |o--o| transcripts : supplies
    consultations ||--o| prescription_drafts : has
    transcripts ||--o| prescription_drafts : informs

    consultations {
        uuid id PK
        varchar external_appointment_id
        varchar doctor_id
        varchar patient_id
        enum status
        jsonb metadata
    }
    audio_sessions {
        uuid id PK
        uuid consultation_id FK
        enum speaker_type
        varchar storage_provider
        varchar storage_bucket
        text storage_key
        bigint file_size_bytes
        enum status
    }
    transcripts {
        uuid id PK
        uuid consultation_id FK
        uuid audio_session_id FK, UK
        text original_text
        jsonb speaker_segments
        jsonb detected_languages
        enum status
    }
    prescription_drafts {
        uuid id PK
        uuid consultation_id FK, UK
        uuid transcript_id FK, UK
        jsonb ai_generated_data
        jsonb doctor_edited_data
        jsonb approved_data
        numeric estimated_cost_usd
        enum status
    }
```

All foreign keys use `ON DELETE RESTRICT`. The composite foreign key from
`prescription_drafts(transcript_id, consultation_id)` to
`transcripts(id, consultation_id)` prevents mixing records from different
consultations. PostgreSQL needs a matching composite unique key on transcripts.
One-to-one constraints already index the individual foreign keys. UUIDs and
timestamps are generated in PostgreSQL. Triggers maintain `updated_at` for direct
SQL writes as well as repository updates.

Audio rows hold Wasabi object references only. Preserve verbatim text and store
speaker offsets in milliseconds with language tags such as `ne` and `en`.
A mixed segment can have both tags. Keep the AI, doctor-edited and approved
snapshots separate using `PrescriptionData` in `src/database/interfaces/`.
Use `null` for unknowns and flag uncertainties for doctor review. TypeScript
interfaces describe the JSON shape at compile time. Validate external payloads
before persisting them. File sizes and USD costs use strings in TypeScript to
preserve PostgreSQL integer and decimal precision.

Feature modules can register `TypeOrmModule.forFeature([Consultation])` and
inject `@InjectRepository(Consultation)` as `Repository<Consultation>`.
Use `npm run typecheck` to verify entity and filter types.

### Health and integration tests

`GET /health/database` performs a lightweight `SELECT 1`. A healthy connection
returns HTTP 200 with `{"status":"connected","responseTimeMs":1}`. An unavailable
database returns HTTP 503 with `status` set to `disconnected` and elapsed
milliseconds. No connection details or driver errors are returned.

`npm test` and `npm run test:e2e` work offline. To include the database tests,
first migrate an isolated database whose name ends in `_test`, then set
`TEST_DATABASE_URL` in the test process to that database's URL. Set
`TEST_DATABASE_SSL=false` if the test server has no TLS. Run `npm test`.
Each test rolls back its synthetic records. The tests do not run migrations.

## Audio API

In development, leaving all five Wasabi settings below blank starts the app
with audio disabled. Local audio requests return 503 before file
processing. Partial settings or missing settings outside development prevent
startup. Restart the app after changing `.env`. The audio routes
are restricted to isolated development until the project has user authentication.
Use a separate local database, a private test bucket and synthetic recordings
only. Keep the development server off shared networks, tunnels and proxies.
Development binds to `127.0.0.1`. Outside development all audio routes return 403.
Local clients can access legacy audio uploads by ID without login or ownership checks.
The separate live recording API requires a signed browser profile cookie.

| Variable | Value |
| --- | --- |
| `WASABI_ACCESS_KEY_ID`, `WASABI_SECRET_ACCESS_KEY` | Private test credentials with object upload, head, playback and delete access to the audio prefix |
| `WASABI_BUCKET_NAME`, `WASABI_REGION` | Private bucket name and its signing region |
| `WASABI_ENDPOINT` | Regional HTTPS service origin under `wasabisys.com`, without a bucket or path |
| `WASABI_AUDIO_PREFIX` | Defaults to `audio`. Use letters, digits, hyphens or underscores per path segment. |
| `WASABI_SIGNED_URL_EXPIRY` | Seconds, default 300, maximum 604800 |
| `MAX_AUDIO_FILE_SIZE` | Bytes, default 52428800 (50 MiB) |

### Bruno and Postman

In Bruno select **No Auth** and send a **POST** request to
`http://127.0.0.1:3000/api/audio/upload` with **Body → Multipart Form**.
Use the same three fields described in step 4 below.

1. Set the variables above and `NODE_ENV=development` in your local environment.
   Use an existing `PENDING` or `IN_PROGRESS` synthetic consultation. To create
   a single fixture manually in an empty, migrated **test database only**, run

   ```sql
   INSERT INTO consultations (doctor_id, patient_id, status)
   VALUES ('synthetic-doctor', 'synthetic-patient', 'IN_PROGRESS')
   RETURNING id;
   ```

2. Run `npm run start:dev`. The [Swagger UI](http://127.0.0.1:3000/docs)
   and [OpenAPI JSON](http://127.0.0.1:3000/docs-json) are available locally.
3. Import [the Postman collection](docs/audio.postman_collection.json).
   Choose **No Auth**. Set collection variable `consultationId` to the
   existing UUID and adjust `baseUrl` if your port differs from 3000.
4. In **Upload synthetic audio**, use **Body → form-data**. Choose
   `test/fixtures/silence.wav` as the File field `file` and keep
   `consultationId` and `speakerType` as Text. Use `DOCTOR`, `PATIENT` or
   `MIXED`. Let Postman set the multipart boundary. Sending this request
   writes to the configured database and bucket. Expect 201, one second,
   16000 Hz, one channel and 32044 bytes. The collection saves `data.id` as
   `audioId` when the upload succeeds.
5. Run the four GET requests. The playback URL grants temporary access to
   anyone holding it. Keep it private and out of logs. Repeat the upload to
   verify that both sessions appear in the consultation list.

| Method | Route | Result |
| --- | --- | --- |
| POST | `/api/audio/upload` | 201 with completed recording metadata |
| GET | `/api/audio/:id` | Recording details |
| GET | `/api/audio/:id/status` | Session ID and status |
| GET | `/api/audio/:id/playback` | Signed URL and lifetime in seconds |
| GET | `/api/audio/consultation/:id` | All recordings for the consultation UUID, newest first |

### Storage and recovery

Multer streams to a temporary directory with random file names. Keep the
platform-specific optional FFprobe dependency installed. The validator checks
container bytes and decodes frames for a single audio stream. It accepts WAV,
MP3, M4A, WEBM and OGG. It rejects missing channel counts and stores null for
unavailable sample rate or duration. Duration rounds to the nearest second
to fit the existing integer column. Each IP has 10 upload attempts and 60
requests per read route per minute, counted per server process.

The service checks consultation existence and status, inserts an `UPLOADING` session
with its intended bucket and key, requests private AES256 storage, then sets
`COMPLETED`. It stores neither audio bytes nor signed links in PostgreSQL.
The key is `<prefix>/<consultation UUID>/<lowercase speaker>/<session UUID>.<format>`.
Audio upload never creates consultations, transcripts or prescription drafts.

On failure the service conditionally changes `UPLOADING` to `FAILED` before
deleting the object. If the final database response was lost, this protects
an already completed upload. An outage or process crash may require manual
reconciliation. With uploads stopped, review stale `UPLOADING` rows and
`FAILED` rows with non-null storage keys. Check the exact bucket and key
against the session UUID. For an abandoned upload, first conditionally mark
it failed, then remove only its verified object and clear the key after
confirmed deletion. Leave completed objects intact. Check abandoned
`scribe-audio-*` OS temp directories after an unclean shutdown.

Run `npm test` and `npm run test:e2e` for synthetic checks. The PostgreSQL
tests use the dedicated test database settings above and roll back their data.
The automated tests use fake storage and exercise SDK URL signing locally.

## Transcription API

Use this synchronous API only on an isolated development machine with synthetic
speech and a dedicated test bucket and database. The existing local audio guard
requires a direct loopback connection and `NODE_ENV=development`. There is no
user identity or consultation ownership check. Do not expose these endpoints
or process patient recordings. Before any real use, implement authentication
and authorization and verify consent, privacy requirements, provider agreements
and retention settings.

### Setup

1. Install locked packages with `npm ci`, including optional platform binaries.
   Review the target of `DATABASE_URL` before running `npm run migration:show`
   and `npm run migration:run` on the intended development database.
   [LinkTranscriptsToAudio](src/database/migrations/1797900000000-LinkTranscriptsToAudio.ts)
   replaces consultation-wide uniqueness with one transcript per audio session.
   A composite foreign key enforces matching consultation IDs. Historical rows
   retain a null recording link. Unknown token counts on new rows are null.
   Rollback refuses to discard recording links or unknown counts.
2. Configure Wasabi as above and supply `OPENAI_API_KEY` privately. No credential
   belongs in Bruno. `OPENAI_TIMEOUT_MS` defaults to 120000 for the OpenAI call,
   including retries. `OPENAI_MAX_RETRIES` defaults to 2. Set it to 0 to disable
   SDK retries. The storage download has a separate 60-second deadline.
3. Set `OPENAI_TRANSCRIPTION_MODEL` to `gpt-transcribe` for recorded files with
   detected languages. The requested default is `gpt-4o-transcribe`. The
   integration also accepts `gpt-4o-mini-transcribe`. A streaming-only
   `gpt-live-transcribe` setting triggers a warning and selects `gpt-transcribe`
   for this endpoint. See OpenAI's [file transcription guide](https://developers.openai.com/api/docs/guides/speech-to-text)
   for model availability and the 25 MB limit.
4. Run `npm run start:dev` and open [Swagger](http://127.0.0.1:3000/docs).

### Bruno

Open [docs/bruno-transcription](docs/bruno-transcription) as a collection.
Use **No Auth**. Set the collection variable `audioSessionId` to **data.id**
from a completed audio upload with synthetic speech. The silent fixtures can
yield empty results. A successful request can incur OpenAI charges.

```http
POST http://127.0.0.1:3000/api/transcription/generate
Content-Type: application/json

{
  "audioSessionId": "{{audioSessionId}}"
}
```

Select **Body → JSON**. Only send the session UUID. The response is HTTP 200
with a top-level `id` (the transcript UUID), `audioSessionId`, `consultationId`,
`originalText`, `status` and metadata. The collection saves the returned IDs
for the following requests.

| Method | Route | Result |
| --- | --- | --- |
| GET | `/api/transcription/:id` | Transcript by transcript UUID |
| GET | `/api/transcription/:id/status` | Status and timing without text |
| GET | `/api/transcription/consultation/:id` | All transcripts by consultation UUID |

Generation reserves a `PROCESSING` row before retrieving the private object.
It enforces a 25,000,000-byte cap during download, checks the actual audio
with FFprobe and sends common formats including OGG Vorbis and Opus directly.
Other decodable codecs in supported containers are converted locally to a
bounded PCM WAV. Temporary files are removed after each attempt. The original
object is unchanged. No fixed language is passed. The prompt requests verbatim
Nepali, English and Hindi, including language changes. Review the result against
the recording. Languages and speaker segments stay empty if unavailable.

Repeat requests reuse a completed result. A concurrent request returns 409.
After a failure, check the returned transcript ID before deliberately repeating
the POST. A retry claims the same failed row and may incur another charge.
After a process crash or database outage, a row may remain `PROCESSING`.
Verify that the original job has stopped and check provider usage before
marking it failed manually. Inspect abandoned `scribe-transcription-*` temp
directories after an unclean exit. Generation allows five requests per minute
per IP per process. Each read route allows 60.

If generation returns HTTP 429 with `rate_limit_exceeded` or `slow_down`, wait
at least `retryAfterSeconds` when supplied. The HTTP `Retry-After` header carries
the same delay. For `openai_limit_reached`, the provider did not identify a
recognized cause. Check the API project's limits and billing before retrying.
Known credit, quota and spending blocks return 503 with a specific code.
See [OpenAI's error guide](https://developers.openai.com/api/docs/guides/error-codes).
Reuse the original `audioSessionId` for generation. The returned `id` identifies
the transcript for status checks.

Run `npm test` with the dedicated migrated `TEST_DATABASE_URL` described above
and `npm run test:e2e`. The tests use synthetic audio, real local media tools,
and mocked network responses for Wasabi and OpenAI.

## Phase 1 WebSocket test in Postman

1. Set `NODE_ENV=development` and run `npm run start:dev` with the existing
   database configuration. The gateway shares the REST server's port.
2. In Postman choose **New → WebSocket**, select **No Auth**, and connect to
   `ws://localhost:3000/realtime-transcription`. Use a native WebSocket request.
   If localhost resolves only to IPv6, use `127.0.0.1` instead.
3. Expect a JSON `connected` event. In the message editor select JSON and send

   ```json
   {
     "event": "ping",
     "data": { "message": "Hello WebSocket" }
   }
   ```

4. Check the `pong` response. The server generates a fresh UTC timestamp and
   echoes the request data to the sender.

   ```json
   {
     "event": "pong",
     "data": {
       "success": true,
       "message": "Pong",
       "receivedData": { "message": "Hello WebSocket" },
       "timestamp": "2026-12-22T06:03:55.679Z"
     }
   }
   ```

5. Click **Disconnect**. The server logs connection and disconnection without
   recording message content.

Only direct local development connections are accepted. Use synthetic data
only. The default message limit is 16 KiB. Invalid JSON, binary messages and unknown
events receive an `error` event. This test has no audio processing, storage,
database writes or OpenAI calls.

Run `npm run test:e2e -- test/realtime-transcription.e2e-spec.ts` for the
isolated WebSocket tests.

## Phase 2.1 WebSocket audio sessions in Postman

Open a native WebSocket request to `ws://localhost:3000/realtime-transcription`
in development. Choose **No Auth** and click **Connect**. After the
`connected` event, send the following JSON as a text message.

```json
{ "event": "audio:start", "data": {} }
```

The server creates one in-memory session on this connection. Example response

```json
{
  "event": "audio:started",
  "data": {
    "success": true,
    "sessionId": "bccf633d-248c-4f74-bfe0-1424e229dd21",
    "status": "ACTIVE",
    "startedAt": "2026-12-22T06:33:03.859Z"
  }
}
```

Keep the same connection open. Replace the example UUID below with the
`data.sessionId` you received and send this message.

```json
{
  "event": "audio:stop",
  "data": { "sessionId": "bccf633d-248c-4f74-bfe0-1424e229dd21" }
}
```

The server returns the same ID and elapsed time in milliseconds. Example response

```json
{
  "event": "audio:stopped",
  "data": {
    "success": true,
    "sessionId": "bccf633d-248c-4f74-bfe0-1424e229dd21",
    "status": "STOPPED",
    "durationMs": 7,
    "totalChunks": 0,
    "totalBytes": 0
  }
}
```

Send `audio:start` again for a new UUID. Disconnecting discards the active
session. No recording is captured or saved, and these temporary UUIDs cannot
be used with the REST transcription API. Ping remains available throughout.

Invalid requests return an `error` event with `data.success` set to `false`,
a message and a code. The active session remains unchanged.

| Code | Cause |
| --- | --- |
| `SESSION_ALREADY_ACTIVE` | A second start on the same connection |
| `INVALID_SESSION_ID` | A chunk or stop without a valid UUID v4 in `data.sessionId` |
| `SESSION_NOT_FOUND` | Unknown, stopped, disconnected or another connection's session |

## Phase 2.2 WebSocket audio chunks in Postman

Use **New → WebSocket** with **No Auth**. Connect directly to
`ws://localhost:3000/realtime-transcription` in development. Send each example
as a separate **JSON text** message on the same connection. Use synthetic
audio only. The gateway decodes each chunk in memory, counts its bytes and
discards it. It does not save, play or transcribe the recording.

**1. Start a session.**

```json
{ "event": "audio:start", "data": {} }
```

Copy `data.sessionId` from `audio:started` and replace the sample UUID in
every request below. Each new session starts at index `0`.

**2. Send four bytes of synthetic silence.**

```json
{
  "event": "audio:chunk",
  "data": {
    "sessionId": "b134a8e8-939e-404e-880a-dd41f4ba64db",
    "chunkIndex": 0,
    "audioBase64": "AAAAAA=="
  }
}
```

The server sends one acknowledgement for each accepted chunk.

```json
{
  "event": "audio:ack",
  "data": {
    "success": true,
    "sessionId": "b134a8e8-939e-404e-880a-dd41f4ba64db",
    "chunkIndex": 0,
    "chunkBytes": 4,
    "totalChunks": 1,
    "totalBytes": 4,
    "expectedChunkIndex": 1
  }
}
```

**3. Send two more synthetic bytes using the expected index.**

```json
{
  "event": "audio:chunk",
  "data": {
    "sessionId": "b134a8e8-939e-404e-880a-dd41f4ba64db",
    "chunkIndex": 1,
    "audioBase64": "//8="
  }
}
```

Expect `audio:ack` with `chunkBytes: 2`, `totalChunks: 2`, `totalBytes: 6`
and `expectedChunkIndex: 2`. Resending index 1 produces `DUPLICATE_CHUNK`.
Sending index 3 produces `OUT_OF_ORDER_CHUNK`. Neither changes the totals.

**4. Stop the session.**

```json
{
  "event": "audio:stop",
  "data": { "sessionId": "b134a8e8-939e-404e-880a-dd41f4ba64db" }
}
```

The duration varies. This example comes from the local two-client test.

```json
{
  "event": "audio:stopped",
  "data": {
    "success": true,
    "sessionId": "b134a8e8-939e-404e-880a-dd41f4ba64db",
    "status": "STOPPED",
    "durationMs": 11,
    "totalChunks": 2,
    "totalBytes": 6
  }
}
```

### Chunk limits and errors

Both limits are optional development settings in `.env`. Restart the server
after changes. Set positive integers up to 1 MiB. Allow at least
`4 × ceil(decoded limit / 3) + 160` bytes for the message limit to fit
Base64 and compact JSON. Extra whitespace counts toward the message limit.

| Setting | Default | If exceeded |
| --- | --- | --- |
| `WS_MAX_MESSAGE_BYTES` | 16384 | The WebSocket closes with code `1009`. Reconnect and start a new session. |
| `WS_MAX_AUDIO_CHUNK_BYTES` | 12000 | An in-limit message returns `CHUNK_TOO_LARGE`. Send a smaller chunk at the same index. |

Encode each chunk independently as nonempty standard Base64 with correct
padding. Whitespace, URL-safe characters, data URL prefixes and noncanonical
encodings return `INVALID_BASE64`. Supply `chunkIndex` as a non-negative safe
integer. Index errors include `data.expectedChunkIndex` so the sender can
resume. A disconnect discards all session counters.

## Phase 2.3 local audio replay

Use synthetic fixtures only. Start the API with `NODE_ENV=development` and
`PORT=3000` in `.env` using `npm run start:dev`. If an older configuration
sets `WS_MAX_AUDIO_CHUNK_BYTES=8192`, change it to `12000` and restart the
server. A full chunk uses 12,000 PCM bytes and 16,000 Base64 characters.
The default 16,384-byte message limit includes room for the JSON envelope.

In a second terminal run the bundled five-second WAV tone or the one-second
MP3 silence fixture with Node.js 24.2+.

```bash
npm run test:audio-stream -- ./test/fixtures/sample-audio.wav
npm run test:audio-stream -- ./test/fixtures/silence.mp3
```

WAV input must contain mono 24,000 Hz signed 16-bit little-endian PCM.
For `.mp3` files the bundled FFmpeg decodes, downmixes and resamples locally
to the same format in memory. MP3 decoding has a 30-second timeout and a
30-minute decoded audio limit. The original file stays unchanged.

The client connects to `ws://127.0.0.1:3000/realtime-transcription`, starts
one session, and sends only the PCM samples. It sends a Base64 chunk
every 250 ms, with a shorter final chunk if needed. It waits for each ACK,
checks the counters and session ID, and verifies the stop response. The
five-second run should report 20 ACKs and 240,000 PCM bytes.

Generate longer tones once, then replay them as often as needed. The generator
refuses to overwrite an existing file.

```bash
node scripts/generate-audio-fixture.ts 30 ./test/fixtures/tone-30.wav
node scripts/generate-audio-fixture.ts 60 ./test/fixtures/tone-60.wav
npm run test:audio-stream -- ./test/fixtures/tone-30.wav
npm run test:audio-stream -- ./test/fixtures/tone-60.wav
```

Expect 120 ACKs and 1,440,000 bytes for 30 seconds, or 240 ACKs and
2,880,000 bytes for 60 seconds. Streaming duration runs from session start
through the final ACK. Slow ACKs can extend playback. See the retry policy
below for interruptions. Protocol failures and exhausted retries exit nonzero.

## Phase 2.4 reliability and concurrent replay

See the [local run results](docs/realtime-audio-reliability.md) for the measured
latency, CPU, memory and error rates for each scenario.

Run the isolated suite from the project root. It starts the real development
gateway on a temporary loopback port with the same WebSocket adapter settings.
It needs no running API, database or credentials. Only the test application
injects delays, lost ACKs and disconnects. A fault scenario passes when the
client detects the intended failure and the gateway releases every session.

```bash
npm run test:audio-reliability
npm run test:audio-reliability -- -t early-stop
npm run test:audio-reliability -- -t reconnect
npm run test:audio-reliability -- -t "slow-500$"
npm run test:audio-reliability -- -t "concurrent-50$"
```

Use the Vitest `-t` name filter. The final `$` selects an exact suffix.

| Scenario | What the suite checks |
| --- | --- |
| `early-stop`, `early-drain` | Cut a 60 s fixture at 20 s, or stop with one pending ACK and one queued chunk. Drain captured samples and reject late writes and duplicate stops. |
| `disconnect`, `reconnect`, `retry-limit` | Drop the connection before ACK 2. Check peer isolation, a full restart with a fresh ID, and bounded retry exhaustion. |
| `ack-timeout`, `queue-overflow` | Withhold an ACK, or keep producing while a one-slot queue is full. Account for unsent and unacknowledged chunks. |
| `slow-100`, `slow-250`, `slow-500`, `slow-1000`, `slow-2000` | Delay each of five ACKs by the named milliseconds. Check order, latency, queue bounds and totals. |
| `concurrent-1`, `concurrent-5`, `concurrent-10`, `concurrent-25`, `concurrent-50` | Run 12 chunks per client with distinct synthetic sample values and lengths. Check actual bytes, UUIDs, ownership, counters and cleanup. |

Reports include peak active sessions and remaining sessions before teardown.
ACK statistics include valid ACKs across all attempts. Missing ACKs include
requests in flight at interruption. Error rate is failed attempts divided
by all attempts, including injected faults. CPU is process CPU time divided
by wall time (100% equals one logical CPU). RSS is sampled every 25 ms
plus the start and end. These measurements include the Vitest worker,
gateway, fault injection and clients in one process. They describe short
local runs and cannot establish production capacity or long-term memory use.

### Replay controls

For a manual early stop against the running development API, generate the
60-second fixture above and run the following command.

```bash
npm run test:audio-stream -- ./test/fixtures/tone-60.wav --stop-after-ms=20000
```

The stop timer starts when capture begins. The client freezes capture and
drains only chunks already produced before sending `audio:stop`. One chunk
can be in flight in addition to the queue. The file producer pauses when the
queue fills, resumes when space opens and monitors WebSocket buffered bytes.
The queue holds offsets into the in-memory source. Oversized or malformed
messages still follow the development gateway limits. Invalid frames return
`INVALID_MESSAGE`. Stopped, stale and foreign IDs return `SESSION_NOT_FOUND`.

Set these environment variables in the invoking shell. The scripts do not
load application credentials. Use defaults for the full fault suite so
the configured timeouts permit the intentional two-second delay and the
reconnect scenario has a retry available.

| Setting | Default | Allowed |
| --- | ---: | --- |
| `AUDIO_MAX_RETRIES` | 2 | 0–5 additional attempts |
| `AUDIO_CONNECT_TIMEOUT_MS` | 5000 | 100–30000 ms |
| `AUDIO_ACK_TIMEOUT_MS` | 5000 | 100–30000 ms |
| `AUDIO_QUEUE_SIZE` | 2 | 1–64 waiting chunks |

On `CONNECTION_INTERRUPTED`, `CONNECT_TIMEOUT` or `ACK_TIMEOUT`, the file
client retries with exponential backoff starting at 100 ms plus jitter.
Each retry opens a fresh socket, checks rejection of the previous session ID
when available, and replays **from chunk zero**. Previously accepted samples
may be repeated in a new session. Each attempt reports its own outcome.
Rejected messages, invalid counters, `QUEUE_OVERFLOW` and
`BACKPRESSURE_TIMEOUT` stop immediately.

## Phase 2.6 live microphone storage and playback

Configure a private development bucket and apply the [recordings migration](docs/recordings.md)
before opening [the microphone page](http://localhost:3000/audio-test/).
Use only non-sensitive test speech. Check the consent box, start recording,
allow microphone access and wait for **Recording**. Stop to finalize the WAV.
Wait for **PASS** and play the recording from history. An ACK confirms transport
and a temporary file write. Only **COMPLETED** confirms storage and metadata.
Earlier WebSocket examples without `persist: true` still exercise transport only.

The microphone page serves Tailwind CSS locally. After changing utility classes
in `public/audio-test/index.html` or editing `tailwind.input.css`, run
`npm run build:css` to refresh `tailwind.css`. The full build also runs this step.

See the [microphone testing guide](docs/microphone-test.md) for manual
duration checks, fault simulations, browser requirements and automated tests.

## Phase 2.7 optional live transcription

With the development recording pipeline configured, set `OPENAI_REALTIME_ENABLED=true`
and a server-only `OPENAI_API_KEY`, then restart Nest. On the
[microphone page](http://localhost:3000/audio-test/) opt in separately to external
transcription for each recording. This can incur charges. Use synthetic speech.
The recording result and transcript completion have independent statuses.
If a temporary file write fails during transcription, subsequent transport-only
ACKs include `recordingAccepted: false` and the recording fails.

See [live transcription](docs/live-transcription.md) for setup, event contracts,
privacy limits and verification. Run `npm run test:audio-transcription` for local tests.

## Phase 2.9.1 dual-pass transcription

See [full-audio transcription and accuracy testing](docs/dual-pass-transcription.md)
for setup, model settings, private retrieval, version history, reference scoring and measured results.
Use synthetic speech and keep medical drafts disabled during evaluation.

[Phase 2.9.4 validation and replay results](docs/phase-2.9.4.md) describe English reports, source evidence and review flags.

## Medical Report Preview

[Phase 2.9.5 doctor review and approval](docs/clinical-review.md) covers the editor, evidence, alerts, immutable revisions and production API authentication. Local approvals are simulations for synthetic data.

Open **Recording history** on the [local audio test page](http://127.0.0.1:3000/audio-test/).
Choose **Generate Medical Report** on a completed synthetic transcript, or **View Medical Report** to reopen a draft.
The [preview guide](docs/report-preview.md) explains consent, live settings, source evidence, report versions and verification.

## Transcript analysis dashboard

Open a saved synthetic recording in `/audio-test/` and choose **More Actions → Analyze transcript**.
The [dashboard guide](docs/transcript-dashboard.md) covers setup, the five tabs, consent,
API routes, migrations, verification results and clinical limitations.

## Phases 2.9.2 to 2.9.6 transcription quality and spend limits

See [transcription quality, correction and AI spend limits](docs/transcription-quality.md)
for consolidation, conservative correction, medical term review, accuracy evaluation and the
application-level budget. Measured results are in [the execution report](docs/transcription-quality-results.md).
Run `npm run test:transcription-quality` for local tests.

## Phase 3.0.1 medical report generation trial

See [the report trial guide](docs/report-trial.md) for the workflow, API, safety checks and evaluation, and
[the trial results](docs/report-trial-results.md) for measured accuracy, cost and sample reports.
Testing only: drafts always require doctor verification. Run `npm run test:report-trial` for local tests.

## Phase 2.9 medical drafts

[Setup, API contracts and verification](docs/medical-scribe.md) cover the optional local scribe.
Use synthetic speech only. The scribe is disabled by default and needs a separate consent.
Every version requires clinician review.

## Phase 2.8 saved live transcripts

Review `npm run migration:show`, apply the additive recording transcript migration
with `npm run migration:run` on a verified development database and restart Nest.
The existing microphone page saves finalized segments only when transcription
is requested with consent. Look for **Persistence** and then open
**View transcript** in Recording History. Clearing the live panel does not delete
saved data. Use non-sensitive synthetic speech.

See [saved transcripts](docs/saved-transcripts.md) for API examples, verification,
failure recovery, access and retention. Run `npm run test:transcript-persistence`
for local checks.

## Compile and run the project

```bash
# development
$ npm run start

# watch mode
$ npm run start:dev

# production mode
$ npm run start:prod
```

## Run tests

```bash
# unit tests
$ npm run test

# e2e tests
$ npm run test:e2e

# test coverage
$ npm run test:cov
```

## Deployment

When you're ready to deploy your NestJS application to production, there are some key steps you can take to ensure it runs as efficiently as possible. Check out the [deployment documentation](https://docs.nestjs.com/deployment) for more information.

If you are looking for a cloud-based platform to deploy your NestJS application, check out [Mau](https://mau.nestjs.com), our official platform for deploying NestJS applications on AWS. Mau makes deployment straightforward and fast, requiring just a few simple steps:

```bash
$ npm install -g @nestjs/mau
$ mau deploy
```

With Mau, you can deploy your application in just a few clicks, allowing you to focus on building features rather than managing infrastructure.

## Observability

In production applications, observability is essential for understanding how your system behaves, detecting issues early, and maintaining reliable performance.

[NestJS Observe](https://observe.nestjs.com) automatically instruments your NestJS application, giving you deep visibility into your system with minimal setup:

- **Distributed tracing:** Follow requests across services and understand how they flow through your system.
- **Waterfall analysis:** Visualize request execution and identify slow operations, bottlenecks, and unexpected delays.
- **Performance analysis:** Analyze application performance in real time and quickly pinpoint areas that need optimization.
- **Metrics:** Track key application and infrastructure metrics to understand system health and performance trends.
- **Logging:** Centralize and correlate logs with traces and other telemetry to make debugging easier.
- **Error tracking:** Detect errors quickly and investigate their root causes with the surrounding context.
- **SLA monitoring:** Track service-level objectives and identify when your application is approaching or exceeding defined thresholds.
- **Alarms and alerts:** Set up alerts for critical errors, performance degradation, SLA violations, and other anomalies so your team can react quickly.

This project is already instrumented. To connect it, run this and approve the code it prints at [observe.nestjs.com/link](https://observe.nestjs.com/link) - signing up for free if you have no account:

```bash
$ npx @nestjs/observe link
```

It writes the app key and secret into `.env` and makes every `nest start` script (`start`, `start:dev`, `start:debug`) load it. In production, set `OBSERVE_APP_KEY` and `OBSERVE_APP_SECRET` in the environment instead.

Or do it by hand: create an application and an API key at [observe.nestjs.com](https://observe.nestjs.com), and set the pair as `OBSERVE_APP_KEY` and `OBSERVE_APP_SECRET` in the environment the app runs in.

The free plan needs no payment details and covers 300,000 events a month. You can also browse the [live demo](https://www.observe-demo.nestjs.com/dashboard) first - the whole dashboard over a busy service's data, with nothing to install.

## Resources

Check out a few resources that may come in handy when working with NestJS:

- Visit the [NestJS Documentation](https://docs.nestjs.com) to learn more about the framework.
- For questions and support, please visit our [Discord channel](https://discord.gg/G7Qnnhy).
- To dive deeper and get more hands-on experience, check out our official video [courses](https://courses.nestjs.com/).
- Deploy your application to AWS with the help of [NestJS Mau](https://mau.nestjs.com) in just a few clicks.
- Auto-instrument your application with [NestJS Observe](https://observe.nestjs.com). Distributed tracing, metrics, and logging made easy. Error tracking and performance monitoring for your NestJS applications.
- Visualize your application graph and interact with the NestJS application in real-time using [NestJS Devtools](https://devtools.nestjs.com).
- Need help with your project (part-time to full-time)? Check out our official [enterprise support](https://enterprise.nestjs.com).
- To stay in the loop and get updates, follow us on [X](https://x.com/nestframework) and [LinkedIn](https://linkedin.com/company/nestjs).
- Looking for a job, or have a job to offer? Check out our official [Jobs board](https://jobs.nestjs.com).

## Support

Nest is an MIT-licensed open source project. It can grow thanks to the sponsors and support by the amazing backers. If you'd like to join them, please [read more here](https://docs.nestjs.com/support).

## Stay in touch

- Author - [Kamil Myśliwiec](https://twitter.com/kammysliwiec)
- Website - [https://nestjs.com](https://nestjs.com/)
- Twitter - [@nestframework](https://twitter.com/nestframework)

## License

Nest is [MIT licensed](https://github.com/nestjs/nest/blob/master/LICENSE).
