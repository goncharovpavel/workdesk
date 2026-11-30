import { useEffect, useRef, useState } from 'react';
import { fetchExtensionToken } from '../api';
import { m } from '../i18n';

const MASK = '••••••••';

/** Токен плагина: скрыт; с сервера грузится только по «Показать» или «Скопировать». */
export function PluginToken({ load = () => fetchExtensionToken().then((r) => r.token) }: { load?: () => Promise<string> }) {
  const [token, setToken] = useState<string | null>(null);
  const [shown, setShown] = useState(false);
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const s = m().settings;

  useEffect(() => () => clearTimeout(timer.current), []);

  const ensure = (): Promise<string> => (token !== null ? Promise.resolve(token) : load().then((t) => (setToken(t), t)));

  const show = () => {
    if (shown) return setShown(false);
    setFailed(false);
    ensure()
      .then(() => setShown(true))
      .catch(() => setFailed(true));
  };

  const copy = () => {
    setFailed(false);
    ensure()
      .then((t) => navigator.clipboard.writeText(t))
      .then(() => {
        setCopied(true);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), 2000);
      })
      .catch(() => setFailed(true));
  };

  return (
    <>
      <p className="plugin-token">
        {s.tokenLabel}
        <code className="plugin-token-value storage-path" data-shown={shown}>
          {shown && token !== null ? token : MASK}
        </code>{' '}
        <button type="button" className="token-show rule-add-button" onClick={show}>
          {shown ? s.tokenHide : s.tokenShow}
        </button>{' '}
        <button type="button" className="token-copy rule-add-button" onClick={copy}>
          {copied ? s.tokenCopied : s.tokenCopy}
        </button>
      </p>
      {failed ? <p className="hint problem">{s.tokenFailed}</p> : null}
      <p className="hint plugin-token-hint">{s.tokenHint}</p>
    </>
  );
}
