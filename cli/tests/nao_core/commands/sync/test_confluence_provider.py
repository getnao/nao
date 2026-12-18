"""Unit tests for the Confluence sync provider."""

from pathlib import Path
from unittest.mock import patch

import httpx
import pytest
import yaml

from nao_core.commands.sync.providers.confluence.client import (
    Ancestor,
    ConfluenceClient,
    ConfluencePage,
    PageRef,
    extract_page_id,
)
from nao_core.commands.sync.providers.confluence.provider import (
    ConfluenceSyncProvider,
    build_label_cql,
    html_to_markdown,
    page_relative_path,
    quote_cql,
    read_existing_versions,
    read_frontmatter,
    render_document,
    segment,
)
from nao_core.config.confluence import ConfluenceConfig


def cloud_config(
    *,
    pages: list[str] | None = None,
    page_trees: list[str] | None = None,
    labels: list[str] | None = None,
    spaces: list[str] | None = None,
) -> ConfluenceConfig:
    return ConfluenceConfig(
        base_url="https://acme.atlassian.net/wiki",
        deployment="cloud",
        email="me@acme.com",
        api_token="secret",
        pages=pages or [],
        page_trees=page_trees or [],
        labels=labels or [],
        spaces=spaces or [],
    )


def page(
    page_id: str,
    title: str = "Page",
    version: int = 1,
    html: str = "<p>body</p>",
    content_type: str = "page",
    ancestors: list[Ancestor] | None = None,
) -> ConfluencePage:
    return ConfluencePage(
        id=page_id,
        title=title,
        space_key="ENG",
        version=version,
        html=html,
        url=f"https://acme.atlassian.net/wiki/pages/{page_id}",
        content_type=content_type,
        ancestors=ancestors or [],
    )


class FakeClient:
    """A stand-in for ConfluenceClient serving pages from memory and a fixed search result."""

    def __init__(self, pages: dict[str, ConfluencePage], search: list[PageRef] | None = None):
        self._pages = pages
        self._search = search or []
        self.fetched: list[str] = []

    def __enter__(self) -> "FakeClient":
        return self

    def __exit__(self, *_: object) -> None:
        pass

    def get_page(self, page_id: str) -> ConfluencePage:
        self.fetched.append(page_id)
        if page_id not in self._pages:
            raise RuntimeError(f"page {page_id} is unavailable")
        return self._pages[page_id]

    def search_refs(self, cql: str):
        return iter(self._search)


def patched(fake: FakeClient):
    return patch(
        "nao_core.commands.sync.providers.confluence.provider.ConfluenceClient",
        return_value=fake,
    )


def test_extract_page_id_reads_ids_and_urls():
    assert extract_page_id("123456") == "123456"
    assert extract_page_id("https://acme.atlassian.net/wiki/spaces/ENG/pages/123456/Runbook") == "123456"
    assert extract_page_id("https://confluence.acme.com/pages/viewpage.action?pageId=987654") == "987654"


def test_extract_page_id_rejects_a_title_only_url():
    with pytest.raises(ValueError):
        extract_page_id("https://confluence.acme.com/display/ENG/Runbook")


GATEWAY_URL = "https://api.atlassian.com/ex/confluence/cloud-id/wiki"
SITE_URL = "https://acme.atlassian.net/wiki"
CQL = 'space = "CLO" and type in (page, blogpost)'


def search_result(page_id: str = "42", *, links: dict | None = None) -> dict:
    return {
        "id": page_id,
        "type": "page",
        "title": "Runbook",
        "space": {"key": "ENG"},
        "version": {"number": 7},
        "body": {"export_view": {"value": "<p>body</p>"}},
        "ancestors": [{"id": "1", "title": "Root"}],
        "_links": links if links is not None else {"webui": f"/spaces/ENG/pages/{page_id}/Runbook"},
    }


