# Recorded conversations

The fake LLM of the e2e tests (`tests/helpers/fake-llm-server.ts`) plays these files instead of calling a model, so every
run gives the same answer for free.

```yaml
description: What the conversation shows, in one sentence.
messages:
    - user: How many orders per status? # the user's message, unique across all recordings
      turns: # what the model answers, one entry per agent step
          - tool: execute_sql # a tool call: the tool's name and its input
            input:
                sql_query: SELECT status, count(*) AS orders FROM orders GROUP BY status
                database_id: duckdb-jaffle-shop
          - tool: display_chart
            input:
                query_id: '{{ last_query_id }}' # the id of the latest query result
                chart_type: bar
                x_axis_key: status
                x_axis_type: category
                series:
                    - data_key: orders
          - text: Most orders are completed. # the final answer ends the turn
    - user: And only the completed ones? # a follow-up in the same chat
      turns:
          - text: ...
```

- A turn is a `tool` call, several `tools` calls made at once, a `text` answer, hidden `thinking`, or an `error` status the LLM endpoint fails with
  (`error: 500`).
- `cut_off: true` ends a turn at the output token limit, as if the model had more to write. The arguments of its last
  tool call are then incomplete.
- The latest user message picks the recorded message it contains, and the number of agent steps since then picks the
  turn, so a recording replays the same way in tests and in the app.
- Tools and their inputs are listed in `apps/shared/src/tools/`. The project is a copy of `example/` with its DuckDB
  database `duckdb-jaffle-shop`.

Try a recording in the app with `npm run -w @nao/backend fake-llm`, which prints the `llm` block to put in a project's
`nao_config.yaml`.

A test can keep the agent's next answer waiting with `stack.llm.hold()`, act while the chat is still running (queue or
steer a message), then call `release()` on the handle `hold()` returned. Set `E2E_HEADED=1` to watch the browser tests in a visible, slowed-down Chrome.
