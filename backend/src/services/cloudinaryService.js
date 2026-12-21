import dotenv from "dotenv";
dotenv.config();

import fs from "fs";
import crypto from "crypto";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import { v2 as cloudinary } from "cloudinary";
import { AppError } from "../utils/AppError.js";

const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
const apiKey = process.env.CLOUDINARY_API_KEY;
const apiSecret = process.env.CLOUDINARY_API_SECRET;

if (cloudName && apiKey && apiSecret) {
  cloudinary.config({
    cloud_name: cloudName,
    api_key: apiKey,
    api_secret: apiSecret,
    secure: true,
  });
}

const ALLOWED_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/avif",
]);

const MAX_IMAGE_SIZE_BYTES = 15 * 1024 * 1024; // 15MB limit

export const ALLOWED_VIDEO_MIME_TYPES = new Set([
  "video/mp4",
  "video/quicktime",
  "video/webm",
  "video/x-m4v",
]);

export const MAX_VIDEO_SIZE_BYTES = 100 * 1024 * 1024; // 100MB limit
export const VIDEO_PART_SIZE_BYTES = 5 * 1024 * 1024; // 5MB minimum chunk size

function ensureCloudinaryConfigured() {
  if (!cloudName || !apiKey || !apiSecret) {
    throw new AppError(
      500,
      "Cloudinary credentials (CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET) are missing."
    );
  }
}

function getResourceMeta(key) {
  const cleanKey = (key || "").replace(/^\/+/, "");
  const extMatch = cleanKey.match(/\.([a-z0-9]+)$/i);
  const ext = extMatch ? extMatch[1].toLowerCase() : "";

  // HLS playlists and segments must be stored as 'raw' with extension preserved in public_id
  if (ext === "m3u8" || ext === "ts") {
    return { resourceType: "raw", publicId: cleanKey, cleanKey, ext };
  }

  if (["mp4", "mov", "webm", "m4v"].includes(ext)) {
    return {
      resourceType: "video",
      publicId: cleanKey.replace(/\.[^.]+$/, ""),
      cleanKey,
      ext,
    };
  }

  return {
    resourceType: "image",
    publicId: cleanKey.replace(/\.[^.]+$/, ""),
    cleanKey,
    ext,
  };
}

export function getMediaBaseUrl() {
  return `https://res.cloudinary.com/${cloudName}/image/upload/`;
}

export function buildPublicMediaUrl(key) {
  if (!key) return null;
  if (/^https?:\/\//i.test(key)) return key;
  const { resourceType, cleanKey } = getResourceMeta(key);
  return `https://res.cloudinary.com/${cloudName}/${resourceType}/upload/${cleanKey}`;
}

export async function generatePresignedUploadUrl({
  userId,
  mimeType,
  fileSizeBytes,
}) {
  ensureCloudinaryConfigured();

  if (!ALLOWED_MIME_TYPES.has(mimeType)) {
    throw new AppError(
      400,
      `Unsupported image format '${mimeType}'. Allowed: JPEG, PNG, WebP, GIF, AVIF.`
    );
  }

  if (fileSizeBytes && fileSizeBytes > MAX_IMAGE_SIZE_BYTES) {
    throw new AppError(400, "Image size exceeds the maximum allowed limit of 15MB.");
  }

  const extension = mimeType.split("/")[1].replace("jpeg", "jpg");
  const uniqueId = crypto.randomUUID();
  const s3Key = `raw/${userId}/${Date.now()}_${uniqueId}.${extension}`;
  const { publicId } = getResourceMeta(s3Key);

  const timestamp = Math.round(Date.now() / 1000);
  const signature = cloudinary.utils.api_sign_request(
    { public_id: publicId, timestamp },
    apiSecret
  );

  return {
    uploadProvider: "cloudinary",
    uploadUrl: `https://api.cloudinary.com/v1_1/${cloudName}/image/upload`,
    uploadFields: {
      api_key: apiKey,
      timestamp: String(timestamp),
      signature,
      public_id: publicId,
    },
    s3Key,
    bucket: cloudName,
    expiresInSeconds: 3600,
  };
}

export async function getS3Buffer(key) {
  const url = buildPublicMediaUrl(key);
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to fetch Cloudinary object '${key}' (HTTP ${res.status})`);
  }
  return new Uint8Array(await res.arrayBuffer());
}

export async function putS3Object({ key, body }) {
  ensureCloudinaryConfigured();
  const { resourceType, publicId } = getResourceMeta(key);
  const buffer = Buffer.isBuffer(body) ? body : Buffer.from(body);

  return await new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        resource_type: resourceType,
        public_id: publicId,
        overwrite: true,
        invalidate: true,
      },
      (err, result) => {
        if (err) return reject(err);
        resolve(result);
      }
    );
    Readable.from(buffer).pipe(stream);
  });
}

export async function deleteS3Object(key) {
  if (!key) return;
  ensureCloudinaryConfigured();
  const { resourceType, publicId } = getResourceMeta(key);
  return await cloudinary.uploader.destroy(publicId, {
    resource_type: resourceType,
    invalidate: true,
  });
}

export async function initiateVideoMultipartUpload({
  userId,
  mimeType,
  fileSizeBytes,
  originalFilename,
}) {
  ensureCloudinaryConfigured();

  if (!ALLOWED_VIDEO_MIME_TYPES.has(mimeType)) {
    throw new AppError(
      400,
      `Unsupported video format '${mimeType}'. Allowed: MP4, MOV, WebM, M4V.`
    );
  }

  if (fileSizeBytes && fileSizeBytes > MAX_VIDEO_SIZE_BYTES) {
    throw new AppError(
      400,
      `Video file size (${(fileSizeBytes / (1024 * 1024)).toFixed(1)}MB) exceeds the maximum allowed limit of 100MB.`
    );
  }

  let extension = "mp4";
  if (mimeType === "video/quicktime") extension = "mov";
  else if (mimeType === "video/webm") extension = "webm";
  else if (mimeType === "video/x-m4v") extension = "m4v";
  else if (originalFilename && originalFilename.includes(".")) {
    const ext = originalFilename.split(".").pop().toLowerCase();
    if (["mp4", "mov", "webm", "m4v"].includes(ext)) {
      extension = ext;
    }
  }

  const uniqueId = crypto.randomUUID();
  const s3Key = `raw/videos/${userId}/${Date.now()}_${uniqueId}.${extension}`;
  const uploadId = `cld_${crypto.randomUUID()}`;
  const totalParts = fileSizeBytes ? Math.ceil(fileSizeBytes / VIDEO_PART_SIZE_BYTES) : 1;

  return {
    uploadId,
    s3Key,
    bucket: cloudName,
    totalParts,
    partSizeBytes: VIDEO_PART_SIZE_BYTES,
  };
}

export async function getVideoPartUploadUrls({ s3Key, uploadId, partNumbers }) {
  ensureCloudinaryConfigured();
  const { publicId } = getResourceMeta(s3Key);
  const timestamp = Math.round(Date.now() / 1000);
  const signature = cloudinary.utils.api_sign_request(
    { public_id: publicId, timestamp },
    apiSecret
  );

  const uploadUrl = `https://api.cloudinary.com/v1_1/${cloudName}/video/upload`;
  const uploadFields = {
    api_key: apiKey,
    timestamp: String(timestamp),
    signature,
    public_id: publicId,
  };

  return partNumbers.map((partNumber) => ({
    partNumber: Number(partNumber),
    uploadProvider: "cloudinary",
    uploadUrl,
    uploadFields,
    uniqueUploadId: uploadId,
  }));
}

export async function completeVideoMultipartUpload({ s3Key }) {
  // Cloudinary assembles chunked uploads automatically once the final Content-Range chunk arrives.
  return { ok: true, provider: "cloudinary", s3Key };
}

export async function abortVideoMultipartUpload({ s3Key }) {
  try {
    if (s3Key) {
      await deleteS3Object(s3Key);
    }
  } catch (err) {
    console.warn(`[CloudinaryService] Abort cleanup note: ${err.message}`);
  }
}

export async function downloadS3FileToLocal(s3Key, localFilePath) {
  const url = buildPublicMediaUrl(s3Key);
  const res = await fetch(url);
  if (!res.ok || !res.body) {
    throw new Error(`Failed to download Cloudinary file '${s3Key}' (HTTP ${res.status})`);
  }
  await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(localFilePath));
}

