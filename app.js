(function () {
  "use strict";

  let tg = null; // появится, когда загрузится скрипт Telegram
  const STORAGE_KEY = "tgvideo.customPosts";
  const POST_RE = /^(?:https?:\/\/)?(?:t\.me|telegram\.me)\/(?:s\/)?([A-Za-z0-9_]{4,32})\/(\d+)/i;
  const LOAD_RADIUS = 1; // сколько соседних слайдов держать загруженными

  const feed = document.getElementById("feed");
  const counter = document.getElementById("counter");

  let isDark = matchMedia("(prefers-color-scheme: dark)").matches;

  // --- Telegram Mini App ---
  // Скрипт Telegram грузится асинхронно: если telegram.org медленный или недоступен,
  // лента всё равно показывается сразу, а функции Telegram подключаются позже.
  function setupTelegram() {
    const webApp = window.Telegram && window.Telegram.WebApp;
    if (!webApp || tg) return;
    tg = webApp;
    tg.ready();
    tg.expand();
    // Чтобы свайп вниз листал ленту, а не закрывал приложение
    if (typeof tg.disableVerticalSwipes === "function") tg.disableVerticalSwipes();
    if (tg.initData) {
      const dark = tg.colorScheme === "dark";
      if (dark !== isDark) {
        isDark = dark;
        reloadVisible();
      }
    }
  }

  function haptic() {
    if (tg && tg.HapticFeedback) tg.HapticFeedback.selectionChanged();
  }

  function openLink(url) {
    if (tg && typeof tg.openTelegramLink === "function" && tg.initData) tg.openTelegramLink(url);
    else window.open(url, "_blank", "noopener");
  }

  // --- Посты ---
  function normalize(entry) {
    const m = String(entry).trim().match(POST_RE) || String(entry).trim().match(/^([A-Za-z0-9_]{4,32})\/(\d+)$/);
    return m ? m[1] + "/" + m[2] : null;
  }

  function loadCustom() {
    try {
      const list = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
      return Array.isArray(list) ? list.map(normalize).filter(Boolean) : [];
    } catch (e) {
      return [];
    }
  }

  function saveCustom(list) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  }

  function allPosts() {
    const base = (window.FEED_POSTS || []).map(normalize).filter(Boolean);
    const seen = new Set();
    return loadCustom().concat(base).filter((p) => !seen.has(p) && seen.add(p));
  }

  // --- Отрисовка ---
  let slides = [];
  let current = 0;

  function embedUrl(post) {
    return "https://t.me/" + post + "?embed=1" + (isDark ? "&dark=1" : "");
  }

  function createSlide(post, index) {
    const channel = post.split("/")[0];
    const slide = document.createElement("section");
    slide.className = "slide";
    slide.dataset.post = post;
    slide.dataset.index = String(index);

    const wrap = document.createElement("div");
    wrap.className = "frame-wrap";
    wrap.innerHTML = '<div class="placeholder">Загрузка…</div>';

    const meta = document.createElement("div");
    meta.className = "meta";

    const name = document.createElement("span");
    name.className = "channel";
    name.textContent = "@" + channel;

    const subscribe = document.createElement("button");
    subscribe.type = "button";
    subscribe.className = "btn";
    subscribe.textContent = "Подписаться";
    subscribe.addEventListener("click", () => openLink("https://t.me/" + channel));

    meta.append(name, subscribe);
    slide.append(wrap, meta);
    return slide;
  }

  function loadSlide(slide) {
    const wrap = slide.querySelector(".frame-wrap");
    if (!wrap || wrap.querySelector("iframe")) return;
    const iframe = document.createElement("iframe");
    iframe.src = embedUrl(slide.dataset.post);
    iframe.title = "Пост " + slide.dataset.post;
    iframe.setAttribute("allow", "autoplay; fullscreen; picture-in-picture");
    iframe.setAttribute("allowfullscreen", "");
    wrap.replaceChildren(iframe);
  }

  function unloadSlide(slide) {
    const wrap = slide.querySelector(".frame-wrap");
    if (wrap && wrap.querySelector("iframe")) {
      wrap.innerHTML = '<div class="placeholder">Загрузка…</div>';
    }
  }

  function reloadVisible() {
    slides.forEach(unloadSlide);
    updateLoaded();
  }

  function updateLoaded() {
    slides.forEach((slide, i) => {
      if (Math.abs(i - current) <= LOAD_RADIUS) loadSlide(slide);
      else unloadSlide(slide);
    });
    counter.textContent = slides.length ? current + 1 + " / " + slides.length : "0 / 0";
  }

  function render() {
    const posts = allPosts();
    feed.replaceChildren();
    slides = posts.map(createSlide);
    if (!slides.length) {
      feed.append(document.getElementById("empty-tpl").content.cloneNode(true));
    } else {
      feed.append(...slides);
    }
    current = 0;
    feed.scrollTop = 0;
    observe();
    updateLoaded();
  }

  // Какой слайд сейчас на экране
  let observer;
  function observe() {
    if (observer) observer.disconnect();
    observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting && entry.intersectionRatio >= 0.6) {
            const i = Number(entry.target.dataset.index);
            if (i !== current) {
              current = i;
              haptic();
              updateLoaded();
            }
          }
        });
      },
      { root: feed, threshold: [0.6] }
    );
    slides.forEach((s) => observer.observe(s));
  }

  function go(delta) {
    const target = slides[current + delta];
    if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  document.getElementById("prev").addEventListener("click", () => go(-1));
  document.getElementById("next").addEventListener("click", () => go(1));
  document.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "PageDown") { e.preventDefault(); go(1); }
    if (e.key === "ArrowUp" || e.key === "PageUp") { e.preventDefault(); go(-1); }
  });

  // Telegram-пост сообщает свою высоту, подгоняем под неё окно
  window.addEventListener("message", (e) => {
    if (e.origin !== "https://t.me") return;
    let data;
    try {
      data = typeof e.data === "string" ? JSON.parse(e.data) : e.data;
    } catch (err) {
      return;
    }
    if (!data || data.event !== "resize" || !data.height) return;
    document.querySelectorAll(".frame-wrap iframe").forEach((iframe) => {
      if (iframe.contentWindow === e.source) iframe.style.height = Math.ceil(data.height) + "px";
    });
  });

  // --- Добавление постов ---
  const dialog = document.getElementById("add-dialog");
  const input = document.getElementById("add-input");
  const error = document.getElementById("add-error");

  document.getElementById("add").addEventListener("click", () => {
    input.value = "";
    error.hidden = true;
    dialog.showModal();
    input.focus();
  });
  document.getElementById("add-cancel").addEventListener("click", () => dialog.close());

  document.getElementById("add-form").addEventListener("submit", (e) => {
    const post = normalize(input.value);
    if (!post) {
      e.preventDefault();
      error.textContent = "Не похоже на ссылку на пост. Нужна ссылка вида https://t.me/channel/123";
      error.hidden = false;
      return;
    }
    const custom = loadCustom().filter((p) => p !== post);
    custom.unshift(post);
    saveCustom(custom);
    render();
  });

  document.getElementById("reset-custom").addEventListener("click", () => {
    saveCustom([]);
    dialog.close();
    render();
  });

  render();

  // Скрипт Telegram мог загрузиться раньше или позже нас
  setupTelegram();
  const tgScript = document.getElementById("tg-sdk");
  if (tgScript) tgScript.addEventListener("load", setupTelegram);
})();
