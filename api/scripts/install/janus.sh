#!/usr/bin/env bash
# Same optional, standalone installation from the host installer and API.
set -euo pipefail
API_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
command -v python3 >/dev/null || { echo 'Python 3.9 or newer is required to install Janus.' >&2; exit 1; }
python3 - "$API_DIR/vendor" <<'PY'
import hashlib, json, os, pathlib, subprocess, sys, tarfile, tempfile
vendor = pathlib.Path(sys.argv[1])
manifest = json.loads((vendor / 'janus.json').read_text())
archive = vendor / manifest['file']
if hashlib.sha256(archive.read_bytes()).hexdigest() != manifest['sha256']:
    raise SystemExit('Janus package checksum mismatch')
with tempfile.TemporaryDirectory(prefix='hestia-janus-') as temp:
    with tarfile.open(archive) as package:
        for member in package.getmembers():
            path = pathlib.PurePosixPath(member.name)
            if path.is_absolute() or '..' in path.parts or not (member.isfile() or member.isdir()):
                raise SystemExit('Invalid Janus package')
        package.extractall(temp)
    subprocess.run(['bash', str(pathlib.Path(temp) / 'janus/install.sh')],
                   env=dict(os.environ, JANUS_SKIP_SETUP='1'), check=True)
PY
