"""Fixed-registry prompt loading shared by agent domains.

Each domain owns its own directory and its own allowlist of prompt files. The
loader never accepts a path from a model, a request or a database row: only a
name that is already declared in the registry can be read.
"""

from __future__ import annotations

from pathlib import Path

SEPARATOR = "\n\n"


class PromptRegistry:
    """Reads prompt files only from a fixed, pre-declared allowlist."""

    def __init__(self, directory: Path, files: tuple[str, ...]) -> None:
        self.directory = directory
        self.files = files
        self._cache: dict[str, str] = {}

    def load(self, name: str) -> str:
        """Read one declared prompt file; unknown or missing files raise."""
        if name not in self.files:
            raise FileNotFoundError(f"Unknown prompt: {name}")
        cached = self._cache.get(name)
        if cached is None:
            cached = (self.directory / name).read_text(encoding="utf-8").strip()
            self._cache[name] = cached
        return cached

    def compose(self, *names: str) -> str:
        """Join the declared prompt files in the given order."""
        return SEPARATOR.join(self.load(name) for name in names)

    def clear_cache(self) -> None:
        """Test seam: drop cached file contents."""
        self._cache.clear()


__all__ = ["SEPARATOR", "PromptRegistry"]
