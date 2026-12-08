/**
 * @file plainGit.js
 * @description Zero-dependency Plain Git Smart HTTP v1 client for Cloudflare Workers & Node.js.
 * Discovers refs via `info/refs?service=git-receive-pack`, performs a shallow depth-1
 * `git-upload-pack` tree read when updating an existing branch, constructs updated trees/commit/blobs,
 * packs a canonical Git PACK v2 stream via `CompressionStream('deflate')` + WebCrypto SHA-1,
 * and pushes an atomic branch update via `git-receive-pack`.
 * @license AGPL-3.0-only
 */

import {
  bytesToBase64,
  fetchWithTimeoutAndRetry,
  validateBranchName,
  validateRemoteUrl,
} from "../core.js";

const ZERO_SHA = "0000000000000000000000000000000000000000";
const OBJ_COMMIT = 1;
const OBJ_TREE = 2;
const OBJ_BLOB = 3;
const OBJ_OFS_DELTA = 6;
const OBJ_REF_DELTA = 7;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function hexFromBytes(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

function bytesFromHex(hex) {
  const clean = String(hex || "").trim();
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function concatBytes(parts) {
  let total = 0;
  for (const p of parts) total += p.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.byteLength;
  }
  return out;
}

async function sha1Bytes(bytes) {
  const digest = await crypto.subtle.digest("SHA-1", bytes);
  return new Uint8Array(digest);
}

async function compressZlib(bytes) {
  if (typeof CompressionStream === "undefined") {
    throw new Error("CompressionStream('deflate') is required for plain-git pack generation.");
  }
  const cs = new CompressionStream("deflate");
  const writer = cs.writable.getWriter();
  writer.write(bytes);
  writer.close();
  const res = new Response(cs.readable);
  return new Uint8Array(await res.arrayBuffer());
}

// ── Minimal Pure-JS RFC 1950 (Zlib) + RFC 1951 (Deflate) Inflate with Exact Byte Offset ──

const FIXED_LIT_LEN = (() => {
  const lens = new Uint8Array(288);
  lens.fill(8, 0, 144);
  lens.fill(9, 144, 256);
  lens.fill(7, 256, 280);
  lens.fill(8, 280, 288);
  return lens;
})();
const FIXED_DIST_LEN = new Uint8Array(32).fill(5);
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];

function buildHuffmanTable(lengths) {
  let maxLen = 0;
  for (let i = 0; i < lengths.length; i++) {
    if (lengths[i] > maxLen) maxLen = lengths[i];
  }
  const counts = new Int32Array(maxLen + 1);
  for (let i = 0; i < lengths.length; i++) {
    if (lengths[i] > 0) counts[lengths[i]]++;
  }
  const nextCode = new Int32Array(maxLen + 1);
  let code = 0;
  for (let bits = 1; bits <= maxLen; bits++) {
    code = (code + counts[bits - 1]) << 1;
    nextCode[bits] = code;
  }
  const map = new Map();
  for (let sym = 0; sym < lengths.length; sym++) {
    const len = lengths[sym];
    if (len > 0) {
      map.set((len << 20) | nextCode[len]++, sym);
    }
  }
  return { map, maxLen };
}

