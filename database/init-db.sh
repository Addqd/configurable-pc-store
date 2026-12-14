#!/bin/sh
set -eu

pg_restore \
  --username="$POSTGRES_USER" \
  --dbname="$POSTGRES_DB" \
  --no-owner \
  --no-acl \
  --exit-on-error \
  /docker-entrypoint-initdb.d/pc_builder.dump
