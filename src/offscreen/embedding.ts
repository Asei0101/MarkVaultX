import { quantizeUnitVectorToInt8 } from '../db/embeddings';

type FeatureExtractionPipeline = (
  texts: string | string[],
  options?: { pooling?: 'mean' | 'cls' | 'none'; normalize?: boolean },
) => Promise<{
  data: Float32Array | number[];
  dims: number[];
}>;

interface OffscreenEmbedMessage {
  target?: string;
  type: 'OFFSCREEN_EMBED_STATUS' | 'OFFSCREEN_EMBED_TEXTS' | 'OFFSCREEN_EMBED_UNLOAD';
  texts?: string[];
  modelId?: string;
  quantization?: 'q8' | 'fp32';
}

let activePipeline: FeatureExtractionPipeline | null = null;
let activeModelKey = '';
let activeBackend: 'webgpu' | 'wasm' | 'uninitialized' = 'uninitialized';
let loadingPromise: Promise<FeatureExtractionPipeline> | null = null;

async function ensurePipeline(
  modelId: string,
  quantization: 'q8' | 'fp32',
): Promise<FeatureExtractionPipeline> {
  const key = `${modelId}::${quantization}`;
  if (activePipeline && activeModelKey === key) {
    return activePipeline;
  }
  if (loadingPromise && activeModelKey === key) {
    return loadingPromise;
  }

  activeModelKey = key;
  loadingPromise = (async () => {
    const transformers = await import('@huggingface/transformers');
    if (transformers.env) {
      transformers.env.allowLocalModels = false;
      transformers.env.useBrowserCache = true;
    }

    const dtype = quantization === 'fp32' ? 'fp32' : 'q8';

    // WebGPUを優先し、未対応環境ではWASMへ自動フォールバックする
    const hasWebGpu =
      typeof navigator !== 'undefined' &&
      'gpu' in navigator &&
      Boolean((navigator as Navigator & { gpu?: unknown }).gpu);

    if (hasWebGpu) {
      try {
        const pipe = (await transformers.pipeline(
          'feature-extraction',
          modelId,
          {
            dtype,
            device: 'webgpu',
          } as Record<string, unknown>,
        )) as unknown as FeatureExtractionPipeline;
        activePipeline = pipe;
        activeBackend = 'webgpu';
        return pipe;
      } catch {
        // WebGPU初期化失敗時はWASMにフォールバック
      }
    }

    const pipe = (await transformers.pipeline(
      'feature-extraction',
      modelId,
      {
        dtype,
        device: 'wasm',
      } as Record<string, unknown>,
    )) as unknown as FeatureExtractionPipeline;
    activePipeline = pipe;
    activeBackend = 'wasm';
    return pipe;
  })();

  try {
    return await loadingPromise;
  } catch (err) {
    activeModelKey = '';
    activePipeline = null;
    activeBackend = 'uninitialized';
    throw err;
  } finally {
    loadingPromise = null;
  }
}

async function embedTexts(
  texts: string[],
  modelId: string,
  quantization: 'q8' | 'fp32',
): Promise<{ vectors: number[][]; dim: number; backend: 'webgpu' | 'wasm' | 'uninitialized' }> {
  if (texts.length === 0) {
    return { vectors: [], dim: 0, backend: activeBackend };
  }
  const pipe = await ensurePipeline(modelId, quantization);
  const output = await pipe(texts, { pooling: 'mean', normalize: true });
  const dims = output.dims;
  const dim = dims.length >= 2 ? dims[dims.length - 1] : output.data.length;
  const count = dims.length >= 2 ? dims[0] : 1;

  const vectors: number[][] = [];
  for (let i = 0; i < count; i += 1) {
    const start = i * dim;
    const slice = output.data.slice(start, start + dim);
    const quantized = quantizeUnitVectorToInt8(slice);
    vectors.push(Array.from(quantized));
  }
  return { vectors, dim, backend: activeBackend };
}

chrome.runtime.onMessage.addListener(
  (
    message: OffscreenEmbedMessage,
    _sender,
    sendResponse: (response: unknown) => void,
  ) => {
    if (!message || message.target !== 'offscreen-embedding') {
      return false;
    }

    if (message.type === 'OFFSCREEN_EMBED_STATUS') {
      sendResponse({
        ok: true,
        modelReady: Boolean(activePipeline),
        modelKey: activeModelKey,
        backend: activeBackend,
      });
      return false;
    }

    if (message.type === 'OFFSCREEN_EMBED_UNLOAD') {
      activePipeline = null;
      activeModelKey = '';
      activeBackend = 'uninitialized';
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === 'OFFSCREEN_EMBED_TEXTS') {
      void (async () => {
        try {
          const texts = Array.isArray(message.texts) ? message.texts : [];
          const modelId = message.modelId || 'onnx-community/ruri-v3-30m-ONNX';
          const quantization = message.quantization ?? 'q8';
          const res = await embedTexts(texts, modelId, quantization);
          sendResponse({
            ok: true,
            vectors: res.vectors,
            dim: res.dim,
            backend: res.backend,
          });
        } catch (err) {
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      })();
      return true;
    }

    return false;
  },
);
