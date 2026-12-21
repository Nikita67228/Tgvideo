(function () {
  "use strict";

  const POST_RE = /^(?:https?:\/\/)?(?:t\.me|telegram\.me)\/(?:s\/)?([A-Za-z0-9_]{4,32})\/(\d+)/i;
  const LOAD_RADIUS = 1; // сколько соседних встроенных постов держать загруженными

  const feed = document.getElementById("feed");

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
    if (typeof tg.onEvent === "function") {
      ["viewportChanged", "fullscreenChanged", "safeAreaChanged", "contentSafeAreaChanged"].forEach((ev) => tg.onEvent(ev, measure));
    }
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

  // feed.json собирает скрипт scripts/build-feed.mjs: в нём прямые ссылки на видео
  let feedItems = [];
  async function loadFeed() {
    try {
      const res = await fetch("feed.json", { cache: "no-cache" });
      if (!res.ok) throw new Error(res.status);
      const data = await res.json();
      feedItems = (Array.isArray(data.items) ? data.items : [])
        .map((it) => (it.media || !it.video ? it : Object.assign({}, it, {
          media: [{ type: "video", src: it.video, poster: it.poster || "" }], // старый формат feed.json
        })))
        .filter((it) => Array.isArray(it.media) && it.media.length);
    } catch (e) {
      feedItems = [];
    }
  }

  // Посты без прямой ссылки на видео показываем как обычный встроенный пост
  function allItems() {
    const byPost = new Map(feedItems.map((it) => [it.post, it]));
    const base = (window.FEED_POSTS || []).map(normalize).filter(Boolean);
    const order = base.concat(feedItems.map((it) => it.post));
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
    document.querySelectorAll(".sound-btn").forEach(updateSoundButton);
  }

  function stopPlayer() {
    player.pause();
    if (player.parentNode) player.remove();
  }

  // Новость на экране: если сейчас открыто видео, переносим в него плеер и сразу запускаем.
  // Если фото, плеер прячем.
  function showMedia(slide, item) {
    const mi = Number(slide.dataset.mi || 0);
    const media = item.media[mi];
    slide.classList.toggle("photo", media.type === "photo");
    if (media.type !== "video") {
      stopPlayer();
      slide.classList.remove("loading", "paused");
      return;
    }
    const holder = slide.querySelectorAll(".video-holder")[mi];
    if (player.parentNode !== holder) holder.append(player);
    const key = item.post + "#" + mi;
    if (player.dataset.post !== key) {
      player.dataset.post = key;
      player.poster = media.poster || "";
      player.src = media.src;
      slide.classList.add("loading");
      const bar = slide.querySelector(".progress-bar");
      if (bar) bar.style.width = "0";
    }
    play();
  }

  // Заранее подгружаем следующую новость, чтобы старт был мгновенным
  const preloader = document.createElement("video");
  preloader.muted = true;
  preloader.preload = "auto";
  function preloadNext() {
    const next = items[current + 1];
    if (!next || next.embedOnly) return;
    next.media.forEach((m) => {
      if (m.type === "photo") new Image().src = m.src;
      else if (m.poster) new Image().src = m.poster;
    });
    const first = next.media[0];
    if (first.type === "video" && preloader.dataset.post !== next.post) {
      preloader.dataset.post = next.post;
      preloader.src = first.src;
    }
  }

  // --- Слайды ---
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  // Иконки рисунками, а не эмодзи: одинаково выглядят на iPhone и Android
  const ICONS = {
    soundOn: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9H4z" fill="currentColor"/><path d="M16 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    soundOff: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9H4z" fill="currentColor"/><path d="M16.5 9.5l5 5m0-5l-5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    share: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13 5l8 7-8 7v-4.2c-5 0-8.2 1.4-10 5.2.6-5.6 3.6-10.2 10-11V5z" fill="currentColor"/></svg>',
    plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 6v12M6 12h12" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"/></svg>',
  };

  function updateSoundButton(btn) {
    btn.innerHTML = muted ? ICONS.soundOff : ICONS.soundOn;
    btn.setAttribute("aria-label", muted ? "Включить звук" : "Выключить звук");
  }

  // Столбик кнопок справа, как в TikTok: канал, звук, поделиться
  function createActions(item) {
    const actions = el("div", "actions");

    const channel = el("button", "action avatar-btn");
    channel.type = "button";
    channel.setAttribute("aria-label", "Подписаться на " + (item.title || item.channel));
    const avatar = el("span", "avatar", (item.title || item.channel).trim().charAt(0).toUpperCase());
    if (item.avatar) {
      const img = el("img");
      img.src = item.avatar;
      img.alt = "";
      img.addEventListener("error", () => img.remove());
      avatar.append(img);
    }
    const badge = el("span", "avatar-plus");
    badge.innerHTML = ICONS.plus;
    channel.append(avatar, badge);
    channel.addEventListener("click", () => openLink("https://t.me/" + item.channel));
    actions.append(channel);

    if (!item.embedOnly) {
      const sound = el("button", "action icon-action sound-btn");
      sound.type = "button";
      updateSoundButton(sound);
      sound.addEventListener("click", () => {
        setMuted(!muted);
        if (player.parentNode) play();
      });
      actions.append(sound);
    }

    const share = el("button", "action icon-action");
    share.type = "button";
    share.setAttribute("aria-label", "Поделиться");
    share.innerHTML = ICONS.share;
    share.addEventListener("click", () => {
      const url = "https://t.me/" + item.post;
      openLink("https://t.me/share/url?url=" + encodeURIComponent(url));
    });
    actions.append(share);
    return actions;
  }

  function createInfo(item) {
    const info = el("div", "info");
    info.append(el("div", "channel", item.title || "@" + item.channel));
    if (item.text) {
      const text = el("p", "text", item.text);
      info.append(text);
      // Длинная подпись: показываем начало, по нажатию раскрываем целиком
      const lines = item.text.split("\n").length;
      if (item.text.length > 110 || lines > 3) {
        const more = el("button", "more", "ещё");
        more.type = "button";
        const toggle = () => {
          const open = text.classList.toggle("expanded");
          info.classList.toggle("expanded", open);
          // Видео под текстом затемняется, чтобы текст читался
          const slide = info.closest(".slide");
          if (slide) slide.classList.toggle("caption-open", open);
          more.textContent = open ? "свернуть" : "ещё";
        };
        more.addEventListener("click", toggle);
        text.addEventListener("click", toggle);
        info.append(more);
      }
    }
    return info;
  }

  function createSlide(item, index) {
    const slide = el("section", "slide");
    slide.dataset.index = String(index);
    slide.dataset.post = item.post;

    if (item.embedOnly) {
      slide.classList.add("embed");
      slide.append(el("div", "frame-wrap"), createInfo(item), createActions(item));
      return slide;
    }

    const cssUrl = (u) => "url(" + JSON.stringify(u) + ")";
    const picture = (m) => (m.type === "photo" ? m.src : m.poster);
    slide.dataset.mi = "0";

    // Размытый фон по первой картинке поста
    const bg = el("div", "bg");
    if (picture(item.media[0])) bg.style.backgroundImage = cssUrl(picture(item.media[0]));

    // Все фото и видео поста; если их несколько, они листаются вбок
    const track = el("div", "media-track");
    item.media.forEach((m) => {
      const page = el("div", "media-page");
      const holder = el("div", "video-holder"); // фото или обложка видео, пока не приехал плеер
      if (picture(m)) holder.style.backgroundImage = cssUrl(picture(m));
      holder.addEventListener("click", (e) => {
        if (e.target === holder && index === current && m.type === "video") play();
      });
      page.append(holder);
      track.append(page);
    });

    slide.append(bg, track);

    if (item.media.length > 1) {
      const dots = el("div", "dots");
      item.media.forEach((_, i) => dots.append(el("span", i === 0 ? "dot active" : "dot")));
      slide.append(dots);
      track.addEventListener("scroll", () => {
        const mi = Math.round(track.scrollLeft / track.clientWidth);
        if (String(mi) === slide.dataset.mi || !item.media[mi]) return;
        slide.dataset.mi = String(mi);
        dots.querySelectorAll(".dot").forEach((d, i) => d.classList.toggle("active", i === mi));
        if (index === current) showMedia(slide, item);
      }, { passive: true });
    }

    const progress = el("div", "progress");
    progress.append(el("div", "progress-bar"));

    // Затемнение под раскрытым текстом; нажатие по нему сворачивает текст
    const backdrop = el("div", "caption-backdrop");
    backdrop.addEventListener("click", () => {
      const more = slide.querySelector(".more");
      if (more) more.click();
    });

    slide.append(el("div", "play-icon", "▶"), el("div", "spinner"), backdrop, createInfo(item), createActions(item), progress);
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
    if (item && slide && !item.embedOnly) showMedia(slide, item);
    else stopPlayer();
    preloadNext();
  }

  // --- Листание ---
  // Листаем сами, а не силами браузера: один свайп — ровно одна новость,
  // и она всегда встаёт ровно по экрану. Альбомы листаются вбок как обычно.
  const pages = el("div", "pages");
  feed.append(pages);
  let pageHeight = 0;

  function setOffset(dy, animate) {
    pages.style.transition = animate ? "transform 0.38s cubic-bezier(0.2, 0.8, 0.2, 1)" : "none";
    pages.style.transform = "translate3d(0," + (-current * pageHeight + dy) + "px,0)";
  }

  function measure() {
    const h = feed.clientHeight;
    if (!h || h === pageHeight) return;
    pageHeight = h;
    document.documentElement.style.setProperty("--page-h", h + "px");
    setOffset(0, false);
  }

  function goTo(index, animate = true) {
    const target = Math.max(0, Math.min(slides.length - 1, index));
    const changed = target !== current;
    current = target;
    setOffset(0, animate);
    if (changed) {
      haptic();
      updateSlides();
    }
  }

  function go(delta) {
    goTo(current + delta);
  }

  // Свайп пальцем
  const touch = { x: 0, y: 0, dy: 0, lock: null, samples: [] };
  feed.addEventListener("touchstart", (e) => {
    if (e.touches.length > 1 || e.target.closest(".info.expanded")) {
      touch.lock = "skip"; // в раскрытой подписи палец прокручивает текст
      return;
    }
    const t = e.touches[0];
    Object.assign(touch, { x: t.clientX, y: t.clientY, dy: 0, lock: null, samples: [{ t: performance.now(), y: t.clientY }] });
  }, { passive: true });

  feed.addEventListener("touchmove", (e) => {
    if (touch.lock === "skip" || touch.lock === "x") return;
    const t = e.touches[0];
    const dx = t.clientX - touch.x;
    const dy = t.clientY - touch.y;
    if (!touch.lock) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      // Палец пошёл вбок: это листание альбома, его делает браузер
      touch.lock = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
      if (touch.lock === "x") return;
    }
    e.preventDefault();
    // Запоминаем последние движения, чтобы понять скорость взмаха
    const now = performance.now();
    touch.samples.push({ t: now, y: t.clientY });
    while (touch.samples.length > 2 && now - touch.samples[0].t > 120) touch.samples.shift();
    const atEdge = (current === 0 && dy > 0) || (current === slides.length - 1 && dy < 0);
    touch.dy = atEdge ? dy * 0.3 : dy; // на первой и последней новости тянется с сопротивлением
    setOffset(touch.dy, false);
  }, { passive: false });

  function endTouch() {
    if (touch.lock !== "y") {
      touch.lock = null;
      return;
    }
    // Скорость взмаха по последним ~120 мс, px в мс
    const first = touch.samples[0];
    const last = touch.samples[touch.samples.length - 1];
    const speed = (last.y - first.y) / Math.max(16, last.t - first.t);
    let target = current;
    const flick = Math.abs(touch.dy) > 30 && Math.abs(speed) > 0.3;
    if (touch.dy < -pageHeight * 0.15 || (flick && speed < 0)) target = current + 1;
    else if (touch.dy > pageHeight * 0.15 || (flick && speed > 0)) target = current - 1;
    touch.lock = null;
    goTo(target);
  }
  feed.addEventListener("touchend", endTouch);
  feed.addEventListener("touchcancel", endTouch);

  // Колёсико мыши и тачпад на компьютере
  let wheelLock = 0;
  feed.addEventListener("wheel", (e) => {
    if (e.target.closest(".info.expanded")) return;
    e.preventDefault();
    if (Math.abs(e.deltaY) < 20 || Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;
    const now = performance.now();
    if (now < wheelLock) return;
    wheelLock = now + 650;
    go(e.deltaY > 0 ? 1 : -1);
  }, { passive: false });

  window.addEventListener("resize", measure);

  function render() {
    pages.replaceChildren();
    items = allItems();
    slides = items.map(createSlide);
    player.dataset.post = "";
    if (!slides.length) {
      pages.append(document.getElementById("empty-tpl").content.cloneNode(true));
    } else {
      pages.append(...slides);
    }
    current = 0;
    measure();
    setOffset(0, false);
    updateSlides();
  }

  document.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "PageDown") { e.preventDefault(); go(1); }
    if (e.key === "ArrowUp" || e.key === "PageUp") { e.preventDefault(); go(-1); }
  });

  // Первое касание в любом месте экрана включает звук, и дальше все видео
  // при перелистывании сразу играют со звуком.
  function unmuteOnFirstTouch(e) {
    if (e.target.closest && e.target.closest(".sound-btn")) return; // кнопка звука сама разберётся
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

  // --- Старт ---
  loadFeed().then(() => {
    render();
    setupTelegram();
  });
  const tgScript = document.getElementById("tg-sdk");
  if (tgScript) tgScript.addEventListener("load", setupTelegram);
})();
