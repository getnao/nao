import json
import os
import threading
from collections.abc import Callable
from dataclasses import dataclass, fields
from typing import Any, TypeVar

import requests

from nao_core.auth import clear_stored_auth, get_auth_session, interactive_login, login
from nao_core.config.llm import ModelCosts
from nao_core.config.test import ComparisonConfig
from nao_core.ui import UI

from .case import TestCase

BACKEND_URL = os.getenv("BACKEND_URL", "http://localhost:5005")
CONNECT_TIMEOUT_SECONDS = 10
# The agent answers a test with as many tool calls as it needs, so only a request silent for far longer is dropped.
RUN_TEST_TIMEOUT = (CONNECT_TIMEOUT_SECONDS, 30 * 60)
REASONING_EFFORTS_TIMEOUT = (CONNECT_TIMEOUT_SECONDS, 30)
VALIDATE_TESTS_TIMEOUT = (CONNECT_TIMEOUT_SECONDS, 30)
# The backend validates at most 1,000 files per request, in a body capped at 35 MB.
MAX_VALIDATE_FILES = 1_000
MAX_VALIDATE_REQUEST_BYTES = 10 * 1024 * 1024

DataclassT = TypeVar("DataclassT")


@dataclass
class TokenUsage:
    """Token usage from running a test prompt."""

    inputTotalTokens: int | None = None
    inputNoCacheTokens: int | None = None
    inputCacheReadTokens: int | None = None
    inputCacheWriteTokens: int | None = None
    outputTotalTokens: int | None = None
    outputTextTokens: int | None = None
    outputReasoningTokens: int | None = None
    totalTokens: int | None = None


@dataclass
class TokenCost:
    """Token cost from running a test prompt."""

    inputNoCache: float | None = None
    inputCacheRead: float | None = None
    inputCacheWrite: float | None = None
    output: float | None = None
    totalCost: float | None = None


@dataclass
class VerificationResult:
    """Result from running a verification prompt."""

    data: list[dict[str, Any]] | None
    expectedData: list[dict[str, Any]]
    expectedColumns: list[str]
    sql: str | None = None
    error: str | None = None


@dataclass
class TestVerdict:
    """Pass/fail decision computed by the backend, absent on servers that predate it."""

    passed: bool
    message: str
    comparison: str | None = None
    strictPassed: bool | None = None
    checks: list[dict[str, Any]] | None = None
    judgeCost: float | None = None


@dataclass
class TestResult:
    """Result from running a test prompt."""

    text: str
    tool_calls: list[dict[str, Any]]
    usage: TokenUsage
    cost: TokenCost
    finish_reason: str
    duration_ms: int
    verification: VerificationResult | None = None
    verdict: TestVerdict | None = None
    model: str | None = None


class AgentClientError(Exception):
    """Error from the agent client."""

    pass


