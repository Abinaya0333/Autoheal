from datetime import datetime
from typing import List, Optional

from pydantic import BaseModel, ConfigDict, Field


class RecoveryPolicyUpdateRequest(BaseModel):
    enabled: Optional[bool] = None
    auto_recovery_enabled: Optional[bool] = None
    permitted_actions: Optional[List[str]] = None
    max_retries: Optional[int] = Field(default=None, ge=1, le=10)
    cooldown_seconds: Optional[int] = Field(default=None, ge=10, le=3600)
    verification_timeout_seconds: Optional[int] = Field(default=None, ge=2, le=120)
    reset_retry_count: bool = False


class RecoveryPolicyResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    deployment_id: str
    application_id: str
    application_name: str
    deployment_status: str
    enabled: bool
    auto_recovery_enabled: bool
    permitted_actions: List[str]
    max_retries: int
    retry_count: int
    cooldown_seconds: int
    verification_timeout_seconds: int
    last_recovery_at: Optional[datetime] = None
    created_at: datetime
    updated_at: datetime


class RecoveryPolicyListResponse(BaseModel):
    items: List[RecoveryPolicyResponse]
    total: int


class ManualRecoveryRequest(BaseModel):
    action: str = Field(default="RESTART_CONTAINER", min_length=1, max_length=64)
    reason: Optional[str] = Field(default=None, max_length=500)


class RecoveryEventResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    deployment_id: str
    application_id: Optional[str] = None
    application_name: Optional[str] = None
    container_name: Optional[str] = None
    alert_id: Optional[str] = None
    recovery_action: str
    status: str
    trigger_mode: str
    failure_reason: str
    attempt_number: int
    started_at: Optional[datetime] = None
    completed_at: Optional[datetime] = None
    verification_result: Optional[str] = None
    error_message: Optional[str] = None
    created_at: datetime


class RecoveryEventListResponse(BaseModel):
    items: List[RecoveryEventResponse]
    total: int
    summary: dict[str, int]
