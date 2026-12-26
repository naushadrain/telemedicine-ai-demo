# Phases 2.9.2 to 2.9.6 · Execution report

**Software checks passed on 22 December 2026. Real recognition accuracy is still unmeasured, because no paid provider call was made.** Database tests used a temporary PostgreSQL 18 cluster on port 55432 created for this run. The application database and `.env` were not used or changed. External API usage and cost were zero.

## Baseline before changes

| Check | Result |
|---|---|
| `npm run typecheck` | PASS |
| `npm test` without a test database | 255 passed, 11 skipped, 1 failed. The failure was a 5 s timeout in `prepare-recording.spec.ts` (ffmpeg took 6.4 s under parallel load). It passed when run alone and in later full runs |
| `npm run test:e2e` without a test database | 82 passed, 15 skipped |

## Final checks

| Command | Result |
|---|---|
| `npm run typecheck` | PASS |
| `npm run build` | PASS |
| `npx oxlint src/ test/ scripts/ public/audio-test/` | PASS, no warnings |
| `npm run lint` (type-aware) | NOT RUN. Windows refused to execute `node_modules/@oxlint-tsgolint/win32-x64/tsgolint.exe` ("Permission denied"), independent of these changes |
| `npm run migration:run`, `migration:revert`, `migration:run` | PASS on the new migration. Rollback and re-apply both succeeded |
| `npm test` with test database | PASS, 319 tests in 29 files |
| `npm run test:e2e` with test database | PASS, 97 passed, 5 skipped. The skips are the paid live tests, including the new one |
| `npm run test:audio-reliability` | PASS, 17 tests |
| `npm run test:transcription-quality` | PASS, 57 unit and 4 PostgreSQL cases |
| Built server smoke test (no API key, temporary database) | New routes answered 401 without identity, 404 for an unknown recording, 200 for `/ai-usage` with the $6 limit. 2.9.1 options route unchanged. `quality.js` served |
| Headless Chrome page load | Page and history modules loaded with no console errors. The new buttons were not clicked in a browser; their API calls are covered by the PostgreSQL e2e test |
| `npm run test:transcription-quality:integration` | NOT RUN. Paid and opt-in |

Two existing assertions changed, both because of intended behaviour. `test/audio-storage.e2e-spec.ts` expected realtime segment times to be null; they are now 0 and 375 ms, derived from the forwarded samples. No other existing test was modified.

## Defects found and fixed during validation

- Removing a boundary overlap dropped the full stop carried by the removed word, so "no fever Paracetamol 500 mg" read as a negated medicine and dose. The sentence end is now kept. The e2e accuracy test caught this.
- The startup recovery hook threw when the recording repository had no entity manager, which broke 27 existing storage tests. It now tolerates a missing database.
- A name check let "Ram" become "Rama" because one was a substring of the other. Any change to a capitalized word now requires review.
- The page module was missing from the static file allowlist and would not have loaded. An e2e assertion now covers it.
- The realtime module did not import the OpenAI module, so the optional budget injection would have been silently absent for realtime. Fixed, and a unit test covers the realtime limit path.

## Accuracy before and after

| Measurement | Realtime | Full audio | Corrected copy |
|---|---|---|---|
| WER, CER on real or synthetic speech | Unmeasured | Unmeasured | Unmeasured |
| Medical term, critical entity, number and dosage accuracy | Unmeasured | Unmeasured | Unmeasured |
| Negation preservation, hallucination | Unmeasured | Unmeasured | Unmeasured |

No provider output was produced, so there is no before-and-after comparison. Unit and e2e tests check that the metrics compute correctly on hand-made inputs. Those results are not accuracy figures. A hand-written sample file run through the offline CLI showed one expected behaviour: a Nepali negation flip ("टाउको दुख्दैन" to "टाउको दुख्छ") with only 9.1% WER was reported as a critical modification.

## Performance and cost

| Item | Value |
|---|---|
| API calls and spend during this work | 0 calls, $0.00 |
| Added latency | No measurement on provider audio. Consolidation and correction are synchronous string processing. Evaluation is bounded at 6 million word cells and 30 million character cells |
| Estimated cost of one live dataset run | 16 synthetic clips of roughly 6 to 10 s, about 2.2 audio minutes at $0.0045 per minute: about $0.01. With AI correction, 16 short `gpt-4.1-mini` requests: about $0.01 actual, up to $0.11 reserved. Estimates from published prices, not measured |

## Known limitations

- Speaker attribution is unavailable. The diarization model is deprecated and no other model in use returns speakers.
- Realtime turn times are positions in the recorded audio, not word timestamps. File-pass versions have no timestamps.
- The context prompt, realtime keywords and log probabilities are verified against SDK types only. Their effect on accuracy is unknown.
- The dictionary is a general reference, not a local formulary. Brand entries cover a few internationally established names. Nepali spelling coverage is partial.
- Negation and entity rules are heuristic. They report for review and can miss or over-flag. Proper names in Devanagari cannot be detected by capitalization.
- Spend estimates assume published per-minute and per-token prices. Retried timeouts are counted conservatively. Reservations are per process.
- Synthetic eSpeak speech does not represent accents, natural noise or distinct speakers, and reads English words inside Nepali poorly.
- `gpt-4.1-mini`, the default correction and scribe model, is listed as deprecated by OpenAI. Prices for `gpt-4.1` and `gpt-5-mini` were not confirmed and are refused under enforcement until set in `AI_PRICING_JSON`.
- `.env` sets `OPENAI_MODEL` and `OPENAI_MEDICAL_MODEL`, which no code reads. The scribe uses `OPENAI_MEDICAL_SCRIBE_MODEL`.

## Recommended next steps

1. Add `AI_BUDGET_ENABLED=true` and `AI_BUDGET_TOTAL_USD=6` to `.env`, run the migration, and run the paid live dataset once with a low cap to get the first real baseline.
2. Repeat it with `ACCURACY_LANGUAGE=auto` against hinted languages, and with vocabulary, context and realtime keywords on and off, on the same clips.
3. Record a small set of consented, de-identified human readings of the dataset scripts, including accents and two speakers, verify them by listening, and score them the same way.
4. Have a clinician or pharmacist review and extend the dictionary through `MEDICAL_DICTIONARY_PATH`.
5. Choose a non-deprecated correction model, confirm its price, and re-run the correction comparison before enabling it.

Phase 3.0 has not been started.
