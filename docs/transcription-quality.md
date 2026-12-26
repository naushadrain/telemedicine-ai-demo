# Phases 2.9.2 to 2.9.6 · Transcription quality, correction and AI spend limits

Use synthetic conversations only. See the [dashboard guide](transcript-dashboard.md) for the current workflow and report trial. Original transcripts, full-audio versions and verified references stay separate from every derived version.

## What each phase adds

| Phase | Adds | Changes existing behaviour? |
|---|---|---|
| 2.9.2 Accuracy | Consolidated view with duplicate and overlap removal, uncertain spans, warnings and metadata. Realtime turn times saved to the existing segment columns. Turn boundary after a quiet chunk past 15 s, forced at 25 s. Long files split at the quietest 20 ms frame near each balanced cut. Opt-in context prompt, realtime keywords and provider log probabilities | Turn boundary and file split position only. Hints are off by default |
| 2.9.3 Correction | Free rule-based corrected copy. Optional AI suggestions, restricted to conservative prose edits with review flags. Cached per source text | No |
| 2.9.4 Medical terms | Dictionary and pattern recognition of medicines, brands, diseases, symptoms, tests, doses, frequencies, durations, routes, vital signs and ages, with negation scope in English and Nepali. Review flags | No |
| 2.9.5 Evaluation | WER, CER, medical term, critical entity, number and dosage accuracy, negation preservation, polarity flips, hallucination and latency. Synthetic dataset, offline CLI and an opt-in paid live run | No |
| 2.9.6 Cost and stability | Spend ledger, reservations, total, daily and monthly limits on every OpenAI call path, graceful realtime stop at the limit | Billable calls are refused when a limit would be exceeded and enforcement is on |

## Setup

Review the new settings in [the environment template](../.env.example) and run the additive migration.

```powershell
npm run migration:show
npm run migration:run
```

[Migration 1798400000000](../src/database/migrations/1798400000000-CreateTranscriptionQuality.ts) creates `transcription_corrections` and `ai_usage_ledger`. It alters no existing table. Its rollback refuses to drop populated tables.

Recommended minimum for paid testing.

```dotenv
AI_BUDGET_ENABLED=true
AI_BUDGET_TOTAL_USD=6
```

The OpenAI billing dashboard stays authoritative. The ledger records application estimates from published prices.

## Phase 2.9.2 · Consolidation and uncertainty

`GET /recordings/:id/transcription-quality?source=realtime|full_audio[&transcriptionId=…]` returns:

- `rawText`: the stored text, unchanged.
- `consolidatedText`: NFC normalization, invisible characters removed (zero-width joiner and non-joiner are kept for Devanagari), whitespace collapsed, exact replays of four or more words dropped, and overlaps of three or more words at a turn or part boundary removed once. When the removed duplicate carried the sentence end, the full stop is kept so negation scope is not lost. Words are never translated, reworded or invented. Short repeats such as "हजुर हजुर" are kept.
- `segments`: per turn or file part with `startMs` and `endMs` when known, and `speaker: UNKNOWN`. No current model in use supplies diarization.
- `uncertainSegments`: spans with reasons `UNCLEAR_MARKER`, `UNEXPECTED_SCRIPT`, `FILLER_WORD`, `REPEATED_WORDS`, `PART_BOUNDARY`, `INTERRUPTED_SPEECH`, `INCOMPLETE_SENTENCE` and, when enabled, `LOW_PROVIDER_PROBABILITY`.
- `warnings`, `medical` (Phase 2.9.4) and `metadata`. `metadata.confidenceScore` is always `null`. `providerConfidence` is `TOKEN_LOGPROBS` only when the provider returned them.

Realtime turn times come from the PCM byte offsets at each commit. They are positions in the recorded audio, not provider timestamps.

Optional recognition aids, all off by default until evaluated:

| Setting | Effect | Verified against |
|---|---|---|
| `TRANSCRIPTION_CONTEXT_PROMPT_ENABLED` | Adds a short setting description to the `gpt-transcribe` prompt. Becomes part of the version fingerprint | SDK 7.80.0 `prompt` field |
| `TRANSCRIPTION_LOGPROBS_ENABLED`, `TRANSCRIPTION_LOGPROB_THRESHOLD` | Requests `include: ["logprobs"]` and stores runs of tokens below the threshold (default −1, about 37% probability) | SDK 7.80.0 `include` and `logprobs` |
| `OPENAI_REALTIME_KEYWORDS_ENABLED` | Sends the medical vocabulary as realtime `keywords` | SDK 7.80.0 realtime `keywords` |
| `OPENAI_REALTIME_CONTEXT_PROMPT_ENABLED` | Sends the setting description as realtime `prompt` | SDK 7.80.0 realtime `prompt` |

