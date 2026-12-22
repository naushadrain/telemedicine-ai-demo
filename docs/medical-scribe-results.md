# Phase 2.9 execution report

Local development verification on 22 December 2026 used a disposable PostgreSQL 18 database and separate browser profiles. No paid API was called. No configured application database records were modified.

## Automated checks

| Check | Observed result |
|---|---|
| Migration | Applied CreateMedicalReports1798200000000 after the four existing migrations in the isolated database |
| TypeScript, Nest build and lint | Passed |
| npm test | 207 passed |
| npm run test:e2e | 87 passed, 3 skipped |
| npm run test:audio-reliability | 17 passed |
| npm run test:medical-scribe | 45 unit and page tests plus 3 PostgreSQL integration tests passed, included in the above suites |
| Live OpenAI and private Wasabi | Skipped. Require separately authorized development resources |

An existing synthetic mu-law conversion test initially timed out at five seconds under concurrent load. The test passed in isolation and the original npm test suite passed on rerun without changing its timeout. The PostgreSQL tests exercised authorization, filtering, consultation-scoped additions, duplicate rejection, stored versions, optimistic locking, failure preservation and an application restart. The browser unit tests also exercise stale updates, literal rendering, consent and retrieval after interruption.

## Chrome observations

Four concurrently running headless Chrome profiles used fake microphone input, the actual AudioWorklet, WebSockets, Nest application services, WAV handling and PostgreSQL. A loopback provider replayed scripted multilingual final turns. The documentation model and object storage were test doubles. Each language scenario used a localized opening turn followed by scripted English turns. The batch delay was 1.5 seconds. These long-running sessions started before the final validation, localization and fallback refinements. The automated suites ran against the final code. Latencies exclude the persistence commit. They do not predict live model speed. No billable tokens were measured. A separate mock usage test checked token counting.

| Target / language | Stored PCM | Chunks received / ACK | Final / processed segments | Model calls | First update / final analysis | Version | Sections with findings / flags |
|---|---:|---:|---:|---:|---:|---:|---:|
| 30 s mixed | 29.757 s | 120 / 120 | 2 / 2 | 2 | 16717 / 7 ms | 2 | 3 / 3 |
| 60 s Hindi | 60.784 s | 244 / 244 | 5 / 5 | 4 | 16924 / 6 ms | 4 | 5 / 7 |
| 300 s Nepali | 279.675 s | 1119 / 1119 | 19 / 19 | 19 | 16866 / 5 ms | 19 | 7 / 25 |
| 600 s English | 577.336 s | 2310 / 2310 | 39 / 39 | 39 | 16716 / 5 ms | 39 | 7 / 46 |

| Target | Synthetic recording ID | Transcript ID | Report ID |
|---|---|---|---|
| 30 s | f8aa3679-e994-49b4-8a26-3341e9e82f13 | 9368de8c-c8d8-4473-9282-110b308547da | c3dfa6eb-8a72-4ea6-8a72-6e17f9260384 |
| 60 s | 9cf0f28f-e192-4bd6-99df-4be01b9a1c0d | 063bfb21-e95e-4774-a492-b2d9d955c94d | 77c09a1c-de22-46f8-a163-04057b500292 |
| 300 s | a5c554d3-46a6-45ee-a435-9408ac4ccba4 | e5af975a-7f6f-476d-a0f0-d0bc08b89578 | 3e4dc765-9c86-4b41-855b-caa071a556f5 |
| 600 s | 964f1e75-5d13-4f4a-9d4d-1c18f0e2006a | 3443480e-08ce-4a20-a0a6-8470c18f3b45 | ed01d177-dc79-4c42-8a26-a3533bf071f9 |
| 25 s failure | 8dea2c23-035d-4199-b027-6523c702822a | 73d1ff39-512c-4bfc-acf0-0101d8bb677d | 02a1b5ed-a956-4ab1-b4bf-ad14a596a0eb |

The browser fixtures had no linked consultation. For successful runs the simulated upload was verified, audio and transcript rows were COMPLETED, and the report was DRAFT with review REQUIRED. The UI updated during recording, then reloaded history, viewed versions and downloaded JSON. A database comparison checked every downloaded clinical snapshot, each cited source, exact details, explicit medication denial, unknown allergies and absence of invented diagnoses. Longer scripts covered recommended and pending investigations, the fictional result and unit, a fictional draft medication with missing route, and follow-up. Seven populated sections were chief complaint, present illness, medication history, investigations, results, prescription and follow-up. The test did not measure transcription accuracy or clinical extraction quality on a real model.

Target lengths are wall-clock scenarios. Actual captured PCM differed, especially under concurrent browser and test load. All chunks reaching the server were acknowledged. Exact-duration continuous PCM capture under load remains unverified.

A separate 24.757-second capture simulated a model rate limit. All 100 audio chunks were acknowledged and two transcript turns persisted. The report ended FAILED with RATE_LIMIT, version zero and no clinical output. No saved event was fabricated.

**Local integration result — PASS.** No active audio, transcription or report jobs remained after the runs. Live cloud verification, real speech accuracy and clinician evaluation remain outstanding.

## File inventory

- Configuration and instructions in `.env.example`, `package.json`, `package-lock.json`, `README.md`, `docs/medical-scribe.md` and this report.
- Database registration in `src/database/config/database.config.ts`, entities in `src/database/entities/medical-report.entity.ts`, migration in `src/database/migrations/1798200000000-CreateMedicalReports.ts`.
- New files under `src/modules/medical-scribe/` include `clinical.ts`, `scribe.config.ts`, `medical-model.ts`, `report-store.ts`, `medical-scribe.service.ts`, `medical-reports.controller.ts`, `clinical.spec.ts` and `medical-scribe.service.spec.ts`.
- Nest wiring in `src/modules/recordings/recordings.module.ts` and the realtime-transcription module's `audio-test.controller.ts`, `openai-realtime.service.ts` and `realtime-transcription.gateway.ts`.
- Browser files under `public/audio-test/` include `index.html`, `styles.css`, `audio-test.js`, `audio-stream.js`, `history.js` and the new `scribe.js`.
- Additional tests in `test/medical-scribe-page.spec.js`, `test/medical-scribe.e2e-spec.ts` and `test/live-medical-scribe.e2e-spec.ts`.
