#!/bin/sh
# Sets who gets the email when a deposit is paid (NOTIFY_TO on the summit-pay Lambda), keeping the four
# iPOSpays keys as they are. Run it yourself, in your own terminal:
#   sh worker/set-notify.sh clandis@riseconcepts.com      (or "off" to stop the emails)
# The keys pass through a file only you can read, which is deleted at the end. Nothing is printed but
# the result. The address must be verified in SES (Brett) before any email can reach it.
set -eu
export AWS_PROFILE="${AWS_PROFILE:-summit-staging}" AWS_REGION="${AWS_REGION:-us-east-2}" AWS_PAGER=""
to=${1:?give the email address, or off}
case "$to" in
  off) to="" ;;
  *@*.*) ;;
  *) echo "That doesn't look like an email address. Nothing was changed." >&2; exit 1 ;;
esac

umask 077
cur=$(mktemp); new=$(mktemp)
trap 'rm -f "$cur" "$new"' EXIT INT TERM
aws lambda get-function-configuration --function-name summit-pay --query 'Environment.Variables' --output json > "$cur"
NOTIFY_TO="$to" node -e '
  const fs = require("node:fs");
  const v = JSON.parse(fs.readFileSync(process.argv[1], "utf8")) ?? {};
  for (const k of ["IPOSPAYS_TPN", "IPOSPAYS_API_KEY", "IPOSPAYS_SECRET_KEY", "IPOSPAYS_ECOM_TOKEN"]) {
    if (!v[k]) { console.error(`${k} is not set. Run set-keys.sh first. Nothing was changed.`); process.exit(1); }
  }
  if (process.env.NOTIFY_TO) v.NOTIFY_TO = process.env.NOTIFY_TO; else delete v.NOTIFY_TO;
  fs.writeFileSync(process.argv[2], JSON.stringify({ Variables: v }));
' "$cur" "$new"

# --query keeps the keys out of the output.
aws lambda update-function-configuration --function-name summit-pay --environment "file://$new" \
  --query '{Function:FunctionName,Update:LastUpdateStatus}' --output text
if [ -n "$to" ]; then echo "Paid emails go to $to. The keys are unchanged."; else echo "Paid emails are off. The keys are unchanged."; fi
