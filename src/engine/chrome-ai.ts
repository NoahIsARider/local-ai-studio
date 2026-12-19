export interface ChromeAICapabilities {
  available: boolean;
  promptAPI: boolean;
  summarizerAPI: boolean;
  translatorAPI: boolean;
  writerAPI: boolean;
  rewriterAPI: boolean;
}

function backend(modern: string, legacy: string): unknown {
  const globals = globalThis as Record<string, unknown>;
  const ai = globals.ai as Record<string, unknown> | undefined;
  return globals[modern] ?? ai?.[legacy];
}

export async function detectChromeAI(): Promise<ChromeAICapabilities> {
  const languageModel = backend('LanguageModel', 'languageModel') as {
    availability?: () => Promise<string>;
  } | undefined;
  const availability = await languageModel?.availability?.().catch(() => 'unavailable');
  const hasLanguageModel = !!languageModel && availability !== 'unavailable';
  const hasSummarizer = !!backend('Summarizer', 'summarizer');
  const hasTranslator = !!backend('Translator', 'translator');
  const hasWriter = !!backend('Writer', 'writer');
  const hasRewriter = !!backend('Rewriter', 'rewriter');

  return {
    available: hasLanguageModel || hasSummarizer || hasTranslator,
    promptAPI: hasLanguageModel,
    summarizerAPI: hasSummarizer,
    translatorAPI: hasTranslator,
    writerAPI: hasWriter,
    rewriterAPI: hasRewriter,
  };
}

export async function chromeAIGenerate(
  prompt: string,
  options: { systemPrompt?: string; temperature?: number; topK?: number; signal?: AbortSignal } = {}
): Promise<AsyncGenerator<string>> {
  const languageModel = backend('LanguageModel', 'languageModel') as {
    create: (config: Record<string, unknown>) => Promise<{
      prompt: (input: string) => Promise<string>;
      promptStreaming: (input: string, options?: { signal?: AbortSignal }) => ReadableStream<string>;
      destroy: () => void;
    }>;
  };

  if (!languageModel) throw new Error('Chrome Prompt API not available');
  const modern = 'LanguageModel' in globalThis;
  const systemPrompt = options.systemPrompt || 'You are a helpful assistant.';
  const session = await languageModel.create({
    ...(modern ? { initialPrompts: [{ role: 'system', content: systemPrompt }] } : { systemPrompt }),
    temperature: options.temperature ?? 0.7,
    topK: options.topK ?? 3,
    signal: options.signal,
  });

  async function* generate(): AsyncGenerator<string> {
    try {
      const stream = session.promptStreaming(prompt, { signal: options.signal });
      const reader = stream.getReader();
      let lastText = '';

      while (true) {
        const { done, value } = await reader.read();
        options.signal?.throwIfAborted();
        if (done) break;
        const newTokens = modern ? value : value.slice(lastText.length);
        if (newTokens) yield newTokens;
        lastText = value;
      }
    } finally {
      session.destroy();
    }
  }

  return generate();
}

export async function chromeAISummarize(
  text: string,
  _options: { type?: 'brief' | 'tldr' | 'key-points' | 'headline' } = {}
): Promise<string> {
  const summarizer = backend('Summarizer', 'summarizer') as {
    create: (config: Record<string, unknown>) => Promise<{
      summarize: (input: string) => Promise<string>;
      destroy: () => void;
    }>;
  };

  if (!summarizer) throw new Error('Chrome Summarizer API not available');
  const session = await summarizer.create({
    type: 'key-points',
    format: 'plain-text',
    length: 'medium',
  });

  try {
    const result = await session.summarize(text);
    return result;
  } finally {
    session.destroy();
  }
}

export async function chromeAITranslate(
  text: string,
  srcLang: string,
  tgtLang: string,
  signal?: AbortSignal
): Promise<string> {
  const translator = backend('Translator', 'translator') as {
    create: (config: Record<string, unknown>) => Promise<{
      translate: (input: string, options?: { signal?: AbortSignal }) => Promise<string>;
      destroy: () => void;
    }>;
  };

  if (!translator) throw new Error('Chrome Translator API not available');
  const session = await translator.create({
    signal,
    sourceLanguage: srcLang,
    targetLanguage: tgtLang,
  });

  try {
    const result = await session.translate(text, { signal });
    return result;
  } finally {
    session.destroy();
  }
}
