import { filterFromParam } from './components/Filters';
import { Note, liveNote } from './pages/Note';
import { Record } from './pages/Record';
import { Search } from './pages/Search';
import { Settings } from './pages/Settings';
import { useLocation } from './router';

export function App() {
  const loc = useLocation();
  const url = new URL(loc, 'http://app.local');
  if (url.pathname === '/n/new') return <Note key="note-live" initial={null} />;
  if (url.pathname === '/settings') return <Settings />;
  const m = /^\/r\/([A-Za-z0-9_-]+)$/.exec(url.pathname);
  // Заметка, только что созданная в редакторе: адрес сменился на /r/:id, редактор остаётся тем же.
  if (m && m[1] === liveNote()) return <Note key="note-live" initial={null} />;
  if (m) return <Record key={m[1]} id={m[1]!} />;
  return <Search initialQuery={url.searchParams.get('q') ?? ''} initialFilter={filterFromParam(url.searchParams.get('f'))} />;
}
