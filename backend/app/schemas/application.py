from datetime import datetime
from typing import List, Optional

from pydantic import BaseModel, ConfigDict, Field


class ValidateRepositoryRequest(BaseModel):
    repository_url: str = Field(..., min_length=1, max_length=512)
    branch_name: Optional[str] = Field(default=None, max_length=255)


class ValidateRepositoryResponse(BaseModel):
    valid: bool
    accessible: bool
    repository_url: str
    repository_owner: str
    repository_name: str
    default_branch: Optional[str] = None
    requested_branch: Optional[str] = None
    branch_valid: bool = True
    message: str


class CloneRepositoryRequest(BaseModel):
    repository_url: str = Field(..., min_length=1, max_length=512)
    branch_name: Optional[str] = Field(default=None, max_length=255)


class CloneRepositoryResponse(BaseModel):
    application_id: str
    application_name: str
    repository_url: str
    repository_owner: str
    repository_name: str
    branch_name: str
    cloned: bool
    message: str


class RegisterApplicationRequest(BaseModel):
    application_id: str = Field(..., min_length=36, max_length=36)
    repository_url: str = Field(..., min_length=1, max_length=512)
    branch_name: str = Field(..., min_length=1, max_length=255)
    application_name: Optional[str] = Field(default=None, max_length=120)


class ApplicationResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    application_name: str
    repository_url: str
    repository_name: str
    repository_owner: str
    branch_name: str
    status: str
    created_at: datetime
    updated_at: datetime


class ApplicationListResponse(BaseModel):
    items: List[ApplicationResponse]
    total: int
