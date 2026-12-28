// Pictures design/share-image.html as src/assets/img/share-image.png. The page's
// own hash goes inside the PNG, so a test can tell when the picture is out of date.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { crc32 } from "node:zlib";
import { chromium } from "playwright";

const REPO = path.resolve(import.meta.dirname, "../../..");
const PAGE = path.join(REPO, "design/share-image.html");
const PICTURE = path.join(REPO, "src/assets/img/share-image.png");

/** Adds a text chunk to a PNG, right after its header. */
function withText(png, keyword, text) {
	const body = Buffer.from(`tEXt${keyword}\0${text}`, "latin1");
	const chunk = Buffer.alloc(body.length + 8);
	chunk.writeUInt32BE(body.length - 4, 0);
	body.copy(chunk, 4);
	chunk.writeUInt32BE(crc32(body), body.length + 4);
	const header = 8 + 25;
	return Buffer.concat([png.subarray(0, header), chunk, png.subarray(header)]);
}

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
await page.goto(pathToFileURL(PAGE).href);
await page.evaluate(() => document.fonts.ready);
const png = await page.screenshot();
await browser.close();
const hash = createHash("sha256").update(fs.readFileSync(PAGE)).digest("hex");
fs.writeFileSync(PICTURE, withText(png, "page", hash));
