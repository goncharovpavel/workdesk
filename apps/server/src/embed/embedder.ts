import path from 'node:path';
import type { ChunkTokenizer } from './chunk';
import { MODELS, type EmbeddingModelKey, type EmbeddingModelSpec } from './models';
import { meanPoolNormalize } from './pooling';

type Transformers = typeof import('@huggingface/transformers');

/** Загрузка модели и расчёт эмбеддингов пачкой. Модели берутся только из локальной папки, из сети ничего не качается. */

export type EmbedderOptions = {
  /** Папка с моделями в раскладке `<org>/<name>/…`. */
  modelsDir: string;
  /** Число потоков ONNX Runtime; по умолчанию решает сама библиотека. */
  threads?: number;
  /** Размер пачки по умолчанию. */
  batchSize?: number;
};

export type Embedder = {
  spec: EmbeddingModelSpec;
  /** Токенизатор модели для нарезки на фрагменты. */
  chunkTokenizer: ChunkTokenizer;
  embedPassages(texts: string[]): Promise<Float32Array[]>;
  embedQueries(texts: string[]): Promise<Float32Array[]>;
  dispose(): Promise<void>;
};

type TokenizerLike = {
  (texts: string[], options: Record<string, unknown>): { input_ids: unknown; attention_mask: { data: BigInt64Array; dims: number[] } };
  encode(text: string, options?: { add_special_tokens?: boolean }): number[];
  decode(ids: number[], options?: { skip_special_tokens?: boolean }): string;
};

type TensorLike = { data: Float32Array; dims: number[] };
type ModelLike = {
  (inputs: unknown): Promise<Record<string, TensorLike>>;
  dispose?: () => Promise<void>;
};

function configureEnv({ env }: Transformers, modelsDir: string): void {
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.localModelPath = modelsDir.endsWith(path.sep) ? modelsDir : modelsDir + path.sep;
  env.useFSCache = false;
}

export async function loadEmbedder(key: EmbeddingModelKey, options: EmbedderOptions): Promise<Embedder> {
  const spec = MODELS[key];
  // Библиотека (и нативный onnxruntime-node) подгружается только здесь: сервер без эмбеддингов стартует и без неё.
  const transformers = await import('@huggingface/transformers');
  const { AutoModel, AutoTokenizer } = transformers;
  configureEnv(transformers, options.modelsDir);
  const defaultBatch = options.batchSize ?? 8;

  const tokenizer = (await AutoTokenizer.from_pretrained(spec.modelId)) as unknown as TokenizerLike;
  const sessionOptions = options.threads ? { intraOpNumThreads: options.threads, interOpNumThreads: 1 } : undefined;
  const model = (await AutoModel.from_pretrained(spec.modelId, {
    dtype: spec.dtype,
    device: 'cpu',
    ...(sessionOptions ? { session_options: sessionOptions } : {}),
  })) as unknown as ModelLike;

  const embedBatch = async (texts: string[]): Promise<Float32Array[]> => {
    const inputs = tokenizer(texts, { padding: true, truncation: true, max_length: spec.maxTokens });
    const outputs = await model(inputs);
    const batch = texts.length;
    if (spec.pooling === 'sentence_embedding') {
      const sentence = outputs.sentence_embedding;
      if (!sentence) throw new Error(`model ${spec.key} did not return sentence_embedding (got: ${Object.keys(outputs).join(', ')})`);
      const dim = sentence.dims[sentence.dims.length - 1] ?? spec.dim;
      return Array.from({ length: batch }, (_, b) => Float32Array.from(sentence.data.subarray(b * dim, (b + 1) * dim)));
    }
    const hidden = outputs.last_hidden_state;
    if (!hidden) throw new Error(`model ${spec.key} did not return last_hidden_state`);
    const [, tokens = 0, dim = spec.dim] = hidden.dims;
    return meanPoolNormalize(hidden.data, inputs.attention_mask.data, batch, tokens, dim);
  };

  const embedAll = async (texts: string[], prefix: string): Promise<Float32Array[]> => {
    const result: Float32Array[] = new Array(texts.length);
    // Сортировка по длине уменьшает выравнивающие пробелы внутри пачки.
    const order = texts.map((t, i) => ({ i, len: t.length })).sort((a, b) => a.len - b.len);
    for (let start = 0; start < order.length; start += defaultBatch) {
      const slice = order.slice(start, start + defaultBatch);
      const vectors = await embedBatch(slice.map(({ i }) => prefix + (texts[i] ?? '')));
      slice.forEach(({ i }, k) => {
        result[i] = vectors[k] as Float32Array;
      });
    }
    return result;
  };

  return {
    spec,
    chunkTokenizer: {
      encode: (text) => Array.from(tokenizer.encode(text, { add_special_tokens: false }), Number),
      decode: (ids) => tokenizer.decode(ids, { skip_special_tokens: true }),
    },
    embedPassages: (texts) => embedAll(texts, spec.passagePrefix),
    embedQueries: (texts) => embedAll(texts, spec.queryPrefix),
    dispose: async () => {
      await model.dispose?.();
    },
  };
}
