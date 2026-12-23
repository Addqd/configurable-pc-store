"""UXO — PC Builder AI multi-agent system.

The package is intentionally self-contained: prompts, skill handlers, typed
schemas, guards and the single DeepSeek model factory live here and reuse the
existing catalog, compatibility and saved-build services instead of duplicating
them.
"""

from __future__ import annotations

import logging

# Operational logging only: run ids, tool/agent names, error classes and model
# attempt counters. Prompts, conversation bodies, secrets and tokens are never
# logged by this package.
_ai_logger = logging.getLogger("app.ai")
if not _ai_logger.handlers:
    _handler = logging.StreamHandler()
    _handler.setFormatter(logging.Formatter("%(levelname)s %(name)s %(message)s"))
    _ai_logger.addHandler(_handler)
    _ai_logger.setLevel(logging.INFO)
    _ai_logger.propagate = False
