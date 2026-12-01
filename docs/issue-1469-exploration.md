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

The judge only receives the question, the expected table, the agent's table and the differences found. It answers `{ passed, reason }`. It has no tools, and it treats the table values as data, never as instructions. A different model than the one being tested does the judging, so a model never grades itself.

Before using the judge, we test it on our hand-made cases: it must reject every known wrong answer.

### What each result records

Each test result says which stage decided it:

```json
{
	"passed": false,
	"decidedBy": "judge",
	"strict": { "passed": false, "message": "values differ" },
	"normalized": { "passed": false, "message": "values differ" },
	"judge": { "status": "passed", "reason": "Statuses relabelled in title case" }
}
```

`decidedBy` is one of `hard_failure`, `strict` (stage 1), `normalized` (stage 2) and `judge` (stage 3).

The run summary shows two pass rates:

- the **deterministic rate**: tests passed by stage 1 or 2. This one is reproducible.
- the **judged rate**: the same, plus the tests the judge passed.

It also shows how many tests the judge looked at, how many it could not judge, and how much the judge cost, separately from the cost of the agent.

## Steps, in order

1. Run the failing tests and the 20 new questions again with the branch CLI, and label each failure as real or not.
2. Make stage 1 safe. The false-positive cases in `knownGaps` should then move into `holds`.
3. Add the stage 2 rules one at a time, each with a test that proves it still rejects a wrong answer.
4. Try several judge prompts on our hand-made cases and the labelled failures, before using any of them for real.
5. Ship the judge as an option that is off by default, and show its pass rate next to the deterministic one.
6. Decide whether to keep the old Python comparator in the CLI.

## How we know it works

- No known wrong answer passes, at any stage.
- An answer that failed before the comparison can never be saved by stage 2 or the judge.
- Every result says which stage decided it.
- The judge only sees the question and the tables, and its cost and coverage are visible.
- Before launch, the judge's mistakes on our test cases are rare enough.

## Questions still open

1. **Exit code.** When a test fails, `nao test` ends with an error code, and CI uses that to block a pull request. If only the judge says a test passes, should CI still block?
2. **Judge scope.** The first run suggests a different row count should fail without the judge, except for a few stage 2 rules. Should a different column name, for example, reach the judge?
3. **Sort order.** How does a test author say that the row order matters, as in `months_sorted_by_revenue`?
4. **Who pays.** Which model and which API key run the judge, and who pays for it?
5. **Where it shows.** Only in the CLI, or also in the app's test history?

## Local setup problem with `nao test`

`nao test` calls the backend at `localhost:5005`, but the backend stops on startup because the local database has no `cloud_billing_policy`. A normal migration cannot fix it: the table from migration `0122` already exists, but the migration history does not say `0122` ran, so running it again fails with "table already exists". The `EPIPE` errors from the frontend only appear because `npm run dev` stops the other processes when one fails.

Fix it by syncing the database schema. Read what the command proposes, and refuse if it wants to delete anything:

```bash
nvm use
npm run -w @nao/backend db:push -- --strict --verbose
npm run dev:backend
```

Use Node 22.23.4, the version the repository expects: Node 26 cannot load `better-sqlite3`. Do not reset the database. Also, the globally installed CLI is version `0.3.14`, not the code of this branch.
