FROM python:3.12-alpine
RUN apk add --no-cache espeak-ng

WORKDIR /app
COPY app.py /app/app.py

EXPOSE 8080
CMD ["python", "/app/app.py"]
