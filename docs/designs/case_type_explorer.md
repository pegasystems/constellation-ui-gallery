# Case Type Explorer: architecture map for Pega architects

- **Author:** Anbu Malligarjun.Sri
- **Date:** 2026-12-13
- **Status:** Implemented; under independent review
- **Code:** `src/components/Pega_Extensions_CaseTypeExplorer/`

This document is the single source of truth for the widget. Change it first, then the code.

## 1. Problem

A Pega architect who joins an application spends hours in the studio working out how a case type
is built: which stages it has, which flows, views, data transforms, activities and data pages it
uses, and where to make a change. The widget shows that structure on one screen, explains each part
in plain language, and takes the architect to the rule in Pega.

### Users

Pega architects and developers. They are not business users: see the risk in section 9.

### Success measures

1. Without opening the studio, an architect can name a case type's stages and the number of
   rules of each type.
2. From the widget, an architect reaches any listed rule in Pega in two actions or fewer:
   Open, then paste in the studio search.
3. The widget works unchanged for any case type whose rules the inventory data page returns.

## 2. Goals and non-goals

**Goals**

- G1. A diagram of the case type: the application and its version, the case type, its lifecycle
  stages, and its rules grouped into layers.
- G2. Plain-language summaries of the case type and of every rule, built from data, for any case
  type.
- G3. An Open action for every rule, plus copying the rule name and instance key.
- G4. Optional AI summaries, produced inside Pega and never sent elsewhere by the widget.
- G5. Keep every feature that existed before this change (listed in section 8).
- G6. Explain every failure with its cause and a way forward.

**Non-goals**

- Rule-to-rule dependency edges. The inventory has no reference data, and the widget does not guess.
- Editing rules from the widget.
- Steps inside stages. caseInfo has no steps; the inventory has no step data.
- Calling an AI service from the browser.

## 3. Data sources

| Source                                                                      | What it gives                                                                                                                                                                                                          | How it is read                                                                                                                 |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Rule inventory data page (setting `rulePage`, default `D_CaseTypeExplorer`) | One row per rule instance: `pyClass` (rule type), `pyClassName` (applies to), `pyRuleName`, `pzInsKey`; optionally `pyRuleSet`, `pyRuleSetVersion`, `pxUpdateOperator`, `pxUpdateDateTime`, `pyDescription`, `pyUsage` | `PCore.getDataApiUtils().getData`, then `PCore.getDataPageUtils().getPageDataAsync` if that fails; name through `getMappedKey` |
| Case context                                                                | Class, case type name, stages, current stage                                                                                                                                                                           | `pConnect.getValue(PCore.getConstants().CASE_INFO.*)`                                                                          |
| Environment                                                                 | Application label, name and version, built-on applications, case type list                                                                                                                                             | `PCore.getEnvironmentInfo()`                                                                                                   |
| Rule XML files (optional import)                                            | Rule instances with ruleset and version                                                                                                                                                                                | `DOMParser` in the browser                                                                                                     |
| AI summary data page (setting `summaryPage`, optional)                      | One `Summary` text for one rule                                                                                                                                                                                        | `getPageDataAsync(page, context, { RuleKey })`                                                                                 |

Rows that share rule type, class and name are grouped into one rule with several **instances**.
An instance can be a ruleset version, a circumstanced variant, or a private copy. The inventory
cannot tell these apart unless the report returns the ruleset columns, so the widget does not
claim which instance runs.

## 4. Diagram

Top to bottom: application node, case type node, lifecycle lane (primary stages in order,
alternate stages below, current stage filled, completed stages ticked), layer panels (Process,
Experience, Communication, Decisions, Integration & automation, Data model, Other rules).

- Every rule type is placed in a layer from a fixed table. Unknown types fall back by prefix, then
  to Other rules, so nothing is hidden.
- Solid lines come from data. Dashed lines describe how Pega connects layers and are labelled as
  platform behaviour.
- Layout is fixed and grid-based, so it never crosses edges and is testable. Height `auto` fits the
  width and grows to the diagram.
- Table view shows the same content as accessible tables, and is the fallback if drawing fails.

## 5. Summaries from data (G2)

Built in `summary.ts` from the inventory, the stages and the application. No AI, no network.

- **Case type:** class, application and version; primary stages in order; alternate stages; then one
  sentence each for user work (flows, flow actions, views), business logic, automation, data model
  and communication, including only the rule types that exist; a warning when rules have several
  instances.
- **Rule:** the rule type in the singular and the name in words; what that rule type is for (a
  fixed sentence per type, with a fallback for unknown types); the rule's own Pega description when
  the report supplies one; the stage its name matches, for flows; rules of other types with the same
  name; the number of instances.
