#!/usr/bin/env python3
"""Allowlist a source-only release. No state, credentials, legacy v1 or caches."""
import argparse
import hashlib
import json
import re
from pathlib import Path
import zipfile

# Resolve the source checkout independently of the requested destination archive.
root = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument('output', type=Path)
args = parser.parse_args()
if root in args.output.resolve().parents:
    raise SystemExit('Write release archives outside the source tree.')
# Fail before creating an archive when a partial checkout would omit a required
# page, deployment guide or a browser dependency. Never ship a quietly broken bundle.
required = {
    'index.php', 'assets.php', 'settings.php', 'reconcile.php', 'integrations/monzo/category_catalog.json', 'README.md', 'INSTALL.md', 'tools/upgrade.py', 'lib/bootstrap.php',
    'lib/frontend-assets.php', 'docs/DEPLOYMENT.md',
    'config/canonical.example.json', 'config/sales-model.example.json',
}
missing = sorted(name for name in required if not (root / name).is_file())
assets = set()
if not missing:
    assets = set(re.findall(r"'(assets/(?:js|css)/[^']+\.(?:js|css))'", (root / 'lib/frontend-assets.php').read_text()))
    missing = sorted(name for name in assets if not (root / name).is_file())
if missing:
    raise SystemExit('Required release source is missing: ' + ', '.join(missing))
paths = [root / name for name in assets]
for pattern in ['lib/*.php', 'lib/*.py', 'views/**/*.php', 'integrations/xero/*.py', 'integrations/monzo/*.py', 'integrations/monzo/category_catalog.json', 'oauth/*.php', 'config/*.example.json', 'config/presets/*.json', 'docs/*.md', 'tools/*.py']:
    paths.extend(root.glob(pattern))
paths.extend(root/name for name in ['index.php','assets.php','settings.php','reconcile.php','README.md','INSTALL.md'])
manifest = {}
with zipfile.ZipFile(args.output, 'w', zipfile.ZIP_DEFLATED) as archive:
    for path in sorted(set(paths)):
        if not path.is_file():
            continue
        name = path.relative_to(root).as_posix()
        if any(token in name.lower() for token in ['api-key','settings.ini','accounting.sqlite','rules.json','actuals.json','profile.json']):
            raise SystemExit('Private artifact found in release list.')
        body = path.read_bytes()
        if name == 'README.md':
            body = ('# Canonical\n\nA standalone, single-organisation cashflow forecasting tool.\n\n'
                    'Start with [deployment and configuration](docs/DEPLOYMENT.md). '
                    'PHP, browser assets and the Python bank integrations ship together; '
                    'all credentials, financial rules, provider caches and evidence stay in external private storage.\n\n'
                    'The Settings page supports Monzo OAuth and temporary API Playground imports, Xero client credentials or standard OAuth, and optional Plexus settings. '
                    'No provider calls occur when settings are saved.\n\n'
                    'This production bundle excludes development tests, tenant data and the legacy v1 dashboard. '
                    'Keep your development checkout for regression checks. MANIFEST.json contains source checksums.\n').encode()
        manifest[name] = hashlib.sha256(body).hexdigest()
        archive.writestr(name, body)
    # Deployment authentication belongs to the web-server, never to a tenant build.
    archive.writestr('.htaccess', 'Options -Indexes\nDirectoryIndex index.php\nRewriteEngine On\nRewriteRule ^(?:lib|tests|views|integrations|tools|config|docs)(?:/|$) - [F,END]\nRewriteRule (^|/)\\. - [F,END]\n<FilesMatch "(?i)\\.(?:json|md|py|sqlite3?|ini|key|env|log|zip)$">\nRequire all denied\n</FilesMatch>\n<IfModule mod_deflate.c>\nAddOutputFilterByType DEFLATE application/json application/javascript text/css text/html\n</IfModule>\n')
    archive.writestr('MANIFEST.json', json.dumps(manifest, indent=2))
print(json.dumps({'archive':str(args.output),'source_files':len(manifest),'live_data_included':False,'credentials_included':False}))
