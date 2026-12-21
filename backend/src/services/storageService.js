import dotenv from "dotenv";
dotenv.config();

import * as s3Provider from "./s3Service.js";
import * as cloudinaryProvider from "./cloudinaryService.js";

export const STORAGE_PROVIDER =
  (process.env.STORAGE_PROVIDER || "s3").toLowerCase() === "cloudinary"
    ? "cloudinary"
    : "s3";

const activeProvider =
  STORAGE_PROVIDER === "cloudinary" ? cloudinaryProvider : s3Provider;

export const ALLOWED_VIDEO_MIME_TYPES = activeProvider.ALLOWED_VIDEO_MIME_TYPES;
export const MAX_VIDEO_SIZE_BYTES = activeProvider.MAX_VIDEO_SIZE_BYTES;
export const VIDEO_PART_SIZE_BYTES = activeProvider.VIDEO_PART_SIZE_BYTES;

export const generatePresignedUploadUrl = (...args) =>
  activeProvider.generatePresignedUploadUrl(...args);
export const getS3Buffer = (...args) => activeProvider.getS3Buffer(...args);
export const putS3Object = (...args) => activeProvider.putS3Object(...args);
export const deleteS3Object = (...args) => activeProvider.deleteS3Object(...args);
export const getMediaBaseUrl = (...args) => activeProvider.getMediaBaseUrl(...args);
export const buildPublicMediaUrl = (...args) =>
  activeProvider.buildPublicMediaUrl(...args);
export const initiateVideoMultipartUpload = (...args) =>
  activeProvider.initiateVideoMultipartUpload(...args);
export const getVideoPartUploadUrls = (...args) =>
  activeProvider.getVideoPartUploadUrls(...args);
export const completeVideoMultipartUpload = (...args) =>
  activeProvider.completeVideoMultipartUpload(...args);
export const abortVideoMultipartUpload = (...args) =>
  activeProvider.abortVideoMultipartUpload(...args);
export const downloadS3FileToLocal = (...args) =>
  activeProvider.downloadS3FileToLocal(...args);
export const uploadLocalFileToS3 = (...args) =>
  activeProvider.uploadLocalFileToS3(...args);
export const deleteS3Prefix = (...args) => activeProvider.deleteS3Prefix(...args);
export const cascadeDeleteVideoAssets = (...args) =>
  activeProvider.cascadeDeleteVideoAssets(...args);
export const configureS3LifecycleRules = (...args) =>
  activeProvider.configureS3LifecycleRules(...args);
export const cleanupStaleUploadSessions = (...args) =>
  activeProvider.cleanupStaleUploadSessions(...args);
