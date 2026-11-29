import OpenAI from 'openai';
import { env } from '../../config/env';
import { logger } from '../../utils/logger';

let client: OpenAI | null = null;

export function getOpenAI(): OpenAI {
  if (!client) {
    if (!env.OPENAI_API_KEY) {
      throw new Error('OPENAI_API_KEY is not configured');
    }
    client = new OpenAI({ apiKey: env.OPENAI_API_KEY });
  }
  return client;
}

export function isOpenAIConfigured(): boolean {
  return Boolean(env.OPENAI_API_KEY);
}

export async function createEmbedding(text: string): Promise<number[]> {
  const openai = getOpenAI();
  const response = await openai.embeddings.create({
    model: env.OPENAI_EMBEDDING_MODEL,
    input: text.slice(0, 30000),
  });
  return response.data[0].embedding;
}

export async function createEmbeddings(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];
  const openai = getOpenAI();
  const batchSize = 64;
  const results: number[][] = [];

  for (let i = 0; i < texts.length; i += batchSize) {
    const batch = texts.slice(i, i + batchSize).map((t) => t.slice(0, 30000));
    const response = await openai.embeddings.create({
      model: env.OPENAI_EMBEDDING_MODEL,
      input: batch,
    });
    const ordered = response.data.sort((a, b) => a.index - b.index).map((d) => d.embedding);
    results.push(...ordered);
  }

  return results;
}

export interface ChatCompletionParams {
  system: string;
  messages: Array<{ role: 'user' | 'assistant' | 'system'; content: string }>;
  temperature?: number;
  maxTokens?: number;
  model?: string;
}

export async function chatCompletion(params: ChatCompletionParams): Promise<{
  content: string;
  promptTokens: number;
  completionTokens: number;
  model: string;
}> {
  const openai = getOpenAI();
  const model = params.model || env.OPENAI_MODEL;

  const response = await openai.chat.completions.create({
    model,
    temperature: params.temperature ?? 0.3,
    max_tokens: params.maxTokens ?? env.OPENAI_MAX_TOKENS,
    messages: [
      { role: 'system', content: params.system },
      ...params.messages,
    ],
  });

  const choice = response.choices[0];
  const content = choice?.message?.content?.trim() || '';

  if (!content) {
    logger.warn('Empty completion from OpenAI');
  }

  return {
    content,
    promptTokens: response.usage?.prompt_tokens || 0,
    completionTokens: response.usage?.completion_tokens || 0,
    model,
  };
}

export async function summarizeConversation(
  messages: Array<{ role: string; content: string }>
): Promise<string> {
  if (!isOpenAIConfigured()) {
    return messages
      .slice(-6)
      .map((m) => `${m.role}: ${m.content}`)
      .join('\n')
      .slice(0, 1000);
  }

  const result = await chatCompletion({
    system:
      'Summarize the conversation briefly for future context. Keep key facts, user preferences, and open questions. Max 150 words.',
    messages: [
      {
        role: 'user',
        content: messages.map((m) => `${m.role.toUpperCase()}: ${m.content}`).join('\n\n'),
      },
    ],
    temperature: 0.2,
    maxTokens: 300,
  });

  return result.content;
}
