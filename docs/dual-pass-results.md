# Phase 2.9.1 · Execution report

**Local pipeline and regression checks passed on 22 December 2026. Real recognition accuracy remains unmeasured.** The test database was a separate PostgreSQL 18 cluster. The app's configured database and .env were left unchanged. No paid model calls or cloud storage transfers were made.

## Automated tests

| Command | Result |
|---|---|
| npm run migration:run | PASS in isolated PostgreSQL, including the additive version migration |
| npm run typecheck | PASS |
| npm run build | PASS |
| npm run lint | PASS, no warnings on the final run |
| npm run test:transcription-optimization | PASS, 48 unit/fixture cases plus 6 PostgreSQL and WebSocket cases |
| npm test | PASS, 256 tests across 22 files |
| npm run test:e2e | PASS, 93 passed and 4 skipped across 10 files |
| npm run test:audio-reliability | PASS, 17 tests |
| npm run test:transcription-optimization:integration | Not run. No explicit paid opt-in or manually checked synthetic WAV/reference pair |

The focused tests overlap with the larger suites. Tests exercised ordering and byte preservation across file splits, cancellation, response validation, malformed and silent WAVs, private download cleanup, access rejection, independent concurrent recordings, duplicate claims, failed-job retry, persisted versions, disconnect, restart, exact text preservation and comparison. A local fetch stub checked the SDK's multipart file, endpoint, languages and keywords. Legacy and current settings received identical PCM in deterministic tests. These assertions check software behavior. They cannot measure provider recognition quality.

## Audio and comparison observations

The offline audio matrix synthesized four fictional scripts with eSpeak NG. It used Nepali, English, Nepali with English terms and Nepali with Hindi, at 15, 30, 60, 180 and 300 seconds, with clean and deterministic added noise. All 40 WAVs passed the format, checksum, chunk-count and duration assertions. These fixtures repeat short utterances with silence padding. The noise was synthetic and uncalibrated. The scripts are not manually verified references.

For the clean 15-second Nepali WAV, RMS was −22 dBFS, peak −1 dBFS, zero clipped samples and 47.73% quiet frames. The added-noise counterpart had the same rounded RMS and peak, zero clipped samples and a −40 dBFS background proxy against −100 dBFS for clean input. The quiet-frame detector classified none of the noisy frames as quiet.

Chrome used a synthetic Nepali file as a microphone through the real AudioWorklet, native WebSocket, Nest application, private storage mock and PostgreSQL. Provider text was scripted. The browser reported a 48 kHz mono track with automatic gain and noise suppression enabled. The stored signal was 24 kHz mono PCM16. The first capture had 61/61 acknowledgements, 15,099 ms elapsed at the server, 15,053 ms stored PCM, three near-clipping samples, −21 dBFS RMS and a verified checksum. Two desktop columns switched to one column at 390 px. Highlighted differences, saved history and the UTF-8 text download worked. The transcription queue drained to zero.

| Stored audio | Model and language profile | Realtime first text / finalization | File processing | WER / CER | PostgreSQL | Pipeline |
|---|---|---:|---:|---|---|---|
| 15.053 s | Mock gpt-live-transcribe ne and mock gpt-transcribe ne-en with terms | Not collected | 225 ms | Unmeasured | Both completed | PASS |
| 14.965 s | Mock gpt-live-transcribe ne-en and mock gpt-transcribe ne-en with terms | 10,498 / 2 ms | 34 ms | Unmeasured | Both completed | PASS |

The second capture acknowledged 60/60 chunks, stored 14,965 ms against 14,997 ms wall time and flagged three near-clipping samples. The mock realtime provider emitted text only at turn commits. File latency includes database access, local simulated download, WAV checks and mocked inference up to the completion write. It excludes queue wait and final database commit. No cloud inference timing or billed token usage was observed. Actual external API usage was zero and no API cost was incurred.

| Recognition metric | Realtime | Full audio |
|---|---|---|
| Word error rate and character error rate | Unmeasured | Unmeasured |
| Patient name, medication and investigation accuracy | Unmeasured | Unmeasured |
| Numbers, dates, durations and follow-up accuracy | Unmeasured | Unmeasured |
| Negation accuracy | Unmeasured | Unmeasured |
| Unexpected fragments in actual provider output | Unmeasured | Unmeasured |

A controlled one-word substitution in a two-word test string yielded WER 0.5 and CER 1/7. An injected Chinese, Korean and Japanese example produced three suspicious spans. These are scoring checks only. There is no evidence to select a winning provider or promote one set of hints. Use gpt-transcribe with auto as a baseline and compare ne, ne with vocabulary, and ne-en with vocabulary on identical manually checked audio. Check whether the WAV actually contains the reported two-week phrase before attributing its loss to transcription.

## Changed files for this phase

- Setup and guides in `.env.example`, `package.json`, `package-lock.json`, `README.md`, `docs/dual-pass-transcription.md` and `docs/dual-pass-results.md`.
- Database files in `src/database/config/database.config.ts`, `src/database/entities/transcription-version.entity.ts` and `src/database/migrations/1798300000000-CreateTranscriptionVersions.ts`.
- New directory `src/modules/transcription-optimization/` with `audio-validation.service.ts`, `full-audio.config.ts`, `full-audio-transcription.service.ts`, `transcription-store.ts`, `transcription-comparison.service.ts`, `transcription-job.service.ts`, `transcriptions.controller.ts`, `transcription-optimization.module.ts` and three unit test files.
- Realtime wiring in `src/modules/realtime-transcription/` covering `audio-test.controller.ts`, `realtime-transcription.module.ts`, `realtime-transcription.gateway.ts`, `openai-realtime.service.ts`, `transcription-session.ts` and its spec.
- Browser files in `public/audio-test/` covering `full-audio.js`, `index.html`, `styles.css`, `history.js`, `audio-stream.js` and `audio-test.js`.
- Tests in `test/transcription-optimization-fixture.js`, `test/transcription-optimization-fixture.spec.js`, `test/transcription-optimization.e2e-spec.ts` and `test/live-full-audio.e2e-spec.ts`.

The earlier Phase 2.9 changes were already present in the working tree. No report schema or original transcript rows were changed by the new feature.
