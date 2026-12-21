(function () {
  "use strict";

  const STORAGE_KEY = "tgvideo.customPosts";
  const POST_RE = /^(?:https?:\/\/)?(?:t\.me|telegram\.me)\/(?:s\/)?([A-Za-z0-9_]{4,32})\/(\d+)/i;
  const LOAD_RADIUS = 1; // сколько соседних встроенных постов держать загруженными

  const feed = document.getElementById("feed");
  const soundBtn = document.getElementById("sound");

  let tg = null; // появится, когда загрузится скрипт Telegram
  let slides = [];
  let items = [];
  let current = 0;
  // Телефоны разрешают видео играть само только без звука, пока человек
  // ни разу не коснулся экрана. После первого касания звук остаётся включённым.
  let muted = true;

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
  let feedItems = [];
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

  // --- Общий плеер ---
  // Один <video> на всю ленту: он переезжает в ту новость, что сейчас на экране.
  // Телефон один раз разрешает ему звук, и дальше каждое видео при
  // перелистывании сразу играет со звуком, без нажатий.
  const player = document.createElement("video");
  player.className = "video";
  player.loop = true;
  player.muted = true;
  player.defaultMuted = true;
  player.setAttribute("muted", ""); // iPhone запускает видео сам только с этим атрибутом
  player.playsInline = true;
  player.setAttribute("playsinline", "");
  player.setAttribute("webkit-playsinline", "");
  player.preload = "auto";

  function currentSlide() {
    return slides[current] || null;
  }

  player.addEventListener("timeupdate", () => {
    const slide = currentSlide();
    const bar = slide && slide.querySelector(".progress-bar");
    if (bar && player.duration) bar.style.width = (player.currentTime / player.duration) * 100 + "%";
  });
  player.addEventListener("playing", () => {
    const slide = currentSlide();
    if (slide) slide.classList.remove("paused", "loading");
  });
  player.addEventListener("pause", () => {
    const slide = currentSlide();
    if (slide && player.parentNode && slide.contains(player)) slide.classList.add("paused");
  });
  player.addEventListener("waiting", () => {
    const slide = currentSlide();
    if (slide) slide.classList.add("loading");
  });
  // Ссылка на видео перестала работать: показываем обычный встроенный пост
  player.addEventListener("error", () => {
    if (!player.getAttribute("src")) return;
    const index = current;
    const item = items[index];
    if (!item || item.embedOnly) return;
    player.removeAttribute("src");
    player.dataset.post = "";
    items[index] = Object.assign({}, item, { embedOnly: true });
    const replacement = createSlide(items[index], index);
    slides[index].replaceWith(replacement);
    slides[index] = replacement;
    observer.observe(replacement);
    updateSlides();
  });
  player.addEventListener("click", () => {
    if (player.paused) play();
    else player.pause();
  });

  function play() {
    player.muted = muted;
    const p = player.play();
    if (p && p.catch) {
      p.catch(() => {
        // Со звуком не дали запустить: запускаем без звука, чтобы видео всё равно шло
        if (!player.muted) {
          player.muted = true;
          player.play().catch(() => {});
        }
      });
    }
  }

  function setMuted(value) {
    muted = value;
    player.muted = muted;
    document.body.classList.toggle("sound-on", !muted);
    soundBtn.textContent = muted ? "🔇" : "🔊";
    soundBtn.setAttribute("aria-label", muted ? "Включить звук" : "Выключить звук");
  }

  // Видео на экране: переносим плеер в эту новость и сразу запускаем
  function showVideo(slide, item) {
    const holder = slide.querySelector(".video-holder");
    if (player.parentNode !== holder) holder.append(player);
    if (player.dataset.post !== item.post) {
      player.dataset.post = item.post;
      player.poster = item.poster || "";
      player.src = item.video;
      slide.classList.add("loading");
    }
    play();
  }

  // Заранее подгружаем обложку и начало следующего видео, чтобы старт был мгновенным
  const preloader = document.createElement("video");
  preloader.muted = true;
  preloader.preload = "auto";
  function preloadNext() {
    const next = items[current + 1];
    if (next && !next.embedOnly && preloader.dataset.post !== next.post) {
      preloader.dataset.post = next.post;
      preloader.src = next.video;
      if (next.poster) new Image().src = next.poster;
    }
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
    const holder = el("div", "video-holder");
    if (item.poster) {
      const url = "url(" + JSON.stringify(item.poster) + ")";
      bg.style.backgroundImage = url;
      holder.style.backgroundImage = url; // обложка, пока плеер не приехал
    }
    holder.addEventListener("click", (e) => {
      if (e.target === holder && index === current) play();
    });

    const progress = el("div", "progress");
    progress.append(el("div", "progress-bar"));

    slide.append(bg, holder, el("div", "play-icon", "▶"), el("div", "spinner"), createInfo(item), progress);
    if (index === 0) slide.append(el("div", "sound-hint", "Коснитесь экрана, чтобы включить звук"));
    return slide;
  }

  function loadEmbed(slide) {
    const wrap = slide.querySelector(".frame-wrap");
    if (wrap && !wrap.querySelector("iframe")) {
      const iframe = el("iframe");
      iframe.src = "https://t.me/" + slide.dataset.post + "?embed=1&dark=1";
      iframe.title = "Пост " + slide.dataset.post;
      iframe.setAttribute("allow", "autoplay; fullscreen; picture-in-picture");
      wrap.append(iframe);
    }
  }

  function unloadEmbed(slide) {
    const wrap = slide.querySelector(".frame-wrap");
    if (wrap) wrap.replaceChildren();
  }

  function updateSlides() {
    slides.forEach((slide, i) => {
      if (Math.abs(i - current) <= LOAD_RADIUS) loadEmbed(slide);
      else unloadEmbed(slide);
      if (i !== current) {
        slide.classList.remove("paused", "loading");
        const bar = slide.querySelector(".progress-bar");
        if (bar) bar.style.width = "0";
      }
    });
    const item = items[current];
    const slide = currentSlide();
    if (item && slide && !item.embedOnly) {
      showVideo(slide, item);
    } else {
      player.pause();
      if (player.parentNode) player.remove();
    }
    preloadNext();
  }

  // Какой слайд сейчас на экране: как только новость перелистнули, запускаем её видео
  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting && entry.intersectionRatio >= 0.6) {
          const i = Number(entry.target.dataset.index);
          if (i !== current) {
            current = i;
            haptic();
            updateSlides();
          }
        }
      });
    },
    { root: feed, threshold: [0.6] }
  );

  function render() {
    observer.disconnect();
    feed.replaceChildren();
    items = allItems();
    slides = items.map(createSlide);
    player.dataset.post = "";
    if (!slides.length) {
      feed.append(document.getElementById("empty-tpl").content.cloneNode(true));
    } else {
      feed.append(...slides);
      slides.forEach((s) => observer.observe(s));
    }
    current = 0;
    feed.scrollTop = 0;
    updateSlides();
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

  // Первое касание в любом месте экрана включает звук, и дальше все видео
  // при перелистывании сразу играют со звуком.
  function unmuteOnFirstTouch(e) {
    if (e.target === soundBtn) return; // кнопка звука сама разберётся
    document.removeEventListener("pointerup", unmuteOnFirstTouch, true);
    document.removeEventListener("keydown", unmuteOnFirstTouch, true);
    if (!muted) return;
    setMuted(false);
    if (player.parentNode) play();
    // Это касание только включает звук, а не ставит видео на паузу
    if (e.target === player) {
      player.addEventListener("click", (ev) => ev.stopImmediatePropagation(), { capture: true, once: true });
    }
  }
  document.addEventListener("pointerup", unmuteOnFirstTouch, true);
  document.addEventListener("keydown", unmuteOnFirstTouch, true);

  soundBtn.addEventListener("click", () => {
    document.removeEventListener("pointerup", unmuteOnFirstTouch, true);
    setMuted(!muted);
    if (player.parentNode) play();
  });

  // Видео на паузу, когда приложение свернули
  document.addEventListener("visibilitychange", () => {
    if (!player.parentNode) return;
    if (document.hidden) player.pause();
    else play();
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