class AgentClient:
    """Client for interacting with the nao agent API."""

    def __init__(
        self,
        backend_url: str = BACKEND_URL,
        email: str | None = None,
        password: str | None = None,
        api_key: str | None = None,
        project_name: str | None = None,
    ):
        self.backend_url = backend_url
        self._email = email
        self._password = password
        self._api_key = api_key
        self._project_name = project_name
        self._session: requests.Session | None = None
        self._auth_lock = threading.Lock()
        self._auth_generation = 0
        self._reauth_failed = False

    def _get_session(self) -> tuple[requests.Session, int]:
        """Get or create an authenticated session, with its auth generation."""
        with self._auth_lock:
            if self._session is None:
                self._session = self._create_session()
            return self._session, self._auth_generation

    def _create_session(self) -> requests.Session:
        if not self._api_key:
            return get_auth_session(self.backend_url, email=self._email, password=self._password)

        session = requests.Session()
        session.headers["Authorization"] = f"Bearer {self._api_key}"
        if self._project_name:
            session.headers["x-nao-project-name"] = self._project_name
        return session

    def _handle_auth_retry(self, generation: int) -> bool:
        """Handle 401 by re-authenticating. Only one thread re-authenticates at a time."""
        if self._api_key:
            return False

        with self._auth_lock:
            if self._auth_generation != generation:
                return True
            if self._reauth_failed:
                return False

            UI.warn("Session expired or unauthorized.")
            clear_stored_auth()
            self._session = None

            if self._email and self._password:
                authenticated = login(self.backend_url, self._email, self._password) is not None
            else:
                authenticated = interactive_login(self.backend_url)

            if authenticated:
                self._auth_generation += 1
            else:
                self._reauth_failed = True
            return authenticated

    def run_test(
        self,
        test_case: TestCase,
        provider: str | None = None,
        model_id: str | None = None,
        llm_config_id: str | None = None,
        costs: ModelCosts | None = None,
        comparison: ComparisonConfig | None = None,
        retry_auth: bool = True,
        reasoning_effort: str | None = None,
    ) -> TestResult:
        """Run a test prompt and return the result, on the default chat model of the app without a provider."""
        session, auth_generation = self._get_session()
        payload: dict[str, Any] = {"prompt": test_case.prompt}

        if provider and model_id:
            payload["model"] = {"provider": provider, "modelId": model_id}
            if llm_config_id:
                payload["model"]["llmConfigId"] = llm_config_id
            if reasoning_effort:
                payload["model"]["reasoningEffort"] = reasoning_effort

        payload["checks"] = test_case.checks

        if comparison is not None:
            payload["comparison"] = comparison.model_dump(exclude_none=True)

        cost_payload = serialize_model_costs(costs)
        if cost_payload is not None:
            payload["meta"] = {"costs": cost_payload}

        response = send_request(
            session.post, f"{self.backend_url}/api/test/run", json=payload, timeout=RUN_TEST_TIMEOUT
        )

        if response.status_code == 401:
            if retry_auth and self._handle_auth_retry(auth_generation):
                return self.run_test(
                    test_case,
                    provider,
                    model_id,
                    llm_config_id=llm_config_id,
                    costs=costs,
                    comparison=comparison,
                    reasoning_effort=reasoning_effort,
                    retry_auth=False,
                )
            raise AgentClientError(
                "Invalid API key." if self._api_key else "Unauthorized. Please check your credentials."
            )

        if response.status_code != 200:
            raise AgentClientError(describe_failed_response(response))

        data = read_json(response)
        return TestResult(
            text=data["text"],
            tool_calls=data["toolCalls"],
            usage=TokenUsage(**data["usage"]),
            cost=TokenCost(**data["cost"]),
            finish_reason=data["finishReason"],
            duration_ms=data.get("durationMs", 0),
            verification=from_known_fields(VerificationResult, data["verification"])
            if data.get("verification")
            else None,
            verdict=from_known_fields(TestVerdict, data["verdict"]) if data.get("verdict") else None,
            model=f"{data['model']['provider']}:{data['model']['modelId']}" if data.get("model") else None,
        )

    def get_reasoning_efforts(self, provider: str, model_id: str, retry_auth: bool = True) -> list[str]:
        """List the reasoning efforts the backend can run a model at, from the lowest."""
        session, auth_generation = self._get_session()
        response = send_request(
            session.get,
            f"{self.backend_url}/api/test/reasoning-efforts",
            params={"provider": provider, "modelId": model_id},
            timeout=REASONING_EFFORTS_TIMEOUT,
        )

        if response.status_code == 401:
            if retry_auth and self._handle_auth_retry(auth_generation):
                return self.get_reasoning_efforts(provider, model_id, retry_auth=False)
            raise AgentClientError(
                "Invalid API key." if self._api_key else "Unauthorized. Please check your credentials."
            )

        if response.status_code == 404:
            raise AgentClientError("This nao server cannot run models at reasoning efforts, update it first.")

        if response.status_code != 200:
            raise AgentClientError(describe_failed_response(response))

        return read_json(response)["reasoningEfforts"]

    def validate_tests(self, files: list[dict[str, str]]) -> dict[str, Any]:
        """Validate raw test files with the backend's canonical schema, in requests the backend accepts."""
        results = [self._validate_test_batch(batch) for batch in batch_test_files(files)]
        return {
            "tests": [test for result in results for test in result.get("tests", [])],
            "invalidFiles": [file for result in results for file in result.get("invalidFiles", [])],
        }

    def _validate_test_batch(self, files: list[dict[str, str]], retry_auth: bool = True) -> dict[str, Any]:
        session, auth_generation = self._get_session()
        response = send_request(
            session.post,
            f"{self.backend_url}/api/test/validate",
            json={"files": files},
            timeout=VALIDATE_TESTS_TIMEOUT,
        )

        if response.status_code == 401:
            if retry_auth and self._handle_auth_retry(auth_generation):
                return self._validate_test_batch(files, retry_auth=False)
            raise AgentClientError(
                "Invalid API key." if self._api_key else "Unauthorized. Please check your credentials."
            )
        if response.status_code == 404:
            raise AgentClientError("This nao server cannot validate test files, update it first.")
        if response.status_code != 200:
            raise AgentClientError(describe_failed_response(response))
        return read_json(response)


