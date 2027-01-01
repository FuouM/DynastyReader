// Give the Windows program its icon and version details, which Blood's linker cannot add.
// Needs the `resedit` package: npm install --no-save resedit@3.1.1
// Usage: node scripts/set-exe-info.mjs path/to/DynastyReader.exe
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Data, NtExecutable, NtExecutableResource, Resource } from "resedit";

const exePath = process.argv[2];
if (!exePath) {
  console.error("usage: node scripts/set-exe-info.mjs DynastyReader.exe");
  process.exit(1);
}
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { version } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const ENGLISH = 1033;
const UNICODE = 1200;

const exe = NtExecutable.from(fs.readFileSync(exePath));
const res = NtExecutableResource.from(exe);

const ico = Data.IconFile.from(fs.readFileSync(path.join(root, "src-tauri/icons/icon.ico")));
// Explorer takes the first icon group, which is number 1.
Resource.IconGroupEntry.replaceIconsForResource(res.entries, 1, ENGLISH, ico.icons.map((i) => i.data));

const [major, minor, patch] = version.split(/[.+-]/).map(Number);
const info = Resource.VersionInfo.createEmpty();
info.setFileVersion(major, minor, patch, 0, ENGLISH);
info.setProductVersion(major, minor, patch, 0, ENGLISH);
info.setStringValues(
  { lang: ENGLISH, codepage: UNICODE },
  { FileDescription: "DynastyReader", ProductName: "DynastyReader", OriginalFilename: "DynastyReader.exe", FileVersion: version, ProductVersion: version },
);
info.outputToResourceEntries(res.entries);

res.outputResource(exe);
fs.writeFileSync(exePath, Buffer.from(exe.generate()));
console.log(`set ${ico.icons.length} icons and version ${version} on ${exePath}`);