function inflateZlibAt(buf, startOffset) {
  if (startOffset + 6 > buf.length) throw new Error("Truncated zlib stream in packfile.");
  const cmf = buf[startOffset];
  const flg = buf[startOffset + 1];
  if ((cmf & 0x0f) !== 8 || ((cmf * 256 + flg) % 31) !== 0) {
    throw new Error("Invalid zlib header in Git packfile.");
  }
  let pos = startOffset + 2;
  if (flg & 0x20) pos += 4; // FDICT

  let bitBuf = 0;
  let bitLen = 0;

  const readBits = (n) => {
    while (bitLen < n) {
      if (pos >= buf.length) throw new Error("Unexpected EOF in deflate stream.");
      bitBuf |= buf[pos++] << bitLen;
      bitLen += 8;
    }
    const val = bitBuf & ((1 << n) - 1);
    bitBuf >>>= n;
    bitLen -= n;
    return val;
  };

  const alignByte = () => {
    bitBuf = 0;
    bitLen = 0;
  };

  const readSym = (table) => {
    let code = 0;
    for (let len = 1; len <= table.maxLen; len++) {
      code = (code << 1) | readBits(1);
      const sym = table.map.get((len << 20) | code);
      if (sym !== undefined) return sym;
    }
    throw new Error("Invalid Huffman symbol in Git packfile.");
  };

  const fixedLit = buildHuffmanTable(FIXED_LIT_LEN);
  const fixedDist = buildHuffmanTable(FIXED_DIST_LEN);

  const out = [];
  let bfinal = 0;

  while (!bfinal) {
    bfinal = readBits(1);
    const btype = readBits(2);
    if (btype === 0) {
      alignByte();
      const len = buf[pos] | (buf[pos + 1] << 8);
      pos += 4; // len + nlen
      for (let i = 0; i < len; i++) out.push(buf[pos++]);
    } else if (btype === 1 || btype === 2) {
      let litTable = fixedLit;
      let distTable = fixedDist;
      if (btype === 2) {
        const hlit = readBits(5) + 257;
        const hdist = readBits(5) + 1;
        const hclen = readBits(4) + 4;
        const clLens = new Uint8Array(19);
        for (let i = 0; i < hclen; i++) clLens[CL_ORDER[i]] = readBits(3);
        const clTable = buildHuffmanTable(clLens);
        const allLens = new Uint8Array(hlit + hdist);
        let idx = 0;
        while (idx < allLens.length) {
          const sym = readSym(clTable);
          if (sym < 16) {
            allLens[idx++] = sym;
          } else if (sym === 16) {
            const rep = readBits(2) + 3;
            const prev = allLens[idx - 1];
            for (let r = 0; r < rep; r++) allLens[idx++] = prev;
          } else if (sym === 17) {
            const rep = readBits(3) + 3;
            idx += rep;
          } else {
            const rep = readBits(7) + 11;
            idx += rep;
          }
        }
        litTable = buildHuffmanTable(allLens.subarray(0, hlit));
        distTable = buildHuffmanTable(allLens.subarray(hlit));
      }

      while (true) {
        const sym = readSym(litTable);
        if (sym < 256) {
          out.push(sym);
        } else if (sym === 256) {
          break;
        } else {
          const lIdx = sym - 257;
          const length = LEN_BASE[lIdx] + (LEN_EXTRA[lIdx] ? readBits(LEN_EXTRA[lIdx]) : 0);
          const dSym = readSym(distTable);
          const dist = DIST_BASE[dSym] + (DIST_EXTRA[dSym] ? readBits(DIST_EXTRA[dSym]) : 0);
          for (let i = 0; i < length; i++) {
            out.push(out[out.length - dist]);
          }
        }
      }
    } else {
      throw new Error("Invalid deflate block type in packfile.");
    }
  }

  alignByte();
  pos += 4; // skip Adler-32 checksum
  return { data: new Uint8Array(out), nextOffset: pos };
}

function applyGitDelta(base, delta) {
  let pos = 0;
  const readVarint = () => {
    let val = 0;
    let shift = 0;
    while (pos < delta.length) {
      const b = delta[pos++];
      val |= (b & 0x7f) << shift;
      if (!(b & 0x80)) break;
      shift += 7;
    }
    return val;
  };
  readVarint(); // base size
  const targetSize = readVarint();
  const out = new Uint8Array(targetSize);
  let outPos = 0;
  while (pos < delta.length) {
    const cmd = delta[pos++];
    if (cmd & 0x80) {
      let cpOff = 0;
      let cpSize = 0;
      if (cmd & 0x01) cpOff |= delta[pos++];
      if (cmd & 0x02) cpOff |= delta[pos++] << 8;
      if (cmd & 0x04) cpOff |= delta[pos++] << 16;
      if (cmd & 0x08) cpOff |= delta[pos++] << 24;
      if (cmd & 0x10) cpSize |= delta[pos++];
      if (cmd & 0x20) cpSize |= delta[pos++] << 8;
      if (cmd & 0x40) cpSize |= delta[pos++] << 16;
      if (cpSize === 0) cpSize = 0x10000;
      out.set(base.subarray(cpOff, cpOff + cpSize), outPos);
      outPos += cpSize;
    } else if (cmd > 0) {
      out.set(delta.subarray(pos, pos + cmd), outPos);
      pos += cmd;
      outPos += cmd;
    } else {
      throw new Error("Invalid Git delta opcode 0.");
    }
  }
  return out;
}

// ── Git Wire Protocol Helpers (pkt-line & PACK) ──

