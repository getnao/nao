---
name: migrate-tableau-workbook
description: Import or migrate Tableau workbooks, dashboards, worksheets, reports, and views into nao charts or stories according to user intent. Uses the nao CLI for Tableau export and nao MCP for delivery. Requires a shell with the nao CLI and a nao_config.yaml project.
---

# migrate-tableau-workbook

Use the nao CLI as the only source for Tableau content, then use nao MCP to create the requested chart or story. Preserve analytical meaning and values; approximate unsupported layout and styling explicitly.

## Choose delivery

- One worksheet or view requested for display, import, charting, or analysis → create one chart directly in chat.
- A dashboard, workbook, report, preserved layout, or coordinated set of worksheets → create one story.
- Follow an explicit request for chart or story over these defaults.
- Never create a story solely to display one worksheet unless the user requested a story.

## Workflow

### 1. Use the nao CLI Tableau connection

Do not search for or call Tableau MCP tools. The nao CLI owns Tableau authentication, workbook discovery, downloading, worksheet CSV export, and worksheet image export.

Do not read, print, return, or ask the user to paste Tableau credentials or `nao_config.yaml` contents. If the CLI reports that Tableau is not configured, stop and tell the user:

> Tableau access is not configured. In a terminal at the nao project root, run `nao migrate tableau configure` and complete its secure prompts. Then tell me when configuration is complete. Do not paste credential values into chat.

Report the CLI's sanitized error if Tableau rejects authentication.

### 2. Resolve the migration scope

Use the supplied published workbook name. Use `--project` when the user supplied a Tableau project or the CLI reports duplicate workbook names.

- A Tableau migration must use the exact requested Tableau workbook. Never substitute an unrelated local CSV, database, example dataset, workbook, or similarly named file.
- Local `.twb` and `.twbx` files cannot provide the required rendered worksheet CSV and image assets. If the user supplies a local path, ask them to publish that workbook to Tableau Cloud or Server and provide its workbook name.
- Pass the requested workbook name to `nao migrate tableau` so the CLI resolves and downloads it from Tableau Cloud or Server.
- If the workbook exists only as a local file or the CLI reports that local migration is unsupported, stop and tell the user:

> This workbook cannot be migrated because it is unpublished. Publish it to Tableau Cloud or Tableau Server, then retry with its workbook name.

- If the exact workbook cannot be resolved through the configured Tableau Cloud or Server, stop and report that failure. Do not create a guessed or placeholder nao artifact.
- For one worksheet or view, require its workbook name because worksheet names are not globally unique. Select only its exact `worksheet_assets` entry. If the requested name resolves to a dashboard, ask for the underlying worksheet instead of assuming which sheet to export.
- If the user named one dashboard, migrate only that dashboard. Do not add other dashboards or unplaced worksheets.
- If the user asked for the workbook, create one nao story containing every dashboard and every worksheet not used by a dashboard.
- Put each dashboard in its own tab. A worksheet used by several dashboards belongs in each of those dashboard tabs, but does not get an additional standalone tab.
- Put each unplaced worksheet in its own tab after the dashboard tabs.
- If the workbook contains no dashboards, create one tab per worksheet.

### 3. Get workbook migration metadata — do not guess

The CLI returns workbook composition, worksheet visualization metadata, filter definitions and mappings, exported worksheet data, and source images. Inferring from workbook or view names causes wrong placement.

1. Choose a unique temporary JSON path and run:

```sh
nao migrate tableau "<workbook-name>" --output "<temporary-migration-json-path>"
```

The CLI writes assets to `<temporary-migration-json-stem>-assets` beside the JSON file by default. Pass `--assets-dir "<temporary-assets-path>"` to override that location. Hidden worksheets are exported automatically through a temporary visible copy in the authenticated Tableau user's Personal Space.

If the result has `error_code: "original_project_confirmation_required"`, stop and use its `confirmation` fields to tell the user:

