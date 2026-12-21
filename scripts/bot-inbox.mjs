// Забирает новые сообщения бота и добавляет посты в ленту.
//
// Владелец пересылает боту пост из открытого канала или присылает ссылку на пост,
// скрипт дописывает его в начало posts.js. Запускается из GitHub Actions
// (.github/workflows/bot.yml) в два шага:
//
//   node scripts/bot-inbox.mjs read    забрать сообщения, обновить posts.js
//   node scripts/bot-inbox.mjs reply   ответить в Telegram и отметить сообщения прочитанными
//
// Переменные окружения (секреты репозитория):
//   BOT_TOKEN          ключ бота от @BotFather
//   ALLOWED_USER_IDS   Telegram ID тех, кому можно добавлять посты, через запятую.
//                      Свой ID можно узнать, отправив боту /id.
//
// Без зависимостей, нужен Node 18+.

import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import os from "node:os";
import vm from "node:vm";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const postsFile = path.join(root, "posts.js");
const stateFile = path.join(process.env.RUNNER_TEMP || os.tmpdir(), "tgvideo-bot-state.json");

const token = process.env.BOT_TOKEN || "";
const allowed = new Set(
  (process.env.ALLOWED_USER_IDS || "").split(/[\s,]+/).filter(Boolean)
);

const POST_LINK_RE = /(?:https?:\/\/)?(?:t\.me|telegram\.me)\/(?:s\/)?([A-Za-z0-9_]{4,32})\/(\d+)/gi;

async function api(method, params = {}) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(params),
  });
  const data = await res.json().catch(() => ({}));
  if (!data.ok) throw new Error(`${method}: ${data.description || res.status}`);
  return data.result;
}

// --- posts.js ---
async function readPostsFile() {
  const code = await readFile(postsFile, "utf8");
  const sandbox = { window: {} };
  vm.runInNewContext(code, sandbox);
  const header = code.slice(0, code.indexOf("window.FEED_POSTS"));
  return { header, posts: [...(sandbox.window.FEED_POSTS || [])].map(String) };
}

async function writePostsFile(header, posts) {
  const body = posts.map((p) => `  ${JSON.stringify(p)},`).join("\n");
  await writeFile(postsFile, `${header}window.FEED_POSTS = [\n${body}${body ? "\n" : ""}];\n`);
}

// --- Разбор сообщения ---
function linksIn(text) {
  const found = [];
  for (const m of String(text || "").matchAll(POST_LINK_RE)) {
    if (m[1].toLowerCase() !== "c") found.push(`${m[1]}/${m[2]}`); // t.me/c/... это закрытые каналы
  }
  return found;
}

function postsFromMessage(msg) {
  const posts = [];
  let privateChannel = false;

  // Пересланный пост из канала
  const origin = msg.forward_origin;
  if (origin && origin.type === "channel") {
    if (origin.chat && origin.chat.username) posts.push(`${origin.chat.username}/${origin.message_id}`);
    else privateChannel = true;
  } else if (msg.forward_from_chat) {
    if (msg.forward_from_chat.username) posts.push(`${msg.forward_from_chat.username}/${msg.forward_from_message_id}`);
    else privateChannel = true;
  }

  // Ссылки в тексте и в скрытых ссылках
  posts.push(...linksIn(msg.text), ...linksIn(msg.caption));
  for (const e of [...(msg.entities || []), ...(msg.caption_entities || [])]) {
    if (e.type === "text_link") posts.push(...linksIn(e.url));
  }
  return { posts: [...new Set(posts)], privateChannel };
}

const HELP = [
  "Перешлите мне пост из открытого канала или пришлите ссылку на пост, например https://t.me/channel/123.",
  "Я добавлю его в начало ленты для всех. Сообщения я забираю раз в 10 минут, поэтому ответ приходит не сразу.",
  "",
  "/remove ссылка — убрать пост из ленты",
  "/list — последние посты в ленте",
  "/id — ваш Telegram ID",
].join("\n");

