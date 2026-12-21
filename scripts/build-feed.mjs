// Собирает feed.json: для каждого поста из posts.js берёт со встроенной
// страницы Telegram (t.me/<канал>/<пост>?embed=1) прямые ссылки на фото и видео,
// название канала и текст поста.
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

// Все фото и видео поста по порядку. В посте-альбоме их может быть несколько.
function parseMedia(html) {
  const media = [];
  const starts = [];
  const re = /<a class="tgme_widget_message_(photo_wrap|video_player)\b/g;
  let m;
  while ((m = re.exec(html))) starts.push({ kind: m[1], at: m.index });
  starts.forEach((s, i) => {
    const chunk = html.slice(s.at, i + 1 < starts.length ? starts[i + 1].at : undefined);
    if (s.kind === "photo_wrap") {
      const bg = chunk.match(/^<a [^>]*background-image:url\('([^']+)'\)/);
      if (bg) media.push({ type: "photo", src: decodeEntities(bg[1]) });
    } else {
      const src = chunk.match(/<video[^>]*\bsrc="([^"]+)"/);
      const thumb = chunk.match(/tgme_widget_message_video_thumb"[^>]*background-image:url\('([^']+)'\)/);
      const duration = chunk.match(/class="message_video_duration[^"]*"[^>]*>([^<]+)</);
      // Слишком большое видео Telegram во встроенном посте не отдаёт: src нет
      media.push({
        type: "video",
        src: src ? decodeEntities(src[1]) : "",
        poster: thumb ? decodeEntities(thumb[1]) : "",
        duration: duration ? duration[1].trim() : "",
      });
    }
  });
  return media;
}

function parseEmbed(post, html) {
  const media = parseMedia(html);
  if (!media.length) return { skip: "в посте нет фото и видео" };
  if (media.some((x) => !x.src)) return { skip: "видео слишком большое для встраивания" };
  const owner = html.match(/class="tgme_widget_message_owner_name"[^>]*>(?:<span[^>]*>)?([^<]+)/);
  const text = innerOf(html, "tgme_widget_message_text");
  const views = html.match(/class="tgme_widget_message_views">([^<]+)</);
  const avatar = html.match(/tgme_widget_message_user_photo[^"]*"(?:[^>]*data-content="([^"]*)")?[^>]*>\s*(?:<img src="([^"]+)")?/);
  return {
    post,
    channel: post.split("/")[0],
    title: owner ? decodeEntities(owner[1]).trim() : post.split("/")[0],
    text: text ? htmlToText(text) : "",
    avatar: avatar && avatar[2] ? decodeEntities(avatar[2]) : "",
    views: views ? views[1].trim() : "",
    media,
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
    if (item.skip) {
      console.warn(`как обычный пост ${post}: ${item.skip}`);
      items.push({ post, channel: post.split("/")[0], embedOnly: true });
    } else {
      items.push(item);
    }
  } catch (e) {
    console.warn(`как обычный пост ${post}: ${e.message}`);
    items.push({ post, channel: post.split("/")[0], embedOnly: true });
  }
}

await writeFile(path.join(root, "feed.json"), JSON.stringify({ items }, null, 2) + "\n");
const full = items.filter((i) => !i.embedOnly).length;
console.log(`feed.json: ${full} из ${posts.length} постов на весь экран`);
if (posts.length && !full) process.exitCode = 1;
