import { v2 as cloudinary } from 'cloudinary';
import fs from 'fs';
import path from 'path';
import { env } from '../../config/env';
import { logger } from '../../utils/logger';

const configured =
  Boolean(env.CLOUDINARY_CLOUD_NAME) &&
  Boolean(env.CLOUDINARY_API_KEY) &&
  Boolean(env.CLOUDINARY_API_SECRET);

if (configured) {
  cloudinary.config({
    cloud_name: env.CLOUDINARY_CLOUD_NAME,
    api_key: env.CLOUDINARY_API_KEY,
    api_secret: env.CLOUDINARY_API_SECRET,
    secure: true,
  });
}

const localRoot = path.resolve(process.cwd(), 'uploads');

function ensureLocalDir(filePath: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
}

export async function uploadBuffer(
  key: string,
  buffer: Buffer,
  contentType?: string
): Promise<{ key: string; url: string }> {
  if (!configured) {
    const localPath = path.join(localRoot, key);
    ensureLocalDir(localPath);
    fs.writeFileSync(localPath, buffer);
    return { key, url: `file://${localPath}` };
  }

  const resourceType = contentType?.startsWith('image/') ? 'image' : 'raw';
  const publicId = `${env.CLOUDINARY_FOLDER}/${key}`.replace(/\.[^.]+$/, '');

  const result = await new Promise<{ secure_url: string; public_id: string }>((resolve, reject) => {
    cloudinary.uploader
      .upload_stream(
        {
          resource_type: resourceType,
          public_id: publicId,
          overwrite: true,
          folder: undefined,
        },
        (error, uploadResult) => {
          if (error || !uploadResult) {
            reject(error || new Error('Cloudinary upload failed'));
            return;
          }
          resolve({
            secure_url: uploadResult.secure_url,
            public_id: uploadResult.public_id,
          });
        }
      )
      .end(buffer);
  });

  return { key: result.public_id, url: result.secure_url };
}

export async function downloadToBuffer(key: string): Promise<Buffer> {
  if (!configured || key.includes(path.sep) || key.startsWith('documents/') || key.startsWith('inline/') || key.startsWith('telegram-learn/')) {
    const localPath = path.join(localRoot, key);
    if (fs.existsSync(localPath)) return fs.readFileSync(localPath);
  }

  if (!configured) {
    return fs.readFileSync(path.join(localRoot, key));
  }

  // Cloudinary raw/image download via URL
  const url = cloudinary.url(key, { resource_type: 'raw', secure: true });
  const response = await fetch(url);
  if (!response.ok) {
    // try image resource type
    const imageUrl = cloudinary.url(key, { resource_type: 'image', secure: true });
    const imageRes = await fetch(imageUrl);
    if (!imageRes.ok) throw new Error(`Failed to download from Cloudinary: ${key}`);
    return Buffer.from(await imageRes.arrayBuffer());
  }
  return Buffer.from(await response.arrayBuffer());
}

export async function deleteObject(key: string): Promise<void> {
  try {
    if (!configured) {
      const localPath = path.join(localRoot, key);
      if (fs.existsSync(localPath)) fs.unlinkSync(localPath);
      return;
    }
    await cloudinary.uploader.destroy(key, { resource_type: 'raw' });
  } catch (error) {
    logger.warn('Failed to delete storage object', {
      key,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export function isCloudinaryConfigured(): boolean {
  return configured;
}
