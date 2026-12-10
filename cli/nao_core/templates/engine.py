"""Template engine for rendering Jinja2 templates with user overrides."""

import logging
import os
import threading
from collections.abc import Callable
from pathlib import Path
from typing import Any

from jinja2 import Environment, FileSystemLoader, select_autoescape

from nao_core.config.llm import (
    OPENAI_COMPATIBLE_PROVIDERS,
    PROVIDER_AUTH,
    LLMConfig,
    LLMProvider,
    ProviderConfig,
    databricks,
)

logger = logging.getLogger(__name__)

# Path to the default templates shipped with nao
DEFAULT_TEMPLATES_DIR = Path(__file__).parent / "defaults"

ANTHROPIC_MAX_OUTPUT_TOKENS = 4096
_UNSET = object()


class TemplateEngine:
    """Jinja2 template engine with support for user overrides.

    Templates are looked up in the following order:
    1. User's project `templates/` directory (if exists)
    2. Default templates shipped with nao

    This allows users to customize output by creating a `templates/` folder
    in their nao project and adding templates with the same names as the defaults.

    Example:
        If the default template is `databases/preview.md.j2`, the user can
        override it by creating `<project_root>/templates/databases/preview.md.j2`.
    """

    def __init__(
        self,
        project_path: Path | None = None,
        llm_config: LLMConfig | ProviderConfig | None = None,
        annotation_model: str | None = None,
    ):
        """Initialize the template engine.

        Args:
            project_path: Path to the nao project root. If provided,
                          templates in `<project_path>/templates/` will
                          take precedence over defaults.
            llm_config: Optional LLM settings used by the prompt(...) template helper. A full
                        `LLMConfig` is narrowed down to the provider owning the annotation model.
            annotation_model: Model used by prompt(...), when `llm_config` is a single provider.
        """
        self.project_path = project_path
        self.user_templates_dir = project_path / "templates" if project_path else None
        self.llm_config, self.annotation_model = _resolve_annotation(llm_config, annotation_model)
        self._client_lock = threading.Lock()
        self._clients: dict[tuple[Any, ...], Any] = {}
        self._vertex_credentials: Any = _UNSET

        # Build list of template directories (user templates first for override)
        loader_paths: list[Path] = []
        if self.user_templates_dir and self.user_templates_dir.exists():
            loader_paths.append(self.user_templates_dir)
        loader_paths.append(DEFAULT_TEMPLATES_DIR)

        self.env = Environment(
            loader=FileSystemLoader([str(p) for p in loader_paths]),
            autoescape=select_autoescape(default_for_string=False, default=False),
            trim_blocks=True,
            lstrip_blocks=True,
            keep_trailing_newline=True,
        )

        # Register custom filters
        self._register_filters()
        self._register_globals()

    def _register_filters(self) -> None:
        """Register custom Jinja2 filters for templates."""
        import json

        def to_json(value: Any, indent: int | None = None) -> str:
            """Convert value to JSON string."""
            return json.dumps(value, indent=indent, default=str, ensure_ascii=False)

        def truncate_middle(text: str, max_length: int = 50) -> str:
            """Truncate text in the middle if it exceeds max_length."""
            if len(str(text)) <= max_length:
                return str(text)
            half = (max_length - 3) // 2
            text = str(text)
            return text[:half] + "..." + text[-half:]

        def one_line(text: str) -> str:
            """Collapse line breaks and repeated whitespace into single spaces."""
            return " ".join(str(text).split())

        self.env.filters["to_json"] = to_json
        self.env.filters["truncate_middle"] = truncate_middle
        self.env.filters["one_line"] = one_line

        if self.project_path:
            from .context import FileProvider

            self._file_provider = FileProvider(self.project_path)
            self._file_provider.register_filters(self.env)

    def _register_globals(self) -> None:
        """Register template global helper functions."""
        self.env.globals["prompt"] = self._prompt  # type: ignore[assignment]

    def _prompt(self, text: str) -> str:
        """Generate text with the configured LLM.

        This helper is available in Jinja templates as prompt("...").
        """
        if not isinstance(text, str):
            raise ValueError("prompt(...) expects a single string argument.")

        prompt_text = text.strip()
        if not prompt_text:
            return ""

        if not self.llm_config:
            raise RuntimeError(
                "ai_summary generation requires an `llm` config in nao_config.yaml. "
                "Configure `llm.providers` with an `api_key` (when required by provider), and optionally "
                "`llm.annotation_model`, or disable the `ai_summary` accessor."
            )

        if self.llm_config.requires_api_key and not self.llm_config.api_key:
            raise RuntimeError(
                f"ai_summary generation requires an API key for provider '{self.llm_config.provider.value}'. "
                "Set `api_key` on that provider in nao_config.yaml or disable `ai_summary`."
            )

        model = self.annotation_model
        if not model:
            raise RuntimeError("No annotation model configured. Set `llm.annotation_model` in nao_config.yaml.")

        llm_config = self.llm_config
        try:
            if llm_config.provider == LLMProvider.DATABRICKS:
                return self._complete_openai_chat(self._databricks_client(), model, prompt_text)
            if self.llm_config.provider in OPENAI_COMPATIBLE_PROVIDERS:
                return self._generate_openai_compatible(model, prompt_text)
            if self.llm_config.provider == LLMProvider.ANTHROPIC:
                return self._generate_anthropic(model, prompt_text)
            if self.llm_config.provider == LLMProvider.MISTRAL:
                return self._generate_mistral(model, prompt_text)
            if self.llm_config.provider == LLMProvider.GEMINI:
                return self._generate_gemini(model, prompt_text)
            if self.llm_config.provider == LLMProvider.OLLAMA:
                return self._generate_ollama(model, prompt_text)
            if self.llm_config.provider == LLMProvider.BEDROCK:
                return self._generate_bedrock(model, prompt_text)
            if self.llm_config.provider == LLMProvider.VERTEX:
                return self._generate_vertex(model, prompt_text)
        except ImportError as e:
            raise RuntimeError(
                f"Provider '{self.llm_config.provider.value}' is not available in this environment: {e}"
            ) from e
        except Exception as e:
            raise RuntimeError(
                f"ai_summary generation failed with provider '{self.llm_config.provider.value}' and model '{model}': {e}"
            ) from e

        raise RuntimeError(f"Unsupported LLM provider '{self.llm_config.provider.value}' for ai_summary generation.")

    def _databricks_client(self) -> Any:
        """Reuse the client for a personal access token; a service-principal token expires within the hour."""
        llm_config = self.llm_config
        assert llm_config is not None
        if not llm_config.api_key:
            return databricks.openai_client(llm_config)
        return self._get_or_create_client(("databricks",), lambda: databricks.openai_client(llm_config))

    def _get_or_create_client(self, key: tuple[Any, ...], factory: Callable[[], Any]) -> Any:
        with self._client_lock:
            client = self._clients.get(key)
            if client is None:
                client = factory()
                self._clients[key] = client
            return client

    def _generate_openai_compatible(self, model: str, prompt_text: str) -> str:
        """Generate text via OpenAI-compatible chat completion APIs."""
        from nao_core.deps import require_dependency

        require_dependency("openai", "openai", "for OpenAI-compatible LLM providers")
        from openai import OpenAI

        kwargs: dict[str, Any] = {}
        if self.llm_config and self.llm_config.api_key:
            kwargs["api_key"] = self.llm_config.api_key
        elif self.llm_config and not self.llm_config.requires_api_key:
            # The client refuses to start without a key, which endpoints that need no auth ignore.
            kwargs["api_key"] = "no-key"
        if self.llm_config:
            base_url = self.llm_config.base_url or PROVIDER_AUTH[self.llm_config.provider].default_base_url
            if base_url:
                kwargs["base_url"] = base_url

        client = self._get_or_create_client(("openai", kwargs.get("base_url")), lambda: OpenAI(**kwargs))
        return self._complete_openai_chat(client, model, prompt_text)

    def _complete_openai_chat(self, client: Any, model: str, prompt_text: str) -> str:
        """Generate text with a client of the OpenAI chat completion API."""
        response = client.chat.completions.create(
            model=model,
            messages=[{"role": "user", "content": prompt_text}],
        )
        if response.choices and response.choices[0].finish_reason == "length":
            _warn_truncated_output(model)
        content = _message_text(response.choices[0].message.content) if response.choices else None
        if not content:
            raise RuntimeError("Empty response from model.")
        return content.strip()

    def _generate_anthropic(self, model: str, prompt_text: str) -> str:
        """Generate text via Anthropic Messages API."""
        from nao_core.deps import require_dependency

        require_dependency("anthropic", "anthropic", "for Anthropic LLM provider")
        from anthropic import Anthropic

        if not self.llm_config or not self.llm_config.api_key:
            raise RuntimeError("Missing API key for Anthropic.")

        api_key = self.llm_config.api_key
        base_url = self.llm_config.base_url
        client = self._get_or_create_client(
            ("anthropic", base_url),
            lambda: Anthropic(api_key=api_key, base_url=base_url),
        )
        return self._run_anthropic_messages(client, model, prompt_text)

    def _run_anthropic_messages(self, client: Any, model: str, prompt_text: str) -> str:
        """Invoke an Anthropic-compatible client (direct or Vertex) and return the text."""
        response = client.messages.create(
            model=model,
            max_tokens=ANTHROPIC_MAX_OUTPUT_TOKENS,
            messages=[{"role": "user", "content": prompt_text}],
        )
        if response.stop_reason == "max_tokens":
            _warn_truncated_output(model)

        parts: list[str] = []
        for block in response.content:
            text = getattr(block, "text", None)
            if text:
                parts.append(str(text))

        content = "\n".join(parts).strip()
        if not content:
            raise RuntimeError("Empty response from model.")
        return content

    def _generate_mistral(self, model: str, prompt_text: str) -> str:
        """Generate text via Mistral chat completion API."""
        from nao_core.deps import require_dependency

        require_dependency("mistralai", "mistral", "for Mistral LLM provider")
        from mistralai import Mistral
        from mistralai.models.chatcompletionrequest import MessagesTypedDict

        if not self.llm_config or not self.llm_config.api_key:
            raise RuntimeError("Missing API key for Mistral.")

        api_key = self.llm_config.api_key
        client = self._get_or_create_client(("mistral",), lambda: Mistral(api_key=api_key))
        messages: list[MessagesTypedDict] = [{"role": "user", "content": prompt_text}]
        response = client.chat.complete(
            model=model,
            temperature=0,
            messages=messages,
        )
        if response.choices and response.choices[0].finish_reason in ("length", "model_length"):
            _warn_truncated_output(model)
        content = response.choices[0].message.content if response.choices else None
        if not content:
            raise RuntimeError("Empty response from model.")
        return str(content).strip()

    def _generate_gemini(self, model: str, prompt_text: str) -> str:
        """Generate text via Google Gemini API."""
        if not self.llm_config or not self.llm_config.api_key:
            raise RuntimeError("Missing API key for Gemini.")

        return self._run_genai_client(
            {"api_key": self.llm_config.api_key},
            model,
            prompt_text,
            extra="gemini",
            purpose="for Google Gemini LLM provider",
        )

    def _run_genai_client(
        self, client_kwargs: dict[str, Any], model: str, prompt_text: str, *, extra: str, purpose: str
    ) -> str:
        """Build a google-genai client (direct or Vertex) and return the generated text."""
        from nao_core.deps import require_dependency

        require_dependency("google.genai", extra, purpose)
        from google import genai
        from google.genai import types

        cache_key = (
            "genai",
            extra,
            client_kwargs.get("vertexai"),
            client_kwargs.get("project"),
            client_kwargs.get("location"),
        )
        client = self._get_or_create_client(cache_key, lambda: genai.Client(**client_kwargs))
        response = client.models.generate_content(
            model=model,
            contents=prompt_text,
            config=types.GenerateContentConfig(temperature=0),
        )
        if response.candidates and response.candidates[0].finish_reason == types.FinishReason.MAX_TOKENS:
            _warn_truncated_output(model)

        content = getattr(response, "text", None)
        if not content:
            raise RuntimeError("Empty response from model.")
        return str(content).strip()

    def _generate_ollama(self, model: str, prompt_text: str) -> str:
        """Generate text via local Ollama chat API."""
        from nao_core.deps import require_dependency

        require_dependency("ollama", "ollama", "for Ollama LLM provider")
        import ollama

        response = ollama.chat(
            model=model,
            messages=[{"role": "user", "content": prompt_text}],
            options={"temperature": 0},
        )
        content = response.get("message", {}).get("content")
        if not content:
            raise RuntimeError("Empty response from model.")
        return str(content).strip()

    def _generate_bedrock(self, model: str, prompt_text: str) -> str:
        """Generate text via AWS Bedrock Converse API."""
        if not self.llm_config:
            raise RuntimeError("Missing LLM config for Bedrock.")

        if bool(self.llm_config.access_key) != bool(self.llm_config.secret_key):
            raise RuntimeError(
                "Bedrock configuration is incomplete: set both `access_key` and `secret_key` on the provider, "
                "or neither."
            )

        import boto3

        region = self.llm_config.aws_region or os.environ.get("AWS_REGION", "us-east-1")

        client_kwargs: dict[str, Any] = {"region_name": region}
        if self.llm_config.access_key and self.llm_config.secret_key:
            client_kwargs["aws_access_key_id"] = self.llm_config.access_key
            client_kwargs["aws_secret_access_key"] = self.llm_config.secret_key

        client = self._get_or_create_client(
            ("bedrock", region),
            lambda: boto3.client("bedrock-runtime", **client_kwargs),
        )
        response = client.converse(
            modelId=model,
            messages=[{"role": "user", "content": [{"text": prompt_text}]}],
        )

        content_blocks = response.get("output", {}).get("message", {}).get("content", [])
        parts = [str(block.get("text")) for block in content_blocks if isinstance(block, dict) and block.get("text")]
        content = "\n".join(parts).strip()
        if not content:
            raise RuntimeError("Empty response from model.")
        return content

    def _generate_vertex(self, model: str, prompt_text: str) -> str:
        """Generate text via Google Vertex AI (Gemini or Claude models)."""
        if not self.llm_config:
            raise RuntimeError("Missing LLM config for Vertex.")

        project = self.llm_config.gcp_project or os.environ.get("GOOGLE_VERTEX_PROJECT")
        location = self.llm_config.gcp_location or os.environ.get("GOOGLE_VERTEX_LOCATION") or "us-central1"

        if not project:
            raise RuntimeError(
                "Missing GCP project for Vertex. Set `gcp_project` on the vertex provider in nao_config.yaml "
                "or the GOOGLE_VERTEX_PROJECT env var."
            )

        credentials = self._build_vertex_credentials()

        # Claude family on Vertex → Anthropic SDK.
        if model.startswith("claude-"):
            return self._generate_vertex_anthropic(model, prompt_text, project, location, credentials)

        # Everything else (Gemini family) → google-genai.
        return self._generate_vertex_gemini(model, prompt_text, project, location, credentials)

    def _generate_vertex_gemini(
        self, model: str, prompt_text: str, project: str, location: str, credentials: Any
    ) -> str:
        """Generate text via Gemini on Vertex AI using google-genai."""
        client_kwargs: dict[str, Any] = {"vertexai": True, "project": project, "location": location}
        if credentials is not None:
            client_kwargs["credentials"] = credentials

        return self._run_genai_client(
            client_kwargs,
            model,
            prompt_text,
            extra="gemini",
            purpose="for Gemini models on Vertex AI",
        )

    def _generate_vertex_anthropic(
        self, model: str, prompt_text: str, project: str, location: str, credentials: Any
    ) -> str:
        """Generate text via Claude on Vertex AI using the Anthropic SDK."""
        from nao_core.deps import require_dependency

        require_dependency("anthropic", "anthropic", "for Claude models on Vertex AI")
        from anthropic import AnthropicVertex

        client_kwargs: dict[str, Any] = {"project_id": project, "region": location}
        if credentials is not None:
            client_kwargs["credentials"] = credentials

        client = self._get_or_create_client(
            ("vertex_anthropic", project, location),
            lambda: AnthropicVertex(**client_kwargs),
        )
        return self._run_anthropic_messages(client, model, prompt_text)

    def _build_vertex_credentials(self) -> Any:
        """Build explicit GCP credentials from inline JSON or a key file.

        Returns None when no credentials are configured, in which case the
        Google libraries fall back to Application Default Credentials (ADC).
        """
        with self._client_lock:
            if self._vertex_credentials is not _UNSET:
                return self._vertex_credentials

            if not self.llm_config:
                self._vertex_credentials = None
                return None

            json_str = self.llm_config.service_account_json
            key_file = self.llm_config.key_file

            if not json_str and not key_file:
                self._vertex_credentials = None
                return None

            from nao_core.deps import require_dependency

            require_dependency("google.oauth2", "gemini", "for Vertex AI authentication")
            from google.oauth2 import service_account

            scopes = ["https://www.googleapis.com/auth/cloud-platform"]

            if json_str:
                import json as json_lib

                try:
                    info = json_lib.loads(json_str)
                except json_lib.JSONDecodeError as e:
                    raise RuntimeError(f"Invalid `service_account_json`: {e}") from e
                self._vertex_credentials = service_account.Credentials.from_service_account_info(info, scopes=scopes)
                return self._vertex_credentials

            self._vertex_credentials = service_account.Credentials.from_service_account_file(key_file, scopes=scopes)
            return self._vertex_credentials

    def render(self, template_name: str, **context: Any) -> str:
        """Render a template with the given context.

        Args:
            template_name: Name of the template file (e.g., 'databases/preview.md.j2')
            **context: Variables to pass to the template

        Returns:
            Rendered template string
        """
        template = self.env.get_template(template_name)
        return template.render(**context)

    def has_template(self, template_name: str) -> bool:
        """Check if a template exists.

        Args:
            template_name: Name of the template to check

        Returns:
            True if the template exists, False otherwise
        """
        try:
            self.env.get_template(template_name)
            return True
        except Exception:
            return False

    def list_templates(self, prefix: str) -> list[str]:
        """List all available templates under a given prefix.

        Merges defaults and user overrides, returning unique template names.
        """
        templates: set[str] = set()

        # Collect from default templates
        default_dir = DEFAULT_TEMPLATES_DIR / prefix
        if default_dir.exists():
            for path in default_dir.rglob("*.j2"):
                templates.add(f"{prefix}/{path.relative_to(default_dir)}")

        # Collect from user templates (may add new ones or override defaults)
        if self.user_templates_dir:
            user_dir = self.user_templates_dir / prefix
            if user_dir.exists():
                for path in user_dir.rglob("*.j2"):
                    templates.add(f"{prefix}/{path.relative_to(user_dir)}")

        return sorted(templates)