// --- Шаг 1: забрать сообщения ---
async function read() {
  const updates = await api("getUpdates", { timeout: 0, allowed_updates: ["message"] });
  const { header, posts } = await readPostsFile();
  let list = posts.slice();
  const replies = [];
  const seenGroups = new Map(); // альбом приходит несколькими сообщениями: берём одно

  for (const u of updates) {
    const msg = u.message;
    if (!msg || !msg.from || msg.chat.type !== "private") continue;
    const chatId = msg.chat.id;
    const userId = String(msg.from.id);
    const text = (msg.text || "").trim();

    if (/^\/id\b/.test(text)) {
      replies.push({ chat_id: chatId, text: `Ваш Telegram ID: ${userId}` });
      continue;
    }
    if (!allowed.size) {
      replies.push({
        chat_id: chatId,
        text: `Бот ещё не настроен. Ваш Telegram ID: ${userId}. Добавьте его в секрет ALLOWED_USER_IDS репозитория (см. README).`,
      });
      continue;
    }
    if (!allowed.has(userId)) continue; // чужие сообщения молча пропускаем

    if (/^\/(start|help)\b/.test(text)) {
      replies.push({ chat_id: chatId, text: HELP });
      continue;
    }
    if (/^\/list\b/.test(text)) {
      const top = list.slice(0, 10).map((p) => `https://t.me/${p}`).join("\n");
      replies.push({ chat_id: chatId, text: `В ленте ${list.length} постов. Первые:\n${top || "пусто"}` });
      continue;
    }
    if (/^\/remove\b/i.test(text)) {
      const targets = linksIn(text);
      const before = list.length;
      list = list.filter((p) => !targets.some((t) => t.toLowerCase() === p.toLowerCase()));
      replies.push({
        chat_id: chatId,
        text: before > list.length ? `Убрал из ленты: ${before - list.length}` : "Такого поста в ленте нет. Пришлите: /remove ссылка",
      });
      continue;
    }

    const { posts: found, privateChannel } = postsFromMessage(msg);
    if (msg.media_group_id) {
      const key = `${chatId}:${msg.media_group_id}`;
      if (seenGroups.has(key)) continue;
      seenGroups.set(key, true);
    }
    if (!found.length) {
      replies.push({
        chat_id: chatId,
        text: privateChannel
          ? "Это закрытый канал: его посты нельзя показать в ленте. Нужен открытый канал с @адресом."
          : HELP,
      });
      continue;
    }
    for (const p of found) {
      list = list.filter((x) => x.toLowerCase() !== p.toLowerCase());
      list.unshift(p);
    }
    replies.push({ chat_id: chatId, added: found });
  }

  if (list.join() !== posts.join()) await writePostsFile(header, list);
  const lastId = updates.length ? updates[updates.length - 1].update_id : null;
  await writeFile(stateFile, JSON.stringify({ lastId, replies }));
  console.log(`сообщений: ${updates.length}, ответов: ${replies.length}, постов в ленте: ${list.length}`);
}

// --- Шаг 2: ответить и отметить сообщения прочитанными ---
async function reply() {
  let state;
  try {
    state = JSON.parse(await readFile(stateFile, "utf8"));
  } catch (e) {
    console.log("нечего отвечать");
    return;
  }
  let feed = { items: [] };
  try {
    feed = JSON.parse(await readFile(path.join(root, "feed.json"), "utf8"));
  } catch (e) { /* ленты ещё нет */ }
  const inFeed = new Set(feed.items.filter((i) => !i.embedOnly).map((i) => i.post.toLowerCase()));

  for (const r of state.replies) {
    let text = r.text;
    if (r.added) {
      text = r.added
        .map((p) =>
          inFeed.has(p.toLowerCase())
            ? `Добавил в ленту: https://t.me/${p}`
            : `Добавил https://t.me/${p}, но не нашёл в нём фото или видео, которые можно показать на весь экран. Он будет в ленте как обычный пост.`
        )
        .join("\n");
    }
    try {
      await api("sendMessage", { chat_id: r.chat_id, text, link_preview_options: { is_disabled: true } });
    } catch (e) {
      console.warn(`не смог ответить: ${e.message}`);
    }
  }
  // Сообщения с этим и меньшими номерами Telegram больше не пришлёт
  if (state.lastId !== null) await api("getUpdates", { offset: state.lastId + 1, limit: 1, timeout: 0 });
}

if (!token) {
  console.log("Секрет BOT_TOKEN не задан: бот выключен.");
} else if (process.argv[2] === "read") {
  await read();
} else if (process.argv[2] === "reply") {
  await reply();
} else {
  console.error("Использование: node scripts/bot-inbox.mjs read|reply");
  process.exitCode = 1;
}
