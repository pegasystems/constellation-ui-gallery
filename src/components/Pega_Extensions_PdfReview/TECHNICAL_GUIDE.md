# PDF Review and Comments — Technical Guide

**Component:** `Pega_Extensions_PdfReview` · **Version:** 5.0.4 · **Type:** Constellation DX widget (`PAGE`, `CASE`)
**Audience:** developers and Pega architects who build, configure, support or extend this widget
**Last updated:** 14 December 2026

---

## Contents

1. [Overview](#1-overview)
2. [Key concepts](#2-key-concepts)
3. [Architecture](#3-architecture)
4. [File reference](#4-file-reference)
5. [Configuration](#5-configuration)
6. [Data model](#6-data-model)
7. [Runtime flows](#7-runtime-flows)
8. [Save modes and persistence](#8-save-modes-and-persistence)
9. [Attachments](#9-attachments)
10. [The annotated PDF copy](#10-the-annotated-pdf-copy)
11. [Case eTag synchronisation](#11-case-etag-synchronisation)
12. [Permissions, authorship and locations](#12-permissions-authorship-and-locations)
13. [PDF rendering](#13-pdf-rendering)
14. [Pega APIs used](#14-pega-apis-used)
15. [Testing and validation](#15-testing-and-validation)
16. [Troubleshooting](#16-troubleshooting)
17. [Known limitations and open items](#17-known-limitations-and-open-items)
18. [Extending the component](#18-extending-the-component)

---

## 1. Overview

The widget lets reviewers work on a PDF that is attached to a Pega case:

- upload a PDF to the case;
- read it in a scrollable, zoomable viewer;
- select text and create **highlights**;
- add any number of **comments** to each highlight, as a thread;
- see the same highlights and comments again when the case is reopened, and in external PDF tools such as Acrobat.

Everything is stored on the case itself. No external storage or service is involved.

## 2. Key concepts

| Concept            | Meaning                                                                                                                                                               |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Review JSON**    | A JSON document in one case text property (for example `.PDF_JSON_1`). It is the **source of truth** for highlights and comments.                                     |
| **Original PDF**   | The PDF the user uploaded. It is attached to the case and never modified.                                                                                             |
| **Annotated copy** | A second attachment that contains the same PDF with all highlights and comments written in as standard PDF annotations. It is rebuilt after changes.                  |
| **Operation**      | A single recorded change, such as `addHighlight` or `addComment`. Changes are saved as operations and merged into the latest stored JSON, never as a blind overwrite. |
| **Tombstone**      | A deletion stamp. Deleted comments and highlights stay in the JSON, marked deleted, as an audit trail.                                                                |
| **Save mode**      | `case` saves immediately through the case's _Edit details_ action. `form` saves when the surrounding assignment form is submitted.                                    |
| **eTag**           | Pega's version marker for a case. A request made with an out-of-date eTag fails with HTTP 409.                                                                        |

## 3. Architecture

### 3.1 Layers

```
┌────────────────────────────────────────────────────────────────────┐
│ UI components            components/*  (viewer, toolbar, panel)    │
├────────────────────────────────────────────────────────────────────┤
│ Orchestration            index.tsx                                 │
├────────────────────────────────────────────────────────────────────┤
│ State hooks              useReviewStore · useReviewAttachment      │
│                          useAnnotatedPdf · usePdfDocument · useUndo│
├────────────────────────────────────────────────────────────────────┤
│ Domain logic             review-model.ts · text-lines.ts           │
│                          pdf-annotations.ts                        │
├────────────────────────────────────────────────────────────────────┤
│ Pega integration         review-persistence.ts · attachments.ts    │
│                          case-etag.ts · operator.ts                │
├────────────────────────────────────────────────────────────────────┤
│ Pega platform            PCore / PConnect · DX API v2              │
└────────────────────────────────────────────────────────────────────┘
```

### 3.2 What is stored on the case

```
Case  MYORG-MOTORINS-WORK MIC-14004
 ├── .PDF_JSON_1                     Review JSON (source of truth)
 └── Attachments (Link-Attachment → Data-WorkAttach-File)
      ├── Report.pdf                             Original PDF (never modified)
      └── Report - annotated 2026-12-14 05.33.43.pdf   Annotated copy (latest only)
```

### 3.3 End-to-end change flow

```
 User selects text ──► "Highlight" ──► types comment ──► "Add comment"
                                   │
                                   ▼
 ① useReviewStore records the operation and shows it at once
                                   │
                                   ▼
 ② review-persistence: read latest JSON → apply operations → save
    (case mode: getCaseEditLock + updateCaseEditFieldsData)
                                   │
                                   ▼
 ③ case-etag: give the open assignment the case's new eTag
                                   │
                                   ▼  (1.5 s after the last change)
 ④ useAnnotatedPdf: write annotations with pdf-lib → upload → link
    → record the new copy in the JSON → delete the old copy
    (each step followed by an eTag sync)
```

## 4. File reference

### 4.1 Entry point and configuration

| File                                    | Responsibility                                                                                                          |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `config.json`                           | Component metadata and the settings shown in App Studio.                                                                |
| `index.tsx`                             | Main component. Reads props and PConnect, resolves the case ID and context, chooses the save mode, and wires all hooks. |
| `localizations.json`, `localization.ts` | UI strings; translated with `getPConnect().getLocalizedValue()`. `{0}`, `{1}` placeholders are supported.               |
| `styles.ts`                             | Styled-components for the layout.                                                                                       |

### 4.2 Domain logic

| File                 | Responsibility                                                                                                                                                         |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `review-model.ts`    | Review JSON types, parsing and validation (`parseReview`), operations (`applyOperations`), fingerprints, permission checks (`canModifyComment`, `canRemoveHighlight`). |
| `text-lines.ts`      | Derives line numbers from PDF.js text positions, independent of zoom.                                                                                                  |
| `pdf-annotations.ts` | Reads and writes highlights and comments as standard PDF annotations with **pdf-lib**. Loaded on demand.                                                               |
| `operator.ts`        | Returns the signed-in operator from `PCore.getEnvironmentInfo()`.                                                                                                      |

### 4.3 Pega integration

| File                    | Responsibility                                                                                         |
| ----------------------- | ------------------------------------------------------------------------------------------------------ |
| `review-persistence.ts` | Writes the review JSON to the case in `case` or `form` mode, with conflict retry.                      |
| `attachments.ts`        | Lists, downloads, uploads, links and deletes case attachments; chooses which attachment a review uses. |
| `case-etag.ts`          | After each case write, stores the case's latest eTag so an open assignment can still be submitted.     |

### 4.4 Hooks

| Hook                  | Responsibility                                                                                     |
| --------------------- | -------------------------------------------------------------------------------------------------- |
| `useReviewStore`      | Holds the review: last saved JSON plus pending operations. Saves one batch at a time.              |
| `useReviewAttachment` | Selects the PDF to show, binds an unbound review to its PDF, handles upload and replacement.       |
| `useCaseAttachments`  | Loads the attachment list (`useCaseAttachments`) and the bytes of one PDF (`usePdfBytes`).         |
| `useAnnotatedPdf`     | Keeps the annotated copy up to date and deletes replaced copies.                                   |
| `usePdfDocument`      | Opens PDF bytes with PDF.js and reads annotations already in the file.                             |
| `useTextSelection`    | Turns a browser text selection inside a page into a pending highlight (mouse, touch and keyboard). |
| `useUndo`             | Undo for the current operator's own actions in this session (last 20).                             |

### 4.5 UI components (`components/`)

| Component            | Responsibility                                                  |
| -------------------- | --------------------------------------------------------------- |
| `PdfViewer.tsx`      | Scrollable page list; renders only pages near the visible area. |
| `PdfPage.tsx`        | One page: canvas, text layer and highlight overlay.             |
| `ViewerToolbar.tsx`  | Page navigation, zoom, fit-to-width.                            |
| `ReviewPanel.tsx`    | Comment threads, drafts, edit/delete, review history.           |
| `ReviewMessages.tsx` | Status, save errors, warnings and confirmations.                |

### 4.6 Tests and demos

`*.test.ts(x)` are Jest tests. `demo.stories.tsx` is the Storybook demo with a mocked PCore. `Docs.mdx` holds the user-facing documentation shown in Storybook.

## 5. Configuration

### 5.1 App Studio settings (`config.json`)

| Setting                        | Prop                  | Default      | Notes                                                                                    |
| ------------------------------ | --------------------- | ------------ | ---------------------------------------------------------------------------------------- |
| Widget title                   | `title`               | `PDF review` |                                                                                          |
| Annotations JSON text property | `annotationsProperty` | —            | **Required.** A Paragraph or long Text case property. Without it the widget cannot save. |
| PDF attachment category        | `attachmentCategory`  | `PDFReview`  | The category must exist in Pega. The Motor Insurance Claim application uses `File`.      |
| Disable review editing         | `disableEditing`      | `false`      | Makes the widget read-only.                                                              |
| Save review changes            | `saveMode`            | `case`       | `case` or `form`. See [section 8](#8-save-modes-and-persistence).                        |

### 5.2 Setup checklist

1. Create a Paragraph (or long Text) property on the case type, for example `PDF_JSON_1`. Allow roughly 200–400 characters per highlight plus its comments.
2. Add the widget to the case page (Details tab or utilities) or to an assignment view.
3. Set the annotations property and the attachment category.
4. For `case` mode:
   - add the annotations property to the **Edit details** view (`pyUpdateCaseDetails`);
   - make sure reviewers may run Edit details on the case.
5. Run a case, upload a PDF, highlight text, add a comment, reload the case and confirm that everything is still there.

### 5.3 How the property reference is resolved

Pega resolves PROPERTY settings to their **values** before passing props. To write back, `index.tsx` reads the raw configuration (`getRawConfigProps().annotationsProperty`, for example `@P .PDF_JSON_1`) and converts it with `toPropertyKey()`:

- `@P .Prop` or `.Prop` → `.Prop`
- `Prop` (no dot) → key-mapped with `getMappedKey()` for Launchpad.

Only case properties and properties of embedded pages are supported. List references such as `.List(1).Prop` are rejected.

## 6. Data model

### 6.1 Review JSON

```json
{
  "version": 1,
  "attachmentId": "LINK-ATTACHMENT MYORG-MOTORINS-WORK MIC-14004!20261214T053247.833 GMT",
  "fileName": "Report.pdf",
  "highlights": [
    {
      "id": "a4f891e6-…",
      "page": 1,
      "text": "Customer Support Implementation Guide",
      "boxes": [{ "left": 0.0944, "top": 0.0954, "width": 0.3608, "height": 0.0164 }],
      "createdBy": { "id": "operator@example.com", "name": "Operator Name" },
      "createdAt": "2026-12-14T05:33:34.483Z",
      "location": { "page": 1, "startLine": 3, "endLine": 3 },
      "comments": [
        {
          "id": "ed67118b-…",
          "body": "Please verify this heading.",
          "createdAt": "2026-12-14T05:33:41.466Z",
          "author": { "id": "operator@example.com", "name": "Operator Name" },
          "location": { "page": 1, "startLine": 3, "endLine": 3 }
        }
      ]
    }
  ],
  "annotated": {
    "attachmentId": "LINK-ATTACHMENT MYORG-MOTORINS-WORK MIC-14004!20261214T053346.451 GMT",
    "fingerprint": "…",
    "at": "2026-12-14T05:33:43.000Z"
  },
  "archive": []
}
```

| Field                | Meaning                                                                                                    |
| -------------------- | ---------------------------------------------------------------------------------------------------------- |
| `attachmentId`       | The **original** PDF. It identifies the review and does not change when a new annotated copy is saved.     |
| `boxes`              | Highlight rectangles as **fractions of the page** (0–1, top-left origin), so they are independent of zoom. |
| `location`           | Page and first/last line number of the highlighted text.                                                   |
| `annotated`          | The current annotated copy and a fingerprint of the content it contains.                                   |
| `archive`            | Reviews of PDFs that were replaced by a new upload. Shown read-only under _Review history_.                |
| `edited`, `deletion` | Optional stamps `{ by, at }` for edits and deletions.                                                      |

Unknown fields and highlight entries that this version cannot read are **kept and written back unchanged**, so older or newer versions never lose data.

### 6.2 Operations

All changes go through `applyOperation()` in `review-model.ts`:

| Operation             | Purpose                                                                          |
| --------------------- | -------------------------------------------------------------------------------- |
| `bindDocument`        | Links a review that has no attachment ID to the PDF it is shown with.            |
| `replaceDocument`     | Starts a review on a newly uploaded PDF; the previous review moves to `archive`. |
| `setAnnotatedFile`    | Records the latest annotated copy.                                               |
| `addHighlight`        | Adds a highlight.                                                                |
| `addComment`          | Adds a comment to a highlight.                                                   |
| `editComment`         | Changes a comment's text; records editor and time.                               |
| `setCommentDeleted`   | Deletes or restores a comment (tombstone).                                       |
| `setHighlightDeleted` | Removes or restores a highlight (tombstone).                                     |

### 6.3 Data protection rules

1. **Unreadable data is never overwritten.** If `parseReview()` reports the stored JSON as invalid (for example truncated by the property length), the widget becomes read-only and shows an error.
2. **Merge, never overwrite.** Before every save the latest stored JSON is read, and the pending operations — plus those already saved in this session — are re-applied. Operations are idempotent and merge by ID, so retries and concurrent reviewers do not lose each other's work.
3. **Last writer wins by timestamp.** Edits and deletions carry a timestamp. Replaying an older operation never undoes a newer one.
4. **Nothing is physically removed.** Deletions are tombstones and remain as an audit trail.

## 7. Runtime flows

### 7.1 Opening a case

1. `index.tsx` reads the case ID (`CASE_INFO.CASE_INFO_ID`), the context name and the stored JSON.
2. `useReviewStore` parses the JSON (`empty`, `valid` or `invalid`).
3. `useReviewAttachment` lists the case attachments and picks the PDF (see [9.2](#92-choosing-the-pdf-to-show)).
4. `usePdfBytes` downloads it; `usePdfDocument` opens it with PDF.js and reads annotations already in the file.
5. Highlights from the JSON and from the file are merged by ID (`mergeEmbedded`), so nothing appears twice.

### 7.2 Uploading a PDF

1. The user chooses a file. Non-PDF files are rejected.
2. If a review already exists, the user must confirm the replacement.
3. `uploadPdf()`:
   - `uploadAttachment()` uploads the file and returns a temporary ID;
   - `linkAttachmentsToCase()` links it to the case as a `File` attachment;
   - the case eTag is synchronised;
   - the attachment list is read again to find the permanent `LINK-ATTACHMENT …` ID.
4. A `replaceDocument` operation starts the review on the new PDF and archives the old one.

### 7.3 Adding a highlight or comment

1. `useTextSelection` turns the selection into page-relative boxes and shows _Highlight / Cancel_.
2. _Highlight_ dispatches `addHighlight`; _Add comment_ dispatches `addComment`.
3. `useReviewStore` shows the change immediately and saves it (see [section 8](#8-save-modes-and-persistence)).
4. 1.5 seconds after the last change, `useAnnotatedPdf` rebuilds the annotated copy (see [section 10](#10-the-annotated-pdf-copy)).

### 7.4 Undo

`useUndo` keeps the last 20 actions of the current operator. Undo dispatches the **inverse operation** with a new timestamp, so it is saved and merged like any other change.

## 8. Save modes and persistence

### 8.1 `case` mode (default)

Implemented by `createCasePersistence()`:

```
getCaseEditLock(caseKey, context)     → eTag + current case content
read latest JSON from the response    (fallback: client store)
transform(latest)                     → re-apply operations
updateCaseEditFieldsData(caseKey, { [caseKey]: { PDF_JSON_1: json } }, eTag, context)
on HTTP 409/412                       → retry, up to 3 attempts
syncCaseEtag(...)                     → keep open assignments valid
updateFieldValue(..., { removePropertyFromChangedList, skipDirtyValidation })
```

- This is the same mechanism the Kanban board and Gantt chart widgets use.
- It works anywhere, including the case **Details** tab.
- **Requirement:** the annotations property must be in the Edit details view, and the operator must be allowed to run Edit details. If Edit details is not among the case's available actions, the widget is read-only.

### 8.2 `form` mode

Implemented by `createFormPersistence()`. The value is put in the client store with `updateFieldValue()` and reaches the server only when the **surrounding assignment form** is submitted.

- Use it only when the widget is placed **inside** an assignment view.
- Replaced annotated copies are not deleted in this mode, because the review is not on the server until submit.

### 8.3 Choosing a mode

| Widget placement             | Recommended mode |
| ---------------------------- | ---------------- |
| Case Details tab / case page | `case`           |
| Inside an assignment form    | `form`           |

## 9. Attachments

### 9.1 How attachments are created

- Files are uploaded with `uploadAttachment()` and linked with `linkAttachmentsToCase()` as `type: 'File'`, `fileType: 'PDF'`, in the configured category.
- Pega stores them as **Link-Attachment** records pointing to **Data-WorkAttach-File** instances. The ID returned to the widget is the link ID, for example `LINK-ATTACHMENT MYORG-MOTORINS-WORK MIC-14004!20261214T053247.833 GMT`.
- Pega appends the extension to the name, so the widget sends the name without `.pdf`.
- Reviews saved by older versions may contain the **temporary** upload ID (a UUID). The widget then finds the attachment by file name instead.

To find the records on the server, filter Data-WorkAttach-File by `pxRefObjectKey` = the case key, or open the Link-Attachment and follow `pxLinkedRefTo`.

### 9.2 Choosing the PDF to show

`selectAttachment()` returns one of:

| Result      | When                                                                                           | Shown                    |
| ----------- | ---------------------------------------------------------------------------------------------- | ------------------------ |
| `match`     | The review names an attachment that exists (or a unique file-name match for an old upload ID). | That PDF                 |
| `missing`   | The review names an attachment that no longer exists.                                          | Nothing; comments listed |
| `unbound`   | The review names no attachment; the newest PDF in the category is used and bound.              | Newest PDF               |
| `ambiguous` | The review has highlights but no attachment, and several PDFs are candidates.                  | Nothing                  |
| `none`      | No PDF available.                                                                              | Upload prompt            |

If an annotated copy exists, it is shown instead of the original. Highlights are never drawn on a PDF they do not belong to.

## 10. The annotated PDF copy

`useAnnotatedPdf` keeps a copy of the PDF on the case that contains the whole review as standard annotations.

| Step | Action                                                                                        |
| ---- | --------------------------------------------------------------------------------------------- |
| 1    | Wait 1.5 s after the last change, so a burst of comments produces one file.                   |
| 2    | Write annotations with pdf-lib (`writeAnnotations`).                                          |
| 3    | Upload and link the file as `<name> - annotated <date time>.pdf`.                             |
| 4    | Record it in the JSON with `setAnnotatedFile` (including a content fingerprint).              |
| 5    | Delete the previous copy, only after the saved JSON refers to the new one (`case` mode only). |

**Annotation format** (`pdf-annotations.ts`), compatible with Acrobat:

- a highlight is a `/Highlight` annotation with `/QuadPoints` over the text;
- the first comment by the highlight's creator is its `/Contents`; other comments are `/Text` replies (`/IRT`);
- `/T` holds the author's operator ID and `/Subj` the page and line;
- private keys `PegaReviewHighlight` and `PegaReviewComment` hold the complete entries, so IDs and metadata survive a round trip;
- annotations from other tools (without these keys) are shown read-only and never changed.

**Behaviour to be aware of:**

- The JSON is always saved first. If building the copy fails, no data is lost: the copy is out of date until the next attempt, which also happens when the case is opened again. The widget offers _Retry_.
- Encrypted PDFs cannot be annotated; their review is saved in the case only.
- Annotating a digitally signed PDF invalidates the signature **in the copy only**.
- The browser warns before closing the tab while a save is in progress.

## 11. Case eTag synchronisation

### 11.1 The problem

Every write the widget makes (link attachment, save JSON, delete old copy) creates a new case version on the server. An **assignment open in the same case view** still holds the eTag it was loaded with. Its next refresh or submit therefore fails with:

> HTTP 409 — "Another requestor has updated the Case since it was last read. Please refresh the form and resubmit your changes."

This was reproduced on case MIC-14004 (Motor Insurance Claim, _Fetch Policy Details_).

### 11.2 The fix — `case-etag.ts`

`syncCaseEtag(caseKey, context, etag?)` runs after each write:

1. Use the eTag from the write response, or read it with `getCaseEditLock()`.
2. Store it with `PCore.getContainerUtils().updateCaseContextEtag()` and `updateRelatedContextEtag()` on the case context (for example `app/primary_1`) and its child contexts (work area, open assignment).
3. Ignore the result of an older request if a newer one has started, so a slow response never restores an old eTag.
4. Never throw; a failure is logged to the console as `[PdfReview] Could not refresh the case eTag`.

It is called from `uploadPdf()`, `deleteAttachment()` and `createCasePersistence()`. The same approach is used by the Banner component. The fix was verified on the live server: after synchronisation the assignment submit returned **200** and the case advanced.

### 11.3 Trade-offs

- Both container functions are marked `@private` in the PCore typedefs. Retest after Pega upgrades.
- Synchronising the eTag also stops Pega from detecting a **genuine** concurrent edit by another user for that open form.

## 12. Permissions, authorship and locations

- **Operator:** read from `PCore.getEnvironmentInfo().getOperatorIdentifier()` and `getOperatorName()`. Without an operator ID the review is read-only, because every entry must record its author.
- **Comments:** only the author can edit or delete a comment. Edits keep the original author and record the editor and time.
- **Highlights:** only the creator can remove a highlight, and only while it has no comments by other reviewers.
- **Read-only cases:** Pega passes `readOnly=true` to everything in case Details. The widget ignores this and uses its own `disableEditing` setting plus the Edit details permission, so reviews stay usable in Details.
- **Line numbers** (`text-lines.ts`): text items with the same baseline form a line, numbered from the top of the page at scale 1. They do not depend on zoom. Side-by-side columns at the same height count as one line. Rotated text shows _line number unavailable_.
- **Older comments** without author or location are shown as _Unknown reviewer_ and cannot be edited.

## 13. PDF rendering

- **PDF.js** is imported on demand, so it is downloaded only when a PDF is shown.
- It first tries a **Web Worker** (worker file prepared by `scripts/prepare-pdf-worker.mjs`, because Pega's publisher only archives `.js` files). If the worker cannot start — for example because of CORS or a Content-Security-Policy that blocks `blob:` workers — it falls back to the main thread and logs `[PdfReview] PDF.js runs on the main thread`.
- Only pages near the visible area are rendered; pages that scroll away release memory.
- **pdf-lib** (for writing annotations) is also loaded on demand.

## 14. Pega APIs used

| API                                                                                                                                           | Used for                                    |
| --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| `getPConnect().getValue / getContextName / getRawConfigProps`                                                                                 | Case values, context, raw property ref      |
| `getPConnect().getActionsApi().updateFieldValue`                                                                                              | Form mode; keeping the client store in step |
| `getPConnect().getLocalizedValue`                                                                                                             | Localization                                |
| `PCore.getConstants().CASE_INFO.*`                                                                                                            | Case ID, case info, available actions       |
| `PCore.getCaseUtils()` / `getDataApiUtils()` `.getCaseEditLock`, `.updateCaseEditFieldsData`                                                  | Case-mode save                              |
| `PCore.getAttachmentUtils()` `.getCaseAttachments`, `.uploadAttachment`, `.linkAttachmentsToCase`, `.downloadAttachment`, `.deleteAttachment` | Attachments                                 |
| `PCore.getContainerUtils()` `.updateCaseContextEtag`, `.updateRelatedContextEtag`                                                             | eTag synchronisation                        |
| `PCore.getEnvironmentInfo()`                                                                                                                  | Current operator                            |

Network calls seen at runtime (DX API v2):

| Call                                            | Triggered by          |
| ----------------------------------------------- | --------------------- |
| `GET  /cases/{id}/attachments`                  | Listing attachments   |
| `POST /attachments/upload`                      | Upload (temporary ID) |
| `POST /cases/{id}/attachments`                  | Link to case          |
| `GET  /attachments/{linkId}`                    | Download PDF          |
| `DELETE /attachments/{linkId}`                  | Delete replaced copy  |
| `GET  /cases/{id}/actions/pyUpdateCaseDetails`  | Edit lock / eTag      |
| `PATCH /cases/{id}/actions/pyUpdateCaseDetails` | Save review JSON      |

## 15. Testing and validation

```bash
npx jest src/components/Pega_Extensions_PdfReview   # unit and component tests
npm run lint                                         # eslint, prettier, stylelint, tsc
npm run start                                        # Storybook (mocked PCore in demo.stories.tsx)
```

| Test file                    | Covers                                      |
| ---------------------------- | ------------------------------------------- |
| `review-persistence.test.ts` | Case/form save, conflict retry, change sets |
| `case-etag.test.ts`          | eTag synchronisation and ordering           |
| `attachments.test.ts`        | Attachment selection and upload             |
| `annotated-pdf.test.tsx`     | Annotated copy lifecycle                    |
| `pdf-annotations.test.ts`    | Annotation read/write round trip            |
| `selection-flow.test.tsx`    | Selecting text and creating highlights      |
| `demo.test.tsx`              | Component rendering and configuration       |

Every new PCore call must also be stubbed in the Storybook and Jest mocks (`as unknown as typeof PCore`).

**Manual check on a Pega server:** create a case → upload a PDF → highlight → comment → submit the open assignment (must succeed) → reopen the case (PDF, highlights and comments present) → check the clipboard property and the attachments.

## 16. Troubleshooting

| Symptom                                                                     | Likely cause                                                                          | Action                                                             |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| "Another requestor has updated the Case…" on submit                         | Widget wrote to the case while an assignment was open; old build without the eTag fix | Deploy the build containing `case-etag.ts`; refresh the form       |
| "Check that the annotations property is in the Edit details view" (400/422) | Property missing from `pyUpdateCaseDetails` view                                      | Add it to the Edit details view                                    |
| "You do not have permission to update this case" (401/403)                  | Operator may not run Edit details                                                     | Grant access or use `form` mode inside an assignment               |
| Review is read-only                                                         | No operator ID, `disableEditing`, no Edit details permission, or invalid JSON         | Check each condition; for invalid JSON check the property length   |
| "Save the case and map an annotations property before uploading"            | No case ID yet, or annotations property not configured                                | Configure the property; use the widget after case creation         |
| PDF not shown, comments listed without a document                           | The review's attachment was deleted (`missing`)                                       | Restore the attachment or upload a replacement                     |
| Annotated copy out of date / Retry shown                                    | Building or uploading the copy failed                                                 | Click Retry; check the console for `[PdfReview]`                   |
| Console: "PDF.js runs on the main thread"                                   | Worker blocked by CORS or CSP                                                         | Works anyway; allow `blob:` workers for better performance         |
| Attachment not visible in Data-WorkAttach-File                              | Searching in the wrong place, or the copy was replaced                                | Filter by `pxRefObjectKey`; only the latest annotated copy is kept |

## 17. Known limitations and open items

**Limitations**

- Only PDFs with selectable text can be highlighted. Scanned PDFs need OCR first.
- Selections cannot span pages.
- Only the latest annotated copy is kept on the case.
- Encrypted PDFs cannot carry embedded annotations.

**Open items (observed 14 Dec 2026 on MIC-14004)**

- While a comment was being typed, the annotated-copy save appeared to take focus from the comment box; only the first word was saved. Not yet confirmed.
- After a save, the page scrolled to the widget on its own, away from the open assignment.
- The eTag fix is in source but must still be built and published to the Pega server.

## 18. Extending the component

| To…                               | Change                                                                                |
| --------------------------------- | ------------------------------------------------------------------------------------- |
| Add an App Studio setting         | `config.json` (property + `defaultConfig`), props in `index.tsx`, `Docs.mdx`, stories |
| Store new data in the JSON        | Types and a new operation in `review-model.ts`; keep unknown fields intact            |
| Change how or when data is saved  | `review-persistence.ts`, `hooks/useReviewStore.ts`                                    |
| Change upload or attachment rules | `attachments.ts`, `hooks/useReviewAttachment.ts`                                      |
| Change the annotated PDF          | `pdf-annotations.ts`, `hooks/useAnnotatedPdf.ts`                                      |
| Change the UI                     | `components/*`, `styles.ts`, `localizations.json`                                     |

**Repository rules to follow** (see `AGENTS.md` and `LAUNCHPAD_VS_PLATFORM.md`):

- use `getMappedKey()` for property and rule names; never hard-code `pyID`, `pzInsKey` and similar keys;
- read case context through `PCore.getConstants().CASE_INFO.*`;
- prefer Cosmos components; do not add third-party UI libraries;
- stub every new PCore call in Storybook and tests;
- edit `src/` only, not the generated `Pega_Extensions/` or `store/` folders;
- validate with `npm run lint` and the Jest tests before publishing.
