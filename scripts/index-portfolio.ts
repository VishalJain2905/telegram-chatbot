import fs from 'fs';
import path from 'path';
import { connectMongo, disconnectMongo } from '../src/config/database';
import { indexRawText } from '../src/services/ingestion/processor';
import { KnowledgeDocument, KnowledgeChunk } from '../src/models';

async function main() {
  await connectMongo();
  const file = path.resolve(__dirname, '../../sample-data/vishal-portfolio.txt');
  const text = fs.readFileSync(file, 'utf8');
  const id = await indexRawText({
    text,
    fileName: 'vishal-portfolio.txt',
    sourceType: 'WEBSITE',
    category: 'portfolio',
    uploadedBy: 'train-script',
    metadata: { url: 'https://portfolio-vishal-pi.vercel.app/' },
  });
  const docs = await KnowledgeDocument.countDocuments({ status: 'COMPLETED' });
  const chunks = await KnowledgeChunk.countDocuments();
  console.log(`Indexed portfolio doc=${id}`);
  console.log(`Total completed docs=${docs}, chunks=${chunks}`);
  await disconnectMongo();
}

main().catch(async (e) => {
  console.error(e);
  await disconnectMongo().catch(() => undefined);
  process.exit(1);
});