function encodePktLine(strOrBytes) {
  const payload = typeof strOrBytes === "string" ? encoder.encode(strOrBytes) : strOrBytes;
  const lenHex = (payload.byteLength + 4).toString(16).padStart(4, "0");
  return concatBytes([encoder.encode(lenHex), payload]);
}

function parsePktLines(bytes) {
  const lines = [];
  let pos = 0;
  while (pos + 4 <= bytes.length) {
    const lenHex = decoder.decode(bytes.subarray(pos, pos + 4));
    if (lenHex === "0000") {
      lines.push({ flush: true, data: new Uint8Array(0) });
      pos += 4;
      continue;
    }
    const len = parseInt(lenHex, 16);
    if (!Number.isFinite(len) || len < 4 || pos + len > bytes.length) break;
    lines.push({ flush: false, data: bytes.subarray(pos + 4, pos + len) });
    pos += len;
  }
  return lines;
}

function extractPackFromSideband(uploadPackResBytes) {
  // Check if response starts directly with "PACK" or pkt-line side-band
  if (
    uploadPackResBytes.length >= 4 &&
    decoder.decode(uploadPackResBytes.subarray(0, 4)) === "PACK"
  ) {
    return uploadPackResBytes;
  }
  const chunks = [];
  const packets = parsePktLines(uploadPackResBytes);
  for (const pkt of packets) {
    if (pkt.flush || pkt.data.length === 0) continue;
    const ch = pkt.data[0];
    if (ch === 1) {
      chunks.push(pkt.data.subarray(1));
    } else if (ch === 3) {
      throw new Error(`Remote git-upload-pack error: ${decoder.decode(pkt.data.subarray(1))}`);
    }
  }
  if (chunks.length > 0) return concatBytes(chunks);
  // Fallback: locate PACK header in stream
  for (let i = 0; i <= uploadPackResBytes.length - 4; i++) {
    if (
      uploadPackResBytes[i] === 0x50 &&
      uploadPackResBytes[i + 1] === 0x41 &&
      uploadPackResBytes[i + 2] === 0x43 &&
      uploadPackResBytes[i + 3] === 0x4b
    ) {
      return uploadPackResBytes.subarray(i);
    }
  }
  throw new Error("No Git PACK data received from remote repository.");
}

async function hashGitObject(type, bodyBytes) {
  const header = encoder.encode(`${type} ${bodyBytes.byteLength}\0`);
  const full = concatBytes([header, bodyBytes]);
  const sha = hexFromBytes(await sha1Bytes(full));
  return { sha, type, bodyBytes };
}

async function unpackPackfileObjects(packBytes) {
  if (packBytes.length < 12 || decoder.decode(packBytes.subarray(0, 4)) !== "PACK") {
    throw new Error("Invalid PACK signature from Git remote.");
  }
  const count =
    (packBytes[8] << 24) | (packBytes[9] << 16) | (packBytes[10] << 8) | packBytes[11];

  let pos = 12;
  const entriesByOffset = new Map();
  const objectsBySha = new Map();
  const typeNames = { [OBJ_COMMIT]: "commit", [OBJ_TREE]: "tree", [OBJ_BLOB]: "blob" };

  for (let i = 0; i < count; i++) {
    const objOffset = pos;
    let c = packBytes[pos++];
    const type = (c >> 4) & 7;
    while (c & 0x80) {
      c = packBytes[pos++];
    }

    let baseRef = null;
    let ofsBack = 0;
    if (type === OBJ_OFS_DELTA) {
      let b = packBytes[pos++];
      ofsBack = b & 0x7f;
      while (b & 0x80) {
        b = packBytes[pos++];
        ofsBack = ((ofsBack + 1) << 7) | (b & 0x7f);
      }
    } else if (type === OBJ_REF_DELTA) {
      baseRef = hexFromBytes(packBytes.subarray(pos, pos + 20));
      pos += 20;
    }

    const { data, nextOffset } = inflateZlibAt(packBytes, pos);
    pos = nextOffset;

    let finalType = typeNames[type];
    let finalData = data;

    if (type === OBJ_OFS_DELTA) {
      const baseEntry = entriesByOffset.get(objOffset - ofsBack);
      if (!baseEntry) throw new Error("Missing OFS_DELTA base object in packfile.");
      finalType = baseEntry.type;
      finalData = applyGitDelta(baseEntry.data, data);
    } else if (type === OBJ_REF_DELTA) {
      const baseObj = objectsBySha.get(baseRef);
      if (!baseObj) throw new Error(`Missing REF_DELTA base object ${baseRef} in packfile.`);
      finalType = baseObj.type;
      finalData = applyGitDelta(baseObj.data, data);
    }

    if (finalType) {
      const hashed = await hashGitObject(finalType, finalData);
      const record = { type: finalType, data: finalData, sha: hashed.sha };
      entriesByOffset.set(objOffset, record);
      objectsBySha.set(hashed.sha, record);
    }
  }

  return objectsBySha;
}

