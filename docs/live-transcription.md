# Phase 2.7 live transcription

## Enable local testing

Use [the recording setup](recordings.md) with a migrated development PostgreSQL database and a private Wasabi bucket. Phase 2.7 adds no database migration. The project already uses `ws`. Set these variables in the server environment. Keep the existing server-only `OPENAI_API_KEY` or configure one with Realtime access. Do not put credentials in browser code.

```dotenv
NODE_ENV=development
OPENAI_REALTIME_ENABLED=true
OPENAI_REALTIME_TRANSCRIPTION_MODEL=gpt-live-transcribe
OPENAI_REALTIME_CONNECT_TIMEOUT_MS=10000
OPENAI_REALTIME_FINALIZATION_TIMEOUT_MS=15000
OPENAI_REALTIME_MAX_QUEUE_BYTES=1048576
OPENAI_REALTIME_MAX_SESSIONS=4
```

Restart with `npm run start:dev`. Open [the microphone test](http://localhost:3000/audio-test/). Consent to recording, opt into external transcription separately, choose a language or Automatic, then start recording. Use synthetic test speech only. The page resets both consent choices between tests. Use Stop, wait for both results and verify playback in history. Recording PASS and transcription Complete are independent. Italic text is provisional. Copy uses finalized text. Clear is available after transcription ends. Reloading clears the transcript.

The feature defaults to off. Enabled mode validates the key's presence and format at startup. The provider verifies access on connection. The dedicated development module validates connect timeout 1–60 seconds, finalization timeout 1–120 seconds, queue size 12,000–8,388,608 bytes and simultaneous sessions 1–64. The live model is the default. `gpt-transcribe` is also accepted for transcription of committed turns. The existing file API's model setting is separate.

## Protocol and ownership

The page obtains the existing local signed HttpOnly profile cookie. A browser connects to `ws://localhost:3000/realtime-transcription` on the same host. Without an authorized recording session, the gateway never opens an OpenAI socket. Bare transport tests and recording-only requests do not incur transcription charges.

```json
{"event":"audio:start","data":{"persist":true,"consent":true,"transcriptionConsent":true,"language":"auto"}}
```

Wait for `audio:started`. Continue the [Phase 2.6 protocol](recordings.md) with that session ID, sequential zero-based indexes and canonical `audioBase64`. Stop with `audio:stop` after the last ACK. Keep the same browser socket open through both terminal events. Request languages are `auto`, `ne`, `en`, `hi` and `mixed`. Automatic omits hints. Mixed supplies all three ISO language codes. The provider receives transcription instructions only. There is no translation or speaker identification.

Each accepted PCM frame follows the existing ordered recording path and enters a separate bounded AI queue. A normal ACK confirms validation and a temporary file write. It makes no promise about transcription, remote storage or database completion. A temporary write error during active transcription marks recording failed, releases the unusable file and explicitly flags transport-only ACKs with `recordingAccepted: false`. Invalid PCM, ownership violations or recording resource limits still reject input. Database creation must succeed before a persisted session can start. Once started, upload and transcription finalize independently.

Server messages go only to the initiating socket. Each transcription event has `sessionId`, `recordingId` and `model` under `data`.

| Event | Meaning |
| --- | --- |
| `transcription:connecting` | Server is opening its provider connection. |
| `transcription:ready` | OpenAI confirmed the configured transcription model and PCM format. |
| `transcription:delta` | Append `delta` for the given `segmentId`. |
| `transcription:segment` | Replace provisional text for that ID with `text` and `isFinal: true`. Final segments are released in committed order. |
| `transcription:completed` | `complete: true`, ordered `segmentIds` and the complete `transcript`. An empty transcript is allowed. |
| `transcription:failed`, `transcription:interrupted` | `complete: false` and a safe `code`. Retained partial text is incomplete. |

Terminal metrics include `audioDurationMs`, `chunksReceived`, `chunksForwarded`, `bytesForwarded`, `queueBytes`, `peakQueueBytes`, `firstTextMs`, `finalizationMs`, `segmentCount` and `usage`. First text measures from the first accepted PCM frame to nonblank provider text. Finalization starts when the gateway stops the AI stream. No text or no stop yields a null timing. Forwarding counts successful local WebSocket writes. Usage sums available seconds or token counts from unique provider finals. It may be absent. The service tracks active sessions and unsuccessful outcomes in process. There is no billing estimate.

## OpenAI contract

The [Realtime transcription guide](https://developers.openai.com/api/docs/guides/realtime-transcription) specifies `wss://api.openai.com/v1/realtime?intent=transcription` with a server-side Bearer token. No beta header or conversational model query is used. The server sends the following message, checks `session.updated`, then forwards the buffered signed PCM16 little-endian mono stream at 24 kHz. Optional hints go under `transcription.languages` as specified by the [client event reference](https://developers.openai.com/api/reference/resources/realtime/client-events).

```json
{"type":"session.update","session":{"type":"transcription","audio":{"input":{"format":{"type":"audio/pcm","rate":24000},"transcription":{"model":"gpt-live-transcribe"},"turn_detection":null}}}}
```

Each `input_audio_buffer.append` carries one Base64 encoding of the raw PCM. The live model has no server VAD. A local energy check chooses a boundary after at least 750 ms of quiet following speech or around 15 seconds of continuous audio. It never removes quiet samples. The server defers a boundary until the next full chunk so a partial tail stays attached. The final nonempty buffer receives `input_audio_buffer.commit`. An empty recording fails locally. A very short turn may be rejected by the provider.

The [server event reference](https://developers.openai.com/api/reference/resources/realtime/server-events) documents `input_audio_buffer.committed`, `conversation.item.input_audio_transcription.delta`, `.completed`, `.failed` and `error`. Item IDs and predecessor links determine final order. Duplicate event IDs and repeat finals are ignored. Every commit must have a matching final before success. Unknown order, overflow, provider errors, disconnection or timeout prevent a successful result. There is no silent reconnect or replay. The server bounds transcript content at 128 KiB of cumulative delta and final text per run, 4,096 items and 65,536 distinct event IDs. Queue memory includes the one in-flight frame.

OpenAI documents a [60-minute Realtime session limit](https://developers.openai.com/api/docs/guides/realtime-conversations). This implementation interrupts AI at 59 minutes 50 seconds. [Model rate limits](https://developers.openai.com/api/docs/models/gpt-live-transcribe) depend on the project and usage tier. Check project access for AUTH_FAILED and quota or rate limits for RATE_LIMITED. No rate-limit event is required for session readiness.

## Privacy

This feature is restricted to direct local development. Profile cookies identify a shared browser profile and do not establish clinical identity. Audio goes to the existing private recording pipeline and, only with separate consent, to OpenAI over WSS. The live feature does not save transcripts in the application database or browser storage. Text remains visible on the page until cleared, replaced or reloaded. Copying also places it on the system clipboard. Keep debugging and telemetry free of frames, transcript text, credentials and signed URLs.

Review [OpenAI data controls](https://developers.openai.com/api/docs/guides/your-data) before enabling external processing. The default abuse monitoring window for Realtime is up to 30 days with documented exceptions. Confirm the project's actual controls, endpoint eligibility, contracts, consent and applicable retention and deletion obligations before using regulated information. Production access remains disabled. It would require authenticated users, review of processing permissions, HTTPS/WSS and appropriate clinical safeguards.

## Tests

```bash
npm run test:audio-transcription
npm run test:audio-storage
npm test
npm run test:e2e
npm run test:audio-reliability
npm run typecheck
npm run lint
npm run build
```

The local transcription command uses deterministic events and two simultaneous loopback connections. Its report excludes text. Follow the [storage test instructions](recordings.md) for the isolated PostgreSQL suite. The separate paid test sends only the checked-in synthetic English fixture after checking its PCM fingerprint. It compares normalized text against “This is a microphone test. The label reads five milligrams.” It never accesses Wasabi or PostgreSQL. To opt in, set the development variables above and run in PowerShell.

```powershell
$env:CONFIRM_OPENAI_REALTIME = 'yes'
try { npm run test:audio-transcription:integration }
finally { Remove-Item Env:CONFIRM_OPENAI_REALTIME }
```

For a live browser evaluation, repeat for 5, 30, 60 and 300 seconds. Use pauses and continuous speech, then test silence and an interrupted connection. Test a second tab with a different non-sensitive script. Compare finalized text with the following reference phrases, checking names, decimals, units and spelling manually.

| Mode | Synthetic reference |
| --- | --- |
| Nepali | नमुना लेबलमा प्यारासिटामोल ५०० मिलिग्राम लेखिएको छ। |
| English | The synthetic test label reads amoxicillin 250 milligrams. |
| Hindi | परीक्षण में तापमान ३७ दशमलव ५ डिग्री लिखा है। |
| Mixed | आजको test label मा metformin 500 mg लिखा है। |

Check zero missing or duplicate ACKs, live deltas, ordered final segments, no repeated text and independent recording and AI outcomes. Verify private object size, committed metadata, refresh and playback, then check zero remaining provider sessions. Compare recognition with each original sentence before reporting accuracy. A scripted provider can verify rendering and ordering only.

## Local verification on 2026-12-22

Four concurrent headless Chrome tabs used synthetic microphone input, the NestJS WebSocket gateway, a migrated isolated PostgreSQL 18 database, a loopback OpenAI simulator and local mock object storage. The mock returned a draft and numbered reference segments selected by language hint. Every run displayed a draft, matched the expected final string, committed recording metadata and played the WAV with a progressing browser playback clock. No sessions or temporary audio files remained.

| Target and hint | PCM duration | Received / ACK / forwarded | PCM bytes | Segments | First text / finalization |
| --- | ---: | ---: | ---: | ---: | ---: |
| 5 s, Nepali | 5,125 ms | 21 / 21 / 21 | 246,016 | 1 | 2 / 2 ms |
| 30 s, English | 30,125 ms | 121 / 121 / 121 | 1,446,016 | 4 | 2 / 1 ms |
| 60 s, Hindi | 60,045 ms | 241 / 241 / 241 | 2,882,176 | 8 | 2 / 1 ms |
| 300 s, mixed | 299,899 ms | 1,200 / 1,200 / 1,200 | 14,395,136 | 24 | 1 / 1 ms |

The five-minute session ID was `01b18a37-c9bd-403f-be66-037046b8ffd9` and recording ID was `8ebd6aa1-cc0c-497e-b911-cb57fb669e11`. The simulator confirmed the `gpt-live-transcribe` configuration. No provider usage was billed or measured by this browser run. A further five-second foreground check passed after the final ordering revision. The local timings measure loopback processing only. No live Wasabi upload, real OpenAI speech accuracy, physical microphone quality or human listening quality was verified during this run.
