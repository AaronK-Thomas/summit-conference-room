#!/bin/sh
# Sets the four iPOSpays keys on the summit-pay Lambda. Run it yourself, in your own terminal:
#   sh worker/set-keys.sh
# It asks for each key without showing it, writes them to a file only you can read, sends that file
# to Lambda, and deletes it. The keys never go on the command line, in shell history, or in the repo.
# Lambda replaces all its environment variables on every update, so the function's other values
# (NOTIFY_TO, the Google sign-in) are read first and sent back unchanged.
set -eu
export AWS_PROFILE="${AWS_PROFILE:-summit-staging}" AWS_REGION="${AWS_REGION:-us-east-2}" AWS_PAGER=""

ask() {
  printf '%s: ' "$1" >&2
  stty -echo; IFS= read -r v; stty echo; printf '\n' >&2
  [ -n "$v" ] || { echo "$1 is empty. Nothing was changed." >&2; exit 1; }
  printf '%s' "$v"
}
trap 'stty echo 2>/dev/null || true' INT TERM

IPOSPAYS_TPN=$(ask IPOSPAYS_TPN)
IPOSPAYS_API_KEY=$(ask IPOSPAYS_API_KEY)
IPOSPAYS_SECRET_KEY=$(ask IPOSPAYS_SECRET_KEY)
IPOSPAYS_ECOM_TOKEN=$(ask IPOSPAYS_ECOM_TOKEN)
export IPOSPAYS_TPN IPOSPAYS_API_KEY IPOSPAYS_SECRET_KEY IPOSPAYS_ECOM_TOKEN

umask 077
cur=$(mktemp); new=$(mktemp)
trap 'rm -f "$cur" "$new"; stty echo 2>/dev/null || true' EXIT INT TERM
aws lambda get-function-configuration --function-name summit-pay --query 'Environment.Variables' --output json > "$cur"
node -e '
  const fs = require("node:fs");
  const v = JSON.parse(fs.readFileSync(process.argv[1], "utf8")) ?? {};
  for (const k of ["IPOSPAYS_TPN", "IPOSPAYS_API_KEY", "IPOSPAYS_SECRET_KEY", "IPOSPAYS_ECOM_TOKEN"]) v[k] = process.env[k];
  fs.writeFileSync(process.argv[2], JSON.stringify({ Variables: v }));
' "$cur" "$new"

# --query keeps the keys out of the output (Lambda would otherwise print them back).
aws lambda update-function-configuration --function-name summit-pay --environment "file://$new" \
  --query '{Function:FunctionName,Update:LastUpdateStatus}' --output text
echo "Keys set (all four). Everything else on the function is unchanged. The files were deleted."
