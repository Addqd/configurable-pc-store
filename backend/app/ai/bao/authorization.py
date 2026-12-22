"""Administrator authorization boundary of BAO.

The actor is always taken from the verified server session (`AdminUserDep`), never
from a request body, a conversation or a model answer. Every helper fails closed.
"""

from __future__ import annotations

from dataclasses import dataclass

ADMIN_ROLES = frozenset({"admin", "owner"})
READ_CAPABILITIES = frozenset(
    {"catalog.read", "reviews.read", "users.read", "events.read", "analytics.read"}
)
WRITE_CAPABILITIES = frozenset({"catalog.write", "reviews.write"})
OWNER_CAPABILITIES = frozenset({"users.write"})


class BAOForbiddenError(PermissionError):
    """A verified administrator is not allowed to perform this action."""

    def __init__(self, code: str, message: str = "Operation is not allowed") -> None:
        super().__init__(message)
        self.code = code


class BAOReferenceError(PermissionError):
    """A referenced result is unknown, expired or belongs to another administrator."""

    def __init__(self, message: str = "Reference is unavailable") -> None:
        super().__init__(message)
        self.code = "reference_unavailable"


@dataclass(frozen=True)
class AdminIdentity:
    """Minimal verified administrator identity kept after the request session closes."""

    id: int
    role: str
    display_name: str = ""

    @property
    def owner_scope(self) -> str:
        return f"admin:{self.id}"

    @property
    def is_owner(self) -> bool:
        return self.role == "owner"

    def capabilities(self) -> frozenset[str]:
        caps = set(READ_CAPABILITIES) | set(WRITE_CAPABILITIES)
        if self.is_owner:
            caps |= OWNER_CAPABILITIES
        return frozenset(caps)

    def can(self, capability: str) -> bool:
        return capability in self.capabilities()


def require_admin(admin: AdminIdentity | None) -> AdminIdentity:
    """Reject anything that is not a verified, active administrator identity."""
    if admin is None or not isinstance(admin.id, int) or admin.id <= 0:
        raise BAOForbiddenError("admin_required", "Administrator access required")
    if admin.role not in ADMIN_ROLES:
        raise BAOForbiddenError("admin_required", "Administrator access required")
    return admin


def require_capability(admin: AdminIdentity | None, capability: str) -> AdminIdentity:
    verified = require_admin(admin)
    if not verified.can(capability):
        raise BAOForbiddenError(
            "capability_denied", f"Missing capability: {capability}"
        )
    return verified


def require_owner_scope(record_owner: str | None, admin: AdminIdentity) -> None:
    """A reference/proposal of another administrator is never readable."""
    if not record_owner or record_owner != admin.owner_scope:
        raise BAOReferenceError()


__all__ = [
    "ADMIN_ROLES",
    "OWNER_CAPABILITIES",
    "READ_CAPABILITIES",
    "WRITE_CAPABILITIES",
    "AdminIdentity",
    "BAOForbiddenError",
    "BAOReferenceError",
    "require_admin",
    "require_capability",
    "require_owner_scope",
]
