/**
 * scripts/compress-storage-slips.js
 *
 * Batch-compress oversized raster images in Supabase Storage to WebP
 * using @napi-rs/canvas (already installed in bearcafe-bot) and safely
 * update DB references before deleting the old file.
 *
 * Usage:
 *   node scripts/compress-storage-slips.js --bucket=slip-images --dry-run
 *   node scripts/compress-storage-slips.js --bucket=slip-images --limit=5 --apply
 *   node scripts/compress-storage-slips.js --bucket=slip-images --apply
 *   node scripts/compress-storage-slips.js --bucket=campaign-images --apply
 */

require("dotenv").config();
const { createClient } = require("@supabase/supabase-js");
const { createCanvas, loadImage } = require("@napi-rs/canvas");

const args = process.argv.slice(2);
const getArg = (prefix, fallback = null) => {
  const found = args.find((a) => a.startsWith(`${prefix}=`));
  return found ? found.slice(prefix.length + 1) : fallback;
};

const BUCKET = getArg("--bucket", "slip-images");
const IS_APPLY = args.includes("--apply");
const LIMIT = Number(getArg("--limit", "0")) || 0;
const MAX_DIM = Number(getArg("--max-dim", "1080")) || 1080;
const QUALITY = Number(getArg("--quality", "75")) || 75;
const MIN_KB = Number(getArg("--min-kb", "120")) || 120;

const SUPABASE_URL = (process.env.SUPABASE_URL || process.env.POINTS_SUPABASE_URL || "").trim();
const SUPABASE_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.POINTS_SUPABASE_SERVICE_ROLE_KEY || "").trim();

