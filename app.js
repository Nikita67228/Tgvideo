(function () {
  "use strict";

  const STORAGE_KEY = "tgvideo.customPosts";
  const POST_RE = /^(?:https?:\/\/)?(?:t\.me|telegram\.me)\/(?:s\/)?([A-Za-z0-9_]{4,32})\/(\d+)/i;
  const LOAD_RADIUS = 1; // сколько соседних слайдов держать загруженными

  const feed = document.getElementById("feed");
  const soundBtn = document.getElementById("sound");

  let tg = null; // появится, когда загрузится скрипт Telegram
  let slides = [];
  let current = 0;
  let muted = true; // браузеры разрешают автозапуск только без звука, пока человек не нажал на экран

  // --- Telegram Mini App ---
  // Скрипт Telegram грузится асинхронно: если telegram.org медленный или недоступен,
  // лента всё равно показывается сразу, а функции Telegram подключаются позже.
  function setupTelegram() {
    const webApp = window.Telegram && window.Telegram.WebApp;
    if (!webApp || tg) return;
    tg = webApp;
    tg.ready();
    tg.expand();
    if (!tg.initData) return; // открыто в обычном браузере, а не в Telegram
    // Чтобы свайп вниз листал ленту, а не закрывал приложение
    if (typeof tg.disableVerticalSwipes === "function") tg.disableVerticalSwipes();
    try {
      tg.setHeaderColor("#000000");
      tg.setBackgroundColor("#000000");
      if (tg.isVersionAtLeast("7.10")) tg.setBottomBarColor("#000000");
    } catch (e) { /* старая версия Telegram */ }
    // Настоящий полный экран, без шапки Telegram (Telegram 8.0+)
    if (typeof tg.requestFullscreen === "function" && tg.isVersionAtLeast("8.0")) {
      try { tg.requestFullscreen(); } catch (e) { /* не поддерживается */ }
    }
  }

  function haptic() {
    if (tg && tg.initData && tg.HapticFeedback) tg.HapticFeedback.selectionChanged();
  }

  function openLink(url) {
    if (tg && tg.initData && typeof tg.openTelegramLink === "function") tg.openTelegramLink(url);
    else window.open(url, "_blank", "noopener");
  }

  // --- Данные ---
  function normalize(entry) {
    const s = String(entry).trim();
    const m = s.match(POST_RE) || s.match(/^([A-Za-z0-9_]{4,32})\/(\d+)$/);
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

  // feed.json собирает скрипт scripts/build-feed.mjs: в нём прямые ссылки на видео
  let feedItems = null;
  async function loadFeed() {
    try {
      const res = await fetch("feed.json", { cache: "no-cache" });
      if (!res.ok) throw new Error(res.status);
      const data = await res.json();
      feedItems = Array.isArray(data.items) ? data.items : [];
    } catch (e) {
      feedItems = [];
    }
  }

  // Посты без прямой ссылки на видео показываем как обычный встроенный пост
  function allItems() {
    const byPost = new Map(feedItems.map((it) => [it.post, it]));
    const base = (window.FEED_POSTS || []).map(normalize).filter(Boolean);
    const order = loadCustom().concat(base, feedItems.map((it) => it.post));
    const seen = new Set();
    return order
      .filter((p) => !seen.has(p) && seen.add(p))
      .map((p) => byPost.get(p) || { post: p, channel: p.split("/")[0], title: "@" + p.split("/")[0], embedOnly: true });
  }

  // --- Слайды ---
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function createInfo(item) {
    const info = el("div", "info");
    const head = el("div", "info-head");
    const name = el("span", "channel", item.title || "@" + item.channel);
    const subscribe = el("button", "btn", "Подписаться");
    subscribe.type = "button";
    subscribe.addEventListener("click", () => openLink("https://t.me/" + item.channel));
    head.append(name, subscribe);
    info.append(head);
    if (item.text) {
      const text = el("p", "text", item.text);
      text.addEventListener("click", () => text.classList.toggle("expanded"));
      info.append(text);
    }
    return info;
  }

  function createSlide(item, index) {
    const slide = el("section", "slide");
    slide.dataset.index = String(index);
    slide.dataset.post = item.post;

    if (item.embedOnly) {
      slide.classList.add("embed");
      slide.append(el("div", "frame-wrap"), createInfo(item));
      return slide;
    }

    const bg = el("div", "bg");
    if (item.poster) bg.style.backgroundImage = "url(" + JSON.stringify(item.poster) + ")";

    const video = el("video", "video");
    video.loop = true;
    video.muted = muted;
    video.playsInline = true;
    video.setAttribute("playsinline", "");
    video.setAttribute("webkit-playsinline", "");
    video.preload = "none";
    if (item.poster) video.poster = item.poster;
    video.dataset.src = item.video;

    const progress = el("div", "progress");
    const bar = el("div", "progress-bar");
    progress.append(bar);

    video.addEventListener("timeupdate", () => {
      if (video.duration) bar.style.width = (video.currentTime / video.duration) * 100 + "%";
    });
    video.addEventListener("play", () => slide.classList.remove("paused"));
    video.addEventListener("pause", () => slide.classList.add("paused"));
    // Ссылка на видео перестала работать: показываем обычный встроенный пост
    video.addEventListener("error", () => {
      if (!video.getAttribute("src")) return;
      slide.replaceWith(createSlide(Object.assign({}, item, { embedOnly: true }), index));
      slides[index] = feed.querySelector('[data-index="' + index + '"]');
      observer.observe(slides[index]);
      updateLoaded();
    });
    video.addEventListener("click", () => {
      if (muted) {
        setMuted(false);
        if (video.paused) play(video);
      } else if (video.paused) {
        play(video);
      } else {
        video.pause();
      }
    });

    slide.append(bg, video, el("div", "play-icon", "▶"), createInfo(item), progress);
    if (index === 0) slide.append(el("div", "sound-hint", "Нажмите на видео, чтобы включить звук"));
    return slide;
  }

  function play(video) {
    video.muted = muted;
    const p = video.play();
    if (p && p.catch) {
      p.catch(() => {
        // Со звуком не дали запустить: запускаем без звука
        if (!video.muted) {
          setMuted(true);
          video.play().catch(() => {});
        }
      });
    }
  }

  function setMuted(value) {
    muted = value;
    document.body.classList.toggle("sound-on", !muted);
    soundBtn.textContent = muted ? "🔇" : "🔊";
    soundBtn.setAttribute("aria-label", muted ? "Включить звук" : "Выключить звук");
    feed.querySelectorAll("video").forEach((v) => { v.muted = muted; });
  }

  function loadSlide(slide) {
    const video = slide.querySelector("video");
    if (video) {
      if (!video.getAttribute("src")) {
        video.src = video.dataset.src;
        video.preload = "auto";
      }
      return;
    }
    const wrap = slide.querySelector(".frame-wrap");
    if (wrap && !wrap.querySelector("iframe")) {
      const iframe = el("iframe");
      iframe.src = "https://t.me/" + slide.dataset.post + "?embed=1&dark=1";
      iframe.title = "Пост " + slide.dataset.post;
      iframe.setAttribute("allow", "autoplay; fullscreen; picture-in-picture");
      wrap.append(iframe);
    }
  }

  function unloadSlide(slide) {
    const video = slide.querySelector("video");
    if (video) {
      if (video.getAttribute("src")) {
        video.pause();
        video.removeAttribute("src");
        video.load(); // освобождаем память и сеть
      }
      return;
    }
    const wrap = slide.querySelector(".frame-wrap");
    if (wrap) wrap.replaceChildren();
  }

  function updateLoaded() {
    slides.forEach((slide, i) => {
      if (Math.abs(i - current) <= LOAD_RADIUS) loadSlide(slide);
      else unloadSlide(slide);
      const video = slide.querySelector("video");
      if (!video) return;
      if (i === current) {
        play(video);
      } else if (!video.paused) {
        video.pause();
        video.currentTime = 0;
      }
    });
  }

  // Какой слайд сейчас на экране
  const observer = new IntersectionObserver(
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

  function render() {
    observer.disconnect();
    feed.replaceChildren();
    slides = allItems().map(createSlide);
    if (!slides.length) {
      feed.append(document.getElementById("empty-tpl").content.cloneNode(true));
    } else {
      feed.append(...slides);
      slides.forEach((s) => observer.observe(s));
    }
    current = 0;
    feed.scrollTop = 0;
    updateLoaded();
  }

  function go(delta) {
    const target = slides[current + delta];
    if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  document.addEventListener("keydown", (e) => {
    if (document.getElementById("add-dialog").open) return;
    if (e.key === "ArrowDown" || e.key === "PageDown") { e.preventDefault(); go(1); }
    if (e.key === "ArrowUp" || e.key === "PageUp") { e.preventDefault(); go(-1); }
  });

  soundBtn.addEventListener("click", () => {
    setMuted(!muted);
    const video = slides[current] && slides[current].querySelector("video");
    if (video && video.paused) play(video);
  });

  // Видео на паузу, когда приложение свернули
  document.addEventListener("visibilitychange", () => {
    const video = slides[current] && slides[current].querySelector("video");
    if (!video) return;
    if (document.hidden) video.pause();
    else play(video);
  });

  // Встроенный пост сообщает свою высоту, подгоняем под неё окно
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

  // --- Старт ---
  loadFeed().then(() => {
    render();
    setupTelegram();
  });
  const tgScript = document.getElementById("tg-sdk");
  if (tgScript) tgScript.addEventListener("load", setupTelegram);
})();
