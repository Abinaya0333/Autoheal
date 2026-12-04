from datetime import datetime
from typing import List, Optional

from pydantic import BaseModel, ConfigDict


class MonitoringMetricResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    metric_id: str
    application_id: str
    deployment_id: str
    cpu_percent: float
    memory_usage_bytes: int
    memory_limit_bytes: int
    memory_percent: float
    network_rx_bytes: int
    network_tx_bytes: int
    uptime_seconds: int
    restart_count: int
    container_status: str
    exit_code: Optional[int] = None
    health_classification: str
    health_check_result: str
    recorded_at: datetime


class MonitoringMetricsHistoryResponse(BaseModel):
    deployment_id: str
    application_id: str
    items: List[MonitoringMetricResponse]
    total: int


class HealthCheckResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    check_id: str
    application_id: str
    deployment_id: str
    container_status: str
    docker_health_status: Optional[str] = None
    http_status_code: Optional[int] = None
    http_response_ms: Optional[float] = None
    health_classification: str
    health_check_result: str
    consecutive_failures: int
    details: Optional[str] = None
    checked_at: datetime


class AlertResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    alert_id: str
    application_id: str
    deployment_id: str
    alert_type: str
    severity: str
    description: str
    acknowledged: bool
    acknowledged_at: Optional[datetime] = None
    resolved: bool
    resolved_at: Optional[datetime] = None
    created_at: datetime


class AlertListResponse(BaseModel):
    items: List[AlertResponse]
    total: int


class DeploymentOverviewItem(BaseModel):
    deployment_id: str
    application_id: str
    application_name: str
    deployment_status: str
    container_name: Optional[str] = None
    assigned_port: Optional[int] = None
    health_classification: str
    container_status: str
    cpu_percent: float
    memory_percent: float
    uptime_seconds: int
    restart_count: int
    active_alerts: int
    last_checked_at: Optional[datetime] = None


class MonitoringOverviewResponse(BaseModel):
    total_deployed_applications: int
    healthy_containers: int
    warning_containers: int
    critical_containers: int
    unavailable_containers: int
    active_alerts_count: int
    items: List[DeploymentOverviewItem]
