import type { ModelLoadProgress } from './types';

type ProgressCallback = (progress: ModelLoadProgress) => void;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const pipelineInstance: Record<string, any> = Object.create(null);

const wasmTextRepository = 'onnx-community/SmolLM2-135M-Instruct-ONNX';

const repositories: Record<string, string> = {
  'llm-small': 'onnx-community/Phi-3.5-mini-instruct-onnx-web',
  summarizer: 'Xenova/distilbart-cnn-6-6',
  translator: 'Xenova/m2m100_418M',
  'whisper-tiny': 'Xenova/whisper-tiny.en',
  'whisper-small': 'Xenova/whisper-small',
  'vit-base': 'Xenova/vit-base-patch16-224',
  embedding: 'Xenova/all-MiniLM-L6-v2',
};

function repositoryFor(modelId: string): string {
  return Object.prototype.hasOwnProperty.call(repositories, modelId) ? repositories[modelId] : modelId;
}

export async function loadTransformersPipeline(
  modelId: string,
  task: string,
  onProgress?: ProgressCallback
): Promise<unknown> {
  if (pipelineInstance[modelId]) {
    return pipelineInstance[modelId];
  }

  const { pipeline, env } = await import('@huggingface/transformers');

  // Configure environment
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const envAny = env as any;
  envAny.allowLocal = false;
  envAny.useBrowserCache = true;

  const hfMirror = 'https://hf-mirror.com';
  // .cn 域名自动切到 hf-mirror（国内访问 HuggingFace 更稳）
  const useMirror = typeof window !== 'undefined' && window.location.hostname.includes('cn');

  if (useMirror) {
    envAny.remoteHost = hfMirror;
    envAny.remotePathTemplate = '{model}/resolve/main/';
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const progressHandler = (p: any) => {
    if (onProgress && p.status) {
      onProgress({
        modelId,
        file: p.file || '',
        progress: p.progress || 0,
        loaded: p.loaded || 0,
        total: p.total || 0,
        status: p.status === 'progress' ? 'download' : p.status,
      });
    }
  };

  const load = (device: 'webgpu' | 'wasm') => {
    const fallback = modelId === 'llm-small' && device === 'wasm';
    const repository = fallback ? wasmTextRepository : repositoryFor(modelId);
    const dtype = modelId === 'llm-small' && device === 'webgpu'
      ? 'q4f16'
      : task === 'text-generation' ? 'q4' : 'q8';
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return pipeline(task as any, repository, { device, dtype, progress_callback: progressHandler });
  };

  const gpu = typeof navigator !== 'undefined' && (navigator as Navigator & {
    gpu?: { requestAdapter(): Promise<unknown> };
  }).gpu;
  const adapter = gpu ? await gpu.requestAdapter().catch(() => null) : null;
  let pipe;
  if (adapter) {
    try {
      pipe = await load('webgpu');
    } catch {
      pipe = await load('wasm');
    }
  } else {
    pipe = await load('wasm');
  }

  pipelineInstance[modelId] = pipe;
  return pipe;
}

export async function* runTextGeneration(
  modelId: string,
  prompt: string,
  options: {
    maxTokens?: number;
    temperature?: number;
    signal?: AbortSignal;
    onTokenCount?: (count: number) => void;
  } = {}
): AsyncGenerator<string> {
  const { maxTokens = 512, temperature = 0.7, signal } = options;
  const pipe = pipelineInstance[modelId];
  if (!pipe) throw new Error(`Model ${modelId} not loaded`);

  signal?.throwIfAborted();
  const { InterruptableStoppingCriteria, TextStreamer } = await import('@huggingface/transformers');
  signal?.throwIfAborted();
  const stopping = new InterruptableStoppingCriteria();
  const stop = () => stopping.interrupt();
  signal?.addEventListener('abort', stop, { once: true });
  let reader: ReadableStreamDefaultReader<string> | undefined;
  let inference: Promise<unknown> | undefined;
  try {
    const stream = new ReadableStream<string>({
      start(controller) {
        const streamer = new TextStreamer(pipe.tokenizer, {
          skip_prompt: true,
          skip_special_tokens: true,
          callback_function: (text) => {
            if (!signal?.aborted) controller.enqueue(text);
          },
          token_callback_function: (tokens) => options.onTokenCount?.(tokens.length),
        });
        inference = Promise.resolve().then(() => pipe(prompt, {
          max_new_tokens: maxTokens,
          temperature,
          do_sample: temperature > 0,
          streamer,
          stopping_criteria: [stopping],
        })).then(() => controller.close(), (error: unknown) => controller.error(error));
      },
    });
    reader = stream.getReader();
    while (true) {
      const { done, value } = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      yield value;
    }
  } finally {
    signal?.removeEventListener('abort', stop);
    stop();
    await inference;
    reader?.releaseLock();
  }
}

export async function runSummarization(
  modelId: string,
  text: string
): Promise<string> {
  const pipe = pipelineInstance[modelId];
  if (!pipe) {
    throw new Error(`Model ${modelId} not loaded`);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const result = await pipe(text, {
    max_length: 150,
    min_length: 30,
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const output = result as any[];
  return output?.[0]?.summary_text || '';
}

export async function runTranslation(
  modelId: string,
  text: string,
  srcLang: string,
  tgtLang: string
): Promise<string> {
  const pipe = pipelineInstance[modelId];
  if (!pipe) {
    throw new Error(`Model ${modelId} not loaded`);
  }

  const forcedBosTokenId = tgtLang === 'zh' ? 2 : undefined;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const result = await pipe(text, {
    src_lang: srcLang,
    tgt_lang: tgtLang,
    forced_bos_token_id: forcedBosTokenId,
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const output = result as any[];
  return output?.[0]?.translation_text || '';
}

export async function runTranscription(
  modelId: string,
  audio: Float32Array
): Promise<string> {
  const pipe = pipelineInstance[modelId];
  if (!pipe) {
    throw new Error(`Model ${modelId} not loaded`);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const result = await pipe(audio, {
    chunk_length_s: 30,
    stride_length_s: 5,
    return_timestamps: false,
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const output = result as any;
  return output?.text || '';
}

export async function runImageClassification(
  modelId: string,
  image: HTMLImageElement | HTMLCanvasElement
): Promise<Array<{ label: string; score: number }>> {
  const pipe = pipelineInstance[modelId];
  if (!pipe) {
    throw new Error(`Model ${modelId} not loaded`);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const result = await pipe(image, { topk: 5 });
  return result as Array<{ label: string; score: number }>;
}

export async function runEmbedding(
  modelId: string,
  texts: string[]
): Promise<number[][]> {
  const pipe = pipelineInstance[modelId];
  if (!pipe) {
    throw new Error(`Model ${modelId} not loaded`);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const result = await pipe(texts, { pooling: 'mean', normalize: true });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const output = result as any;

  if (output?.data && output?.dims) {
    const [batchSize, dim] = output.dims;
    const embeddings: number[][] = [];
    for (let i = 0; i < batchSize; i++) {
      embeddings.push(Array.from(output.data.slice(i * dim, (i + 1) * dim)));
    }
    return embeddings;
  }

  return [];
}

export function isModelLoaded(modelId: string): boolean {
  return !!pipelineInstance[modelId];
}

export function getLoadedModels(): string[] {
  return Object.keys(pipelineInstance);
}

export async function unloadModel(modelId: string): Promise<void> {
  const pipe = pipelineInstance[modelId];
  if (!pipe) return;
  await pipe.dispose();
  delete pipelineInstance[modelId];
}

export async function clearModelCache(modelId: string): Promise<void> {
  await unloadModel(modelId);
  if (typeof caches === 'undefined' || !(await caches.has('transformers-cache'))) return;

  const cache = await caches.open('transformers-cache');
  const prefixes = [`/${repositoryFor(modelId)}/`];
  if (modelId === 'llm-small') prefixes.push(`/${wasmTextRepository}/`);
  for (const request of await cache.keys()) {
    const pathname = new URL(request.url).pathname;
    if (prefixes.some((prefix) => pathname.startsWith(prefix))) await cache.delete(request);
  }
}
