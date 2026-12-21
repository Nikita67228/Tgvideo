// Собирает feed.json: для каждого поста из posts.js берёт со встроенной
// страницы Telegram (t.me/<канал>/<пост>?embed=1) прямую ссылку на видео,
// обложку, название канала и текст поста.
//
// Запуск: node scripts/build-feed.mjs
// Без зависимостей, нужен Node 18+.

import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import vm from "node:vm";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

async function readPosts() {
  const code = await readFile(path.join(root, "posts.js"), "utf8");
  const sandbox = { window: {} };
  vm.runInNewContext(code, sandbox);
  const list = sandbox.window.FEED_POSTS || [];
  return [...new Set(list.map((p) => String(p).trim()).filter((p) => /^[A-Za-z0-9_]{4,32}\/\d+$/.test(p)))];
}

function decodeEntities(s) {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

function htmlToText(html) {
  return decodeEntities(
    html
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<[^>]+>/g, "")
  )
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// Содержимое первого <div class="...className...">, с учётом вложенных div
function innerOf(html, className) {
  const start = html.search(new RegExp(`<div class="[^"]*\\b${className}\\b[^"]*"[^>]*>`));
  if (start === -1) return null;
  const open = html.indexOf(">", start) + 1;
  let depth = 1;
  const re = /<\/?div\b[^>]*>/g;
  re.lastIndex = open;
  let m;
  while ((m = re.exec(html))) {
    depth += m[0][1] === "/" ? -1 : 1;
    if (depth === 0) return html.slice(open, m.index);
  }
  return null;
}

function parseEmbed(post, html) {
  const video = html.match(/<video[^>]*\bsrc="([^"]+)"/);
  if (!video) return null;
  const poster = html.match(/tgme_widget_message_video_thumb"[^>]*background-image:url\('([^']+)'\)/);
  const owner = html.match(/class="tgme_widget_message_owner_name"[^>]*>(?:<span[^>]*>)?([^<]+)/);
  const text = innerOf(html, "tgme_widget_message_text");
  const duration = html.match(/class="message_video_duration[^"]*"[^>]*>([^<]+)</);
  return {
    post,
    channel: post.split("/")[0],
    title: owner ? decodeEntities(owner[1]).trim() : post.split("/")[0],
    text: text ? htmlToText(text) : "",
    video: decodeEntities(video[1]),
    poster: poster ? decodeEntities(poster[1]) : "",
    duration: duration ? duration[1].trim() : "",
  };
}

async function fetchPost(post) {
  const res = await fetch(`https://t.me/${post}?embed=1`, {
    headers: { "user-agent": "Mozilla/5.0 (compatible; tgvideo-feed/1.0)" },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return parseEmbed(post, await res.text());
}

const posts = await readPosts();
const items = [];
for (const post of posts) {
  try {
    const item = await fetchPost(post);
    if (item) items.push(item);
    else console.warn(`пропущен ${post}: в посте нет видео`);
  } catch (e) {
    console.warn(`пропущен ${post}: ${e.message}`);
  }
}

await writeFile(path.join(root, "feed.json"), JSON.stringify({ items }, null, 2) + "\n");
console.log(`feed.json: ${items.length} из ${posts.length} постов`);
if (posts.length && !items.length) process.exitCode = 1;
