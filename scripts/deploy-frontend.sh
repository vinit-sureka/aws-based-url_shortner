#!/usr/bin/env bash
# Upload the frontend to the S3 website bucket created by the backend stack.
# Usage: ./scripts/deploy-frontend.sh
#
# WRITES TO S3: uploads frontend/ and deletes bucket files that no longer
# exist locally (--delete).
set -euo pipefail
source "$(dirname "$0")/common.sh"

# Always regenerate config.js so the site points at the current stack.
"$ROOT_DIR/scripts/write-frontend-config.sh"

BUCKET="$(stack_output FrontendBucketName)"
if [[ -z "$BUCKET" || "$BUCKET" == "None" ]]; then
  echo "Stack '$STACK_NAME' has no FrontendBucketName output. Is the backend deployed?" >&2
  exit 1
fi

echo "==> Syncing frontend/ to s3://$BUCKET"
aws s3 sync "$ROOT_DIR/frontend" "s3://$BUCKET" \
  --region "$REGION" \
  --delete \
  --exclude "config.example.js"

echo "==> Frontend is live at: $(stack_output FrontendUrl)"
