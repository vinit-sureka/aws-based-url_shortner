#!/usr/bin/env bash
# Test, build and deploy the backend stack with AWS SAM.
# Usage: ./scripts/deploy-backend.sh
#
# CREATES / UPDATES AWS RESOURCES. `sam deploy` shows the CloudFormation
# change set and asks for confirmation before applying it
# (confirm_changeset = true in backend/samconfig.toml).
set -euo pipefail
source "$(dirname "$0")/common.sh"

echo "==> Running unit tests"
(cd "$ROOT_DIR" && npm test)

cd "$ROOT_DIR/backend"

echo "==> Validating template"
sam validate --lint

echo "==> Building"
sam build

echo "==> Deploying stack '$STACK_NAME' to $REGION"
sam deploy

echo "==> Stack outputs"
aws cloudformation describe-stacks \
  --stack-name "$STACK_NAME" \
  --region "$REGION" \
  --query 'Stacks[0].Outputs[].[OutputKey,OutputValue]' \
  --output table
