// Fetch Microsoft's static WebView2 loader, which the Windows build links. It comes from the
// same crate the Tauri build uses, checked against a fixed hash.
// Usage: node scripts/fetch-webview2.mjs
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const VERSION = "0.38.0";
const SHA256 = "36695906a1b53a3bf5c4289621efedac12b73eeb0b89e7e1a89b517302d5d75c";
const LIB = "x64/WebView2LoaderStatic.lib";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "blood/app/native/webview2", LIB);
const stamp = `${out}.from`;

if (fs.existsSync(out) && fs.existsSync(stamp) && fs.readFileSync(stamp, "utf8") === SHA256) {
  console.log("The WebView2 loader is already here.");
  process.exit(0);
}

const url = `https://static.crates.io/crates/webview2-com-sys/webview2-com-sys-${VERSION}.crate`;
const res = await fetch(url);
if (!res.ok) throw new Error(`${url} answered ${res.status}`);
const crate = Buffer.from(await res.arrayBuffer());
const got = crypto.createHash("sha256").update(crate).digest("hex");
if (got !== SHA256) throw new Error(`${url} has hash ${got}, expected ${SHA256}`);

// A tar file is 512-byte headers, each followed by its file padded to 512 bytes.
const tar = zlib.gunzipSync(crate);
const want = `webview2-com-sys-${VERSION}/${LIB}`;
let found;
for (let at = 0; at + 512 <= tar.length && tar[at]; ) {
  const name = tar.toString("utf8", at, at + 100).replace(/\0.*$/s, "");
  const size = parseInt(tar.toString("latin1", at + 124, at + 136), 8);
  if (name === want) found = tar.subarray(at + 512, at + 512 + size);
  at += 512 + Math.ceil(size / 512) * 512;
}
if (!found) throw new Error(`${want} is not in the crate`);
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, found);
fs.writeFileSync(stamp, SHA256);
console.log(`wrote ${path.relative(root, out)} (${found.length} bytes)`);
