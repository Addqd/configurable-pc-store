"""UXO prompt loading resolved relative to this module.

The prompts are real runtime files under `app/ai/uxo/prompts/`. Loading them
through `Path(__file__).resolve().parent` keeps the lookup independent of the
process working directory. Only the declared names below can ever be read.
"""

from __future__ import annotations

from pathlib import Path

from app.ai.shared.prompt_loader import PromptRegistry

PROMPTS_DIR = Path(__file__).resolve().parent / "prompts"

PROMPT_FILES = (
    "common.md",
    "orchestrator.md",
    "catalog.md",
    "builder.md",
    "value.md",
    "store_profile.md",
)

_registry = PromptRegistry(PROMPTS_DIR, PROMPT_FILES)


def load_prompt(name: str) -> str:
    """Read one prompt file by name; unknown or missing files raise `FileNotFoundError`."""
    return _registry.load(name)


def compose_instructions(
    role_prompt: str, *, include_store_profile: bool = False
) -> str:
    """Common security/truthfulness rules + role instructions (+ optional store profile)."""
    parts = [load_prompt("common.md"), load_prompt(role_prompt)]
    if include_store_profile:
        parts.append(load_prompt("store_profile.md"))
    return "\n\n".join(parts)


__all__ = ["PROMPTS_DIR", "PROMPT_FILES", "compose_instructions", "load_prompt"]
