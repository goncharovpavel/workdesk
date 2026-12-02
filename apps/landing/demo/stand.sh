#!/bin/sh
# Демо-стенд для скриншотов и ролика лендинга (BRIEF.md, пункт 10).
# Отдельный WORKDESK_HOME, отдельный порт, чистый профиль Firefox. Настоящую ~/Workdesk
# только читаем: модель эмбеддингов (клон файлов) и ключ AI (key-in). Пишем только в DEMO_HOME.
set -eu

DEMO_HOME="${WORKDESK_DEMO_HOME:-$HOME/WorkdeskDemo}"
PORT=4795
REAL_HOME="$HOME/Workdesk"
REPO="$(cd "$(dirname "$0")/../../.." && pwd)"
# Подписанный .xpi плагина; для английского стенда — WORKDESK_DEMO_XPI=/путь/workdesk-0.7.1.xpi.
XPI="${WORKDESK_DEMO_XPI:-$REPO/apps/extension/web-ext-artifacts/d17255d597b440e796c7-0.6.3.xpi}"
EXT_ID="workdesk@local.workdesk"
FIREFOX="/Applications/Firefox.app/Contents/MacOS/firefox"
PROFILE="$DEMO_HOME/firefox-profile"
PIDFILE="$DEMO_HOME/server.pid"
LOG="$DEMO_HOME/server.log"
URL="http://127.0.0.1:$PORT"

running() { [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; }

# Поле конфига демо-стенда; значение не печатается, если не попросили.
cfg() { python3 -c 'import json,sys; c=json.load(open(sys.argv[1])); v=c
for k in sys.argv[2].split("."): v=v[k]
print(v)' "$DEMO_HOME/config.json" "$1"; }

init() {
  mkdir -p "$DEMO_HOME/data" "$PROFILE/extensions"
  chmod 700 "$DEMO_HOME"
  if [ ! -f "$DEMO_HOME/config.json" ]; then
    # Конфиг пишем сами до первого запуска: иначе сервер взял бы порт 4791.
    python3 - "$DEMO_HOME" "$PORT" <<'EOF'
import json, os, secrets, sys
home, port = sys.argv[1], int(sys.argv[2])
ai = {"baseUrl": "https://api.deepseek.com", "apiKey": "", "model": "deepseek-flash"}
cfg = {"port": port, "dataDir": os.path.join(home, "data"), "token": secrets.token_urlsafe(32),
       "ai": {"processing": dict(ai), "answers": dict(ai)},
       "embeddings": {"modelsDir": os.path.join(home, "models"), "model": "gemma-q4", "idleUnloadSec": 300}}
path = os.path.join(home, "config.json")
fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
with os.fdopen(fd, "w") as f: json.dump(cfg, f, indent=2); f.write("\n")
EOF
  fi
  # Модели — клон файлов APFS (cp -c): места не занимает, настоящая папка не меняется.
  [ -d "$DEMO_HOME/models" ] || cp -Rc "$REAL_HOME/models" "$DEMO_HOME/models"
  # Плагин — подписанный .xpi в папке профиля; user.js включает его без вопроса.
  cp "$XPI" "$PROFILE/extensions/$EXT_ID.xpi"
  cp "$(dirname "$0")/user.js" "$PROFILE/user.js"
  echo "Стенд готов: $DEMO_HOME, порт $PORT"
}

start() {
  if running; then echo "Сервер уже работает (PID $(cat "$PIDFILE"))"; return; fi
  [ "$(cfg port)" = "$PORT" ] || { echo "В $DEMO_HOME/config.json порт не $PORT — не запускаю"; exit 1; }
  cd "$REPO/apps/server"
  WORKDESK_HOME="$DEMO_HOME" nohup node --import tsx src/main.ts >>"$LOG" 2>&1 &
  echo $! >"$PIDFILE"
  i=0
  until curl -sf -H "Sec-Fetch-Site: same-origin" "$URL/api/health" >/dev/null 2>&1; do
    i=$((i + 1)); [ $i -gt 40 ] && { echo "Сервер не ответил, см. $LOG"; exit 1; }
    sleep 0.5
  done
  echo "Сервер: $URL (PID $(cat "$PIDFILE"))"
}

stop() {
  if running; then kill "$(cat "$PIDFILE")"; echo "Сервер остановлен (PID $(cat "$PIDFILE"))"; else echo "Сервер не запущен"; fi
  rm -f "$PIDFILE"
}

firefox() {
  # Отдельный экземпляр Firefox со своим профилем; личный профиль не трогается.
  "$FIREFOX" -no-remote -profile "$PROFILE" "$URL" >/dev/null 2>&1 &
  echo "Firefox с демо-профилем запущен"
}

token() { cfg token | tr -d '\n' | pbcopy; echo "Токен демо-сервера в буфере обмена"; }

key_in() {
  # Ключ AI из настоящего конфига — молча, без вывода; файл демо-стенда с правами 600.
  python3 - "$REAL_HOME/config.json" "$DEMO_HOME/config.json" <<'EOF'
import json, os, sys
real = json.load(open(sys.argv[1]))
path = sys.argv[2]; demo = json.load(open(path))
for part in ("processing", "answers"):
    demo["ai"][part]["apiKey"] = real["ai"][part]["apiKey"]
    demo["ai"][part]["model"] = real["ai"][part]["model"]
    demo["ai"][part]["baseUrl"] = real["ai"][part]["baseUrl"]
tmp = path + ".tmp"
fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
with os.fdopen(fd, "w") as f: json.dump(demo, f, indent=2); f.write("\n")
os.replace(tmp, path)
EOF
  echo "Ключ AI скопирован в демо-стенд; перезапустите сервер: $0 restart"
}

key_out() {
  python3 - "$DEMO_HOME/config.json" <<'EOF'
import json, os, sys
path = sys.argv[1]; demo = json.load(open(path))
for part in ("processing", "answers"): demo["ai"][part]["apiKey"] = ""
tmp = path + ".tmp"
fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
with os.fdopen(fd, "w") as f: json.dump(demo, f, indent=2); f.write("\n")
os.replace(tmp, path)
EOF
  echo "Ключ AI удалён из демо-стенда; перезапустите сервер: $0 restart"
}

# Запросы интерфейса: same-origin, без токена плагина.
api() { curl -sf -H "Sec-Fetch-Site: same-origin" "$@"; }

notes() {
  # WORKDESK_DEMO_LANG=en — английский набор заметок (стенд ~/WorkdeskDemoEn).
  python3 "$(dirname "$0")/notes.py" "$URL" --lang "${WORKDESK_DEMO_LANG:-ru}"
}

check() {
  api "$URL/api/records?limit=100" | python3 "$(dirname "$0")/check.py"
}

case "${1:-}" in
  init) init ;;
  start) start ;;
  stop) stop ;;
  restart) stop; start ;;
  status) if running; then echo "Работает: $URL (PID $(cat "$PIDFILE"))"; else echo "Не запущен"; fi ;;
  firefox) firefox ;;
  token) token ;;
  key-in) key_in ;;
  key-out) key_out ;;
  notes) notes ;;
  check) check ;;
  *) echo "usage: $0 init|start|stop|restart|status|firefox|token|key-in|key-out|notes|check"; exit 1 ;;
esac
