"""Prompt loading resolved relative to this module.

The prompts are real runtime files under `app/ai/prompts/`. Loading them through
`Path(__file__).resolve().parent` keeps the lookup independent of the process
working directory.
"""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path

PROMPTS_DIR = Path(__file__).resolve().parent / "prompts"

PROMPT_FILES = (
    "common.md",
    "orchestrator.md",
    "catalog.md",
    "builder.md",
    "value.md",
    "store_profile.md",
)


@lru_cache(maxsize=16)
def load_prompt(name: str) -> str:
    """Read one prompt file by name; unknown or missing files raise `FileNotFoundError`."""
    if name not in PROMPT_FILES:
        raise FileNotFoundError(f"Unknown prompt: {name}")
    path = PROMPTS_DIR / name
    return path.read_text(encoding="utf-8").strip()


def compose_instructions(
    role_prompt: str, *, include_store_profile: bool = False
) -> str:
    """Common security/truthfulness rules + role instructions (+ optional store profile)."""
    parts = [load_prompt("common.md"), load_prompt(role_prompt)]
    if include_store_profile:
        parts.append(load_prompt("store_profile.md"))
    return "\n\n".join(parts)
