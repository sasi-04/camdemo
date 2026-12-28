"""Reusable transactional audit logger for camera/parameter/permission assignments."""

from __future__ import annotations

from typing import Any, Optional

from sqlalchemy.orm import Session

from app.models.assignment_audit_log import AssignmentAuditLog


def record_assignment_audit(
    db: Session,
    *,
    actor_user_id: Optional[int],
    action: str,
    target_user_id: Optional[int] = None,
    camera_id: Optional[int] = None,
    parameter_ids: Optional[list[int]] = None,
    details: Optional[dict[str, Any]] = None,
) -> AssignmentAuditLog:
    """Append an assignment audit row inside the caller's active SQLAlchemy transaction."""
    entry = AssignmentAuditLog(
        actor_user_id=actor_user_id,
        target_user_id=target_user_id,
        camera_id=camera_id,
        action=action,
        parameter_ids=[int(pid) for pid in (parameter_ids or [])],
        details=details or {},
    )
    db.add(entry)
    return entry
