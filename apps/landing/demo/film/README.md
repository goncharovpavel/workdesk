# Монтаж ролика

Исходник — запись экрана по VIDEO.md (в репозиторий не кладём). Результат — `apps/landing/public/film/workdesk-demo.mp4`
и постер `apps/landing/src/assets/film/poster.png`.

1. `ffmpeg -i запись.mov -vf fps=30 -c:v libx264 -crf 10 -an norm.mp4` — постоянные 30 кадров/с, чтобы резать по кадрам.
2. Подписи: `captions.html` снять в headless Chrome окном 1274×240 и порезать на полосы `s1.png`…`s4.png` по 60 px.
3. `python3 -I build.py norm.mp4 <папка с s1..s4> master.mp4` — в `S` отрезки (начало, конец, ускорение, шаг);
   опечатки в «как отменить запрос» вырезаны по номерам кадров записи 2026-11-26.
4. `ffmpeg -i master.mp4 -c:v libx264 -preset veryslow -crf 26 -tune animation -pix_fmt yuv420p -movflags +faststart -an workdesk-demo.mp4`,
   постер — кадр на 58.5 с.
