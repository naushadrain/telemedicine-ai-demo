# Phase 2.9.5 · Clinical report review

## Try the review workflow

Use **synthetic data only** in [Recording history](http://127.0.0.1:3000/audio-test/). Open **View Medical Report** on a completed trial or saved live draft. The local profile simulates a doctor. Its approvals have their own history and cannot approve a production report.

1. In **Overview**, compare English findings with the original multilingual evidence. Labels identify AI and doctor values. Blank sections and fields show “Not documented”. The original AI generation details and JSON remain available separately.
2. Use **Edit Report** and the section selector to add or correct entries. Use **Medication history** for existing medicines and **Prescription draft** for proposed new instructions. Enter laboratory requests separately from results. Follow-up dates use the calendar selector. **Save Draft** accepts incomplete reports.
3. Open **Review Alerts**. Expand the evidence to read the original words and any available translation. **Play from** seeks to the source timestamp using the existing authorized recording playback service. Playback needs accessible audio. A missing link or unavailable file never confirms an alert.
4. Confirm a finding with a note, document a dismissal, or correct the related section with a note. Different source segments have independent decisions. Complete or remove a proposed medicine missing a name, dosage or frequency. AI diagnoses and new medicines require verification. Optional sections may remain blank.
5. **Approve Report** shows the report for final reading and requires an explicit attestation. Critical alerts and empty clinical reports block approval on the server. Approval records the reviewer and time. No medicine is issued or sent.
6. **Create Revision** saves a new unapproved version. **Review History** shows prior snapshots, authors, changes and decisions. **Version History** refers to AI generations. The earlier corrected-copy feature and AI exports remain separate from the reviewed document.

[Report overview](clinical-review/overview.png) · [Prescription editor](clinical-review/editor.png) · [Review alerts](clinical-review/alerts.png) · [Phone layout](clinical-review/phone.png)

## Access and storage

Install the project dependencies and run `npm run migration:run` against the target PostgreSQL database. Migration `1798700000000-ClinicalReview` adds `clinical_report_versions`. The original generation and transcript records remain intact. Every save, decision and approval inserts a new snapshot with a source version, audit details and identity kind. The database rejects row updates and deletes and prevents deleting linked sources. The down migration refuses to drop a populated history. Align archival and retention policies with these restrictions before deployment. Access checks still honor live draft expiration.

The existing development page accepts a signed recording profile on loopback. Production API clients must supply a bearer token from an external identity provider. Set these server variables from the provider.

| Variable | Expected value |
| --- | --- |
| `CLINICAL_TOKEN_ISSUER` | Trusted JWT issuer |
| `CLINICAL_TOKEN_AUDIENCE` | Report API audience |
| `CLINICAL_TOKEN_PUBLIC_KEY` | RS256 public verification key in SPKI PEM format, with real or escaped newlines |

Tokens must include `role=DOCTOR`, a UUID subject, issue and expiry times, and matching issuer and audience. Tokens older than 15 minutes are rejected. The subject must own every linked recording and be assigned to the consultation. Live reports must match its patient. Missing production configuration denies access. The demo does not provision clinician accounts, provide a production sign-in page or expose the local playback route in production.

## Clinical API

Use a saved report UUID or trial UUID for `:id`. All routes require access to the report.

| Method and path | Purpose |
| --- | --- |
| GET `/api/clinical-reports/:id` | Current sections, row IDs, columns, evidence, warnings, generation and review states. Use `?summary=true` for status only. |
| PATCH `/api/clinical-reports/:id` | Save a nonempty array of `changes`. |
| GET `/api/clinical-reports/:id/warnings` | Grouped issues, decisions and source evidence. |
| PATCH `/api/clinical-reports/:id/warnings/:warningId` | Supply `decision` and a nonblank `note`. Only `CORRECT` takes and requires `changes`. Other decisions are `CONFIRM` and `DISMISS`. |
| POST `/api/clinical-reports/:id/approve` | Supply `reviewed: true` after explicit review. |
| GET `/api/clinical-reports/:id/versions?page=1` | Up to ten saved revisions, newest first, with `hasMore`. |

Each write requires the latest `sourceVersion`, `reportVersion` and a new UUID v4 `requestId`. Retry the identical request with the same ID if the response is lost. A conflicting write returns 409. Reload and reconcile changes before retrying. A database transaction locks the generation and checks authorization, version and warnings before inserting the revision.

Example draft change using synthetic data

```json
{
  "requestId": "3827d534-8660-4371-a5c2-26fd104b4776",
  "reportVersion": 0,
  "sourceVersion": 1,
  "changes": [
    { "section": "patientInformation", "id": "patientInformation-0", "fields": { "occupation": "Teacher" } },
    { "section": "followUp", "fields": { "date": "2027-01-22", "instructions": "Return for review." } }
  ]
}
```

Omit the row ID to add an entry. Supply an existing ID and `remove: true` to remove a row, or an empty string to clear a field. The patient information row stays in place. Editing a reviewed section can reopen warnings. A new generation starts a fresh review. The review state is `DRAFT`, `REVIEW_REQUIRED` or `APPROVED`, independent of generation status.

## Verification and limits

Run `npm test` and `npm run typecheck`. For integration tests point both database URL variables at an isolated, migrated test database, set `DASHBOARD_BROWSER=yes` with Chrome installed and run `npm run test:e2e -- --no-file-parallelism --testTimeout=20000`. The browser and API fixtures use synthetic data. The live provider suites have separate opt-ins.

Evidence recovery is deliberately narrow. An independently clear affirmative symptom sentence can survive an unclear neighboring sentence. Ambiguous medication names, doses and uncertain translations still need source review. These tests exercise software behavior and do not establish clinical accuracy in real consultations.