export async function uploadLocalFileToS3(localFilePath, s3Key) {
  ensureCloudinaryConfigured();
  const { resourceType, publicId } = getResourceMeta(s3Key);
  return await cloudinary.uploader.upload(localFilePath, {
    resource_type: resourceType,
    public_id: publicId,
    overwrite: true,
    invalidate: true,
  });
}

export async function deleteS3Prefix(prefix) {
  if (!prefix) return;
  ensureCloudinaryConfigured();
  const cleanPrefix = prefix.replace(/^\/+/, "");
  await Promise.allSettled([
    cloudinary.api.delete_resources_by_prefix(cleanPrefix, { resource_type: "raw", invalidate: true }),
    cloudinary.api.delete_resources_by_prefix(cleanPrefix, { resource_type: "image", invalidate: true }),
    cloudinary.api.delete_resources_by_prefix(cleanPrefix, { resource_type: "video", invalidate: true }),
  ]);
}

export async function cascadeDeleteVideoAssets({
  videoId,
  userId,
  s3KeyRaw,
  thumbnailKey,
  downloadKey,
  hlsMasterKey,
}) {
  const promises = [];
  if (s3KeyRaw) promises.push(deleteS3Object(s3KeyRaw));
  if (thumbnailKey) promises.push(deleteS3Object(thumbnailKey));
  if (downloadKey) promises.push(deleteS3Object(downloadKey));
  if (hlsMasterKey) promises.push(deleteS3Object(hlsMasterKey));
  if (userId && videoId) {
    promises.push(deleteS3Prefix(`processed/${userId}/${videoId}/`));
  }
  await Promise.allSettled(promises);
  console.log(`[CloudinaryService] ✅ Cascading cleanup complete for video ${videoId}`);
}

export async function configureS3LifecycleRules() {
  console.log("[CloudinaryService] Using Cloudinary storage (no S3 lifecycle rules required).");
}

export async function cleanupStaleUploadSessions(pool) {
  if (!pool) return;
  try {
    const staleRes = await pool.query(`
      SELECT vu.video_id, vu.s3_upload_id, vu.s3_key
      FROM video_uploads vu
      WHERE vu.created_at < NOW() - INTERVAL '24 hours'
    `);
    for (const row of staleRes.rows) {
      await abortVideoMultipartUpload({ uploadId: row.s3_upload_id, s3Key: row.s3_key });
      await pool.query(
        `UPDATE videos SET status = 'failed', error_message = 'Upload timed out after 24 hours' WHERE id = $1`,
        [row.video_id]
      );
      await pool.query(`DELETE FROM video_uploads WHERE video_id = $1`, [row.video_id]);
    }
  } catch (err) {
    console.warn("[CloudinaryService] Stale upload cleanup note:", err.message);
  }
}
