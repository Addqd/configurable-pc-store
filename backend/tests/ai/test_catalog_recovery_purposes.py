"""Purpose-aware recovery of catalog results after a later specialist failure.

Ordinary searches, verified configuration references, visual search results and
unrelated alternatives are kept in separate purpose records: a failed operation
recovers only its own verified results, never another operation's success and
never another customer's data.
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

from app.ai.shared.image_input import RequestImage
from app.ai.uxo.dependencies import UXODeps
from app.ai.uxo.guards import RunBudget, StoredCatalogSet
from app.ai.uxo.orchestrator import (
    _allowed_value_targets,
    _recovered_catalog,
    _recovered_visual,
)
from app.ai.uxo.schemas import CatalogResult, ChatRequestContext, ToolError
from tests.ai.fakes import RecordingSessionFactory, product, snapshot

EIGHT_SLOTS = {
    "cpu": 1,
    "mobo": 2,
    "gpu": 3,
    "ram": 4,
    "storage": 5,
    "psu": 6,
    "case": 7,
    "cooling": 8,
}
EIGHT_IDS = [1, 2, 3, 4, 5, 6, 7, 8]
ERROR = ToolError(kind="timeout", message="specialist failed late")


def _deps(
    *,
    message: str = "Покажи видеокарты",
    has_image: bool = False,
    owner: str = "guest:owner-a",
    run_id: str = "run-a",
) -> UXODeps:
    return UXODeps(
        user=None,
        locale="ru",
        thread_id="t1",
        run_id=run_id,
        request_context=ChatRequestContext(
            thread_id="t1",
            run_id=run_id,
            message=message,
            has_image_attachment=has_image,
        ),
        draft_snapshot=snapshot(EIGHT_SLOTS),
        budget=RunBudget(
            max_delegations=3,
            timeout_seconds=180.0,
            max_total_requests=60,
            max_total_tool_calls=90,
        ),
        session_factory=RecordingSessionFactory(),
        image=(
            RequestImage(data=b"x", media_type="image/png", width=8, height=8)
            if has_image
            else None
        ),
        owner_scope=owner,
    )


def _ctx(deps: UXODeps) -> Any:
    return SimpleNamespace(deps=deps)


def _reference_record(
    *,
    source: str = "current_draft",
    products: list[Any] | None = None,
    complete: bool = True,
    status: str = "success",
) -> StoredCatalogSet:
    items = products if products is not None else [product(pid) for pid in EIGHT_IDS]
    return StoredCatalogSet(
        purpose=f"reference:{source}",
        source=source,
        product_ids=tuple(item.product_id for item in items),
        products=tuple(items),
        complete=complete,
        missing_ids=(),
        status=status if items else "empty",
        task="build",
    )


def test_ordinary_search_recovers_its_verified_products() -> None:
    deps = _deps()
    assert deps.results is not None
    deps.results.put_catalog_search([product(10), product(11)], query="rtx 4070")
    recovered = _recovered_catalog(_ctx(deps), ERROR)
    assert recovered.status == "partial"
    assert recovered.reference_source == "search"
    assert [item.product_id for item in recovered.products] == [10, 11]
    assert recovered.error is ERROR


def test_configuration_retrieval_preserves_all_eight_slots() -> None:
    deps = _deps()
    assert deps.results is not None
    deps.results.put_catalog_reference(_reference_record())
    # Unrelated earlier SSD alternatives never replace the verified build set.
    deps.results.put_catalog_search([product(99, category="storage")])
    recovered = _recovered_catalog(_ctx(deps), ERROR)
    assert recovered.status == "partial"
    assert recovered.reference_source == "current_draft"
    assert [item.product_id for item in recovered.products] == EIGHT_IDS
    assert all(item.product_id != 99 for item in recovered.products)


def test_verified_empty_ordinary_search_is_honest_no_results() -> None:
    deps = _deps()
    assert deps.results is not None
    deps.results.put_catalog_search([], query="несуществующий товар")
    recovered = _recovered_catalog(_ctx(deps), ERROR)
    assert recovered.status == "no_results"
    assert recovered.products == []
    assert recovered.reference_source == "search"
    assert recovered.error is ERROR


def test_unrecoverable_failure_stays_failed() -> None:
    deps = _deps()
    recovered = _recovered_catalog(_ctx(deps), ERROR)
    assert recovered.status == "failed"
    assert recovered.products == []
    assert recovered.error is ERROR


def test_visual_request_never_recovers_unrelated_ordinary_search() -> None:
    deps = _deps(message="Покажи похожие в каталоге.", has_image=True)
    assert deps.results is not None
    deps.results.put_catalog_search([product(10)], query="unrelated")
    recovered = _recovered_catalog(_ctx(deps), ERROR)
    # An unrelated earlier ordinary search never becomes the answer to a failed
    # visual request.
    assert recovered.status == "failed"
    assert recovered.products == []


def test_visual_recovery_only_uses_verified_visual_results() -> None:
    deps = _deps(message="Найди похожую видеокарту", has_image=True)
    assert deps.results is not None
    deps.results.put_catalog_search([product(10)], query="unrelated")
    deps.results.put_catalog_reference(
        _reference_record(
            source="visual_search",
            products=[product(20), product(21)],
        )
    )
    recovered = _recovered_visual(_ctx(deps), ERROR)
    assert recovered.status == "partial"
    assert recovered.reference_source == "visual_search"
    assert [item.product_id for item in recovered.products] == [20, 21]
    assert all(item.product_id != 10 for item in recovered.products)


def test_visual_recognition_failure_recovers_as_honest_no_results() -> None:
    deps = _deps(message="Найди похожую видеокарту", has_image=True)
    assert deps.results is not None
    from app.ai.uxo.schemas import VisualSearchSummary

    deps.results.put(
        "catalog",
        "catalog_visual_results",
        VisualSearchSummary(recognized=False, stage="recognition_failed"),
    )
    recovered = _recovered_visual(_ctx(deps), ERROR)
    assert recovered.status == "no_results"
    assert recovered.products == []
    assert recovered.reference_source == "visual_search"


def test_visual_partial_result_is_preserved_with_its_classification() -> None:
    deps = _deps(message="Найди похожую видеокарту", has_image=True)
    assert deps.results is not None
    deps.results.put(
        "catalog",
        "catalog_visual_result",
        CatalogResult(
            status="partial",
            products=[product(30)],
            notes=["saved"],
            reference_source="visual_search",
            similar_matches=[30],
        ),
    )
    recovered = _recovered_visual(_ctx(deps), ERROR)
    assert recovered.status == "partial"
    assert [item.product_id for item in recovered.products] == [30]
    assert recovered.exact_matches == []
    assert recovered.similar_matches == [30]


def test_results_are_isolated_by_request_and_owner() -> None:
    deps_a = _deps(owner="guest:owner-a", run_id="run-a")
    deps_b = _deps(owner="guest:owner-b", run_id="run-b")
    assert deps_a.results is not None and deps_b.results is not None
    deps_a.results.put_catalog_search([product(10)], query="rtx")
    # Another customer's request never sees those products.
    assert deps_b.results.catalog_search() is None
    assert _recovered_catalog(_ctx(deps_b), ERROR).status == "failed"
    # A discarded (cancelled/stale) store never recovers anything.
    deps_a.results.discard_all()
    assert _recovered_catalog(_ctx(deps_a), ERROR).status == "failed"


def test_value_budget_targets_include_verified_ordinary_search_results() -> None:
    deps = _deps(message="Как сэкономить на сборке?")
    assert deps.results is not None
    deps.results.put_catalog_search([product(40), product(41)], query="ssd")
    allowed = _allowed_value_targets(_ctx(deps))  # type: ignore[arg-type]
    assert 40 in allowed and 41 in allowed