_client: AgentClient | None = None


def get_client(
    email: str | None = None,
    password: str | None = None,
    api_key: str | None = None,
    project_name: str | None = None,
) -> AgentClient:
    """Get or create the module-level agent client."""
    global _client
    if _client is None:
        _client = AgentClient(
            BACKEND_URL,
            email=email,
            password=password,
            api_key=api_key,
            project_name=project_name,
        )
    return _client


def batch_test_files(files: list[dict[str, str]]) -> list[list[dict[str, str]]]:
    """Split test files so each request stays within the file count and body size the backend accepts."""
    batches: list[list[dict[str, str]]] = [[]]
    batch_bytes = 0
    for file in files:
        file_bytes = len(json.dumps(file))
        if batches[-1] and (
            len(batches[-1]) >= MAX_VALIDATE_FILES or batch_bytes + file_bytes > MAX_VALIDATE_REQUEST_BYTES
        ):
            batches.append([])
            batch_bytes = 0
        batches[-1].append(file)
        batch_bytes += file_bytes
    return batches


def send_request(request: Callable[..., requests.Response], url: str, **kwargs: Any) -> requests.Response:
    """A dropped connection or a timeout fails the request like an error status does."""
    try:
        return request(url, **kwargs)
    except requests.RequestException as error:
        raise AgentClientError(f"Request failed: {error}") from error


def describe_failed_response(response: requests.Response) -> str:
    """Show the reason the nao server gives: Fastify's `message`, then the routes' `error`, then the raw body."""
    try:
        body = response.json()
    except ValueError:
        body = None
    fields = body if isinstance(body, dict) else {}
    reason = next((fields[key] for key in ("message", "error") if isinstance(fields.get(key), str)), None)
    return reason or f"Request failed: {response.status_code} {response.text}"


def read_json(response: requests.Response) -> Any:
    try:
        return response.json()
    except ValueError as error:
        raise AgentClientError(f"The nao server sent a response that is not JSON: {error}") from error


def serialize_model_costs(costs: ModelCosts | None) -> dict[str, float] | None:
    """Convert config costs to the backend API shape, omitting the token types left unpriced."""
    if costs is None:
        return None

    priced = {
        "inputNoCache": costs.input_no_cache,
        "inputCacheRead": costs.input_cache_read,
        "inputCacheWrite": costs.input_cache_write,
        "output": costs.output,
    }
    serialized = {key: value for key, value in priced.items() if value is not None}
    return serialized or None


def from_known_fields(cls: type[DataclassT], data: dict[str, Any]) -> DataclassT:
    """Build a dataclass from an API payload, ignoring the fields newer servers add."""
    known_fields = {field.name for field in fields(cls)}
    return cls(**{key: value for key, value in data.items() if key in known_fields})
