# Nginx Reverse Proxy Integration

This directory contains the Nginx reverse-proxy baseline (`nginx.conf`) and runtime route generation directory (`generated/apps.conf`).

- `nginx.conf` proxies `/api/` to the FastAPI control plane and includes `generated/apps.conf` for active `RUNNING` deployments (`/apps/<deployment_id>/`).
- `backend/app/services/deployment_service.py` maintains `generated/apps.conf` automatically whenever deployments start, stop, restart, or are deleted.
- Stopped, failed, and deleted deployments are immediately excluded from `generated/apps.conf`, and `/apps/{deployment_id}/` in FastAPI enforces `deployment_status == RUNNING` and strict port-range validation (`18000–18999`).
- Docker management sockets (`/var/run/docker.sock`) are never exposed to Nginx or application containers.