function parseCommitTreeSha(commitBytes) {
  const text = decoder.decode(commitBytes);
  const m = /^tree ([0-9a-f]{40})/m.exec(text);
  if (!m) throw new Error("Commit object is missing tree reference.");
  return m[1];
}

function parseTreeEntries(treeBytes) {
  const entries = [];
  let pos = 0;
  while (pos < treeBytes.length) {
    let spacePos = pos;
    while (treeBytes[spacePos] !== 0x20) spacePos++;
    const mode = decoder.decode(treeBytes.subarray(pos, spacePos));
    let nulPos = spacePos + 1;
    while (treeBytes[nulPos] !== 0x00) nulPos++;
    const name = decoder.decode(treeBytes.subarray(spacePos + 1, nulPos));
    const shaBytes = treeBytes.subarray(nulPos + 1, nulPos + 21);
    const sha = hexFromBytes(shaBytes);
    entries.push({ mode, name, sha });
    pos = nulPos + 21;
  }
  return entries;
}

function sortTreeEntriesGitCanonical(entries) {
  return [...entries].sort((a, b) => {
    const aKey = a.mode === "40000" ? `${a.name}/` : a.name;
    const bKey = b.mode === "40000" ? `${b.name}/` : b.name;
    if (aKey < bKey) return -1;
    if (aKey > bKey) return 1;
    return 0;
  });
}

function encodeTreeBytes(entries) {
  const sorted = sortTreeEntriesGitCanonical(entries);
  const parts = [];
  for (const e of sorted) {
    parts.push(encoder.encode(`${e.mode} ${e.name}\0`));
    parts.push(bytesFromHex(e.sha));
  }
  return concatBytes(parts);
}

async function buildPackV2(packObjects) {
  const header = new Uint8Array(12);
  header.set(encoder.encode("PACK"), 0);
  // Version 2
  header[7] = 2;
  // Object count (big-endian uint32)
  const count = packObjects.length;
  header[8] = (count >>> 24) & 0xff;
  header[9] = (count >>> 16) & 0xff;
  header[10] = (count >>> 8) & 0xff;
  header[11] = count & 0xff;

  const chunks = [header];
  const typeMap = { commit: OBJ_COMMIT, tree: OBJ_TREE, blob: OBJ_BLOB };

  for (const obj of packObjects) {
    const typeNum = typeMap[obj.type];
    let size = obj.bodyBytes.byteLength;
    const varint = [];
    let first = ((typeNum & 7) << 4) | (size & 0x0f);
    size >>>= 4;
    if (size > 0) first |= 0x80;
    varint.push(first);
    while (size > 0) {
      let byte = size & 0x7f;
      size >>>= 7;
      if (size > 0) byte |= 0x80;
      varint.push(byte);
    }
    chunks.push(new Uint8Array(varint));
    chunks.push(await compressZlib(obj.bodyBytes));
  }

  const bodyWithoutTrailer = concatBytes(chunks);
  const trailer = await sha1Bytes(bodyWithoutTrailer);
  return concatBytes([bodyWithoutTrailer, trailer]);
}

function buildGitAuthHeader(token, username = "x-access-token") {
  if (!token) return {};
  const creds = `${username}:${token}`;
  return {
    Authorization: `Basic ${bytesToBase64(encoder.encode(creds))}`,
  };
}

function resolvePlainGitUrl(repo, apiBaseUrl, allowLocal) {
  const candidate = String(repo || "").trim() || String(apiBaseUrl || "").trim();
  const clean = validateRemoteUrl(candidate, { allowLocal });
  return clean;
}

