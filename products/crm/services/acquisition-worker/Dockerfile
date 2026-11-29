FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /worker

COPY services/acquisition-worker/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir -r requirements.txt

COPY services/acquisition-worker/acquisition_worker ./acquisition_worker

CMD ["python", "-m", "acquisition_worker.main"]
