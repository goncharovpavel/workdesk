/** Описания моделей эмбеддингов. Выбор модели — замером на этапе 1; имя и размерность хранятся в базе. */

export type EmbeddingModelKey = 'e5-small-q8' | 'gemma-q8' | 'gemma-q4';

export type EmbeddingModelSpec = {
  key: EmbeddingModelKey;
  /** Путь внутри папки моделей: `<org>/<name>`, как ждёт transformers.js. */
  modelId: string;
  dtype: 'q8' | 'q4';
  dim: number;
  /** Максимум токенов на вход (длиннее обрезается). */
  maxTokens: number;
  queryPrefix: string;
  passagePrefix: string;
  /**
   * `mean`: средний пулинг по `last_hidden_state` с маской и нормализацией.
   * `sentence_embedding`: готовый нормализованный выход модели (EmbeddingGemma).
   */
  pooling: 'mean' | 'sentence_embedding';
};

export const MODELS: Record<EmbeddingModelKey, EmbeddingModelSpec> = {
  'e5-small-q8': {
    key: 'e5-small-q8',
    modelId: 'Xenova/multilingual-e5-small',
    dtype: 'q8',
    dim: 384,
    maxTokens: 512,
    queryPrefix: 'query: ',
    passagePrefix: 'passage: ',
    pooling: 'mean',
  },
  // fp16 EmbeddingGemma не поддерживает: только q8 и q4.
  'gemma-q8': {
    key: 'gemma-q8',
    modelId: 'onnx-community/embeddinggemma-300m-ONNX',
    dtype: 'q8',
    dim: 768,
    maxTokens: 2048,
    queryPrefix: 'task: search result | query: ',
    passagePrefix: 'title: none | text: ',
    pooling: 'sentence_embedding',
  },
  'gemma-q4': {
    key: 'gemma-q4',
    modelId: 'onnx-community/embeddinggemma-300m-ONNX',
    dtype: 'q4',
    dim: 768,
    maxTokens: 2048,
    queryPrefix: 'task: search result | query: ',
    passagePrefix: 'title: none | text: ',
    pooling: 'sentence_embedding',
  },
};

export const MODEL_KEYS = Object.keys(MODELS) as EmbeddingModelKey[];