if (!SUPABASE_URL || !SUPABASE_KEY) {
  console.error("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in .env");
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

function formatMB(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

async function listAllObjects(bucket, folder = "") {
  const files = [];
  const PAGE_SIZE = 100;
  let offset = 0;

  while (true) {
    const { data, error } = await supabase.storage.from(bucket).list(folder, {
      limit: PAGE_SIZE,
      offset,
      sortBy: { column: "name", order: "asc" },
    });

    if (error) throw new Error(`storage.list(${bucket}/${folder}) failed: ${error.message}`);
    if (!data || data.length === 0) break;

    for (const item of data) {
      const fullPath = folder ? `${folder}/${item.name}` : item.name;
      if (item.id === null) {
        // Subfolder
        const nested = await listAllObjects(bucket, fullPath);
        files.push(...nested);
      } else {
        files.push({
          path: fullPath,
          size: Number(item.metadata?.size || 0),
          mimetype: String(item.metadata?.mimetype || ""),
        });
      }
    }

    if (data.length < PAGE_SIZE) break;
    offset += PAGE_SIZE;
  }

  return files;
}

async function compressToWebp(buffer) {
  const img = await loadImage(buffer);
  let { width, height } = img;

  if (width > MAX_DIM || height > MAX_DIM) {
    const ratio = Math.min(MAX_DIM / width, MAX_DIM / height);
    width = Math.max(1, Math.round(width * ratio));
    height = Math.max(1, Math.round(height * ratio));
  }

  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(img, 0, 0, width, height);
  return canvas.encode("webp", QUALITY);
}

async function updateDbReferences(bucket, oldUrl, newUrl) {
  if (oldUrl === newUrl) return;

  if (bucket === "slip-images") {
    const { error: err1 } = await supabase
      .from("trading_history")
      .update({ slip_url: newUrl })
      .eq("slip_url", oldUrl);
    if (err1) throw new Error(`trading_history.slip_url update failed: ${err1.message}`);

    const { error: err2 } = await supabase
      .from("trading_history")
      .update({ slip_url_2: newUrl })
      .eq("slip_url_2", oldUrl);
    if (err2) throw new Error(`trading_history.slip_url_2 update failed: ${err2.message}`);
  } else if (bucket === "campaign-images") {
    await supabase.from("session_ads").update({ image_url: newUrl }).eq("image_url", oldUrl);
  }
}

async function main() {
  console.log(`\n=== Storage WebP Compressor ===`);
  console.log(`Bucket   : ${BUCKET}`);
  console.log(`Mode     : ${IS_APPLY ? "APPLY (LIVE WRITE)" : "DRY-RUN (no changes)"}`);
  console.log(`Settings : maxDim=${MAX_DIM}px, quality=${QUALITY}, minSize=${MIN_KB}KB${LIMIT ? `, limit=${LIMIT}` : ""}\n`);

  const allFiles = await listAllObjects(BUCKET);
  console.log(`Found ${allFiles.length} total files in '${BUCKET}'.`);

  const candidates = allFiles.filter((f) => {
    const lower = f.path.toLowerCase();
    if (lower.endsWith(".gif")) return false; // skip animated GIFs
    if (!/\.(png|jpe?g|bmp|webp)$/i.test(lower)) return false;
    if (lower.endsWith(".webp") && f.size < MIN_KB * 1024) return false;
    if (f.size > 0 && f.size < MIN_KB * 1024 && lower.endsWith(".webp")) return false;
    return true;
  });

  const targetFiles = LIMIT > 0 ? candidates.slice(0, LIMIT) : candidates;
  console.log(`Candidates to process: ${targetFiles.length} (out of ${candidates.length} eligible)\n`);

  let totalOldBytes = 0;
  let totalNewBytes = 0;
  let convertedCount = 0;
  let skippedCount = 0;
  let failedCount = 0;

  for (let i = 0; i < targetFiles.length; i++) {
    const file = targetFiles[i];
    const progress = `[${i + 1}/${targetFiles.length}]`;

    try {
      const { data: blob, error: dlErr } = await supabase.storage.from(BUCKET).download(file.path);
      if (dlErr || !blob) {
        console.warn(`${progress} SKIP download error (${file.path}): ${dlErr?.message || "empty"}`);
        failedCount++;
        continue;
      }

      const origBuf = Buffer.from(await blob.arrayBuffer());
      const origSize = origBuf.length;
      const webpBuf = await compressToWebp(origBuf);
      const newSize = webpBuf.length;

      const savedRatio = origSize > 0 ? (origSize - newSize) / origSize : 0;
      if (savedRatio < 0.25) {
        console.log(`${progress} SKIP (savings < 25%): ${file.path} (${Math.round(origSize / 1024)}KB -> ${Math.round(newSize / 1024)}KB)`);
        skippedCount++;
        continue;
      }

      const newPath = file.path.replace(/\.(png|jpe?g|bmp|webp)$/i, ".webp");
      const oldUrl = supabase.storage.from(BUCKET).getPublicUrl(file.path).data.publicUrl;
      const newUrl = supabase.storage.from(BUCKET).getPublicUrl(newPath).data.publicUrl;

      totalOldBytes += origSize;
      totalNewBytes += newSize;
      convertedCount++;

      if (!IS_APPLY) {
        console.log(
          `${progress} [DRY-RUN] ${file.path} -> ${newPath} | ${Math.round(origSize / 1024)}KB -> ${Math.round(newSize / 1024)}KB (-${Math.round(savedRatio * 100)}%)`
        );
        continue;
      }

      // 1. Upload WebP
      const { error: upErr } = await supabase.storage.from(BUCKET).upload(newPath, webpBuf, {
        contentType: "image/webp",
        cacheControl: "31536000",
        upsert: true,
      });
      if (upErr) throw new Error(`upload failed: ${upErr.message}`);

      // 2. Update DB references before deleting old file
      await updateDbReferences(BUCKET, oldUrl, newUrl);

      // 3. Remove old file if path changed
      if (newPath !== file.path) {
        const { error: rmErr } = await supabase.storage.from(BUCKET).remove([file.path]);
        if (rmErr) {
          console.warn(`${progress} WARN: Uploaded ${newPath} & updated DB, but failed to remove old ${file.path}: ${rmErr.message}`);
        }
      }

      console.log(
        `${progress} OK ${file.path} -> ${newPath} | ${Math.round(origSize / 1024)}KB -> ${Math.round(newSize / 1024)}KB (-${Math.round(savedRatio * 100)}%)`
      );
    } catch (err) {
      failedCount++;
      console.error(`${progress} ERROR (${file.path}): ${err.message}`);
    }
  }

  console.log(`\n=== Summary (${IS_APPLY ? "APPLIED" : "DRY-RUN"}) ===`);
  console.log(`Converted : ${convertedCount}`);
  console.log(`Skipped   : ${skippedCount}`);
  console.log(`Failed    : ${failedCount}`);
  console.log(`Original  : ${formatMB(totalOldBytes)}`);
  console.log(`After WebP: ${formatMB(totalNewBytes)}`);
  console.log(`Saved     : ${formatMB(totalOldBytes - totalNewBytes)} (${totalOldBytes > 0 ? Math.round(((totalOldBytes - totalNewBytes) / totalOldBytes) * 100) : 0}%)\n`);
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
