#!/bin/bash
# Install only the reviewed scanner and policy. The job never updates itself from main.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
mode=${1:---publish}
case "$mode" in --check|--publish) ;; *) exit 64 ;; esac
label=ai.atelier.public-dist
dir="$HOME/.local/share/atelier-public-dist"
plist="$HOME/Library/LaunchAgents/$label.plist"
domain="gui/$(id -u)"
test -x /opt/homebrew/bin/gh
test -x "$HOME/atelier/node_modules/.bin/tsx"
mkdir -p "$dir" "$HOME/Library/LaunchAgents"
install -m 600 node_modules/typescript/lib/typescript.js "$dir/typescript.cjs"
install -m 600 tools/{auto-dist,ci-policy,ci-scan,public-dist,sql-calls,sql-list,sql-gate}.mjs "$dir/"
python3 - "$dir" "$label" "$plist" "$mode" <<'PY'
import os, plistlib, sys
root,label,file,mode = sys.argv[1:]
job = dict(Label=label, WorkingDirectory=root, RunAtLoad=True,
    ProgramArguments=[os.path.expanduser('~/atelier/node_modules/.bin/tsx'),root+'/auto-dist.mjs',mode],
    EnvironmentVariables={'PATH':'/opt/homebrew/bin:/usr/bin:/bin'},
    StandardOutPath=root+'/status.log', StandardErrorPath=root+'/error.log')
if mode == '--publish':
    job['StartInterval']=180
with open(file+'.tmp','wb') as out:
    plistlib.dump(job,out)
os.replace(file+'.tmp',file)
PY
if launchctl print "$domain/$label" >/dev/null 2>&1; then
  launchctl bootout "$domain/$label"
fi
launchctl bootstrap "$domain" "$plist"
