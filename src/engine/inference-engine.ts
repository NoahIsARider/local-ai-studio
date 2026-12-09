import { detectChromeAI, chromeAIGenerate, chromeAISummarize, chromeAITranslate } from './chrome-ai';
import {
  loadTransformersPipeline,
  runTextGeneration,
  runSummarization,
  runTranslation,
  runTranscription,
  runImageClassification,
  runEmbedding,
  isModelLoaded,
  clearModelCache,
} from './transformers-engine';
import type { ChromeAICapabilities } from './chrome-ai';
import { InferenceQueue } from './inference-queue';
import type { ModelLoadProgress } from './types';

export class InferenceEngine {
  private readonly queue = new InferenceQueue();
  private initialization?: Promise<void>;

  private chromeAI: ChromeAICapabilities = {
    available: false,
    promptAPI: false,
    summarizerAPI: false,
    translatorAPI: false,
    writerAPI: false,
    rewriterAPI: false,
  };

  initialize(): Promise<void> {
    return this.initialization ??= detectChromeAI().then((capabilities) => {
      this.chromeAI = capabilities;
    });
  }

  getChromeAICapabilities(): ChromeAICapabilities {
    return this.chromeAI;
  }

  async loadModel(
    modelId: string,
    task: string,
    onProgress?: (p: ModelLoadProgress) => void
  ): Promise<void> {
    await this.queue.run(() => loadTransformersPipeline(modelId, task, onProgress));
  }

  async *generate(
    prompt: string,
    options: {
      modelId?: string;
      systemPrompt?: string;
      temperature?: number;
      signal?: AbortSignal;
      onMetrics?: (metrics: { elapsedMs: number; tokensPerSecond?: number }) => void;
    } = {}
  ): AsyncGenerator<string> {
    await this.initialize();
    const release = await this.queue.acquire(options.signal);
    const start = performance.now();
    let generatedTokens = 0;
    try {
      options.signal?.throwIfAborted();
      if (!options.modelId && this.chromeAI.promptAPI) {
        yield* await chromeAIGenerate(prompt, options);
      } else {
        const modelId = options.modelId || 'llm-small';
        if (!isModelLoaded(modelId)) {
          throw new Error(`Model ${modelId} not loaded. Please download and load it first.`);
        }
        yield* runTextGeneration(modelId, prompt, {
          ...options,
          onTokenCount: (count) => { generatedTokens += count; },
        });
      }
      const elapsedMs = performance.now() - start;
      options.onMetrics?.({
        elapsedMs,
        tokensPerSecond: generatedTokens && elapsedMs > 0
          ? generatedTokens * 1000 / elapsedMs : undefined,
      });
    } finally {
      release();
    }
  }

  clearModel(modelId: string): Promise<void> {
    return this.queue.run(() => clearModelCache(modelId));
  }

  async summarize(
    text: string,
    options: { modelId?: string } = {}
  ): Promise<string> {
    await this.initialize();
    if (this.chromeAI.summarizerAPI && !options.modelId) {
      return this.queue.run(() => chromeAISummarize(text));
    }

    const modelId = options.modelId || 'summarizer';
    if (!isModelLoaded(modelId)) {
      throw new Error(`Model ${modelId} not loaded. Please download and load it first.`);
    }
    return this.queue.run(() => runSummarization(modelId, text));
  }

  async translate(
    text: string,
    srcLang: string,
    tgtLang: string,
    options: { modelId?: string; signal?: AbortSignal } = {}
  ): Promise<string> {
    await this.initialize();
    if (this.chromeAI.translatorAPI && !options.modelId) {
      return this.queue.run(() => chromeAITranslate(text, srcLang, tgtLang, options.signal), options.signal);
    }

    const modelId = options.modelId || 'translator';
    if (!isModelLoaded(modelId)) {
      throw new Error(`Model ${modelId} not loaded. Please download and load it first.`);
    }
    return this.queue.run(() => runTranslation(modelId, text, srcLang, tgtLang), options.signal);
  }

  async transcribe(
    audio: Float32Array,
    options: { modelId?: string } = {}
  ): Promise<string> {
    const modelId = options.modelId || 'whisper-tiny';
    if (!isModelLoaded(modelId)) {
      throw new Error(`Model ${modelId} not loaded. Please download and load it first.`);
    }
    return this.queue.run(() => runTranscription(modelId, audio));
  }

  async classifyImage(
    image: HTMLImageElement | HTMLCanvasElement,
    options: { modelId?: string } = {}
  ): Promise<Array<{ label: string; score: number }>> {
    const modelId = options.modelId || 'vit-base';
    if (!isModelLoaded(modelId)) {
      throw new Error(`Model ${modelId} not loaded. Please download and load it first.`);
    }
    return this.queue.run(() => runImageClassification(modelId, image));
  }

  async embed(
    texts: string[],
    options: { modelId?: string } = {}
  ): Promise<number[][]> {
    const modelId = options.modelId || 'embedding';
    if (!isModelLoaded(modelId)) {
      throw new Error(`Model ${modelId} not loaded. Please download and load it first.`);
    }
    return this.queue.run(() => runEmbedding(modelId, texts));
  }

  isModelLoaded(modelId: string): boolean {
    return isModelLoaded(modelId);
  }
}

export const inferenceEngine = new InferenceEngine();
