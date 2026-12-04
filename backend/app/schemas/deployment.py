from datetime import datetime
from typing import List, Optional

from pydantic import BaseModel, ConfigDict


class DeployApplicationRequest(BaseModel):
    build_id: Optional[str] = None


class DeploymentResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    deployment_id: str
    application_id: str
    build_id: str
    container_id: Optional[str] = None
    container_name: Optional[str] = None
    deployment_status: str
    assigned_port: Optional[int] = None
    application_url: Optional[str] = None
    created_at: datetime
    started_at: Optional[datetime] = None
    stopped_at: Optional[datetime] = None
    deployment_error_summary: Optional[str] = None


class DeploymentListResponse(BaseModel):
    application_id: str
    items: List[DeploymentResponse]
    total: int


class DeleteDeploymentResponse(BaseModel):
    deleted: bool
    deployment_id: str
