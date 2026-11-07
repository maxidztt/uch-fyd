# Analítica e IA (FastAPI). Contexto de build: raíz del repo.
FROM python:3.12-slim

WORKDIR /app
ENV PYTHONUNBUFFERED=1

COPY services/ai-analytics/requirements.txt services/ai-analytics/requirements.txt
RUN pip install --no-cache-dir -r services/ai-analytics/requirements.txt

# main.py calcula la raíz del proyecto como parents[2], por eso se mantiene la estructura.
COPY services/ai-analytics services/ai-analytics

# Railway define PORT; si no, 3004.
CMD ["sh", "-c", "exec uvicorn main:app --app-dir services/ai-analytics --host 0.0.0.0 --port ${PORT:-3004}"]
