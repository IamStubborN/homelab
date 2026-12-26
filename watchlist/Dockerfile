# syntax=docker/dockerfile:1
FROM python:3.12-slim-bookworm@sha256:a116514e19457bcb7af7efe9c3dd0b9b71e85b317694e7882a1c52aa15a78134

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY watchlist_service /app/watchlist_service
# A new named volume takes its owner from here.
RUN install -d -o 1000 -g 1000 -m 0700 /data

ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 HOME=/tmp
USER 1000:1000
EXPOSE 8080
CMD ["python", "-m", "watchlist_service.server"]
