/**
 * Serves the recorded conversations of `tests/e2e/recordings` as an OpenAI-compatible LLM, to replay them in the app
 * without a model: `npm run -w @nao/backend fake-llm [port]`.
 */
import { RECORDINGS_DIR, startFakeLlmServer } from '../tests/helpers/fake-llm-server';

const port = Number(process.argv[2] ?? 5099);
const llm = await startFakeLlmServer({ port });

console.log(`Replaying ${RECORDINGS_DIR} at ${llm.baseUrl}. Point a project at it in its nao_config.yaml:

llm:
  providers:
  - provider: openai-compatible
    base_url: ${llm.baseUrl}
    models:
    - id: recorded
      default: true
`);
