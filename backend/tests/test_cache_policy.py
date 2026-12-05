"""The explicit cache policy: TTLs, key parameters, cardinality guards, bypasses."""

from __future__ import annotations

from datetime import date

import pytest

from app.services import cache_policy

#: The approved TTL of every agreed cache area (see the task table).
EXPECTED_TTLS: dict[int, int] = {
    1: 60,
    2: 600,
    3: 60,
    4: 1800,
    5: 60,
    6: 60,
    7: 300,
    8: 20,
    9: 3600,
    10: 180,
    11: 3600,
    12: 1800,
    13: 60,
    14: 60,
    15: 300,
}


def test_every_agreed_area_has_an_explicit_policy() -> None:
    areas = {policy.area: policy for policy in cache_policy.ALL_POLICIES}
    # Area 11 is the shared currency snapshot, not a generation-based response
    # cache, so it is declared by its own pair of constants below.
    generation_areas = set(EXPECTED_TTLS) - {11}
    assert set(areas) == generation_areas
    for area in generation_areas:
        assert areas[area].ttl == EXPECTED_TTLS[area], f"area {area} TTL changed"


def test_area_eleven_is_the_shared_currency_snapshot() -> None:
    assert cache_policy.CURRENCY_SNAPSHOT_NAME == "currency.rates"
    assert cache_policy.CURRENCY_SNAPSHOT_TTL_SECONDS == EXPECTED_TTLS[11]


def test_scope_names_are_unique_and_namespaced() -> None:
    scopes = [policy.scope for policy in cache_policy.ALL_POLICIES]
    assert len(scopes) == len(set(scopes))
    for scope in scopes:
        assert scope.isascii()
        assert " " not in scope
        assert ":" not in scope


def test_only_private_policies_resolve_a_user_scope() -> None:
    private = {policy.scope for policy in cache_policy.ALL_POLICIES if policy.private}
    assert private == {
        "user.favorites",
        "user.favorites_filters",
        "user.profile_stats",
    }
    for policy in cache_policy.ALL_POLICIES:
        scope, user_id = policy.target(user_id=5)
        assert scope == policy.scope
        assert user_id == (5 if policy.private else None)


def test_private_scope_without_an_owner_never_leaks_a_shared_key() -> None:
    scope, user_id = cache_policy.USER_FAVORITES.target(None)
    assert (scope, user_id) == ("user.favorites", None)


def test_unordered_filter_selection_is_normalised() -> None:
    assert cache_policy.normalize_filter_selection(["b", "a", "b"]) == ["a", "b"]
    assert cache_policy.normalize_filter_selection([]) is None
    assert cache_policy.normalize_filter_selection(None) is None


def test_search_term_normalisation_matches_the_query_semantics() -> None:
    # Only the trimming the query itself performs; case and inner spacing are
    # meaningful to PostgreSQL and must stay part of the key.
    assert cache_policy.normalize_search_term("  RTX 4070 ") == "RTX 4070"
    assert cache_policy.normalize_search_term("   ") is None
    assert cache_policy.normalize_search_term(None) is None
    assert cache_policy.normalize_search_term("rtx") != (
        cache_policy.normalize_search_term("RTX")
    )


@pytest.mark.parametrize(
    ("term", "expected"),
    [
        ("rtx", True),
        ("a" * 40, True),
        ("a" * 41, False),
        ("   ", False),
        (None, False),
    ],
)
def test_suggestion_eligibility_bounds_query_cardinality(
    term: str | None, expected: bool
) -> None:
    assert cache_policy.suggestion_eligible(q=term) is expected


@pytest.mark.parametrize(
    ("term", "expected"),
    [("rtx", True), ("a" * 60, True), ("a" * 61, False)],
)
def test_catalog_search_eligibility_bounds_query_cardinality(
    term: str, expected: bool
) -> None:
    assert cache_policy.catalog_list_eligible(page=1, q=term) is expected


def test_deep_pagination_is_not_cached() -> None:
    assert cache_policy.page_eligible(1) is True
    assert cache_policy.page_eligible(cache_policy.MAX_CACHED_PAGE) is True
    assert cache_policy.page_eligible(cache_policy.MAX_CACHED_PAGE + 1) is False
    assert cache_policy.page_eligible(0) is False


def test_catalog_parameters_cover_every_effective_query_value() -> None:
    params = cache_policy.catalog_list_parameters(
        page=2,
        page_size=30,
        categories=["gpu"],
        types=["video"],
        manufacturers=["amd"],
        colors=["black"],
        sale_only=True,
        sort="price_asc",
        q="rtx",
    )
    assert params == {
        "page": 2,
        "page_size": 30,
        "categories": ["gpu"],
        "types": ["video"],
        "manufacturers": ["amd"],
        "colors": ["black"],
        "sale_only": True,
        "sort": "price_asc",
        "q": "rtx",
    }


def test_default_values_are_part_of_the_key() -> None:
    """A default must never be silently interchangeable with an explicit value."""
    default = cache_policy.catalog_list_parameters(
        page=1,
        page_size=49,
        categories=None,
        types=None,
        manufacturers=None,
        colors=None,
        sale_only=False,
        sort="newest",
        q=None,
    )
    other = {**default, "page": 2}
    assert default != other
    # `None` is preserved explicitly rather than dropped from the document.
    assert "q" in default and default["q"] is None


def test_stats_parameters_keep_date_ranges_and_absent_ranges_distinct() -> None:
    assert cache_policy.stats_parameters(view="overview", date_from=None) != (
        cache_policy.stats_parameters(view="overview", date_from=date(2026, 1, 1))
    )


def test_unsuitable_operations_are_documented_as_never_cached() -> None:
    forbidden = " ".join(cache_policy.NEVER_CACHED).lower()
    for boundary in (
        "authentication",
        "checkout",
        "stock",
        "compatibility",
        "health",
        "binaries",
    ):
        assert boundary in forbidden
    scopes = " ".join(policy.scope for policy in cache_policy.ALL_POLICIES).lower()
    for forbidden_scope in ("cart", "checkout", "auth", "build", "order"):
        assert forbidden_scope not in scopes
