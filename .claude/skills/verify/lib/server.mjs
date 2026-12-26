import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import zlib from "node:zlib";

const TYPES = {
	".html": "text/html; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".json": "application/json",
	".xml": "application/xml",
	".txt": "text/plain; charset=utf-8",
	".svg": "image/svg+xml",
	".avif": "image/avif",
	".webp": "image/webp",
	".jpeg": "image/jpeg",
	".jpg": "image/jpeg",
	".png": "image/png",
	".ico": "image/x-icon",
	".woff2": "font/woff2",
};
const COMPRESSED = /^(text\/|application\/(json|xml)|image\/svg)/;

/** The file in `root` that a URL path is served from, or null. */
export function resolveFile(root, urlPath) {
	const wanted = path.join(root, decodeURIComponent(urlPath));
	if (wanted !== root && !wanted.startsWith(root + path.sep)) return null;
	return (
		[wanted, path.join(wanted, "index.html"), `${wanted}.html`].find(
			(file) => fs.existsSync(file) && fs.statSync(file).isFile(),
		) ?? null
	);
}

/**
 * Serves the built site like the host does: Brotli for text, 404s for anything
 * missing. `takeLog()` returns the requests since the last call, with the bytes
 * sent, so page weight is counted the same way for every browser.
 */
export async function serve(root) {
	let log = [];
	const server = http.createServer((req, res) => {
		const { pathname } = new URL(req.url, "http://localhost");
		const file = resolveFile(root, pathname);
		if (!file) {
			log.push({ path: pathname, status: 404, type: "missing", bytes: 0 });
			const page = path.join(root, "404.html");
			const found = fs.existsSync(page);
			res
				.writeHead(404, { "content-type": TYPES[found ? ".html" : ".txt"] })
				.end(found ? fs.readFileSync(page) : "Not found");
			return;
		}
		const type = TYPES[path.extname(file)] ?? "application/octet-stream";
		const headers = { "content-type": type };
		let body = fs.readFileSync(file);
		let bytes = body.length;
		if (COMPRESSED.test(type)) {
			const compressed = zlib.brotliCompressSync(body);
			// Safari takes Brotli over HTTPS but this WebKit doesn't over HTTP, so
			// always count the compressed size, which is what a visitor downloads.
			bytes = compressed.length;
			if (/\bbr\b/.test(req.headers["accept-encoding"] ?? "")) {
				body = compressed;
				headers["content-encoding"] = "br";
			}
		}
		headers["content-length"] = body.length;
		log.push({ path: pathname, status: 200, type, bytes });
		res.writeHead(200, headers).end(body);
	});
	await new Promise((resolve) => server.listen(0, "localhost", resolve));
	return {
		// Browsers only offer Brotli to secure origins and localhost.
		origin: `http://localhost:${server.address().port}`,
		takeLog() {
			const taken = log;
			log = [];
			return taken;
		},
		close: () => new Promise((resolve) => server.close(resolve)),
	};
}
