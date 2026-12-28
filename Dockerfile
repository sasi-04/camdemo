
# 1. Use a lightweight Python image
FROM python:3.10-slim

# 2. Python runtime settings
ENV PYTHONDONTWRITEBYTECODE=1
ENV PYTHONUNBUFFERED=1
ENV PIP_NO_CACHE_DIR=1

# 3. Create a dedicated non-root user
RUN groupadd --system appgroup && \
    useradd --system --gid appgroup --create-home appuser

# 4. Set application directory
WORKDIR /code

# 5. Install dependencies separately for better build caching
COPY requirements.txt .

RUN pip install --no-cache-dir --upgrade pip && \
    pip install --no-cache-dir -r requirements.txt

# 6. Copy application source & migrations
COPY ./app ./app
COPY alembic.ini .
COPY ./alembic ./alembic

# 7. Give application user ownership
RUN chown -R appuser:appgroup /code

# 8. Run without root privileges
USER appuser

# 9. Application port
EXPOSE 8000

# 10. Start FastAPI (trust proxy headers only from Docker bridge gateway; hide server header)
CMD ["uvicorn", "app.main:app", \
     "--host", "0.0.0.0", \
     "--port", "8000", \
     "--proxy-headers", \
     "--forwarded-allow-ips", "172.18.0.1", \
     "--no-server-header", \
     "--access-log", \
     "--log-level", "info"]
