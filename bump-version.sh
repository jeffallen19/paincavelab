#!/bin/sh
# Usage: ./bump-version.sh 0.4.0
# Stamps the version on every script/style URL so browsers (Bluefy) load the new files instead of cached ones.
set -e
V="$1"; [ -n "$V" ] || { echo "usage: $0 <version>"; exit 1; }
cd "$(dirname "$0")"
sed -i.bak -E "s#(from '\./[a-z]+\.js)(\?v=[0-9.]+)?'#\1?v=$V'#g" js/*.js
sed -i.bak -E "s#src=\"js/app.js[^\"]*\"#src=\"js/app.js?v=$V\"#; s#href=\"css/app.css[^\"]*\"#href=\"css/app.css?v=$V\"#" index.html
sed -i.bak -E "s#export const APP_VERSION = '[^']*'#export const APP_VERSION = '$V'#" js/util.js
rm -f js/*.bak index.html.bak
echo "Version $V"