> Tableau Personal Space is unavailable. To export the hidden worksheets accurately, nao can publish a temporary visible copy in the workbook's original Tableau project. People who can access that project may briefly see or export the copy. The original workbook will not be changed or overwritten. nao will delete the copy after export and report its name and ID if cleanup fails. Do you want to continue?

Only after the user explicitly agrees, rerun the exact same command. Preserve `--project`, `--dashboard`, `--assets-dir`, and every other existing flag; add `--yes` and replace only the `--output` value with a new unique temporary JSON path. For example, if the original command included project and dashboard selection, rerun:

```sh
nao migrate tableau "<workbook-name>" \
  --project "<same-project-name>" \
  --dashboard "<same-dashboard-name>" \
  --yes \
  --output "<new-temporary-migration-json-path>"
```

Never add `--yes` before receiving approval, and never reuse an existing output path.

If the result has `error_code: "personal_space_unavailable"`, no standard original project is available. Stop, report the exact error, and ask the user to unhide and republish the worksheets.

2. If the CLI reports duplicate workbook names, choose a new unique temporary JSON path and rerun it with the exact Tableau project:

```sh
nao migrate tableau "<workbook-name>" --project "<project-name>" --output "<new-temporary-migration-json-path>"
```

3. If the user requested one dashboard, add `--dashboard "<dashboard-name>"`. The CLI then exports assets, controls, and mappings only for that dashboard.
4. Read the generated JSON file. Require `version` to be `"1"` and `success` to be `true`; otherwise stop and report its `errors`. Use `workbook.dashboards` for dashboard composition, `workbook.worksheet_visualizations` for parsed visualization metadata including Tableau marks, shelves, encodings, colors, and formatting, `workbook.calculated_fields` for extracted calculated-field captions and raw Tableau formulas, `workbook.custom_sql` for extracted custom SQL text, `interactions.filters` for every worksheet's visible and hidden filter metadata, `interactions.parameters` for parameter domains, defaults, allowed values or ranges, and target worksheets, `interactions.controls` for normalized visible controls, `interactions.worksheet_mappings` for each worksheet's explicit `effective_filter_ids` and control mappings, and `worksheet_assets` for exported CSV, image, and `filter_state_path` paths.
5. Require each visible worksheet asset to have `success: true`, `data_path`, `image_path`, and `filter_state_path`; skip a failed visible worksheet and report its exact `errors`. For a worksheet named in `workbook.hidden_worksheets`, prefer successful assets, but if they are unavailable, reconstruct the worksheet only from its exact `workbook.worksheet_visualizations` definition and mark it unvalidated as described below. Never fall back to Tableau MCP or guessed metadata.
6. Keep the migration JSON and `assets_directory` until validation is complete, then delete both. They are temporary derived artifacts, not user deliverables.

| Tableau                           | nao                                                                        |
| --------------------------------- | -------------------------------------------------------------------------- |
| Workbook                          | One story                                                                  |
| Dashboard                         | Story tab                                                                  |
| Worksheet not used by a dashboard | Story tab                                                                  |
| One requested worksheet or view   | Matching chart directly in chat                                            |
| Worksheet inside a story          | Matching chart; table only for a source text table/crosstab                |
| Published or embedded data source | Query against the verified shared database                                 |
| Visible dashboard filter control  | Story filter when supported by the parser                                  |
| Hidden worksheet filter           | Query constraint only; never a story control                               |
| Parameter with allowed values     | Single-select control when its query behavior is reproducible              |
| Free-form or range parameter      | Unsupported without a matching native story control                        |
| Calculated field                  | Verified SQL expression or documented metric; raw formula is metadata only |
| Marks card                        | Chart type and series encoding                                             |
| Set, group, or bin                | SQL expression or lookup                                                   |