# Global template engine instance (lazily initialized)
_engine: TemplateEngine | None = None
_engine_signature: tuple[str | None, ...] | None = None


def _warn_truncated_output(model: str) -> None:
    logger.warning("Output from model '%s' was truncated at its max output token limit; the text is incomplete.", model)


def _message_text(content: Any) -> str | None:
    """The answer of a chat message, keeping only the text blocks when a reasoning model answers with a list."""
    if not isinstance(content, list):
        return str(content) if content else None
    return "".join(block.get("text", "") for block in content if block.get("type") == "text")


def _resolve_annotation(
    llm_config: LLMConfig | ProviderConfig | None,
    annotation_model: str | None,
) -> tuple[ProviderConfig | None, str | None]:
    """Narrow an LLM config down to the provider and model used by the prompt(...) helper."""
    if isinstance(llm_config, LLMConfig):
        target = llm_config.annotation_target()
        return target if target else (None, None)
    return llm_config, annotation_model


def _llm_signature(
    llm_config: LLMConfig | ProviderConfig | None, annotation_model: str | None
) -> tuple[str | None, ...]:
    """Return a tuple of LLM config values used as a cache key for the template engine."""
    provider_config, model = _resolve_annotation(llm_config, annotation_model)
    if not provider_config:
        return (None,) * 11
    return (
        provider_config.provider.value,
        model,
        provider_config.base_url,
        provider_config.api_key,
        provider_config.access_key,
        provider_config.secret_key,
        provider_config.aws_region,
        provider_config.gcp_project,
        provider_config.gcp_location,
        provider_config.service_account_json,
        provider_config.key_file,
    )


def get_template_engine(
    project_path: Path | None = None,
    llm_config: LLMConfig | ProviderConfig | None = None,
    annotation_model: str | None = None,
) -> TemplateEngine:
    """Get or create the template engine.

    Args:
        project_path: Path to the nao project root.
        llm_config: Optional LLM settings used by prompt(...) helper.
        annotation_model: Model used by prompt(...), when `llm_config` is a single provider.

    Returns:
        The template engine instance
    """
    global _engine, _engine_signature
    signature = (
        str(project_path) if project_path else None,
        *_llm_signature(llm_config, annotation_model),
    )
    if _engine is None or _engine_signature != signature:
        _engine = TemplateEngine(
            project_path=project_path,
            llm_config=llm_config,
            annotation_model=annotation_model,
        )
        _engine_signature = signature
    return _engine