async function discoverReceivePackRefs(repoUrl, authHeaders, fetchImpl) {
  const res = await fetchWithTimeoutAndRetry(
    fetchImpl,
    `${repoUrl}/info/refs?service=git-receive-pack`,
    {
      method: "GET",
      headers: {
        ...authHeaders,
        "User-Agent": "git/woosh-git-worker",
      },
    }
  );
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    const err = new Error(`Git Smart HTTP ref discovery failed (${res.status}): ${text || res.statusText}`);
    err.status = res.status;
    throw err;
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  const packets = parsePktLines(bytes);
  const refs = new Map();

  for (const pkt of packets) {
    if (pkt.flush || pkt.data.length === 0) continue;
    let line = decoder.decode(pkt.data).replace(/\r?\n$/, "");
    if (line.startsWith("# service=")) continue;
    const nulIdx = line.indexOf("\0");
    if (nulIdx !== -1) {
      line = line.slice(0, nulIdx);
    }
    const spaceIdx = line.indexOf(" ");
    if (spaceIdx === -1) continue;
    const sha = line.slice(0, spaceIdx).trim();
    const refName = line.slice(spaceIdx + 1).trim();
    if (/^[0-9a-f]{40}$/.test(sha) && refName && !refName.startsWith("capabilities^{}")) {
      refs.set(refName, sha);
    }
  }

  return refs;
}

export async function testPlainGitConnection({
  repo,
  branch = "main",
  apiBaseUrl = "",
  token,
  username = "x-access-token",
  allowLocal = false,
  fetchImpl = fetch,
}) {
  if (!token) throw new Error("Missing GIT_TOKEN secret in Git Worker environment.");
  const repoUrl = resolvePlainGitUrl(repo, apiBaseUrl, allowLocal);
  const cleanBranch = validateBranchName(branch);
  const authHeaders = buildGitAuthHeader(token, username);
  const refs = await discoverReceivePackRefs(repoUrl, authHeaders, fetchImpl);
  const refName = `refs/heads/${cleanBranch}`;
  const headSha = refs.get(refName) || null;

  return {
    ok: true,
    provider: "plain-git",
    repo: repoUrl,
    branch: cleanBranch,
    branchExists: Boolean(headSha),
    headSha,
    refCount: refs.size,
  };
}

