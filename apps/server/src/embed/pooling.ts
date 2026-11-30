/** Пулинг выхода модели. Чистые функции: тестируются без загрузки onnxruntime. */

/** Средний пулинг по маске и L2-нормализация: выход e5. */
export function meanPoolNormalize(hidden: Float32Array, mask: ArrayLike<bigint | number>, batch: number, tokens: number, dim: number): Float32Array[] {
  const out: Float32Array[] = [];
  for (let b = 0; b < batch; b++) {
    const vec = new Float32Array(dim);
    let count = 0;
    for (let t = 0; t < tokens; t++) {
      if (Number(mask[b * tokens + t]) === 0) continue;
      count += 1;
      const base = (b * tokens + t) * dim;
      for (let d = 0; d < dim; d++) vec[d] = (vec[d] ?? 0) + (hidden[base + d] ?? 0);
    }
    let norm = 0;
    for (let d = 0; d < dim; d++) {
      vec[d] = (vec[d] ?? 0) / Math.max(count, 1);
      norm += (vec[d] ?? 0) ** 2;
    }
    norm = Math.sqrt(norm) || 1;
    for (let d = 0; d < dim; d++) vec[d] = (vec[d] ?? 0) / norm;
    out.push(vec);
  }
  return out;
}
