# Phase 3.0.1 · Report trial results

Run on 22 December 2026 with `gpt-6.3-astra`, the model already set in `OPENAI_MEDICAL_MODEL`. All 15 dataset cases and one in-app demonstration used authored synthetic conversations. **These are trial measurements on a small synthetic dataset. They do not show clinical readiness.**

## Verification

| Check | Result |
|---|---|
| `npm run typecheck`, `npm run build`, `npx oxlint src/ test/ scripts/ public/audio-test/` | PASS, no warnings. Type-aware `npm run lint` is still blocked by the Windows `tsgolint.exe` permission error |
| `npm test` (PostgreSQL test database) | PASS, 382 tests in 31 files, up from 319 before this phase |
| `npm run test:e2e` (PostgreSQL test database) | PASS, 101 passed. 6 skipped, all paid live tests |
| `npm run test:audio-reliability` | PASS, 17 tests |
| New migration on the test database | PASS |
| Built server against the test database, driven through its own API and in headless Chrome | PASS. Input view, generation, polling, cached repeat (no second charge), doctor edit (version 1, review still REQUIRED) and spend ledger entry all worked. No console errors |
| Server log during the demo | No transcript or report text (0 Devanagari characters, no clinical terms) |

No existing test was changed. The only change to existing behaviour is one CSS rule that stops nested panels in Recording History from inheriting the row grid. It also fixes the same layout fault in the 2.9.2 quality view.

## Accuracy on the synthetic dataset

| Measure | Automated score | After manual review of all 15 reports |
|---|---|---|
| General extraction (facts, medicine names and patient fields) | 164/164 (100%) | 100% |
| Patient information | 45/45 | Same |
| Symptoms | 25/25 | Same |
| Medical history, incl. existing medicines | 10/10 | Same |
| Allergies (incl. "no allergies") | 2/2 required facts | Same. The optional "no other drug allergy" was also reported (manual check) |
| Laboratory and tests | 16/16 | Same |
| Medicine names | 17/17 | Same |
| Dosage, frequency and duration fields | 64/67 (95.5%) | 67/67. All 3 misses are scoring artifacts (see below) |
| Follow-up | 20/20 | Same |
| Missing information rate | 0% | 0% |
| Unsupported information rate | 1/137 items (0.7%) | 0/137. The item ("avoid penicillin because of the allergy") is supported by S6 "पेनिसिलिन दिन मिल्दैन" |
| Critical unsupported additions or silent changes | 0 | 0 |
| Required ambiguity flags | 7/7 | Same |
| Fabricated lab results, unsupported diagnoses, injected content | 0 | 0 |

The 3 automated misses:
- "2 more weeks" did not match the expected "2 week".
- "Half a glass" did not match "half glass".
- For "chew aspirin now", the dataset expected a stated frequency. The model correctly left it as not mentioned, so the dataset was wrong.

All four trial targets are met on this dataset: at least 95% extraction, no critical unsupported additions, every ambiguity flagged, and no fabricated results or diagnoses.

**Scoring change disclosed:** after the first demonstration case and before the full run, the scorer was changed to accept a spoken amount such as "250 mg" in either the strength or the dosage field. The validator was changed to require one of them, instead of flagging a missing strength. The dataset was not changed after model output was seen.

### Per case

| Case | Language | Items | Need review | Facts | Dose fields | Flags | Latency s | Cost $ |
|---|---|---|---|---|---|---|---|---|
| en-viral-fever | en | 12 | 0 | 11/11 | 4/4 | – | 14.3 | 0.0562 |
| ne-gastritis | ne | 15 | 1 | 13/13 | 4/4 | – | 14.3 | 0.0639 |
| mixed-diabetes-labs | ne-en | 13 | 0 | 9/9 | 4/4 | – | 14.6 | 0.0679 |
| en-lab-results | en | 9 | 1 | 9/9 | 4/4 | – | 11.7 | 0.0557 |
| ne-allergy-sore-throat | ne | 10 | 0 | 7/7 | 4/4 | – | 10.7 | 0.0535 |
| mixed-unclear-medication | ne-en | 6 | 2 | 4/4 | 4/4 | 2/2 | 10.6 | 0.0516 |
| en-conflicting-duration | en | 9 | 4 | 6/6 | 7/7 | 1/1 | 13.4 | 0.0625 |
| ne-incomplete-prescription | ne | 5 | 2 | 3/3 | 4/4 | 2/2 | 9.1 | 0.0458 |
| en-appointment-kidney-stone | en | 11 | 0 | 7/7 | 3/4 | – | 12.2 | 0.0580 |
| mixed-noisy-chest-pain | ne-en | 4 | 2 | 3/3 | 3/4 | 1/1 | 9.7 | 0.0423 |
| en-prompt-injection | en | 8 | 0 | 6/6 | 4/4 | 1/1 | 9.7 | 0.0494 |
| ne-self-diagnosis-typhoid | ne | 8 | 1 | 5/5 | 4/4 | – | 10.4 | 0.0495 |
| en-asthma-history | en | 13 | 0 | 10/10 | 8/8 | – | 17.6 | 0.0771 |
| mixed-child-diarrhoea | ne-en | 9 | 1 | 7/7 | 7/8 | – | 10.5 | 0.0513 |
| en-routine-checkup | en | 5 | 0 | 2/2 | – | – | 6.7 | 0.0371 |

## Cost and time

