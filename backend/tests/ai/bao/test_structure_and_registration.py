"""Structure, verbatim prompts and tool registration of the BAO domain."""

from __future__ import annotations

import pytest
from pydantic_ai.models.test import TestModel

from app.ai.bao.agents import (
    ANALYSIS_TOOLS,
    EDITOR_TOOLS,
    SEARCH_TOOLS,
    build_analysis_agent,
    build_editor_agent,
    build_search_agent,
)
from app.ai.bao.orchestrator import build_orchestrator_agent
from app.ai.bao.prompt_loader import PROMPT_FILES, compose_instructions, load_prompt

EXPECTED_TOOLS = {
    "search": {
        "find_admin_products",
        "get_admin_product",
        "find_admin_reviews",
        "find_admin_users",
        "find_admin_events",
        "identify_admin_product_by_image",
    },
    "analysis": {
        "get_sales_overview",
        "compare_sales_periods",
        "analyze_product_performance",
        "compare_catalog_prices",
        "inspect_assortment",
        "analyze_reviews",
        "compose_admin_report",
    },
    "editor": {
        "get_product_editor_context",
        "prepare_product_change",
        "prepare_bulk_product_change",
        "prepare_review_change",
        "prepare_gallery_change",
    },
    "orchestrator": {
        "delegate_to_search",
        "delegate_to_analysis",
        "delegate_to_editor",
        "prepare_admin_navigation",
    },
}


def _tool_names(agent) -> set[str]:
    toolset = getattr(agent, "_function_toolset", None)
    if toolset is not None:
        return set(toolset.tools)
    return set(getattr(agent, "_function_tools", {}))  # pragma: no cover


def test_all_seven_prompt_files_exist_and_are_non_empty() -> None:
    assert PROMPT_FILES == (
        "common.md",
        "admin_profile.md",
        "orchestrator.md",
        "search.md",
        "analysis.md",
        "editor.md",
        "ui_actions.md",
    )
    for name in PROMPT_FILES:
        assert load_prompt(name).strip()
    with pytest.raises(FileNotFoundError):
        load_prompt("../../etc/passwd")


def test_orchestrator_instructions_include_profile_and_ui_actions_only() -> None:
    orchestrator = compose_instructions("orchestrator.md")
    assert load_prompt("common.md") in orchestrator
    assert load_prompt("admin_profile.md") in orchestrator
    assert load_prompt("ui_actions.md") in orchestrator
    search = compose_instructions("search.md")
    assert load_prompt("common.md") in search
    assert load_prompt("admin_profile.md") not in search
    assert load_prompt("ui_actions.md") not in search


def test_twenty_two_tools_are_registered_on_their_own_agents_only() -> None:
    model = TestModel()
    search = build_search_agent(model)
    analysis = build_analysis_agent(model)
    editor = build_editor_agent(model)
    orchestrator = build_orchestrator_agent(model)

    assert _tool_names(search) == EXPECTED_TOOLS["search"]
    assert _tool_names(analysis) == EXPECTED_TOOLS["analysis"]
    assert _tool_names(editor) == EXPECTED_TOOLS["editor"]
    assert _tool_names(orchestrator) == EXPECTED_TOOLS["orchestrator"]
    assert len(SEARCH_TOOLS) == 6
    assert len(ANALYSIS_TOOLS) == 7
    assert len(EDITOR_TOOLS) == 5


def test_editor_tools_are_never_exposed_to_search_or_analysis() -> None:
    model = TestModel()
    search_tools = _tool_names(build_search_agent(model))
    analysis_tools = _tool_names(build_analysis_agent(model))
    editor_names = {tool.__name__ for tool in EDITOR_TOOLS}
    assert not search_tools & editor_names
    assert not analysis_tools & editor_names
    assert not search_tools & {
        "delegate_to_search",
        "delegate_to_analysis",
        "delegate_to_editor",
    }


def test_model_facing_tools_have_no_write_capable_handler() -> None:
    model = TestModel()
    all_tools = set()
    for agent in (
        build_search_agent(model),
        build_analysis_agent(model),
        build_editor_agent(model),
        build_orchestrator_agent(model),
    ):
        all_tools |= _tool_names(agent)
    assert not all_tools & {
        "apply_transition",
        "undo_transition",
        "discard_proposal",
        "update_product",
        "create_product",
    }
    assert len(all_tools) == 22
