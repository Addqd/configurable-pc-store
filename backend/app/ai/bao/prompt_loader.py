"""BAO prompt loading resolved relative to this module.

Seven prompt files live in `app/ai/bao/prompts/`. Only the declared names can be
read, and the roles are composed exactly as §4 of the architecture requires:
`common.md` + the role file; the orchestrator additionally receives
`admin_profile.md` and `ui_actions.md`.
"""

from __future__ import annotations

from pathlib import Path

from app.ai.shared.prompt_loader import PromptRegistry

PROMPTS_DIR = Path(__file__).resolve().parent / "prompts"

PROMPT_FILES = (
    "common.md",
    "admin_profile.md",
    "orchestrator.md",
    "search.md",
    "analysis.md",
    "editor.md",
    "ui_actions.md",
)

ORCHESTRATOR_ROLE_FILES = ("admin_profile.md", "ui_actions.md")

_registry = PromptRegistry(PROMPTS_DIR, PROMPT_FILES)


def load_prompt(name: str) -> str:
    """Read one BAO prompt file; unknown or missing files raise."""
    return _registry.load(name)


def compose_instructions(role_prompt: str) -> str:
    """`common.md` + the role file (+ admin profile and UI actions for the orchestrator)."""
    names = ["common.md", role_prompt]
    if role_prompt == "orchestrator.md":
        names.extend(ORCHESTRATOR_ROLE_FILES)
    return _registry.compose(*names)


__all__ = [
    "ORCHESTRATOR_ROLE_FILES",
    "PROMPTS_DIR",
    "PROMPT_FILES",
    "compose_instructions",
    "load_prompt",
]