Use only the `dashboards[].worksheets` lists the workbook parser returns for dashboard membership. During a whole-workbook migration, treat `skipped_worksheets` as standalone worksheet tabs; when there are no dashboards, this includes every worksheet. Do not put those worksheets inside a dashboard tab. If an unplaced visible worksheet has no successful `worksheet_assets` entry, skip it and report the exact asset error instead of guessing or substituting another view. If it is named in `workbook.hidden_worksheets`, use the definition-only fallback instead. For a request scoped to one dashboard, ignore `skipped_worksheets`. The parser preserves every worksheet filter as metadata and normalizes categorical filters when possible, but a filter or control is reproducible only when the available data can implement its Tableau behavior.

### 4. Prepare each selected worksheet

Prepare the requested worksheet for chart delivery, or each unique worksheet selected for story delivery:

- Match each worksheet to its exact `worksheet_assets` entry when one exists. A selected worksheet named in `workbook.hidden_worksheets` with missing or failed assets is a definition-only hidden worksheet.
- Before creating any nao file, query, chart, or story, read every available selected worksheet `image_path`. Complete this visual preflight for the whole migration first.
- Require a successful, readable image for every visible worksheet that will be migrated. If a visible image is unavailable, skip that worksheet and report its exact asset error; never infer its rendered presentation from its name, CSV columns, values, dashboard image, or another worksheet.
- For an asset-backed worksheet, record the rendered presentation from its image: chart or table, exact chart type, orientation, stacking or grouping, axes, measures, dimensions, color series, and visible labels. If nao has no exact equivalent, record the closest supported type and the specific approximation.
- Match an asset-backed presentation against the worksheet's parsed visualization metadata in `workbook.worksheet_visualizations`. Use its Tableau mark type, rows, columns, encoding channels, stacking mode, explicit color assignments, and formatting as machine-readable evidence; if the metadata and image disagree, treat the image as authoritative and report the discrepancy.
- For a definition-only hidden worksheet, require exactly one matching `workbook.worksheet_visualizations` entry and build its presentation from that entry's mark type, shelves, encodings, colors, and formatting. Do not infer presentation details absent from that definition. Add the worksheet by name to `Migration notes` as reconstructed from definitions and unvalidated against a Tableau CSV or image.
- Treat an encoding with `channel: "lod"` as Tableau Detail: it identifies individual marks even when it is not drawn on an axis. Preserve every Detail field in the chart-ready query and use it as the point identity or tooltip label when nao supports that encoding. Never replace a Detail value with the numeric X-axis value.
- Treat a categorical `channel: "color"` field as a per-mark grouping dimension. Preserve its original values and colors. For scatter plots, keep Detail, Color, X, and Y fields in long-form rows; do not pivot the Color values into separate measure columns when that would discard the Detail field or remove Color from each point.
- `display_chart` does not currently accept chart `tooltip_label_key` or `tooltip_keys` inputs. Keep Tableau Detail, Color, and tooltip fields in the query output, but report that they cannot be exposed in the scatter tooltip. Do not pass unsupported attributes or claim that the interaction matches Tableau.
- After completing the visual preflight, read each asset-backed worksheet's exported CSV from `data_path` and require non-empty data. Read its `filter_state_path` sidecar too; require `version: "1"`, the matching worksheet name, `source: "saved_workbook_state"`, and filter and parameter lists. An empty list explicitly means the parser detected no saved state of that kind. Use the CSV as the Tableau result to match when validating database queries. A definition-only hidden worksheet has no Tableau result or sidecar to compare and must remain unvalidated.
- Require a configured nao database that contains the same source data Tableau used. Query that database directly with its real `database_id` for both chart and story delivery. A CLI temporary file is not available in nao storage merely by assigning it a `/home` path.
- If the exact Tableau source table is missing from nao context, skip every affected worksheet and continue with unaffected worksheets. Name the missing table and tell the user to add its database to `nao_config.yaml` or adjust its include/exclude filters, run `nao sync` from the project root, and refresh the deployed context when applicable before retrying. For an extract-only source, ask the user to expose the same data through a queryable table or view and sync it. If the user requested one worksheet or no selected worksheets remain, stop without creating a chart or story. Never substitute another table or the exported Tableau CSV.
- Alias every chart-ready SQL output column to a machine-safe lowercase snake-case identifier. Use human-readable labels in chart configuration instead of spaces or punctuation in `data_key`; unsafe keys can break series colors.
- Preserve explicit Tableau palette assignments from `workbook.worksheet_visualizations[].colors` whenever nao supports per-series colors. Never replace a readable Tableau color with black merely because a color could not be resolved.
- Build each asset-backed query and chart from the recorded rendered presentation, not from an inference based on the exported data. Build a definition-only hidden worksheet strictly from its parsed visualization definition. Preserve a Tableau chart as a chart; use a table only when the image or definition identifies a text table/crosstab or the user explicitly requested a table.
- Use each asset-backed worksheet's sidecar as the saved filter and default-parameter state for its exported CSV. For a definition-only hidden worksheet, instead read every `interactions.filters` entry whose `worksheet` matches and every `interactions.parameters` entry whose `target_worksheets` contains that worksheet. Treat a filter without a corresponding visible control mapping as fixed or hidden. Preserve a filter or parameter as a query constraint only when its field, value, expression, and source behavior can be mapped and verified against the configured database; otherwise name the omitted constraint and report why it is unsupported or ambiguous in `Migration notes`.