def client_serving(payload: dict, requests: list[httpx.Request], *, base_url: str = GATEWAY_URL) -> ConfluenceClient:
    def respond(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(200, json=payload)

    config = cloud_config(pages=["42"]).model_copy(update={"base_url": base_url})
    return ConfluenceClient(config, transport=httpx.MockTransport(respond))


def gateway_search_client(respond) -> ConfluenceClient:
    config = ConfluenceConfig(
        base_url=GATEWAY_URL,
        deployment="server",
        personal_access_token="token",
        spaces=["CLO"],
    )
    return ConfluenceClient(config, transport=httpx.MockTransport(respond))


def search_results(ids: range) -> list[dict]:
    return [{"id": str(page_id), "version": {"number": 1}} for page_id in ids]


def test_get_page_reads_the_page_through_a_cql_search_on_its_id():
    requests: list[httpx.Request] = []
    payload = {"results": [search_result("42")], "_links": {"base": SITE_URL}}

    with client_serving(payload, requests) as client:
        fetched = client.get_page("42")

    assert requests[0].url.path == "/ex/confluence/cloud-id/wiki/rest/api/content/search"
    assert requests[0].url.params["cql"] == "id=42"
    assert requests[0].url.params["expand"] == "body.export_view,version,space,ancestors"
    assert fetched == ConfluencePage(
        id="42",
        title="Runbook",
        space_key="ENG",
        version=7,
        html="<p>body</p>",
        url=f"{SITE_URL}/spaces/ENG/pages/42/Runbook",
        content_type="page",
        ancestors=[Ancestor(id="1", title="Root")],
    )


def test_get_page_raises_a_clear_error_when_the_search_finds_nothing():
    with (
        client_serving({"results": [], "_links": {"base": SITE_URL}}, []) as client,
        pytest.raises(LookupError, match="Confluence page 42 was not found"),
    ):
        client.get_page("42")


def test_get_page_never_returns_a_different_page_than_the_one_asked_for():
    with (
        client_serving({"results": [search_result("7")]}, []) as client,
        pytest.raises(LookupError, match="Confluence page 42 was not found"),
    ):
        client.get_page("42")


def test_get_page_rejects_an_id_that_is_not_numeric_before_searching():
    requests: list[httpx.Request] = []

    with (
        client_serving({"results": []}, requests) as client,
        pytest.raises(ValueError, match="not a Confluence page ID"),
    ):
        client.get_page("42 or type=page")

    assert requests == []


def test_get_page_prefers_the_base_link_of_the_page_itself():
    result = search_result("42", links={"base": "https://other.atlassian.net/wiki", "webui": "/pages/42"})

    with client_serving({"results": [result], "_links": {"base": SITE_URL}}, []) as client:
        assert client.get_page("42").url == "https://other.atlassian.net/wiki/pages/42"


def test_get_page_falls_back_to_the_base_url_without_a_base_link():
    with client_serving({"results": [search_result("42")]}, [], base_url=f"{SITE_URL}/") as client:
        assert client.get_page("42").url == f"{SITE_URL}/spaces/ENG/pages/42/Runbook"


def test_get_page_links_a_page_without_a_web_path_by_its_id_on_the_site():
    result = search_result("42", links={})

    with client_serving({"results": [result], "_links": {"base": SITE_URL}}, []) as client:
        assert client.get_page("42").url == f"{SITE_URL}/pages/viewpage.action?pageId=42"


def test_search_refs_follows_the_cloud_gateway_cursor():
    requests: list[httpx.Request] = []

    def respond(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if request.url.params.get("cursor") == "page-2":
            return httpx.Response(200, json={"results": search_results(range(51, 64)), "_links": {}})
        return httpx.Response(
            200,
            json={
                "results": search_results(range(1, 51)),
                "_links": {"next": ("/rest/api/content/search?cql=ignored&limit=10&expand=body.storage&cursor=page-2")},
            },
        )

    with gateway_search_client(respond) as client:
        refs = list(client.search_refs(CQL))

    assert refs == [PageRef(str(page_id), version=1) for page_id in range(1, 64)]
    assert requests[0].url.params["start"] == "0"
    assert requests[1].url.params["cursor"] == "page-2"
    assert "start" not in requests[1].url.params
    assert requests[1].url.params["cql"] == CQL
    assert requests[1].url.params["limit"] == "50"
    assert requests[1].url.params["expand"] == "version,space"


def test_search_refs_still_follows_a_server_offset():
    requests: list[httpx.Request] = []

    def respond(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if request.url.params["start"] == "50":
            return httpx.Response(200, json={"results": search_results(range(51, 64)), "_links": {}})
        return httpx.Response(
            200,
            json={
                "results": search_results(range(1, 51)),
                "_links": {"next": "/rest/api/content/search?start=50"},
            },
        )

    with gateway_search_client(respond) as client:
        refs = list(client.search_refs(CQL))

    assert [ref.id for ref in refs] == [str(page_id) for page_id in range(1, 64)]
    assert [request.url.params["start"] for request in requests] == ["0", "50"]
    assert all("cursor" not in request.url.params for request in requests)


def test_search_refs_falls_back_to_the_number_of_results_read():
    requests: list[httpx.Request] = []

    def respond(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if request.url.params["start"] == "50":
            return httpx.Response(200, json={"results": search_results(range(51, 64)), "_links": {}})
        return httpx.Response(
            200,
            json={
                "results": search_results(range(1, 51)),
                "_links": {"next": "/rest/api/content/search"},
            },
        )

    with gateway_search_client(respond) as client:
        refs = list(client.search_refs(CQL))

    assert [ref.id for ref in refs] == [str(page_id) for page_id in range(1, 64)]
    assert [request.url.params["start"] for request in requests] == ["0", "50"]


def test_search_refs_rejects_a_repeated_continuation():
    requests: list[httpx.Request] = []

    def respond(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(
            200,
            json={
                "results": search_results(range(1, 51)),
                "_links": {"next": "/rest/api/content/search?cursor=same"},
            },
        )

    with (
        gateway_search_client(respond) as client,
        pytest.raises(RuntimeError, match="repeated pagination value cursor='same'"),
    ):
        list(client.search_refs(CQL))

    assert len(requests) == 2


def test_segment_always_carries_the_page_id():
    assert segment("Runbook Details", "123456") == "runbook-details-123456"
    assert segment("!!!", "123456") == "123456"
    assert segment("", "123456") == "123456"


def test_page_relative_path_mirrors_the_tree():
    ancestors = [Ancestor("10", "Engineering"), Ancestor("20", "Runbooks")]
    path = page_relative_path(page("100", title="DB failover", ancestors=ancestors))

    assert path == Path("space=ENG/engineering-10/runbooks-20/db-failover-100.md")


def test_page_relative_path_places_a_root_page_directly_under_its_space():
    assert page_relative_path(page("100", title="Overview")) == Path("space=ENG/overview-100.md")


def test_page_relative_path_groups_blogposts_under_a_blog_folder():
    path = page_relative_path(page("100", title="Release notes", content_type="blogpost"))

    assert path == Path("space=ENG/blog/release-notes-100.md")


def test_html_to_markdown_converts_and_strips_images():
    markdown = html_to_markdown('<h1>Title</h1><p>Text</p><p><img src="https://x/att.png" alt="a"></p>')

    assert "# Title" in markdown
    assert "Text" in markdown
    assert "att.png" not in markdown
    assert "[image]" in markdown


def test_render_document_records_versioned_frontmatter():
    document = render_document(page("100", title="Runbook", version=7))

    meta = yaml.safe_load(document.split("---")[1])
    assert meta["id"] == "100"
    assert meta["title"] == "Runbook"
    assert meta["version"] == 7
    assert meta["space"] == "ENG"
    assert document.rstrip().endswith("body")


@pytest.mark.parametrize("title", ["Schema: Orders", "# Draft", "true", "2026-01-01", '"quoted"'])
def test_render_document_keeps_yaml_significant_titles_readable(title):
    meta = yaml.safe_load(render_document(page("100", title=title)).split("---")[1])
    assert meta["title"] == title


def test_build_label_cql_scopes_to_a_space_when_asked():
    assert build_label_cql("glossary") == 'label = "glossary" and type in (page, blogpost)'
    assert build_label_cql("DATA:glossary") == 'label = "glossary" and space = "DATA" and type in (page, blogpost)'


def test_build_label_cql_escapes_quotes_and_backslashes():
    assert build_label_cql('gl"ossary') == 'label = "gl\\"ossary" and type in (page, blogpost)'
    assert build_label_cql("SP\\ACE:tag") == 'label = "tag" and space = "SP\\\\ACE" and type in (page, blogpost)'


def test_quote_cql_wraps_and_escapes():
    assert quote_cql("ENG") == '"ENG"'
    assert quote_cql('a"b\\c') == '"a\\"b\\\\c"'


def test_read_frontmatter_keeps_a_title_that_contains_a_delimiter(tmp_path: Path):
    file_path = tmp_path / "page.md"
    file_path.write_text(render_document(page("100", title="Before --- After", version=9)), encoding="utf-8")

    meta = read_frontmatter(file_path)

    assert meta["title"] == "Before --- After"
    assert meta["version"] == 9


def test_read_existing_versions_walks_the_tree(tmp_path: Path):
    nested = tmp_path / "space=ENG" / "runbooks-20"
    nested.mkdir(parents=True)
    (nested / "db-failover-100.md").write_text(render_document(page("100", version=4)), encoding="utf-8")
    (tmp_path / "loose.md").write_text("no frontmatter here", encoding="utf-8")

    versions = read_existing_versions(tmp_path)

    assert versions["100"] == (nested / "db-failover-100.md", 4)
    assert "loose" not in versions


def test_sync_writes_explicit_pages_under_their_space(tmp_path: Path):
    provider = ConfluenceSyncProvider()
    fake = FakeClient({"100": page("100", title="Runbook")})

    with patched(fake):
        result = provider.sync([cloud_config(pages=["100"])], tmp_path)

    assert result.items_synced == 1
    assert (tmp_path / "space=ENG" / "runbook-100.md").exists()
    assert fake.fetched == ["100"]


def test_sync_expands_a_page_tree(tmp_path: Path):
    provider = ConfluenceSyncProvider()
    fake = FakeClient(
        {"100": page("100", title="Root"), "200": page("200", title="Child")},
        search=[PageRef("200", version=1)],
    )

    with patched(fake):
        result = provider.sync([cloud_config(page_trees=["100"])], tmp_path)

    assert sorted(fake.fetched) == ["100", "200"]
    assert result.items_synced == 2


def test_sync_pulls_pages_for_a_label(tmp_path: Path):
    provider = ConfluenceSyncProvider()
    fake = FakeClient({"100": page("100")}, search=[PageRef("100", version=1)])

    with patched(fake):
        result = provider.sync([cloud_config(labels=["data-catalog"])], tmp_path)

    assert fake.fetched == ["100"]
    assert result.items_synced == 1


@pytest.mark.parametrize(
    ("remote_version", "expected_fetched", "expected_details"),
    [
        (5, [], {"synced": 0, "unchanged": 1, "removed": 0}),
        (6, ["100"], {"synced": 1, "unchanged": 0, "removed": 0}),
    ],
    ids=["skips_a_page_unchanged_since_last_run", "refetches_a_page_that_changed"],
)
def test_sync_compares_page_versions_with_last_run(tmp_path: Path, remote_version, expected_fetched, expected_details):
    provider = ConfluenceSyncProvider()
    existing = tmp_path / "space=ENG"
    existing.mkdir(parents=True)
    (existing / "page-100.md").write_text(render_document(page("100", version=5)), encoding="utf-8")
    fake = FakeClient({"100": page("100", version=remote_version)}, search=[PageRef("100", version=remote_version)])

    with patched(fake):
        result = provider.sync([cloud_config(spaces=["ENG"])], tmp_path)

    assert fake.fetched == expected_fetched
    assert result.details == expected_details


def test_sync_removes_stale_pages_and_prunes_empty_dirs(tmp_path: Path):
    provider = ConfluenceSyncProvider()
    stale_dir = tmp_path / "space=OLD" / "gone-999"
    stale_dir.mkdir(parents=True)
    (stale_dir / "stale-888.md").write_text("outdated", encoding="utf-8")
    fake = FakeClient({"100": page("100")})

    with patched(fake):
        result = provider.sync([cloud_config(pages=["100"])], tmp_path)

    assert not (stale_dir / "stale-888.md").exists()
    assert not (tmp_path / "space=OLD").exists()
    assert result.details is not None and result.details["removed"] == 1


def test_sync_keeps_existing_files_when_a_page_failed(tmp_path: Path):
    provider = ConfluenceSyncProvider()
    stale = tmp_path / "space=OLD"
    stale.mkdir(parents=True)
    (stale / "stale-999.md").write_text("outdated", encoding="utf-8")
    fake = FakeClient({"100": page("100")})

    with patched(fake):
        result = provider.sync([cloud_config(pages=["100", "404"])], tmp_path)

    assert (stale / "stale-999.md").read_text() == "outdated"
    assert result.details is not None and result.details["removed"] == 0
    assert result.error == "Failed to sync 1 Confluence page"


def test_sync_places_a_blogpost_under_blog(tmp_path: Path):
    provider = ConfluenceSyncProvider()
    fake = FakeClient({"100": page("100", title="Release", content_type="blogpost")})

    with patched(fake):
        provider.sync([cloud_config(pages=["100"])], tmp_path)

    assert (tmp_path / "space=ENG" / "blog" / "release-100.md").exists()


def test_get_pages_batches_ids_in_single_cql_request():
    requests: list[httpx.Request] = []
    payload = {
        "results": [search_result("42"), search_result("99"), search_result("777")],
        "_links": {"base": SITE_URL},
    }

    with client_serving(payload, requests) as client:
        fetched = client.get_pages(["42", "99", "42"])

    assert len(requests) == 1
    assert requests[0].url.params["cql"] == "id in (42,99)"
    assert set(fetched) == {"42", "99"}


def test_get_pages_rejects_non_numeric_id_before_requesting():
    requests: list[httpx.Request] = []

    with (
        client_serving({"results": []}, requests) as client,
        pytest.raises(ValueError, match="not a Confluence page ID"),
    ):
        client.get_pages(["42", "bad-id"])

    assert requests == []


def test_fetch_pages_batches_and_falls_back_for_missing_ids():
    from typing import Any, cast

    from nao_core.commands.sync.providers.confluence.provider import fetch_pages

    class BatchClient(FakeClient):
        def __init__(self, pages_map: dict[str, ConfluencePage]):
            super().__init__(pages_map)
            self.batches: list[list[str]] = []

        def get_pages(self, page_ids: list[str]) -> dict[str, ConfluencePage]:
            self.batches.append(list(page_ids))
            return {pid: self._pages[pid] for pid in page_ids if pid == "100" and pid in self._pages}

    client = BatchClient({"100": page("100", title="First"), "200": page("200", title="Second")})

    fetched, failed = fetch_pages(cast(Any, client), ["100", "200", "404"], threads=1)

    assert client.batches == [["100", "200", "404"]]
    assert client.fetched == ["200", "404"]
    assert [p.id for p in fetched] == ["100", "200"]
    assert failed == 1


def test_read_frontmatter_reads_only_header_without_loading_large_body(tmp_path: Path):
    file_path = tmp_path / "large.md"
    doc = render_document(page("100", title="Big Doc", version=12)) + ("x" * 200_000)
    file_path.write_text(doc, encoding="utf-8")

    meta = read_frontmatter(file_path)

    assert meta["id"] == "100"
    assert meta["version"] == 12
