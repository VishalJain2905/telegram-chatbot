import fs from 'fs';
import path from 'path';
import { connectMongo, disconnectMongo } from '../src/config/database';
import { KnowledgeDocument, WebsiteSource } from '../src/models';
import { crawlWebsite } from '../src/services/crawler/website';
import { processDocument } from '../src/services/ingestion/processor';
import { uploadBuffer } from '../src/services/storage/cloudinary';
import { randomUUID } from 'crypto';

async function addWebsite(url: string, name: string, maxPages: number, crawlDepth: number) {
  console.log(`\n=== Crawling ${name}: ${url} ===`);
  const website = await WebsiteSource.create({
    url,
    name,
    maxPages,
    crawlDepth,
    respectRobots: true,
    includePaths: [],
    excludePaths: [],
    lastSyncStatus: 'PROCESSING',
  });
  await crawlWebsite(String(website._id));
  const refreshed = await WebsiteSource.findById(website._id);
  console.log(`Done: ${name} → pages=${refreshed?.pageCount} status=${refreshed?.lastSyncStatus}`);
  return refreshed;
}

async function addPdf(filePath: string, category: string) {
  console.log(`\n=== Indexing PDF: ${filePath} ===`);
  const buffer = fs.readFileSync(filePath);
  const fileName = path.basename(filePath);
  const key = `documents/${randomUUID()}-${fileName}`;
  const uploaded = await uploadBuffer(key, buffer, 'application/pdf');

  const document = await KnowledgeDocument.create({
    fileName,
    originalName: fileName,
    mimeType: 'application/pdf',
    fileSize: buffer.length,
    storageKey: uploaded.key,
    storageUrl: uploaded.url,
    sourceType: 'DOCUMENT',
    category,
    status: 'PROCESSING',
    uploadedBy: 'train-script',
  });

  await processDocument(String(document._id));
  const refreshed = await KnowledgeDocument.findById(document._id);
  console.log(
    `Done: ${fileName} → status=${refreshed?.status} chunks=${refreshed?.chunkCount} error=${refreshed?.errorMessage || 'none'}`
  );
  return refreshed;
}

async function main() {
  await connectMongo();

  await addWebsite('https://portfolio-vishal-pi.vercel.app/', 'Vishal Portfolio', 20, 2);
  await addWebsite('https://www.thelocalstreet.com/', 'The Local Street', 40, 2);

  const resumePath = path.resolve(__dirname, '../../sample-data/Vishal-Resume.pdf');
  if (fs.existsSync(resumePath)) {
    await addPdf(resumePath, 'resume');
  } else {
    console.warn('Resume PDF not found, skipping:', resumePath);
  }

  const docs = await KnowledgeDocument.countDocuments({ status: 'COMPLETED' });
  const failed = await KnowledgeDocument.countDocuments({ status: 'FAILED' });
  console.log(`\n=== Training complete ===`);
  console.log(`Completed docs: ${docs}`);
  console.log(`Failed docs: ${failed}`);

  await disconnectMongo();
}

main().catch(async (error) => {
  console.error('Training failed:', error);
  await disconnectMongo().catch(() => undefined);
  process.exit(1);
});
