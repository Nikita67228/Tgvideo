# Tgvideo

Мини-приложение Telegram: лента коротких видео из открытых Telegram-каналов.
Цель, этапы, решения и журнал прогресса: `PLAN.md`. Прочитай его в начале работы
и дополняй журнал после заметных шагов.

## Общение

- Владелец проекта пишет по-русски и не программист. Отвечай по-русски, простыми
  словами, без жаргона.

## Код

- Статический сайт без сборки на GitHub Pages (из ветки `main`):
  `index.html`, `style.css`, `app.js`, список постов `posts.js`.
- `feed.json` генерируется `scripts/build-feed.mjs` (Node 22, без зависимостей) из
  встроенных страниц постов `https://t.me/<канал>/<пост>?embed=1`. Его обновляет
  `.github/workflows/feed.yml`. Руками не правим, после изменения `posts.js` можно
  запустить скрипт локально.
- Видео проигрываем по ссылке с серверов Telegram. Не скачиваем и не перезаливаем
  чужие видео на свои серверы. Канал всегда подписан, есть кнопка «Подписаться».
- Если прямой ссылки нет или она сломалась, показываем встроенный пост Telegram.
- В `feed.json` у поста массив `media` из `{type: "photo"|"video", src, poster}`.
  В ленте один общий `<video>`, который переезжает на видео, открытое на экране.
- Вертикальное листание своё (touch-события, сдвиг `.pages` через transform), не
  scroll-snap: в Telegram scroll-snap вставал неровно. Высота новости — `--page-h`
  из `feed.clientHeight`. Свайпы проверяй через CDP `Input.dispatchTouchEvent`.
- Бот: `scripts/bot-inbox.mjs` (read/reply) из `.github/workflows/bot.yml`, раз в
  10 минут через getUpdates. Секреты `BOT_TOKEN`, `ALLOWED_USER_IDS`. Тестируй,
  подменяя `fetch` через `node --import`, на копии `posts.js`.
- Сеть окружения `tgvideo` пускает на t.me, telegram.org и nikita67228.github.io,
  но не на cdn*.telesco.pe (сами видео). В Playwright подменяй видео через
  `page.route`; у Chromium нет H.264, mp4 из Telegram он не проиграет.
- GitHub Pages кэширует файлы до 10 минут: при каждом изменении `app.js`,
  `style.css` или `posts.js` увеличивай `?v=N` у них в `index.html`.
- `feed.json` хранит все посты из `posts.js` по порядку; посты без фото и видео
  там с `embedOnly: true`. Порядок ленты берётся из `feed.json`.
- Никаких ключей и токенов в репозитории. Ключ бота от @BotFather в код не кладём.

## Git

- Пушим прямо в `main`, без pull request, пока владелец не скажет иначе.
