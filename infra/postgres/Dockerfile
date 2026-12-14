# PostgreSQL 17 + pgvector (base image) + PostGIS 3 for local development and CI.
# Mirrors the extensions expected on Amazon RDS for PostgreSQL (see docs/AWS_DEPLOYMENT.md).
FROM pgvector/pgvector:0.8.0-pg17
RUN apt-get update \
  && apt-get install -y --no-install-recommends postgresql-17-postgis-3 postgresql-17-postgis-3-scripts \
  && rm -rf /var/lib/apt/lists/*
COPY init.sql /docker-entrypoint-initdb.d/10-roamtwice.sql
