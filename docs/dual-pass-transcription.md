# Phase 2.9.1 · Dual-pass transcription

Use synthetic conversations only. This local feature preserves the realtime transcript and compares it with independent file transcriptions. It never approves a patient identity, changes wording, infers a dosage or sends results to the medical scribe.

## Setup

Review [the environment template](../.env.example). Keep the existing PostgreSQL, private Wasabi and server-side OpenAI settings. In a development environment configured for synthetic data, set the following values to enable both passes. Each external call can incur charges.

```dotenv
NODE_ENV=development
OPENAI_REALTIME_ENABLED=true
OPENAI_FULL_AUDIO_TRANSCRIPTION_ENABLED=true
OPENAI_FULL_AUDIO_TRANSCRIPTION_MODEL=gpt-transcribe
OPENAI_FULL_AUDIO_TRANSCRIPTION_LANGUAGE=auto
OPENAI_FULL_AUDIO_TRANSCRIPTION_TIMEOUT_MS=120000
OPENAI_FULL_AUDIO_TRANSCRIPTION_MAX_RETRIES=2
OPENAI_FULL_AUDIO_TRANSCRIPTION_MAX_ACTIVE=2
OPENAI_FULL_AUDIO_TRANSCRIPTION_MAX_QUEUED=8
TRANSCRIPTION_COMPARISON_ENABLED=true
TRANSCRIPTION_MEDICAL_VOCABULARY_ENABLED=true
TRANSCRIPTION_LANGUAGE_VALIDATION_ENABLED=true
TRANSCRIPTION_MEDICAL_VOCABULARY=
OPENAI_MEDICAL_SCRIBE_ENABLED=false
```

The example file defaults to disabled full-audio processing. The feature reuses OPENAI_API_KEY. No server secret belongs in browser code. Review all pending migrations first. An installation missing Phase 2.9 migrations may see those as well.

```powershell
npm ci
npm run migration:show
npm run migration:run
npm run migration:show
npm run start:dev
```