Before delivery, validate each asset-backed worksheet's unfiltered database query separately to establish its source tables, joins, calculations, and full result domain. Then apply every verified saved filter and default parameter from its sidecar and compare that result with the corresponding Tableau CSV. If a sidecar state cannot be reproduced exactly, report that state as unsupported or ambiguous instead of claiming a data mismatch. If the verified filtered query still differs, skip the affected worksheet or control and report the mismatch instead of substituting unrelated project data. Do not claim CSV validation for a definition-only hidden worksheet.

Calculated-field formulas, custom SQL, and parameter definitions are extracted as source metadata only. Never execute extracted custom SQL or translate a Tableau formula into SQL automatically. Claim a calculated field was reproduced only when an equivalent database expression or documented metric is independently verified against the Tableau export. Claim a parameter was reproduced only when its extracted definition, allowed values or range, default, target worksheets, and query behavior are all preserved. Do not claim that context filters, LOD expressions, sets, groups, bins, marks, or formatting were reproduced from XML. Preserve what can be verified from exported data and images, and list the rest as unsupported or approximated.

### 5. Deliver one worksheet

For chart delivery, call `display_chart` with the requested worksheet's chart-ready query ID. Build an asset-backed worksheet from the verified image and parsed visualization metadata; build a definition-only hidden worksheet only from parsed visualization metadata and report it as unvalidated. Return the chart directly in chat; do not call `create_story`.

Automatically preserve every verified fixed worksheet filter in SQL. A chart displayed directly in chat cannot expose story-style interactive controls; report that limitation instead of silently dropping the source filter state. Apply additional ad hoc filters only when the user requests them. After the chart, add a concise `Migration notes` summary covering each requested feature that was skipped, approximated, or could not be verified.

After validating the chart, delete the CLI migration JSON and its `assets_directory`.

### 6. Recreate Tableau controls against the shared database

Do this for every dashboard story migration:

1. Treat `interactions.controls` as the complete allowlist of visible controls. Use each control's `dashboard`, `id`, and `mappings`; use `mode` for filters and `allowed_values` for parameters. Never infer additional controls from images, CSV columns, names, or common dashboard patterns.
2. For each worksheet, compare its `interactions.filters` entries with the visible control mappings. Filters without a matching control are fixed constraints, not additional story controls.
3. Resolve every mapping's `source_field` to an exact column in the configured source database. Verify its table and required joins through nao context. Apply the control only to the mapping's worksheet.
4. Build and validate each worksheet's unfiltered source query separately to establish its tables, joins, calculations, and full result domain. Then apply every verified fixed and default filter before comparing the result with the Tableau CSV; never compare an unfiltered query directly with an export that includes Tableau's active filter state.
5. Obtain categorical options with `SELECT DISTINCT` from the mapped database column. Parser values may represent only Tableau's current selection, not the complete domain.
6. Add the control and its template predicate during initial story creation. If any mapping or result is ambiguous, skip that control and report why.