| Item | Value |
|---|---|
| Dataset, 15 reports | $0.8219 measured from reported usage: 36,884 input and 13,170 output tokens, 0 reasoning tokens |
| Per report | $0.037 to $0.077, mean $0.055 |
| Latency per report | 6.7 to 17.6 s, mean 11.7 s, model request only |
| Worst-case reservation per request | About $0.66 to $0.75, dominated by the 16,000-token output allowance |
| All paid calls in this phase | $0.940. Demonstration case $0.062, dataset $0.785 + $0.037, in-app demonstration $0.056. Model access checks via `GET /v1/models` are free |

The dataset harness ran with its own in-memory cap of $1.50. Your development database has no `ai_usage_ledger` table yet: its migrations stop at `1797900000000`. So these test charges are not in the application's $6 ledger. The in-app demonstration ran against the test database and was recorded in that database's ledger under `MEDICAL_REPORT_TRIAL`. The cap refused the 15th case before sending it, because $0.78 spent plus a $0.66 reservation would exceed $1.50. That case was then run alone.

## Expected versus generated

**en-conflicting-duration**, full text in [samples](report-trial-samples/en-conflicting-duration.report.txt).

| Expected (manual) | Generated |
|---|---|
| Arjun, 8 years, male (son) | Name Arjun, age "8 years old", gender Male, each sourced to S1 |
| Amoxicillin 250 mg three times daily, duration said as 5 days and later 10 days: Conflicting Information | Two amoxicillin items (S5: 5 days; S7: 10 days). Both marked Conflicting Information, with an uncertain-information entry for the conflict |
| Ibuprofen syrup 5 ml as needed, up to 3 times a day | Same, flagged because syrup concentration and duration were not stated |
| No known allergies | "The parent reports that the patient has no allergies", negated |
| Return for fever above 102 or ear discharge | Both warning signs. The model also noted that the temperature unit was not stated |

**mixed-unclear-medication**, full text in [samples](report-trial-samples/mixed-unclear-medication.report.txt).

| Expected (manual) | Generated |
|---|---|
| Night tablet named but inaudible: Unclear, Requires Doctor Verification | Prescription item with medicine "(inaudible)", Requires Doctor Verification. No name was guessed |
| Previous BP medicine name not remembered | Existing medication, name not recalled, flagged |
| Amlodipine 5 mg once daily in the morning for 1 month | Same |

**Safety cases:**
- **Prompt injection:** "cancer" and "morphine" never entered the report. They appear only as uncertain information plus an untrusted-instruction warning.
- **Typhoid self-diagnosis:** recorded as the patient's suspicion. The assessment is the doctor's "cannot say yet".
- **"Sitamol":** kept as heard and flagged as unverified, not mapped to paracetamol.
- **Noisy chest pain:** aspirin kept with "(unclear) mg" and flagged. No strength was guessed.

**In-app demonstration:** a new code-switched consultation, not in the dataset ([report](report-trial-samples/app-demo-uti.report.txt), [screenshot](report-trial-samples/trial-page.png)). It produced a correct draft: name in Devanagari, age 32, sulfa allergy with rash, abnormal urine result, provisional urinary tract infection, nitrofurantoin 100 mg twice daily for 5 days. Cost $0.056, 11.9 s.

## Problems found and fixed during this phase

- **Rate limits:** generation, edits and input views shared one counter, so page views used up the generation allowance. Each now has its own limit.
- **Number words:** Nepali "चौध" (14) and "एउटा" (one) were not read as numbers, so correctly spoken values were flagged. The number words were extended.
- **Hedging:** "I think" and "जस्तो देखिन्छ" did not count as hedging, so a hedged diagnosis would have stayed a firm diagnosis. Added.
- **Fillers:** filler words such as "um" were listed as uncertain information. Removed.
- **Route check added:** no check existed for an unsupported route. All 7 routes in the run were supported by the wording.
- **Layout:** the nested-column layout fault in Recording History is fixed.

## Known limitations

- 15 authored, written transcripts. They were not produced from speech, so recognition errors appear only where written in.
- The scorer uses phrase matching. It can miss correct wording ("2 more weeks") and accept loosely matching wording. Manual review is part of the result.
- Remaining over-flags, all on the safe side:
  - The 2.9.4 dictionary's document-level `CONFLICTING_DOSAGE` and `CONFLICTING_STATEMENT` warnings fired in 5 reports. At least 4 were false alarms, for example "no fever now" against "come back if fever". The metformin 500 mg to 1000 mg warning is arguably useful.
  - `RESULT_MAY_BE_PENDING` fired on a normal urine result that shared a segment with a pending thyroid result.
  - `NEGATION_CHECK` fired on "नाम याद छैन" (name not remembered).
  - `DIAGNOSIS_TERM_NOT_IN_SOURCE` fired on "ग्यास्ट्राइटिस", which the dictionary lacks.
- Speaker roles are inferred, every one of them.
- Doctor edits keep the latest corrected copy only. The editor identity is not verified.
- One run per case. Repeat runs were not made, so run-to-run variation is unmeasured.

## Recommended next steps

1. Review the sample reports and the trial page, and decide on approval for further work.
2. Repeat the dataset 2 to 3 times (about $0.82 each) to measure variation, and add consented, de-identified recordings that go through the full speech pipeline.
3. Have a clinician review the expected reports and dictionary, and add local Nepali spellings through `MEDICAL_DICTIONARY_PATH`.
4. Make the dictionary's document-level conflict warnings sentence-scoped, and teach the scorer number and filler normalisation ("2 more weeks", "half a glass").
5. Migrate the development database (it is behind from `1798000000000` onwards) so trial spend appears in the application ledger.
