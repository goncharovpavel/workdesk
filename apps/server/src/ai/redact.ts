/** Текст ошибки от провайдера хранится в базе и виден в настройках: ключ (и похожие на ключ строки) вырезаются. */
export function redactKey(text: string, apiKey: string): string {
  let out = apiKey.length >= 8 ? text.split(apiKey).join('***') : text;
  out = out.replace(/\bsk-[A-Za-z0-9_-]{8,}/g, 'sk-***');
  return out;
}
