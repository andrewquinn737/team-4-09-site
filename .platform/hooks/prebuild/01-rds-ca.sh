#!/bin/bash
# Runs on each server before the app starts: download Amazon's RDS certificate bundle
# so the app can verify it is talking to the real database over TLS (see db.js).
# A failed download doesn't stop the deploy; db.js then still encrypts the connection.
cd /var/app/staging || exit 0
curl -fsS --max-time 20 -o rds-ca.pem https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem \
  || echo "Could not download the RDS certificate bundle; continuing."
exit 0