export async function commitToPlainGit({
  repo,
  branch = "main",
  message,
  author,
  files,
  apiBaseUrl = "",
  token,
  username = "x-access-token",
  allowLocal = false,
  fetchImpl = fetch,
}) {
  if (!token) throw new Error("Missing GIT_TOKEN secret in Git Worker environment.");
  const repoUrl = resolvePlainGitUrl(repo, apiBaseUrl, allowLocal);
  const cleanBranch = validateBranchName(branch);
  const authHeaders = buildGitAuthHeader(token, username);
  const refs = await discoverReceivePackRefs(repoUrl, authHeaders, fetchImpl);
  const targetRef = `refs/heads/${cleanBranch}`;
  const oldSha = refs.get(targetRef) || ZERO_SHA;

  let existingObjects = new Map();
  let rootTreeSha = null;

  if (oldSha !== ZERO_SHA) {
    // Shallow depth-1 fetch so we preserve untouched files/subdirectories on the branch
    const uploadReq = concatBytes([
      encodePktLine(`want ${oldSha} side-band-64k ofs-delta\n`),
      encodePktLine("deepen 1\n"),
      encoder.encode("0000"),
      encodePktLine("done\n"),
    ]);
    const uploadRes = await fetchWithTimeoutAndRetry(
      fetchImpl,
      `${repoUrl}/git-upload-pack`,
      {
        method: "POST",
        headers: {
          ...authHeaders,
          "Content-Type": "application/x-git-upload-pack-request",
          Accept: "application/x-git-upload-pack-result",
          "User-Agent": "git/woosh-git-worker",
        },
        body: uploadReq,
      },
      { timeoutMs: 20000, retryUnsafe: true }
    );
    if (!uploadRes.ok) {
      const txt = await uploadRes.text().catch(() => "");
      const err = new Error(`git-upload-pack failed (${uploadRes.status}): ${txt || uploadRes.statusText}`);
      err.status = uploadRes.status;
      throw err;
    }
    const uploadBytes = new Uint8Array(await uploadRes.arrayBuffer());
    const packBytes = extractPackFromSideband(uploadBytes);
    existingObjects = await unpackPackfileObjects(packBytes);
    const parentCommit = existingObjects.get(oldSha);
    if (!parentCommit) {
      throw new Error(`Remote did not include head commit ${oldSha} in upload-pack.`);
    }
    rootTreeSha = parseCommitTreeSha(parentCommit.data);
  }

  const newPackObjects = [];
  const seenNewShas = new Set();
  const pushUniqueObj = (obj) => {
    if (!seenNewShas.has(obj.sha)) {
      seenNewShas.add(obj.sha);
      newPackObjects.push({ type: obj.type, bodyBytes: obj.bodyBytes });
    }
  };

  // Hash all blobs in this atomic batch
  const pathToBlob = new Map();
  for (const f of files) {
    const blobObj = await hashGitObject("blob", f.bytes);
    pushUniqueObj(blobObj);
    pathToBlob.set(f.path, blobObj.sha);
  }

  // Recursive immutable tree builder merging updated paths into existing Git tree objects
  const updateTreeAtPath = async (treeSha, updatesBySegment) => {
    let entries = [];
    if (treeSha && existingObjects.has(treeSha)) {
      entries = parseTreeEntries(existingObjects.get(treeSha).data);
    }

    const entryMap = new Map(entries.map((e) => [e.name, e]));
    const subTrees = new Map();

    for (const [relPath, blobSha] of updatesBySegment.entries()) {
      const slashIdx = relPath.indexOf("/");
      if (slashIdx === -1) {
        entryMap.set(relPath, { mode: "100644", name: relPath, sha: blobSha });
      } else {
        const dir = relPath.slice(0, slashIdx);
        const rest = relPath.slice(slashIdx + 1);
        if (!subTrees.has(dir)) subTrees.set(dir, new Map());
        subTrees.get(dir).set(rest, blobSha);
      }
    }

    for (const [dirName, childUpdates] of subTrees.entries()) {
      const prev = entryMap.get(dirName);
      const prevTreeSha = prev && prev.mode === "40000" ? prev.sha : null;
      const nextTreeSha = await updateTreeAtPath(prevTreeSha, childUpdates);
      entryMap.set(dirName, { mode: "40000", name: dirName, sha: nextTreeSha });
    }

    const treeBody = encodeTreeBytes(Array.from(entryMap.values()));
    const treeObj = await hashGitObject("tree", treeBody);
    pushUniqueObj(treeObj);
    return treeObj.sha;
  };

  const nextRootTreeSha = await updateTreeAtPath(rootTreeSha, pathToBlob);
  const unixSec = Math.floor(Date.now() / 1000);
  const commitLines = [`tree ${nextRootTreeSha}`];
  if (oldSha !== ZERO_SHA) commitLines.push(`parent ${oldSha}`);
  commitLines.push(`author ${author.name} <${author.email}> ${unixSec} +0000`);
  commitLines.push(`committer ${author.name} <${author.email}> ${unixSec} +0000`);
  commitLines.push("");
  commitLines.push(message);

  const commitBody = encoder.encode(commitLines.join("\n"));
  const commitObj = await hashGitObject("commit", commitBody);
  pushUniqueObj(commitObj);

  const packBytes = await buildPackV2(newPackObjects);
  const refCmd = `${oldSha} ${commitObj.sha} ${targetRef}\0report-status\n`;
  const receiveBody = concatBytes([encodePktLine(refCmd), encoder.encode("0000"), packBytes]);

  const receiveRes = await fetchWithTimeoutAndRetry(
    fetchImpl,
    `${repoUrl}/git-receive-pack`,
    {
      method: "POST",
      headers: {
        ...authHeaders,
        "Content-Type": "application/x-git-receive-pack-request",
        Accept: "application/x-git-receive-pack-result",
        "User-Agent": "git/woosh-git-worker",
      },
      body: receiveBody,
    },
    { timeoutMs: 25000, retries: 0 }
  );

  if (!receiveRes.ok) {
    const txt = await receiveRes.text().catch(() => "");
    const err = new Error(`git-receive-pack failed (${receiveRes.status}): ${txt || receiveRes.statusText}`);
    err.status = receiveRes.status;
    throw err;
  }

  const statusText = decoder.decode(new Uint8Array(await receiveRes.arrayBuffer()));
  if (statusText.includes("ng ") || !statusText.includes("unpack ok")) {
    throw new Error(`Git remote rejected push: ${statusText.replace(/[\x00-\x1f]+/g, " ").trim()}`);
  }

  return {
    ok: true,
    provider: "plain-git",
    repo: repoUrl,
    branch: cleanBranch,
    commitSha: commitObj.sha,
    treeSha: nextRootTreeSha,
    filesCommitted: files.length,
    url: null,
  };
}
