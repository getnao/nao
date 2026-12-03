# Issue 1469: checking test answers in layers

Status: draft, exploration only. Nothing is implemented yet.
Issue: [#1469](https://github.com/getnao/nao/issues/1469)

## The goal in one sentence

When `nao test` checks an agent's answer, it should make as few mistakes as possible, and when it is unsure, it should ask an LLM only as a last resort.

## Words used in this document

- **Expected rows:** the table returned by the test's reference SQL. This is the correct answer.
- **Actual rows:** the table built from the agent's answer.
- **Comparator:** the code that compares the actual rows with the expected rows. It lives in `apps/backend/src/utils/test-data-comparison.ts`, in the function `compareTestData`.
- **False positive:** a wrong answer marked as passed. This is the worst mistake, because it hides a real problem.
- **False negative:** a correct answer marked as failed. It is annoying, because it makes people stop trusting the tests.
- **Deterministic:** plain code with no LLM. The same input always gives the same result.
- **LLM judge:** an LLM asked "are these two tables the same answer?". It can understand meaning, but it costs money and can be wrong.

## What we found

### Test 1: 130 hand-made table pairs

We built 130 pairs of tables (one "agent answer", one "correct answer") and ran them through the comparator:

- **18 false positives:** wrong answers that passed.
- **50 false negatives:** correct answers that failed.

A representative set is saved as tests in `apps/backend/tests/types/test-data-comparison.test.ts`, in two lists:

- `holds`: wrong answers that the comparator rejects today. They must stay rejected after any change.
- `knownGaps`: cases the comparator gets wrong today. Each one says what the result _should_ be. They are marked with `it.fails`, so the test suite stays green for now. When someone fixes a case, its test turns red, as a reminder to move it into `holds`.

#### Wrong answers that pass today (false positives)

| Why it happens                                                   | Example                                                |
| ---------------------------------------------------------------- | ------------------------------------------------------ |
| Numbers are rounded to 2 decimals _before_ being compared        | `-0.003` passes as `0.003`, because both become `0.00` |
| Whole numbers get the same small tolerance as decimals           | customer ID `100001` passes as `100000`                |
| Number-like text, such as a postal code, is turned into a number | `'110002'` passes as `'110001'`                        |
| Very large numbers lose precision in JavaScript                  | `'9007199254740993'` passes as `9007199254740992`      |
| `1,234` is always read the US way                                | a European `1,234` (meaning 1.234) passes as `1234`    |
| Rows with no columns count as "no rows"                          | `[{}, {}]` passes as `[]`                              |

#### Correct answers that fail today (false negatives)

| Why it happens                               | Example                                                         |
| -------------------------------------------- | --------------------------------------------------------------- |
| Text must match exactly                      | `One-time` vs `one-time`, `FR ` vs `FR`                         |
| Percent signs are not understood             | `'12.5%'` vs `0.125`                                            |
| Some timezone formats are not understood     | DuckDB writes `+00` instead of `+00:00`                         |
| Only months are matched with their first day | `2018-Q1`, `April 2018`, or year `2018` vs `2018-01-01`         |
| Rounding happens before the comparison       | `0.12500000000000003` becomes `0.13` but `0.125` becomes `0.12` |
| Other formats                                | `'1e5'`, `'(1,234)'`, `'NaN'` vs `null`, `true` vs `'true'`     |

### Test 2: 20 new questions for the agent

`example/tests/evaluator/` holds 20 new test questions over `jaffle_shop.duckdb`. Each one targets a tricky case: labels, true/false values, percentages, weeks, quarters, years, days with 0 revenue, running totals, ties in a ranking, empty results, cents vs dollars, sort order and number of days between dates.

Run them from `example/`. `-k 3` runs each question 3 times, to tell a comparator mistake apart from an agent that is just inconsistent:

```bash
uv run --project ../cli nao test -s evaluator -k 3
```

### Test 3: first real run, 26 tests with `openai:gpt-4.1`

This run used the old global CLI (`0.3.14`), so the old Python comparator decided, not the backend one. 19 tests passed and 7 failed. We checked every passing test by hand: none of them is a wrong answer.

The 7 failures:

| Test                                     | What happened                                                               | Real failure? | What should decide it                                                                   |
| ---------------------------------------- | --------------------------------------------------------------------------- | ------------- | --------------------------------------------------------------------------------------- |
| `average_order_value_by_weekday`         | The agent averaged the daily averages instead of averaging all orders       | Yes           | Stage 1 rejects it                                                                      |
| `returned_revenue_by_month`              | Wrong numbers (4 returns worth 49 instead of 5 worth 72) and missing months | Yes           | Stage 1 rejects it                                                                      |
| `top_customers_by_order_count_with_ties` | The agent gave up without any result                                        | Yes           | Rejected before any comparison                                                          |
| `daily_revenue_early_april`              | `2018-04-01` vs `2018-04-01T00:00:00`                                       | No            | Stage 1: the backend comparator already accepts it, only the old CLI rejects it         |
| `revenue_by_year`                        | `2018-01-01T00:00:00` vs `2018`                                             | No            | Stage 2: a rule for periods                                                             |
| `orders_in_may_2018`                     | The agent got no rows; the correct answer is one row with `0`               | No            | Stage 2: "no rows" equals "one row of zeros", or ask the verification LLM to return `0` |
| `repeat_customer_rate`                   | `One-time buyers` vs `one-time`                                             | No            | LLM judge: the wording is different, not just the casing                                |

So once stages 1 and 2 exist, only **1 test out of 26** would need the LLM judge.

What we learned:

- **Use the branch CLI to test.** The verdicts change with the CLI version.
- **A different number of rows can be a real failure or not.** `returned_revenue_by_month` is a real failure, `orders_in_may_2018` is not. So by default, a different row count fails, with a few narrow exceptions in stage 2.
- **The verification LLM also does maths.** It multiplied `completion_rate` by 100 and turned weekday numbers into names. That means it could also secretly "fix" a wrong answer, and the comparator would never notice.
- **Sort order is never checked.** `months_sorted_by_revenue` would pass even with the months in the wrong order.

## The plan: check in layers

The idea: start strict, then loosen up step by step, and only ask the LLM at the very end.

**The main rule: code only passes a test when it is sure. When in doubt, the judge decides.** Plain code cannot read the question, so it cannot know what the user asked for. The judge can.

Rounding is the best example. Today, every number is rounded to 2 decimals, whatever the question asked:

| Question asks              | Expected | Agent    | Today                    | Correct |
| -------------------------- | -------- | -------- | ------------------------ | ------- |
| a growth rate, no rounding | `0.003`  | `-0.003` | pass, both become `0.00` | fail    |
| a share with 3 decimals    | `0.131`  | `0.133`  | pass, both become `0.13` | fail    |
| whole numbers              | `0`      | `0.4`    | fail                     | pass    |

With the main rule, code never rounds on its own. If two numbers differ, it does not pass the test. The judge reads the question, sees whether it asked for rounding, and decides.

```mermaid
flowchart TD
    Start["Agent answer"] --> Hard{"Did the agent produce rows, and did the required tool calls happen?"}
    Hard -- No --> HardFail["Fail. No second chance."]
    Hard -- Yes --> Stage1["Stage 1: compare the values exactly"]
    Stage1 -- Same --> Pass1["Pass, decided by stage 1"]
    Stage1 -- Different --> Stage2["Stage 2: rewrite both sides into one format, compare again"]
    Stage2 -- Same --> Pass2["Pass, decided by stage 2"]
    Stage2 -- Different --> CanJudge{"Is the judge turned on, and is the answer small enough?"}
    CanJudge -- No --> Fail["Fail"]
    CanJudge -- Yes --> Stage3["Stage 3: ask the LLM judge"]
    Stage3 --> Result["Pass or fail, decided by the judge"]
```

### Stage 1: exact comparison, made safe

This is today's comparator, with the causes of false positives removed:

- Compare decimal numbers with the tolerance only, without rounding them to 2 decimals first. This fixes `-0.003` passing as `0.003`. The tolerance stays tiny, just enough to absorb float noise like `0.13099999725818634` vs `0.131`. A difference that might come from rounding, like `0.4` vs `0`, goes to the judge.
- Compare whole numbers exactly. This fixes ID `100001` passing as `100000`.
- Keep number-like text as text: values starting with `+`, longer than 15 digits, or codes with a fixed width. This fixes postal codes and phone numbers.
- Treat rows without columns as rows, not as "no rows".

Some tests that pass today will start failing. That is on purpose: those passes could not be trusted. Some of them will pass again in stage 2.

### Stage 2: rewrite into one format, then compare again

Stage 2 only runs when stage 1 failed. It is still plain code, with no LLM.

**Example**, from `revenue_by_year`:

|          | `order_year`          | `revenue` |
| -------- | --------------------- | --------- |
| Expected | `2018`                | 1672      |
| Agent    | `2018-01-01T00:00:00` | 1672      |

Stage 1 fails, because `2018` is not the same text as `2018-01-01T00:00:00`. Stage 2 notices that one side has only years and the other side has only January 1st dates. It rewrites both to `2018` and compares again: same answer, the test passes.

The rules stage 2 would have:

- **Labels:** remove extra spaces and ignore upper/lower case. `One-time` becomes `one-time`.
- **Percentages:** `'12.5%'` becomes `0.125`, if the whole column uses the same scale.
- **Timezones:** turn every time into UTC, including DuckDB's `+00`.
- **Periods:** turn `2018-Q1`, `2018-W14`, `April 2018` and a year like `2018` into the first day of the period, if the whole column is like that.
- **Numbers:** understand `1e5`, `(1,234)` for negative numbers, and a currency after the number. Guess the European or US format once for the whole column, not cell by cell.
- **Matching rows:** pair up rows by their labels before allowing small number differences.

**The safety rule:** stage 2 may only change how a value is _written_. It must never accept a _different_ value. For example:

- It never accepts `16.89` as `16.9`. That is a different number.
- If a column has both `Paris` and `paris` as two separate categories, ignoring case would merge them and hide a mistake. So the label rule does not run on that column.

Some cases are too ambiguous for plain code, so stage 2 leaves them to the judge: `01/04/2018` (is it January 4th or April 1st?), an empty text vs no value, and `'yes'` or `1` vs `true`.

Every rule gets at least one test in `holds`: a wrong answer that the rule must keep rejecting.

**Why keep stage 2 separate from stage 1?** The result would be the same if they were merged. Keeping them apart lets the report show how many tests passed only thanks to a rewrite, and lets us turn off a bad rule without touching the exact comparison. If that does not matter, merging them is fine.

### Stage 3: the LLM judge

Only answers that failed stages 1 and 2 reach the judge. So the cost depends on the number of remaining disagreements, not on the size of the test suite. In the first run, that would be 1 test out of 26.

The judge never sees:

- answers that failed before any comparison: no rows, an error in the verification query, or a required tool call that did not happen;
- answers that are too big. Those are reported as "not judged", rather than judged on a cut-down version.

The judge only receives the question, the expected table, the agent's table and the differences found. It answers `{ passed, reason }`. It has no tools, and it treats the table values as data, never as instructions. The model being tested runs the judge, the same way it already runs the verification step today. The known risk is that a model grades its own answer; a separate judge model can be added later in `nao_config.yaml` if the hand-made cases show it matters.

Before using the judge, we test it on our hand-made cases: it must reject every known wrong answer.

## How a test author writes checks

The stages above need a way for the test author to say what they want checked. Today a test file has a top-level `sql` and an optional `assertions` list that only knows `type: tool_call`. The new format puts every check in one `checks` list.

The names are chosen so each one can be explained to a client in one plain sentence.

```yaml
name: github_stars
prompt: How many stars do we have?
checks:
    - type: data
      id: stars_data
      sql: SELECT stars FROM ...
    - type: tool
      tool: execute_sql
    - type: judge
      rule: The answer gives the number of stars.
    - type: judge
      rule: The only differences are formatting, like rounding or label casing.
      reviews: stars_data
      when: failed
```

| Key            | How to explain it to a client                                                 |
| -------------- | ----------------------------------------------------------------------------- |
| `checks`       | The things that must be true for the test to pass.                            |
| `type: data`   | The numbers in the answer must match what this SQL returns.                   |
| `type: tool`   | The agent must have used this tool.                                           |
| `args`         | Optional: the tool must have been called with these arguments.                |
| `min_count`    | Optional: the tool must have been called at least this many times.            |
| `type: judge`  | An AI reviewer reads the answer and checks this rule.                         |
| `rule`         | What the AI reviewer checks, in plain English.                                |
| `id`           | A short name, so another check can point to this one.                         |
| `reviews`      | The AI reviewer also sees that check's data and the differences found.        |
| `when: failed` | Only ask the AI reviewer if the reviewed check failed. The default is always. |

Words to keep out of the client documentation: assertion, LLM, tolerance, `rtol`, `atol`.

### Rules

- A test has at most one `data` check, because each one costs a verification call to turn the answer into a table. One query can already return several columns.
- `database` stays an optional field of the `data` check, as it is today for the top-level `sql`.
- `reviews` must name an `id` of the same file. Ids are never shared between test files, because each file runs its own agent conversation.
- A test passes when every check passes.
- A judge with `when: failed` is a second chance: it is skipped when the check it reviews passed, and when that check failed, the judge's verdict replaces it. The test then counts as passed in the judged rate and as failed in the strict rate.
- A judge without `reviews` only sees the question and the agent's answer.
- Row order is never checked by the `data` check. A test author who needs it writes a judge rule, such as `rule: The months are sorted from highest to lowest revenue.` The judge therefore sees the agent's rows in their original order, not the sorted copy used by the comparison.

### Old test files keep working

The parser converts the old format when it reads a file, so no client has to rewrite their tests:

| Old                                 | New                                                        |
| ----------------------------------- | ---------------------------------------------------------- |
| top-level `sql` and `database`      | one `type: data` check                                     |
| `assertions` with `type: tool_call` | `checks` with `type: tool`, keeping `args` and `min_count` |

The top-level `prompt` keeps its name.

### One place decides what a valid file is

Today the YAML is checked twice: by the Python CLI in `cli/nao_core/commands/test/assertions.py`, and by the backend in `testFileSchema` of `test-suite.service.ts`. Two copies of the same rules end up disagreeing.

In the new design, only the backend's schema decides. The CLI sends the raw files to the backend before running anything, so a typo still stops the run immediately, before any LLM call is paid for. The backend answers with the parsed checks, old format already converted, and the CLI forwards them unchanged to each run. The app's own test runs already use `testFileSchema`, so the app and the CLI accept exactly the same files.

```mermaid
sequenceDiagram
    participant CLI as nao test (CLI)
    participant API as Backend
    CLI->>CLI: Read every YAML file in tests/
    CLI->>API: POST /api/test/validate with the raw files
    API->>API: Parse each file with testFileSchema, converting the old format
    alt Any file is invalid
        API-->>CLI: Errors, file by file
        CLI->>CLI: Stop before any LLM call
    else Every file is valid
        API-->>CLI: Parsed checks per file
        loop Each test, model and attempt
            CLI->>API: POST /api/test/run with the prompt and the parsed checks
            API->>API: Validate the checks again, then run the agent and the checks
            API-->>CLI: Verdict with one result per check
        end
    end
```

`/api/test/run` still validates its body, because anyone with an API key can call it directly.

### How the checks run

```mermaid
flowchart TD
    Agent["Run the agent on the prompt"] --> Tools["tool checks: plain code on the tool calls"]
    Agent --> Data["data check: verification call, then stages 1 and 2"]
    Agent --> Free["judge checks without reviews"]
    Data --> Reviewed{"A judge reviews this check with when: failed?"}
    Reviewed -- "No, or the check passed" --> Combine
    Reviewed -- "Yes, and the check failed" --> Rescue["Judge reads the question, both tables and the differences"]
    Rescue --> Combine
    Tools --> Combine["Test passes when every check passes"]
    Free --> Combine
    Combine --> Rates["Strict rate: tool and data checks only. Judged rate: every check."]
```

### What each result records

Each test result keeps one entry per check, and says which stage decided the `data` check. It fits in the existing JSON `details` column of `test_run_result`, so no database migration is needed.

```json
{
	"passed": true,
	"strictPassed": false,
	"checks": [
		{
			"id": "stars_data",
			"type": "data",
			"passed": false,
			"decidedBy": "normalized",
			"message": "values differ"
		},
		{ "type": "tool", "passed": true, "message": "tool: execute_sql" },
		{
			"type": "judge",
			"reviews": "stars_data",
			"status": "passed",
			"reason": "Statuses relabelled in title case"
		}
	]
}
```

`decidedBy` is one of `hard_failure`, `strict` (stage 1) and `normalized` (stage 2). A judge's `status` is `passed`, `failed`, `skipped` (its reviewed check passed) or `not_judged` (the answer was too big).

The run summary shows two pass rates:

- the **strict rate**: tests whose `tool` and `data` checks all passed, with the `data` check decided by stage 1 or 2. This one is reproducible.
- the **judged rate**: tests where every check passed, judges included, counting the ones a judge rescued.

It also shows how many tests the judge looked at, how many it could not judge, and how much the judge cost, separately from the cost of the agent.

## Steps, in order

1. Run the failing tests and the 20 new questions again with the branch CLI, and label each failure as real or not.
2. Add the `checks` format to the backend schema, with the conversion of old files and the `POST /api/test/validate` endpoint. Make the CLI send its files there and forward the parsed checks, then remove its own parsing.
3. Make stage 1 safe. The false-positive cases in `knownGaps` should then move into `holds`.
4. Add the stage 2 rules one at a time, each with a test that proves it still rejects a wrong answer.
5. Try several judge prompts on our hand-made cases and the labelled failures, before using any of them for real.
6. Run `judge` checks, and show the judged rate next to the strict one. A judge only runs in tests that declare one, so tests without a judge cost the same as today.
7. Decide whether to keep the old Python comparator in the CLI.

## How we know it works

- No known wrong answer passes, at any stage.
- An answer that failed before the comparison can never be saved by stage 2 or the judge.
- Every result says which stage decided it.
- The judge only sees the question and the tables, and its cost and coverage are visible.
- Before launch, the judge's mistakes on our test cases are rare enough.

## Questions still open

1. **Exit code.** When a test fails, `nao test` ends with an error code, and CI uses that to block a pull request. If only the judge says a test passes, should CI still block?
2. **Judge scope.** The first run suggests a different row count should fail without the judge, except for a few stage 2 rules. Should a different column name, for example, reach the judge?
3. **Where it shows.** Only in the CLI, or also in the app's test history?
   Decided so far: row order is checked with a judge rule, the model being tested runs the judge with the same credential as the run, and `type: tool` keeps the optional `args` and `min_count` of `tool_call`.

## Local setup problem with `nao test`

`nao test` calls the backend at `localhost:5005`, but the backend stops on startup because the local database has no `cloud_billing_policy`. A normal migration cannot fix it: the table from migration `0122` already exists, but the migration history does not say `0122` ran, so running it again fails with "table already exists". The `EPIPE` errors from the frontend only appear because `npm run dev` stops the other processes when one fails.

Fix it by syncing the database schema. Read what the command proposes, and refuse if it wants to delete anything:

```bash
nvm use
npm run -w @nao/backend db:push -- --strict --verbose
npm run dev:backend
```

Use Node 22.23.4, the version the repository expects: Node 26 cannot load `better-sqlite3`. Do not reset the database. Also, the globally installed CLI is version `0.3.14`, not the code of this branch.