These fields were verified in the installed SDK types only. None was exercised against the live API in this phase.

Audio samples are never altered. Denoising and gain changes were not added because 2.9.1 found no evidence they help, and the evaluation harness below should measure any such change first.

## Phase 2.9.3 · Conservative correction

`POST /recordings/:id/transcription-correction` with `{"source":"realtime"}` returns a rule-corrected copy at no cost. Rules remove invisible characters, English hesitations (um, uh, erm), doubled function words, three or more repeated words, spaces before punctuation and repeated commas, and write a vertical bar after Devanagari as a danda. Numbers, reduplication and Nepali replies such as "अँ" and "हो हो" are left alone. Each change lists its source segment and before and after text.

With `{"source":"realtime","ai":true,"consent":true}` and `OPENAI_TRANSCRIPT_CORRECTION_ENABLED=true` the request returns 202 and runs in the background. Poll `GET /recordings/:id/transcription-correction[?correctionId=…]`. The same source text, model, rules and dictionary return the stored result with `cached: true` and incur no new charge.

The model returns quoted edits, never rewritten text. The transcript is sent as JSON data and the instructions treat it as untrusted. An edit is applied only when all checks pass. Otherwise it becomes a suggestion with reasons and `requiresReview: true`.

| Check | Reason |
|---|---|
| Quote missing, not unique, or no change | Discarded |
| Model marked it uncertain | `MODEL_UNCERTAIN` |
| Clinical entity set differs before and after | `CRITICAL_ENTITY_CHANGE` |
| Digits differ | `NUMBER_CHANGE` |
| Negation words differ | `NEGATION_CHANGE` |
| Month or weekday names differ | `DATE_CHANGE` |
| Any capitalized word differs | `NAME_CHANGE` |
| Devanagari replaced by Latin or the reverse | `SCRIPT_CHANGE` |
| More than half the characters change | `LARGE_CHANGE` |
| Instruction-like replacement text | `UNTRUSTED_CONTENT` |

