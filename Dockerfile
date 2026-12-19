FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 SMS_HOST=0.0.0.0 SMS_DB=/data/sms.sqlite3
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt && useradd --uid 10001 --create-home sms && mkdir /data && chown sms:sms /data
COPY sms.py .
USER sms
EXPOSE 8000
CMD ["python", "sms.py"]
