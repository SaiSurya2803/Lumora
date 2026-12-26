FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PORT=8000 \
    DB_BACKEND=auto \
    LUMORA_MATERIALS=/app/materials

WORKDIR /app

COPY backend/requirements-cloud.txt /app/backend/requirements-cloud.txt
RUN pip install --no-cache-dir -r /app/backend/requirements-cloud.txt

COPY backend/app /app/backend/app
COPY migrations /app/migrations

RUN mkdir -p /app/data /app/materials

EXPOSE 8000

CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --app-dir /app/backend"]