The dashboard checks quoted text against the exact source segment. Only adjacent letter transpositions into a small set of ordinary English words are eligible for automatic application. Other valid changes require an explicit decision. The default correction model is [GPT-5 mini](https://developers.openai.com/api/docs/models/gpt-5-mini). The older gpt-4.1 and gpt-4.1-mini settings are still recognized.

## Phase 2.9.4 · Medical terminology

Recognition is for review only. It never substitutes a dictionary spelling, a generic for a brand, or a dose. The [built-in list](../src/modules/transcription-quality/medical-dictionary.ts) holds common generic medicines with Nepali spellings, internationally established brands with their generic for information, diseases, symptoms (including negated Nepali verb forms such as "टाउको दुख्दैन") and investigations. Built-in entries are marked `verified: false` because they are not a local formulary.

To add locally verified terms, point `MEDICAL_DICTIONARY_PATH` at a JSON array. Configured entries take precedence and are validated at startup.

```json
[{"canonical":"Cetamol","type":"MEDICATION","variants":["cetamol","सिटामोल"],"generic":"Paracetamol","verified":true}]
```

Negation scope ends at a comma or sentence end. English negation precedes the term within three words. Nepali negation follows it ("ज्वरो छैन") or is part of the matched phrase. Each entity also reports whether its sentence is a question or hedged.

Flags, all with `requiresClinicianVerification: true`: `SOUND_ALIKE_MEDICATION` (published look-alike pairs such as Zantac/Zyrtec), `BRAND_NAME`, `DOSE_UNIT_MISSING`, `POSSIBLE_MEDICATION_MISRECOGNITION` (edit distance 1–2 from a known medicine, never corrected), `CONFLICTING_DOSAGE`, `CONFLICTING_STATEMENT` (affirmed and negated), `UNCERTAIN_STATEMENT` and `NEGATION_PRESENT`.

## Phase 2.9.5 · Accuracy evaluation

`GET /recordings/:id/transcription-accuracy` scores RAW, CONSOLIDATED, RULE_CORRECTED and the latest AI_CORRECTED text of both passes against the newest human-verified reference saved through the 2.9.1 verify endpoint. Without a reference it returns 404. It never estimates accuracy without one.

| Metric | Definition |
|---|---|
| WER, CER | Edit distance over reference words or characters after NFC, case folding and punctuation removal. Substitutions, deletions and insertions are reported separately. Ties between equal-cost alignments are resolved arbitrarily |
| Medical terminology accuracy | Recall of dictionary terms (by canonical name) from the reference |
| Critical entity accuracy | Recall of medicines, doses, frequencies, durations, routes, vital signs, ages, numbers, diseases, investigations and symptoms, including negation |
| Number and dosage accuracy | Recall of numeric entities. Devanagari digits compare equal to ASCII |
| Context preservation | Recall of negated reference findings, and the count of findings whose polarity flipped |
| Hallucination | Inserted words over candidate words, and critical entities absent from the reference |
| Latency | Stored processing time of the pass |

Targets are reported as met or not: word accuracy ≥ 90%, or ≥ 95% for clear audio, medical terminology ≥ 98%, and no unsupported critical entity or polarity flip. A metric with nothing to measure is `null`, never 100%. Aggregates pool counts across cases.

The [synthetic dataset](../test/fixtures/transcription-eval/dataset.json) has 13 authored scripts covering Nepali, English, mixed speech, doctor-patient wording, fast and slow speech, two speakers, an incomplete sentence, negation, dosage and numbers, with noisy variants for three. A single synthetic voice cannot represent accents, distinct speakers, natural noise or spontaneous overlap. Those still need real, consented recordings with checked references.

Offline scoring, no network calls:

```powershell
npm run eval:transcription -- path\to\results.json
```

The results file maps case IDs to `raw` text with optional `latencyMs`, `condition` and extra `variants`. The CLI derives the consolidated and rule-corrected variants and prints aggregates, per-category word accuracy and target misses.

Paid live run, separate from all other tests. It synthesizes every case with eSpeak NG, sends it to the configured file model and writes a local report with case text. The console shows aggregates only.

```powershell
$env:CONFIRM_ACCURACY_LIVE='yes'
$env:AI_BUDGET_TOTAL_USD='0.50'
# Optional: $env:CONFIRM_ACCURACY_CORRECTION='yes'; $env:ACCURACY_LANGUAGE='auto'; $env:ACCURACY_VOCABULARY='true'
npm run test:transcription-quality:integration
```

Compare raw and corrected variants independently against the same script. Do not promote a setting on synthetic speech alone.

## Phase 2.9.6 · Spend limits and stability

Every OpenAI call path reserves its estimated cost before sending and records the result afterwards: realtime streaming, the full-audio pass, the generic upload transcription, the medical scribe and AI correction. Reservations held by in-flight requests count against all limits, so concurrent requests cannot overshoot together. Reservations are serialized in one process. Use one application instance, as 2.9.1 already requires.

| Path | Estimate before sending | Recorded after |
|---|---|---|
| Realtime | Blocks of `AI_BUDGET_REALTIME_BLOCK_MINUTES` at $0.017 per minute, extended while streaming | Minutes actually forwarded |
| Full audio | Recording minutes × $0.0045 | Same, times attempts per part for retried parts |
| Upload | Probed duration × model price. Unknown duration is refused under enforcement | Provider-reported duration |
| Scribe, correction | Request bytes as input tokens plus the full output allowance | Reported token usage |

Failures rejected by the provider (4xx other than 408) are recorded at $0. Timeouts and 5xx keep the estimate because they may have been billed. Prices come from a table with source URL and verification date ([pricing](../src/modules/openai/ai-pricing.ts), read 22 December 2026). Override or add models with `AI_PRICING_JSON`. Under enforcement a model without a price is refused with `PRICE_UNKNOWN` instead of guessed. Limits use UTC days and months. If the ledger cannot be read the request is refused (`BUDGET_UNAVAILABLE`).

When a limit is reached, REST calls return 402 with `code`, `period` and a plain message. A realtime session that cannot extend its reservation sends `transcription:limited`, stops accepting audio, flushes and finalizes what it already received, and saves that transcript. The WAV recording continues unaffected. `GET /ai-usage` returns spend by period and category, in-flight reservations, limits and prices.

Existing protections were reviewed and kept: concurrent realtime session limit, bounded provider queue, bounded retries with backoff, connect, finalization and request timeouts, one active full-audio job per recording, fingerprint deduplication, and no automatic paid retry after restart. New logs contain codes and counts only, never transcript text.

## Browser page

Recording history now shows **Review quality**, **Correct (rules)**, **AI correction** and **Accuracy** with a Realtime or Full audio selector. Uncertain spans and applied changes are highlighted with their reasons. **Check AI spend** in the full-audio card shows the ledger total on demand.

## Commands

```powershell
npm run typecheck
npm run lint
npm run build
npm run test:transcription-quality
npm test
npm run test:e2e
```

Set `TEST_DATABASE_URL` to an isolated migrated database ending in `_test` to include PostgreSQL cases.