Visit [the local microphone page](http://localhost:3000/audio-test/). Open the same origin in the same browser profile when returning to history.

1. Consent separately to recording and realtime transcription. Choose **Nepali + English** for bilingual speech or **Nepali** for a single expected language. Automatic detection remains available. Leave medical scribe consent off.
2. Under **Full audio transcription**, choose the model, language hints and optional vocabulary. For an automatic second pass, check the separate consent box before starting. Recording completion never waits for the full-audio provider.
3. Speak synthetic phrases, including an explicit correction, a denied symptom and a two-week follow-up. Stop and verify audio upload and transcript persistence independently. Note the recording ID and the capture settings displayed by the browser.
4. For manual processing, refresh Recording History and select **Full Audio Transcription**. Confirm the external transfer. Use **View Full Transcript** for past attempts, retry, copy and download. A new configuration produces another version on the same recording. A failed profile must be retried through its own retry button.
5. Use **Compare Transcripts** for the latest successful version, or **Compare this version** in history. Highlighted spans indicate differences or suspicious script. Listen before deciding which wording is correct.
6. Under **Verify reference**, type the complete checked text after listening to the original WAV. For each category, optionally enter one exact phrase per line. Confirm explicitly. This saves another immutable version. Compare again to see error rates and labeled phrase matches.

## Findings and limits of the investigation

The affected original recording and a checked reference were unavailable. No specific cause of the reported name errors or missed two-week instruction has been established.

- The microphone request uses browser defaults. Automatic gain, noise suppression, input sample rate and channel count depend on the device. The page now displays the values the browser exposes. Measured clipping and background levels should be checked before changing gain.
- AudioWorklet and PcmEncoder mix down input and use a windowed sinc filter to convert the AudioContext rate to 24 kHz. Output is signed little-endian mono PCM16. The worklet flushes the filter tail. Existing queue limits, monotonically increasing indices, ACK totals and WAV writer constraints reject reordered, missing and duplicate packets. A checksum cannot detect a microphone stall before encoding. Compare wall time with sample-derived duration as a separate check.
- The realtime client disables server turn detection, commits after about 750 ms of trailing quiet following speech, or after 15 seconds when another full chunk arrives, and flushes the last turn on stop. The implementation forwards quiet audio. A boundary can separate a number from its unit or split a follow-up phrase. There was no evidence establishing that a tail was discarded. A correct WAV with a missing realtime phrase points to different investigation steps than a WAV missing that phrase.
- The previous mixed mode hints Nepali, English and Hindi. The new ne-en option narrows that list when Hindi is absent. Unexpected scripts can also come from ambiguous speech or recognition errors. Alerts never remove or translate words. Hindi and Nepali share Devanagari, so script inspection cannot distinguish them reliably.
- The file pass reads the private object using the authorized recording's saved key and expected byte count. It checks the installation, bucket, status, object naming, SHA-256, file and PCM sizes, exact 44-byte recorder header, sample format, chunk count and duration. Only the recorder's canonical WAV is accepted. No second resampling, denoising or normalization occurs on the audio path.
- Quality inspection uses 20 ms frames. It rejects an empty recording or one with all frames below −60 dBFS. It reports peak and RMS levels, samples reaching 99.9% of full scale, the fraction below −50 dBFS and the 10th percentile of frame power as a background-level proxy. Flags indicate clipping, more than 60% quiet frames, low RMS, a high background proxy or a wall/PCM discrepancy above the larger of 1.5 seconds and 2%. Quiet speech can be mistaken for silence. This is a diagnostic heuristic, not a calibrated noise or speech detector. Wall time includes setup and finalization overhead.

## Provider contracts and candidate settings

The [speech-to-text guide](https://developers.openai.com/api/docs/guides/speech-to-text) recommends gpt-transcribe for recorded audio in the original language. The [transcription endpoint](https://developers.openai.com/api/reference/resources/audio/subresources/transcriptions/methods/create) accepts multipart POST /v1/audio/transcriptions. No translation endpoint is used. It accepts WAV, FLAC, MP3, MP4, MPEG, MPGA, M4A, OGG and WebM up to 25 MB. This feature uses WAV and JSON only. The existing generic upload API is independent.

| Model | Use and language guidance | Pricing observed in official documentation |
|---|---|---|
| [gpt-live-transcribe](https://developers.openai.com/api/docs/guides/realtime-transcription) | Live streaming with languages, no file-selector option | [Standard pricing](https://developers.openai.com/api/docs/pricing) lists $0.017 per minute |
| [gpt-transcribe](https://developers.openai.com/api/docs/models/gpt-transcribe) | Current file baseline, languages array, literal keywords, optional context, JSON detected languages | $0.0045 per minute |
| [gpt-4o-transcribe](https://developers.openai.com/api/docs/models/gpt-4o-transcribe) | Legacy comparison, singular language, optional prompt, JSON | $6 audio input, $2.50 text input, $10 text output per million respective tokens |
| [gpt-4o-mini-transcribe](https://developers.openai.com/api/docs/models/gpt-4o-mini-transcribe) | Legacy comparison, singular language, optional prompt, JSON | $3 audio input, $1.25 text input, $5 text output per million respective tokens |

The guide identifies the older 4o file models, Whisper and diarization models as deprecated and scheduled for shutdown on February 26, 2027. Recheck availability and prices before running paid tests. Word timestamps require the legacy Whisper workflow. The selected JSON models can expose token log probabilities through an optional request field. This implementation requests neither timestamps nor confidence fields. It does not convert similarity or log probabilities into clinical confidence.

For gpt-transcribe, auto omits hints. ne sends one expected ISO 639-1 language code. ne-en and ne-en-hi send two or three codes. en and hi are available too. The official guide describes ISO language codes, but does not explicitly guarantee Nepali quality or enumerate ne for every model. Unsupported requests fail visibly. The service never silently switches languages, providers or models. Detected languages may be empty. Legacy models accept a single hint or automatic mode.

Vocabulary is optional on each request. Blank TRANSCRIPTION_MEDICAL_VOCABULARY uses the [built-in term list](../src/modules/transcription-optimization/full-audio.config.ts). To narrow it, provide a comma-separated list of up to 50 non-sensitive terms, at most 60 characters each and 850 joined characters. The current model receives keywords and older models receive prompt context. Do not put patient names or patient records in these settings. Database patient IDs are not spoken names. This project has no verified patient-name source, so no patient metadata is sent for name conditioning. Possible names and unclear words are flagged for human review.

Files above 25,000,000 bytes are divided into balanced, ordered WAV parts with sample-aligned boundaries. The older models use at most 60 seconds per part because of their 2,000-token output budget. The previous 160 Unicode code points can guide the next part. The service preserves every sample, uses a newline between returned parts and flags boundaries for review. It rejects a detected legacy output ceiling and fails the entire attempt on a failed or empty part. A provider can still omit words without signaling truncation.

### Evaluation procedure

Start with gpt-transcribe and auto as a control. Replay the **same saved WAV** with ne, then ne with vocabulary and ne-en with vocabulary. Compare the legacy models only while available. Repeat using clean and noisy versions of the same synthetic script. Check potentially inserted vocabulary alongside missed terms. Do not promote a configuration on transcript agreement alone.

The displayed comparison uses exact, non-whitespace tokens, unit-cost Levenshtein alignment and original UTF-16 offsets for highlighting. Added, missing and changed spans are relative to realtime. Context tags use nearby terms and date, numeric, name, investigation, medication, follow-up and negation markers. They are prompts to listen. Unknown scripts are contiguous runs outside Latin, Devanagari, Common and Inherited. A matching suspicious fragment in both transcripts is still flagged.

The newest explicitly verified reference is used for scoring. Evaluation-only normalization uses NFC, lowercase, trimming and whitespace collapse. Punctuation, numerals, script and original terminology are retained. WER divides word edit distance by reference whitespace-token count. CER uses Unicode code points including normalized spaces. Scores can exceed 100% with insertions. Labeled accuracy reports the fraction of supplied exact phrase occurrences found with word boundaries. Missing labels have null scores. This measures phrase recall and cannot prove semantic correctness or penalize every hallucination. Review false positives separately. Computation yields periodically and rejects excessive work above six million aligned word cells or thirty million scoring cells. Original versions remain accessible.

## Storage, API and events

[Migration 1798300000000](../src/database/migrations/1798300000000-CreateTranscriptionVersions.ts) adds recording_transcription_versions with restricted recording and optional realtime transcript foreign keys. The original recording_transcripts table supplies REALTIME. Full attempts and explicitly confirmed human references are independent rows. Fields include kind, review and job status, text, timing, configuration fingerprint, error code, timestamps and JSONB details for model, language, vocabulary, actual usage, audio checks or reference labels. Word and character counts are derived from the stored text. Version history is newest first. The rollback refuses populated tables. No existing report, transcript or recording is modified.

Use the signed, HttpOnly local profile cookie issued at /audio-test/. Ownership, installation and consultation access are checked. The paths also support the /api prefix. Responses use private no-store caching.

| Method and path | Result |
|---|---|
| GET /recordings/full-audio/options | Supported settings and enabled flags |
| POST /recordings/:id/transcribe-full | 202 with recordingId, transcriptionId, type and QUEUED status |
| GET /recordings/:id/transcriptions?page=1 | Original realtimeTranscript, versions, page and total. Ten versions per page |
| GET /recordings/:id/transcription-comparison | Realtime and latest successful file transcript, differences, reviewStatus and optional referenceScores. Select a version with transcriptionId |
| POST /recordings/:id/transcribe-full/retry | 202 for an eligible failed version. Supply consent and transcriptionId |
| POST /recordings/:id/transcriptions/verify | 201 for a separate HUMAN_VERIFIED reference with explicit confirmation |

Example manual request body for the first pass through the saved file follows.

```json
{"consent":true,"model":"gpt-transcribe","language":"ne-en","vocabulary":true}
```

A verification request requires confirmed set to true and nonblank text. Optional annotations contain arrays of quoted phrases keyed by patientName, medication, investigation, number, dateDuration, followUp and negation. Save only after listening. The server cannot verify that a human actually listened.

An authenticated WebSocket can request automatic processing on the existing connection at ws://localhost:3000/realtime-transcription.

```json
{"event":"audio:start","data":{"persist":true,"consent":true,"transcriptionConsent":true,"language":"ne-en","fullAudio":{"consent":true,"model":"gpt-transcribe","language":"ne","vocabulary":true}}}
```

Existing audio:chunk and audio:stop contracts remain unchanged. The gateway schedules the file pass after successful private upload and recording commit. The fullAudio mode suppresses scribe processing for that capture. For automatic jobs, the originating socket can receive full-transcription:queued, full-transcription:processing, full-transcription:completed or full-transcription:failed and transcription-comparison:completed when both texts are available. Messages carry the original session and recording identifiers. Completion follows database persistence. REST jobs and disconnected browsers retrieve results through history. The page polls independently after storage completion. If the realtime pass finishes later, request comparison from history.

Queue limits apply per process. The service serializes claims with a database lock and partial unique indexes, allowing only one active job per recording and one successful result per model, language and vocabulary combination. Failures create retriable history. A retry retains its original settings. On startup, interrupted work for this installation is marked failed with SERVER_RESTART. No automatic paid retries occur after restart. Use one application instance per recording directory.

Invalid options or absent consent return 400. Missing local identity returns 401. Inaccessible records return 404. Duplicate or unfinished work returns 409. Excessive comparison input returns 413. Profile quotas return 429. Disabled processing or capacity exhaustion returns 503. Per minute limits allow ten generation attempts, ten verifications, fifteen comparisons and 150 history reads per profile. Provider timeouts, transient errors and rate limits have bounded retries. Authentication and exhausted quota fail without blind retries. Failures never expose provider messages.

The private Wasabi download uses a per-job temporary directory and a 60-second storage deadline. Cleanup runs in finally and reconciles installation-specific leftovers at enabled startup. The existing private recording identity, local-only access and no-content logging remain in force. The [OpenAI data controls table](https://developers.openai.com/api/docs/guides/your-data) lists no training, no abuse-monitoring retention and no application state for /v1/audio/transcriptions. Realtime has a separate policy. Confirm current controls, contracts, data location, access and retention for all services before considering real data. This implementation makes no compliance claim.

## Commands and opt-in tests

```powershell
npm run typecheck
npm run build
npm run lint
npm run test:transcription-optimization
npm test
npm run test:e2e
npm run test:audio-reliability
```

Set TEST_DATABASE_URL to an isolated migrated database ending in _test to include PostgreSQL tests. TEST_DATABASE_SSL defaults to true. The suite creates synthetic rows. Use DATABASE_URL and DATABASE_SSL pointed at that disposable database in a separate shell when migrating it. Without TEST_DATABASE_URL, database integration cases skip.

The paid test requires an explicitly authorized synthetic recorder-format WAV of up to 300 seconds and a JSON file containing synthetic and verified set to true, the file's lowercase sha256, manually checked text and optional annotations. Use the same bytes for every run. The reference and labels stay local. Both transcription providers must be enabled. In a dedicated development shell set FULL_AUDIO_TEST_WAV and FULL_AUDIO_REFERENCE to the two file paths. Set CONFIRM_FULL_AUDIO_LIVE=yes and run the following command only when authorized to pay for one realtime session and one file pass.

```powershell
npm run test:transcription-optimization:integration
```

An additional CONFIRM_FULL_AUDIO_MATRIX=yes selects five sequential file configurations instead of one. The test reports timings, usage and reference scores without printing conversation content. This action is separate from the offline test suite.

See [the measured results and file inventory](dual-pass-results.md).
