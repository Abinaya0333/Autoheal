from datetime import datetime
from typing import Any, List, Optional

from pydantic import BaseModel, ConfigDict


class ProjectInspectionResponse(BaseModel):
    application_id: str
    supported: bool
    detected_framework: str
    package_manager: Optional[str] = None
    install_command: Optional[str] = None
    build_command: Optional[str] = None
    requires_build_step: bool = False
    detected_files: List[str] = []
    metadata: dict[str, Any] = {}
    warnings: List[str] = []
    errors: List[str] = []


class BuildResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    build_id: str
    application_id: str
    detected_framework: Optional[str] = None
    package_manager: Optional[str] = None
    build_status: str
    build_started_at: Optional[datetime] = None
    build_completed_at: Optional[datetime] = None
    build_error_summary: Optional[str] = None
    created_at: datetime


class BuildListResponse(BaseModel):
    application_id: str
    items: List[BuildResponse]
    total: int
