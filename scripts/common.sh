#!/usr/bin/env bash
# Shared setup for the scripts in this folder (sourced, not run directly).
# Reads the stack name and region from backend/samconfig.toml so they are
# defined in exactly one place.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SAMCONFIG="$ROOT_DIR/backend/samconfig.toml"

# Pull the quoted value of `key = "value"` out of samconfig.toml.
read_samconfig() {
  grep -m1 "^$1 *=" "$SAMCONFIG" | cut -d'"' -f2
}

STACK_NAME="$(read_samconfig stack_name)"
REGION="$(read_samconfig region)"

if [[ -z "$STACK_NAME" || -z "$REGION" ]]; then
  echo "Could not read stack_name/region from $SAMCONFIG" >&2
  exit 1
fi

# Read one CloudFormation stack output by its key, e.g. stack_output ApiUrl
stack_output() {
  aws cloudformation describe-stacks \
    --stack-name "$STACK_NAME" \
    --region "$REGION" \
    --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" \
    --output text
}
