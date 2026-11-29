import * as cheerio from 'cheerio';
import robotsParser from 'robots-parser';
import { createHash } from 'crypto';
import { IngestionJob, WebsitePage, WebsiteSource } from '../../models';
import { logger } from '../../utils/logger';
import { cleanText, stripPromptInjection } from '../../utils/text';
import { indexRawText, deleteDocumentKnowledge } from '../ingestion/processor';

function normalizeUrl(base: string, href: string): string | null {
  try {
    const url = new URL(href, base);
    url.hash = '';
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    return url.toString();
  } catch {
    return null;
  }
}

function sameHost(a: string, b: string): boolean {
  try {
    return new URL(a).host === new URL(b).host;
  } catch {
    return false;
  }
}

function matchesPathFilters(url: string, include: string[], exclude: string[]): boolean {
  const path = new URL(url).pathname;
  if (exclude.some((p) => path.startsWith(p))) return false;
  if (include.length === 0) return true;
  return include.some((p) => path.startsWith(p));
}

async function fetchRobots(origin: string) {
  try {
    const res = await fetch(`${origin}/robots.txt`, {
      headers: { 'User-Agent': 'TelegramChatbotBot/1.0' },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return null;
    const body = await res.text();
    return robotsParser(`${origin}/robots.txt`, body);
  } catch {
    return null;
  }
}

function extractMainContent(html: string): { title: string; text: string } {
  const $ = cheerio.load(html);
  $('script, style, noscript, nav, footer, header, aside, iframe, svg, form').remove();
  $('[role="navigation"], .nav, .navbar, .footer, .ads, .advertisement, .cookie').remove();

  const title = $('title').first().text().trim() || $('h1').first().text().trim() || '';
  const main = $('main, article, .content, #content, .post, .documentation').first();
  const text = cleanText((main.length ? main : $('body')).text());

  return { title, text: stripPromptInjection(text) };
}

export async function crawlWebsite(websiteId: string): Promise<void> {
  const website = await WebsiteSource.findById(websiteId);
  if (!website) throw new Error('Website source not found');

  website.lastSyncStatus = 'PROCESSING';
  await website.save();

  const job = await IngestionJob.create({
    websiteId: website._id,
    type: 'WEBSITE_CRAWL',
    status: 'PROCESSING',
    startedAt: new Date(),
    totalItems: website.maxPages,
  });

  try {
    const startUrl = website.url;
    const origin = new URL(startUrl).origin;
    const robots = website.respectRobots ? await fetchRobots(origin) : null;

    const queue: Array<{ url: string; depth: number }> = [{ url: startUrl, depth: 0 }];
    const seen = new Set<string>();
    const fetchedUrls = new Set<string>();
    let processed = 0;

    while (queue.length > 0 && processed < website.maxPages) {
      const next = queue.shift()!;
      if (seen.has(next.url)) continue;
      seen.add(next.url);

      if (!sameHost(startUrl, next.url)) continue;
      if (!matchesPathFilters(next.url, website.includePaths, website.excludePaths)) continue;
      if (robots && !robots.isAllowed(next.url, 'TelegramChatbotBot')) continue;

      let html = '';
      try {
        const res = await fetch(next.url, {
          headers: { 'User-Agent': 'TelegramChatbotBot/1.0 (+knowledge-sync)' },
          signal: AbortSignal.timeout(15000),
          redirect: 'follow',
        });
        if (!res.ok || !res.headers.get('content-type')?.includes('text/html')) continue;
        html = await res.text();
      } catch (error) {
        logger.warn('Failed to fetch page', {
          url: next.url,
          error: error instanceof Error ? error.message : String(error),
        });
        continue;
      }

      const { title, text } = extractMainContent(html);
      if (text.length < 80) continue;

      const contentHash = createHash('sha256').update(text).digest('hex');
      fetchedUrls.add(next.url);

      const existing = await WebsitePage.findOne({ websiteId: website._id, url: next.url });

      if (!(existing?.contentHash === contentHash && existing.documentId)) {
        if (existing?.documentId) {
          await deleteDocumentKnowledge(String(existing.documentId));
        }

        const documentId = await indexRawText({
          text: `# ${title}\nSource: ${next.url}\n\n${text}`,
          fileName: `web-${Buffer.from(next.url).toString('base64url').slice(0, 40)}.md`,
          sourceType: 'WEBSITE',
          category: 'website',
          metadata: { url: next.url, title, websiteId },
        });

        await WebsitePage.findOneAndUpdate(
          { websiteId: website._id, url: next.url },
          {
            $set: {
              title,
              contentHash,
              status: 'COMPLETED',
              documentId,
              lastFetchedAt: new Date(),
              isDeleted: false,
            },
            $setOnInsert: { websiteId: website._id, url: next.url },
          },
          { upsert: true }
        );
      }

      processed += 1;
      job.processedItems = processed;
      job.progress = Math.round((processed / website.maxPages) * 100);
      await job.save();

      if (next.depth < website.crawlDepth) {
        const $ = cheerio.load(html);
        $('a[href]').each((_, el) => {
          const href = $(el).attr('href');
          if (!href) return;
          const absolute = normalizeUrl(next.url, href);
          if (absolute && !seen.has(absolute)) {
            queue.push({ url: absolute, depth: next.depth + 1 });
          }
        });
      }
    }

    const stalePages = await WebsitePage.find({ websiteId: website._id, isDeleted: false });
    for (const page of stalePages) {
      if (!fetchedUrls.has(page.url)) {
        if (page.documentId) await deleteDocumentKnowledge(String(page.documentId));
        page.isDeleted = true;
        page.status = 'DELETED';
        await page.save();
      }
    }

    website.lastCrawledAt = new Date();
    website.lastSyncStatus = 'COMPLETED';
    website.pageCount = fetchedUrls.size;
    await website.save();

    job.status = 'COMPLETED';
    job.progress = 100;
    job.processedItems = processed;
    job.completedAt = new Date();
    job.result = { pages: fetchedUrls.size };
    await job.save();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    website.lastSyncStatus = 'FAILED';
    await website.save();
    job.status = 'FAILED';
    job.errorMessage = message;
    job.completedAt = new Date();
    await job.save();
    throw error;
  }
}
