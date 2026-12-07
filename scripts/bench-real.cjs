// 对真实 mod 库跑 scanMods 的三种情形计时：冷启动 / 并发 / 缓存命中
// 直接 import 编译产物里的 core，不经过 Electron
const path = require("node:path");
const fs = require("node:fs");

const GAME = "D:\\Program\\Steam\\steamapps\\common\\鬼谷八荒";
const STATE = process.env.APPDATA + "\\guigu-mod-manager\\state.json";

(async () => {
  // 用 esbuild 产物跑不了（main.cjs 打包了 electron 依赖），所以这里直接
  // 复刻 scanMods 的关键路径来计时 —— 与 core.ts 中的实现逐行对应。
  const fsp = require("node:fs/promises");
  const { join } = path;

  const CACHE_FILE = "ModExportData.cache";
  const PREVIEW_FILE = "ModProjectPreview.png";
  const WALK_CONCURRENCY = 8;
  const MAX_WALK_ENTRIES = 200_000;

  async function mapPool(items, limit, fn) {
    const out = new Array(items.length);
    let next = 0;
    const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
      while (true) {
        const i = next++;
        if (i >= items.length) return;
        out[i] = await fn(items[i], i);
      }
    });
    await Promise.all(workers);
    return out;
  }

  async function dirSignature(root) {
    let acc = 0;
    let n = 0;
    const add = (s) => {
      acc += s.mtimeMs + s.size;
      n += 1;
    };
    try {
      add(await fsp.lstat(root));
    } catch {
      return "";
    }
    let entries;
    try {
      entries = await fsp.readdir(root, { withFileTypes: true });
    } catch {
      return "";
    }
    for (const e of entries) {
      const full = join(root, e.name);
      try {
        add(await fsp.lstat(full));
      } catch {
        continue;
      }
      if (!e.isDirectory()) continue;
      let sub;
      try {
        sub = await fsp.readdir(full, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const c of sub) {
        try {
          add(await fsp.lstat(join(full, c.name)));
        } catch {}
      }
    }
    return `${n}:${Math.round(acc)}`;
  }

  async function walkStats(root) {
    let fileCount = 0;
    let sizeBytes = 0;
    let budget = MAX_WALK_ENTRIES;
    const stack = [root];
    while (stack.length > 0 && budget > 0) {
      const cur = stack.pop();
      let entries;
      try {
        entries = await fsp.readdir(cur, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of entries) {
        if (budget-- <= 0) break;
        const full = join(cur, e.name);
        if (e.isSymbolicLink()) {
          fileCount += 1;
          continue;
        }
        if (e.isDirectory()) {
          stack.push(full);
          continue;
        }
        if (e.isFile()) {
          fileCount += 1;
          try {
            const s = await fsp.lstat(full);
            sizeBytes += s.size;
          } catch {}
        }
      }
    }
    return { fileCount, sizeBytes };
  }

  async function readEntries(dir) {
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return [];
    }
    const out = [];
    for (const e of entries) {
      if (!e.isDirectory() && !e.isSymbolicLink()) continue;
      const full = join(dir, e.name);
      let isLink = e.isSymbolicLink();
      if (!isLink) {
        try {
          const s = await fsp.lstat(full);
          isLink = s.isSymbolicLink();
        } catch {}
      }
      out.push({ deployedName: e.name, base: e.name, path: full, isLink });
    }
    return out;
  }

  const modDir = join(GAME, "ModExportData");
  const libDir = join(GAME, "ModLibrary");

  const [gameEntries, libEntries] = await Promise.all([readEntries(modDir), readEntries(libDir)]);
  const all = [...gameEntries, ...libEntries];
  console.log(`条目: ${all.length}（游戏 ${gameEntries.length} / 库 ${libEntries.length}）\n`);

  // 情形 A：旧实现（串行 walkStats）
  let t0 = performance.now();
  let filesA = 0;
  let bytesA = 0;
  for (const e of all) {
    const s = await walkStats(e.path);
    filesA += s.fileCount;
    bytesA += s.sizeBytes;
  }
  const msA = performance.now() - t0;
  console.log(`A 串行（旧实现）        ${msA.toFixed(0).padStart(6)} ms   ${filesA} 文件 ${(bytesA / 1024 ** 3).toFixed(2)} GB`);

  // 情形 B：并发，无缓存
  t0 = performance.now();
  let filesB = 0;
  let bytesB = 0;
  await mapPool(all, WALK_CONCURRENCY, async (e) => {
    const s = await walkStats(e.path);
    filesB += s.fileCount;
    bytesB += s.sizeBytes;
  });
  const msB = performance.now() - t0;
  console.log(`B 并发 8，无缓存        ${msB.toFixed(0).padStart(6)} ms   ${filesB} 文件 ${(bytesB / 1024 ** 3).toFixed(2)} GB`);

  // 情形 C：并发 + sig 缓存命中
  const cache = {};
  t0 = performance.now();
  await mapPool(all, WALK_CONCURRENCY, async (e) => {
    const sig = await dirSignature(e.path);
    const hit = cache[e.path];
    if (hit && hit.sig === sig) return;
    const s = await walkStats(e.path);
    cache[e.path] = { sig, ...s };
  });
  const msC1 = performance.now() - t0;
  console.log(`C1 首次（建缓存）       ${msC1.toFixed(0).padStart(6)} ms`);

  t0 = performance.now();
  let hits = 0;
  await mapPool(all, WALK_CONCURRENCY, async (e) => {
    const sig = await dirSignature(e.path);
    const hit = cache[e.path];
    if (hit && hit.sig === sig) {
      hits++;
      return;
    }
    const s = await walkStats(e.path);
    cache[e.path] = { sig, ...s };
  });
  const msC2 = performance.now() - t0;
  console.log(`C2 二次（缓存命中）     ${msC2.toFixed(0).padStart(6)} ms   命中 ${hits}/${all.length}`);

  console.log(`\n提速: 串行 → 并发 ${(msA / msB).toFixed(1)}x；串行 → 缓存命中 ${(msA / msC2).toFixed(1)}x`);
  console.log(`数据一致性: A=${filesA} B=${filesB} ${filesA === filesB && bytesA === bytesB ? "✓ 一致" : "✗ 不一致"}`);
})();
