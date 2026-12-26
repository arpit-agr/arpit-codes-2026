#!/usr/bin/env bash
# Installs the skill's tools and makes sure Chromium and WebKit both start.
# Safe to run again: it does nothing when everything is already in place.
set -euo pipefail
cd "$(dirname "$0")"

[ -d node_modules ] && npm ls --silent >/dev/null 2>&1 || npm ci --no-audit --no-fund

starts() {
	node -e 'import("playwright").then(async (pw) => { const b = await pw[process.argv[1]].launch(); console.log(process.argv[1], b.version(), "starts"); await b.close(); }).catch(() => process.exit(1))' "$1"
}

# Unsets the variable some cloud images use to turn browser downloads off.
download() {
	env -u PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD npx playwright install "$1"
}

# Cloud sessions often block Playwright's download host but allow Microsoft's
# container registry, whose official Playwright image holds the same WebKit.
webkit_from_image() {
	[ "$(uname -s)" = Linux ] || return 1
	local version arch base tmp revision dir digest
	version=$(node -p 'require("playwright/package.json").version')
	revision=$(node -p 'require("path").basename(require("playwright").webkit.executablePath().split("/pw_run.sh")[0])')
	dir=$(node -p 'require("path").dirname(require("path").dirname(require("playwright").webkit.executablePath()))')
	case "$(uname -m)" in x86_64) arch=amd64 ;; aarch64) arch=arm64 ;; *) return 1 ;; esac
	base=https://mcr.microsoft.com/v2/playwright
	tmp=$(mktemp -d)
	curl -fsSL -H 'Accept: application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json' \
		"$base/manifests/v$version-noble-$arch" -o "$tmp/manifest.json" || return 1
	# WebKit is the last browser in the image, so try the last layers first.
	for digest in $(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1])).layers.map((l) => l.digest).reverse().join(" ")' "$tmp/manifest.json"); do
		curl -fsSL "$base/blobs/$digest" -o "$tmp/layer.tgz" || return 1
		echo "${digest#sha256:}  $tmp/layer.tgz" | sha256sum -c --quiet || return 1
		if tar xzf "$tmp/layer.tgz" -C "$tmp" --no-same-owner "ms-playwright/$revision" 2>/dev/null; then
			mkdir -p "$dir"
			rm -rf "${dir:?}/$revision"
			mv "$tmp/ms-playwright/$revision" "$dir/"
			rm -rf "$tmp"
			return 0
		fi
	done
	rm -rf "$tmp"
	return 1
}

if ! starts chromium; then
	download chromium
	starts chromium
fi

if ! starts webkit; then
	[ -e "$(node -p 'require("playwright").webkit.executablePath()')" ] || download webkit || webkit_from_image || true
	starts webkit || {
		# The browser is there but its system libraries may be missing.
		if [ "$(uname -s)" = Linux ] && [ "$(id -u)" = 0 ]; then
			apt-get update -qq || true
			npx playwright install-deps webkit
		fi
		starts webkit || {
			echo "WebKit does not start. verify.mjs will report it as not checked." >&2
			exit 1
		}
	}
fi
