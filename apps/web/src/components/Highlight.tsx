import type { Snippet } from '@workdesk/shared';
import { splitByRanges } from '../format';

/** Подсветка совпадений React-элементами, без HTML из данных. */
export function Highlight({ snippet }: { snippet: Snippet }) {
  return (
    <>
      {splitByRanges(snippet).map((s, i) => (s.hit ? <mark key={i}>{s.text}</mark> : <span key={i}>{s.text}</span>))}
    </>
  );
}
