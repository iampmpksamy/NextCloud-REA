#!/bin/sh
# Runs every check on the package.
cd "$(dirname "$0")"
node test_prototypes.cjs > /dev/null; a=$?
python3 validate_design.py; b=$?
exit $((a + b))