Apply filters before aggregation:

```sql
SELECT
    product,
    SUM(sales) AS sales
FROM analytics.orders
WHERE 1 = 1
{% filter region %}
    AND region IN ({{ filters.region.sql }})
{% endfilter %}
GROUP BY product
```

- Tableau categorical include filter → `IN ({{ filters.<id>.sql }})`
- Tableau categorical exclude filter → `NOT IN ({{ filters.<id>.sql }})`
- Fixed or hidden worksheet filter → an ordinary always-on SQL predicate, never an interactive story control
- Date, search, context, and parameter controls → migrate only when their exact database expression and Tableau behavior can be verified

Use `type="select"` when a categorical control has `selection_mode: "single"` and `type="multi_select"` when it has `selection_mode: "multiple"`. Skip controls with a missing or unsupported selection mode instead of guessing from their values. Keep SQL valid without a selection because nao removes the whole filter block. When a parser warning reports an All rollup alongside explicit members, never add `All` as a literal filter value or assume that an empty selection should return all rows. Skip the control unless its intended selection is independently verified, and record the ambiguity in `Migration notes`. Use unique lowercase snake-case filter IDs.

```html
<filter id="region" label="Region" type="select" options='["East","West"]' />
```

When at least one interactive control is migrated, have the nao agent generate and execute the final SQL templates inside `ask_nao` so the owning chat persists the SQL and query IDs required by filter refresh and “See query.” Provide exact SQL only for calculations or query behavior that cannot be described unambiguously.

### 7. Create the story

Choose the creation path from the controls that will actually appear in the final story, not merely from controls present in Tableau.

#### Story with interactive controls

Call `ask_nao` once with a compact migration brief. Do not call plain MCP `execute_sql`, `display_chart`, or `create_story` for the final artifact. Include only:

- The story title and tab/worksheet placement.
- The verified source `database_id`, tables, joins, fields, aggregations, and any exact calculated expressions.
- Each chart's type, axes, series, colors, and tooltip fields.
- Each control's ID, label, type, options, mapped database column, and target worksheets.
- Actual migration limitations that need a `Migration notes` tab.

Tell the nao agent to build and execute the filtered queries, create the charts from their returned query IDs, and create exactly one story in the same chat. Do not paste raw migration JSON, CSV rows, validation evidence, repeated warnings, response-format instructions, or full SQL that the nao agent can derive safely from the brief.

If `ask_nao` returns `status: "running"`, poll `get_nao_answer` with its `chatId` until completion. If it requests clarification, relay the question and continue the same chat. Use `get_story` to confirm that every embedded query belongs to that chat.

#### Story without interactive controls

Do not call `ask_nao`. Execute the verified source queries with plain MCP `execute_sql`, create each chart with `display_chart`, and call `create_story` once with the completed content. This intentionally creates a standalone static story and avoids spending tokens on a nao chat. Include no `<filter>` blocks. Report any skipped Tableau controls in `Migration notes`.

Apply these story requirements in either path:

- For a whole workbook, create exactly one story.
- Add dashboard tabs first, in parser order. Each dashboard tab contains only the worksheets from that dashboard's parser result.
- Add one tab per exportable `skipped_worksheets` entry after the dashboard tabs. Each standalone tab contains only that worksheet.
- If there are no dashboards, create one tab per exportable worksheet.
- If the user requested one dashboard, create only that dashboard's story and do not add standalone worksheet tabs.
- A tabbed story must contain only `<tab>` blocks; put no headings, filters, charts, tables, or prose outside them.
- Follow `layout_rows` from top to bottom. Render a one-item row normally and a multi-item row as a `<grid>`; use zone widths as relative grid widths when available.
- Preserve dashboard and standalone worksheet names as tab titles, and worksheet names as chart titles. If tab names collide, add the smallest clear dashboard or worksheet suffix needed to distinguish them.
- Add every supported allowlisted dashboard control during the initial story creation. Add no other story filters.
- Generate a valid `<chart>` block with `display_chart` for every worksheet whose intended rendered presentation is a chart, then embed that returned block in the story.
- When anything was skipped, approximated, or could not be verified, add one final `<tab title="Migration notes">` containing the concise limitation summary described below. Do not add this tab when there are no known limitations.
- Story updates replace the full content. Carry every existing valid chart block into each replacement unless deliberately regenerating that chart. Never substitute `<table>` for `<chart>` to work around a rendering, query, axis, series, or template problem; fix the problem and regenerate the chart block instead.
- Carry every valid `<filter>` block into each full-content replacement. Do not drop, rename, or add filters while troubleshooting unrelated story content.
- Carry the `Migration notes` tab into each full-content replacement and update it when a limitation is resolved or discovered.

Create exactly one story through the selected path. Do not create a chat-linked and standalone copy of the same migration.

### 8. Validate and iterate

1. Compare totals, row counts, filters, and date ranges with Tableau.
2. For every asset-backed worksheet, compare its chart or table with the Tableau worksheet image and parsed visualization metadata. For a definition-only hidden worksheet, compare only with its parsed definition and keep it marked unvalidated; never claim visual equivalence.
3. For story delivery, select every migrated filter and confirm that only its targeted charts change. Treat unchanged charts, failed query refreshes, and “Chart data unavailable” as migration failures. Do not claim that making a story chat-linked fixed its filters without this verification.
4. Resolve every `template_warnings` result before finishing.
5. Fix data discrepancies before styling.
6. Update the existing story instead of creating duplicates.
7. After the final story update, compare its chart/table blocks with each worksheet's recorded rendered presentation. Do not finish if a source chart became a table or disappeared. Temporary diagnostic tables must not remain in the finished story.
8. Compare the final story's `<filter>` blocks with the supported allowlist for each dashboard. Do not finish with a missing allowlisted filter or any filter that was not returned as a dashboard control.
9. For a whole-workbook request, account for every parsed worksheet: it must appear in at least one dashboard tab, appear in a standalone tab, or be listed as skipped with a concrete access or export reason.

### 9. Summarize migration limitations

Build the summary from parser warnings, failed assets, skipped controls, unsupported Tableau behavior, and validation discrepancies. Group related items into at most six short bullets and include only limitations that affected the requested content.

Distinguish the cause precisely:

- **Not supported by nao:** Tableau interactions or presentation behavior that nao cannot represent.
- **Not supported by this migration workflow:** Tableau story points are not parsed or migrated; mention this capability limit for whole-workbook migrations without claiming that the source contains story points.
- **Unavailable from Tableau export:** inaccessible worksheets, incomplete filter domains, or fields absent from exported data.
- **Unvalidated hidden worksheet:** reconstructed from its parsed workbook definition without a Tableau CSV or image; name every affected worksheet.
- **Could not be mapped exactly:** ambiguous filter fields, calculations, parameters, actions, colors, or source tables.
- **Approximated:** chart type, layout, formatting, or interaction replaced with the nearest verified nao equivalent.

Always mention each visible filter or parameter that was skipped and why. The parser does not currently inventory Tableau actions, so note that filter, highlight, URL, navigation, and selection actions could not be assessed for dashboard and workbook migrations. Do not use a vague blanket statement such as “some Tableau features are unsupported.”

Finish with a delivery summary. For one worksheet, report the chart created, source worksheet, filters, saved snapshot, and its `Migration notes`. For a story, report its tabs, worksheet placement, unavailable worksheets, snapshot vs warehouse, each visible control migrated or skipped, and the final `Migration notes` tab when present.

## Guardrails

- Run only for an explicit Tableau request.
- Treat exported Tableau data as a snapshot, not a live sync.
- Do not claim pixel-identical reproduction.
- Do not migrate Tableau permissions, subscriptions, alerts, or user groups.
