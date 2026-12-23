#!/usr/bin/env python3
"""Run source-only checks without credentials or provider requests."""
import ast
from pathlib import Path
import subprocess
import sys

# Use the source checkout as the working base for static and synthetic integration checks.
root = Path(__file__).resolve().parents[1]
for path in root.rglob('*.py'):
    if '.git' not in path.parts:
        ast.parse(path.read_text(), filename=str(path))
for path in sorted(root.rglob('*.php')):
    subprocess.run(['php', '-l', str(path)], check=True, capture_output=True)
for path in sorted((root / 'assets/js').rglob('*.js')):
    subprocess.run(['node', '--check', str(path)], check=True, capture_output=True)
subprocess.run([sys.executable, '-m', 'unittest', 'discover', '-s', str(root / 'tests'), '-p', 'test_*.py'], check=True)
for path in sorted((root / 'tests').glob('*.cjs')):
    subprocess.run(['node', str(path)], check=True)
print('All source, initialization, module and synthetic forecast checks passed.')
