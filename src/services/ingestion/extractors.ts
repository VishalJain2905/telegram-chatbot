import pdfParse from 'pdf-parse';
import mammoth from 'mammoth';
import { parse as parseCsv } from 'csv-parse/sync';
import * as XLSX from 'xlsx';
import { cleanText, stripPromptInjection } from '../../utils/text';
import { ValidationError } from '../../utils/errors';

const ALLOWED_EXTENSIONS = new Set([
  'pdf',
  'docx',
  'txt',
  'md',
  'markdown',
  'csv',
  'xlsx',
  'xls',
  'json',
]);

const ALLOWED_MIME = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain',
  'text/markdown',
  'text/csv',
  'application/json',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
  'application/octet-stream',
]);

export function validateUpload(
  fileName: string,
  mimeType: string | undefined,
  size: number,
  maxMb: number
): void {
  const ext = fileName.split('.').pop()?.toLowerCase() || '';
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    throw new ValidationError(`Unsupported file type: .${ext}`);
  }
  if (mimeType && !ALLOWED_MIME.has(mimeType)) {
    // Allow if extension is valid even if mime is odd from some clients
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      throw new ValidationError(`Unsupported MIME type: ${mimeType}`);
    }
  }
  if (size > maxMb * 1024 * 1024) {
    throw new ValidationError(`File exceeds maximum size of ${maxMb}MB`);
  }
}

export async function extractText(
  buffer: Buffer,
  fileName: string
): Promise<string> {
  const ext = fileName.split('.').pop()?.toLowerCase() || '';
  let text = '';

  switch (ext) {
    case 'pdf': {
      const parsed = await pdfParse(buffer);
      text = parsed.text || '';
      break;
    }
    case 'docx': {
      const result = await mammoth.extractRawText({ buffer });
      text = result.value || '';
      break;
    }
    case 'txt':
    case 'md':
    case 'markdown': {
      text = buffer.toString('utf8');
      break;
    }
    case 'csv': {
      const records = parseCsv(buffer, {
        columns: true,
        skip_empty_lines: true,
        relax_column_count: true,
      }) as Record<string, string>[];
      text = records
        .map((row) =>
          Object.entries(row)
            .map(([k, v]) => `${k}: ${v}`)
            .join(' | ')
        )
        .join('\n');
      break;
    }
    case 'xlsx':
    case 'xls': {
      const workbook = XLSX.read(buffer, { type: 'buffer' });
      const parts: string[] = [];
      for (const sheetName of workbook.SheetNames) {
        const sheet = workbook.Sheets[sheetName];
        const csv = XLSX.utils.sheet_to_csv(sheet);
        parts.push(`# Sheet: ${sheetName}\n${csv}`);
      }
      text = parts.join('\n\n');
      break;
    }
    case 'json': {
      const data = JSON.parse(buffer.toString('utf8'));
      text = typeof data === 'string' ? data : JSON.stringify(data, null, 2);
      break;
    }
    default:
      throw new ValidationError(`Cannot extract text from .${ext}`);
  }

  return stripPromptInjection(cleanText(text));
}

export function parseChatHistoryExport(content: string, source: 'telegram' | 'whatsapp' | 'generic'): string {
  const lines = content.split(/\r?\n/);
  const cleaned: string[] = [];

  for (const line of lines) {
    if (!line.trim()) continue;

    if (source === 'whatsapp') {
      // [DD/MM/YYYY, HH:MM:SS] Name: message
      const match = line.match(/^\[?.*?\]?\s*([^:]+):\s*(.+)$/);
      if (match) {
        cleaned.push(`${match[1].trim()}: ${match[2].trim()}`);
        continue;
      }
    }

    if (source === 'telegram') {
      // Telegram JSON export is handled separately; plain text export:
      cleaned.push(line.trim());
      continue;
    }

    cleaned.push(line.trim());
  }

  return stripPromptInjection(cleanText(cleaned.join('\n')));
}

export function parseQaDataset(content: string): string {
  try {
    const data = JSON.parse(content);
    if (Array.isArray(data)) {
      return data
        .map((item) => {
          const q = item.question || item.q || item.prompt || '';
          const a = item.answer || item.a || item.response || '';
          return `Q: ${q}\nA: ${a}`;
        })
        .join('\n\n');
    }
  } catch {
    // fall through to plain text
  }
  return stripPromptInjection(cleanText(content));
}