- **Names in words:** split on underscores and case changes; drop a known developer prefix (`ACT_`,
  `DT_`, `D_`, `WR_` and similar) and an application suffix. The suffix is learnt from the data:
  a last name part of 2 to 5 letters that at least three rules in the class share.

Limit: these summaries say what a rule is for and how it connects, not what its code does. That
needs the rule's content, which is what the optional AI summary is for.

## 6. Open (G3)

### Evidence from the target server (Pega Infinity 26.1, 2026-12-13)

| Attempt                                                                                                      | Result                                                                                              |
| ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| `…/!STANDARD?pyActivity=%40baseclass.doUIAction&action=openWorkByHandle&key=<pzInsKey>` (App Studio session) | "A processing error has occurred". The server rewrote the URL to an encrypted `pzuiactionrrr` form. |
| The same link in a session already running Infinity Studio                                                   | Same error                                                                                          |
| `pega.desktop.openWorkByHandle(<pzInsKey>)` called in App Studio                                             | Error for an activity and for a view                                                                |
| The same call in Infinity Studio                                                                             | No visible result                                                                                   |
| `…/app/<app>/!<session>?portal=Developer`                                                                    | Opens Infinity Studio, which has a rule search                                                      |

`pega.desktop` is an internal studio API, not a public DX API, so the widget does not call it.

### Behaviour

1. Copy the rule name to the clipboard.
2. Build the link from the template setting `openRuleUrl`. Default:
   `{app}/!CaseTypeExplorer?portal=Developer`, which opens Infinity Studio in its own session and
   does not replace a studio the user already has open.
   Tokens: `{app}` (the path up to and including `/app/<application>` of the current page),
   `{key}`, `{name}`, `{type}`, `{class}`, each URL-encoded.
3. Refuse any result that is not `http(s)` on the current origin, and any link that needs `{app}`
   or `{key}` when it is unknown.
4. Open the link in a named tab; detect a blocked pop-up.
5. Tell the user, next to the button, what happened and that the name is ready to paste.

The setting `none` hides Open. A server that accepts a direct link can set a template with `{key}`;
the message then says the rule is opening.

### Conflict with repository rule

`AGENTS.md` says to navigate with `getActionsApi()` and `PCore.getSemanticUrlUtils()` and never to
hand-build URLs. Those APIs navigate inside the Constellation application; none opens a studio.
Open therefore builds a same-origin studio link, under an author-controlled template, with an off
switch. On Launchpad there is no studio; authors should set `none` there.

## 7. AI summaries (G4)

The widget calls one data page, named in `summaryPage`, that the application team builds, for
example on a Connect-GenAI rule. Contract:

- Parameter `RuleKey`: the rule's `pzInsKey`.
- Response: a page with a text property `Summary` (a list whose first result has `Summary` also works).

Rules:

- Requested only when a rule's details are open, one rule at a time; never for the whole inventory.
- Cached per data page and key for the page's lifetime; failures are not cached, so Try again asks
  again.
- 60-second timeout; errors are classified (access, not found, rejected, server, network) and shown
  inline with Try again. They never block the rest of the panel.
- Shown under the heading "AI summary · Pega GenAI" with a note to check it against the rule.
- Not shown when the rule has no real instance key (for example some XML imports).

## 8. Features that must keep working (G5)

Inventory loading with fallback and timeout; error classification with per-attempt details, Retry
and keeping the last good data; skipped-row and truncation warnings; XML import with per-file
failures and a size limit; class picker; search with dimming; stage, layer, type and rule details;
instance history; Mermaid copy with download fallback; SVG export; zoom, pan, fit and keyboard
control; table view; error boundary; container-width stacking; auto height.

## 9. Risks

| Risk                                                                        | Mitigation                                                                                                                              |
| --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Rule names, keys and structure are visible to anyone who can see the widget | Place it only on developer pages or views shown to developer roles; secure the inventory data page and report with developer privileges |
| Open cannot jump into the rule form on servers like the target              | Name copied to the clipboard; studio search finds it; template setting for servers that allow direct links                              |
| AI summaries can be wrong                                                   | Labelled as AI; note to verify; data-based summary always shown alongside                                                               |
| Name-based suffix and stage matching can mislead                            | Labelled "matches by name" or "most likely"                                                                                             |
| Large inventories                                                           | Grouping is linear; search lists at most 200; AI is per rule only                                                                       |

## 10. Tests

Unit tests cover parsing, grouping, layers, layout geometry, loader failures, Mermaid, summaries,
link building (same-origin, scheme and token rules), blocked pop-ups, and the AI page cache, timeout
and errors. Widget tests cover the diagram, details, search, failures, XML import, class switching,
table view, export, zoom, Open messages, hiding Open, and AI success, failure and retry.
