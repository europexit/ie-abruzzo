import test from "node:test";
import assert from "node:assert/strict";

import {
  formatStorageBytes,
  formatStorageResourceKey,
  parseStorageResourceKey,
  buildStorageFolderTree,
  listMasterDirRawEntries,
  readMasterDirRawFile,
  writeMasterDirRawFile,
} from "./storageExplorer.js";

function createMockDirectoryHandle(initialFiles = {}) {
  const tree = new Map();

  function ensureDir(dirMap, seg) {
    if (!dirMap.has(seg)) {
      dirMap.set(seg, { kind: "directory", map: new Map() });
    }
    return dirMap.get(seg).map;
  }

  for (const [relPath, content] of Object.entries(initialFiles)) {
    const segs = relPath.replace(/^\/+/, "").split("/").filter(Boolean);
    let cur = tree;
    for (let i = 0; i < segs.length - 1; i++) {
      cur = ensureDir(cur, segs[i]);
    }
    const bytes = content instanceof Uint8Array
      ? content
      : new TextEncoder().encode(String(content));
    cur.set(segs[segs.length - 1], { kind: "file", bytes });
  }

  function makeDirHandle(dirMap, name = "root") {
    return {
      kind: "directory",
      name,
      async *values() {
        for (const [entryName, item] of dirMap.entries()) {
          if (item.kind === "directory") {
            yield makeDirHandle(item.map, entryName);
          } else {
            yield {
              kind: "file",
              name: entryName,
              async getFile() {
                return {
                  size: item.bytes.byteLength,
                  lastModified: 1700000000000,
                  type: "",
                  async arrayBuffer() {
                    return item.bytes.buffer.slice(
                      item.bytes.byteOffset,
                      item.bytes.byteOffset + item.bytes.byteLength
                    );
                  },
                };
              },
            };
          }
        }
      },
      async getDirectoryHandle(childName, { create = false } = {}) {
        const existing = dirMap.get(childName);
        if (existing?.kind === "directory") {
          return makeDirHandle(existing.map, childName);
        }
        if (!create) {
          throw new Error(`Directory not found: ${childName}`);
        }
        const nextMap = new Map();
        dirMap.set(childName, { kind: "directory", map: nextMap });
        return makeDirHandle(nextMap, childName);
      },
      async getFileHandle(fileName, { create = false } = {}) {
        let existing = dirMap.get(fileName);
        if (!existing) {
          if (!create) {
            throw new Error(`File not found: ${fileName}`);
          }
          existing = { kind: "file", bytes: new Uint8Array(0) };
          dirMap.set(fileName, existing);
        }
        if (existing.kind !== "file") {
          throw new Error(`Not a file: ${fileName}`);
        }
        return {
          kind: "file",
          name: fileName,
          async getFile() {
            return {
              size: existing.bytes.byteLength,
              lastModified: 1700000000000,
              type: "",
              async arrayBuffer() {
                return existing.bytes.buffer.slice(
                  existing.bytes.byteOffset,
                  existing.bytes.byteOffset + existing.bytes.byteLength
                );
              },
            };
          },
          async createWritable() {
            let written = new Uint8Array(0);
            return {
              async write(data) {
                written = data instanceof Uint8Array
                  ? data
                  : new TextEncoder().encode(String(data));
              },
              async close() {
                existing.bytes = written;
              },
            };
          },
        };
      },
    };
  }

  return makeDirHandle(tree, "demo-site");
}

test("formatStorageBytes & storage resource keys format and parse consistently", () => {
  assert.equal(formatStorageBytes(512), "512 B");
  assert.equal(formatStorageBytes(2048), "2.0 KB");

  const key = formatStorageResourceKey("swcache", "woosh-sw-edits-v1", "/static-export/index.html");
  assert.equal(key, "storage:swcache:woosh-sw-edits-v1:/static-export/index.html");
  assert.deepEqual(parseStorageResourceKey(key), {
    backend: "swcache",
    scope: "woosh-sw-edits-v1",
    path: "/static-export/index.html",
  });
  assert.equal(parseStorageResourceKey("body:/index.html"), null);
});

test("buildStorageFolderTree builds sorted hierarchical folder & file tree", () => {
  const tree = buildStorageFolderTree([
    { path: "/woosh-sw.js", size: 100 },
    { path: "/.htaccess", size: 40 },
    { path: "/docs/guide.html", size: 300 },
    { path: "/docs/sub/api.md", size: 200 },
    { path: "/assets/site.css", size: 150 },
  ]);

  assert.deepEqual(
    tree.folders.map((f) => f.name),
    ["assets", "docs"]
  );
  assert.deepEqual(
    tree.files.map((f) => f.name),
    [".htaccess", "woosh-sw.js"]
  );
  assert.equal(tree.folders[1].folders[0].name, "sub");
  assert.equal(tree.folders[1].folders[0].files[0].path, "/docs/sub/api.md");
});

test("Master Directory raw listing, read, write support dotfiles & extensionless files while blocking traversal & binary writes", async () => {
  const handle = createMockDirectoryHandle({
    ".htaccess": "RewriteEngine On\n",
    "CNAME": "example.org\n",
    "_WOOSH_/site.config.json": '{"name":{"title":"Test"}}\n',
    ".git/HEAD": "ref: refs/heads/main\n",
    "node_modules/pkg/index.js": "export default 1;\n",
    "assets/logo.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]),
  });

  const entries = await listMasterDirRawEntries(handle);
  assert.deepEqual(
    entries.map((e) => e.path),
    ["/.htaccess", "/_WOOSH_/site.config.json", "/assets/logo.png", "/CNAME"].sort((a, b) =>
      a.localeCompare(b)
    )
  );

  // Read extensionless file & dotfile without normalizeFilePath mangling
  const cname = await readMasterDirRawFile(handle, "/CNAME");
  assert.equal(cname.ok, true);
  assert.equal(cname.isBinary, false);
  assert.equal(cname.text, "example.org\n");

  const htaccess = await readMasterDirRawFile(handle, ".htaccess");
  assert.equal(htaccess.ok, true);
  assert.equal(htaccess.text, "RewriteEngine On\n");

  // Detect binary file safely
  const png = await readMasterDirRawFile(handle, "/assets/logo.png");
  assert.equal(png.ok, true);
  assert.equal(png.isBinary, true);
  assert.equal(png.text, undefined);

  // Block path traversal
  const bad = await readMasterDirRawFile(handle, "../../etc/passwd");
  assert.equal(bad.ok, false);

  // Write arbitrary nested path back directly
  const writeRes = await writeMasterDirRawFile(handle, "/.well-known/security.txt", "Contact: mailto:sec@example.org\n");
  assert.deepEqual(writeRes, { ok: true, path: "/.well-known/security.txt" });

  const readBack = await readMasterDirRawFile(handle, "/.well-known/security.txt");
  assert.equal(readBack.ok, true);
  assert.equal(readBack.text, "Contact: mailto:sec@example.org\n");
});
