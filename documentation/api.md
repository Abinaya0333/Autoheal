# AutoHealCloud API Documentation (Stage 0)

Base URL (local development): `http://127.0.0.1:8000`

Interactive OpenAPI docs (when the FastAPI server is running):
- Swagger UI: `http://127.0.0.1:8000/docs`
- ReDoc: `http://127.0.0.1:8000/redoc`

---

## Endpoints

### Health Check
- **Method & Path:** `GET /api/health`
- **Description:** Returns the health status of the AutoHealCloud backend service.
- **Success Response (`200 OK`):**

```json
{
  "status": "healthy",
  "service": "auto-heal-cloud"
}
```

---

## Error Response Format

All HTTP, validation, and unexpected server errors return structured JSON without exposing internal stack traces:

```json
{
  "error": {
    "type": "http_error",
    "status_code": 404,
    "message": "Not Found"
  }
}
```

Validation errors (`422 Unprocessable Entity`) include a `details` array describing the invalid fields.
