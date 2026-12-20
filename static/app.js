import { availableLifetime, createLifeView, dailyMinutes, formatMinutes, lifeDeadline } from "./life.js";

(() => {
  const $ = (id) => document.getElementById(id);
  const units = [{ label: "années", seconds: 31556952 }, { label: "mois", seconds: 2629746 }, { label: "semaines", seconds: 604800 }, { label: "jours", seconds: 86400 }];
  const lifeUnits = units.slice(2);
  const formatWhole = (amount) => String(amount).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  const dateFormat = new Intl.DateTimeFormat("fr-FR", { dateStyle: "long", timeStyle: "short" });
  let authenticated = false;
  let protectedSpace = false;
  let sessionEpoch = 0;
  let refreshPending = null;
  let timers = [];
  let deleteId = null;
  const cards = new Map();
  const storageKey = "minuteur.workspace.v1";
  let offline = !navigator.onLine;
  let storageAvailable = true;
  let installPrompt;
  let retryDelay = 2000;
  let reconnectTimer;

  $("install").addEventListener("click", async () => {
    if (!installPrompt) { $("install-dialog").showModal(); return; }
    const prompt = installPrompt;
    installPrompt = null;
    await prompt.prompt();
  });
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    installPrompt = event;
  });
  window.addEventListener("appinstalled", () => { $("install").hidden = true; });
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch(() => {
      if (navigator.onLine && !navigator.serviceWorker.controller) {
        setError("list-error", "L’accès hors connexion n’a pas pu être préparé. Rechargez la page en ligne.");
      }
    });
  }

  class ApiError extends Error {
    constructor(message, status) { super(message); this.status = status; }
  }

  function setError(id, message = "") {
    $(id).textContent = message;
    if (id === "list-error") $(id).hidden = !message;
  }

  function announce(message) { $("announcement").textContent = message; }

  function snapshot() {
    try {
      return JSON.parse(localStorage.getItem(storageKey));
    } catch (error) {
      if (error.name !== "SecurityError" && !(error instanceof SyntaxError)) throw error;
      storageAvailable = false;
      return null;
    }
  }

  function saveSnapshot(state, required = true) {
    try {
      localStorage.setItem(storageKey, JSON.stringify(state));
    } catch (error) {
      if (error.name !== "QuotaExceededError" && error.name !== "SecurityError") throw error;
      storageAvailable = false;
      if (required) throw new Error("Stockage local indisponible. Libérez de l’espace puis réessayez.");
    }
  }

  function showStatus(pending) {
    let message = "";
    if (!storageAvailable) message = "Stockage local indisponible. La copie hors connexion ne peut pas être mise à jour.";
    else if (offline) message = pending
      ? "Hors connexion · Modifications enregistrées sur cet appareil. Synchronisation au retour du réseau."
      : "Hors connexion · Rappels enregistrés sur cet appareil.";
    else if (pending) message = "Modifications enregistrées sur cet appareil · Synchronisation en attente.";
    $("sync-status").textContent = message;
    $("sync-status").hidden = !message;
    document.querySelector(".live-indicator").hidden = Boolean(message);
  }

  function lockSnapshot() {
    const state = snapshot();
    if (!state || state.locked) return;
    if (!state.pending.length) localStorage.removeItem(storageKey);
    else {
      // Keep unsent changes for the next sign-in, not a readable offline session.
      const ids = new Set(state.pending.map((item) => item.id));
      state.timers = state.timers.filter((timer) => ids.has(timer.id));
      state.locked = true;
      saveSnapshot(state);
    }
  }

  function showLogin() {
    slideshow.close();
    $("fullscreen").hidden = true;
    authenticated = false;
    sessionEpoch += 1;
    timers = [];
    for (const card of cards.values()) card.life?.disconnect();
    cards.clear();
    $("timers").replaceChildren($("add-options"));
    $("workspace").hidden = true;
    $("boot").hidden = true;
    $("logout").hidden = true;
    $("new-timer").hidden = true;
    $("new-life").hidden = true;
    $("life-dialog").close();
    $("life-form").reset();
    $("login-panel").hidden = false;
    if ($("delete-dialog").open) $("delete-dialog").close();
    if ($("create-dialog").open) $("create-dialog").close();
    $("password").focus({ preventScroll: true });
  }

  async function api(path, options = {}) {
    let response;
    try {
      response = await fetch(path, { credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(10000), ...options, headers: { "Content-Type": "application/json", "X-Requested-With": "Minuteur", ...options.headers } });
    } catch (_) { throw new ApiError("Connexion impossible. Vérifiez votre réseau puis réessayez.", 0); }
    let data = null;
    if (response.status !== 204) {
      try { data = await response.json(); } catch (_) { /* A proxy may return a non-JSON error page. */ }
    }
    if (!response.ok) {
      if (response.status === 401 && path !== "/api/login") {
        lockSnapshot();
        showLogin();
        setError("login-error", "Votre session a expiré. Reconnectez-vous ; votre formulaire est conservé.");
      }
      throw new ApiError(data?.error || "Une erreur est survenue. Veuillez réessayer.", response.status);
    }
    return data;
  }

  function node(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  const svgNamespace = "http://www.w3.org/2000/svg";
  const segmentShapes = [
    "8,2 32,2 37,7 32,12 8,12 3,7",
    "33,13 38,8 38,35 33,40 28,35 28,18",
    "33,42 38,47 38,74 33,69 28,64 28,47",
    "8,70 32,70 37,75 32,80 8,80 3,75",
    "2,47 7,42 12,47 12,64 7,69 2,74",
    "2,8 7,13 12,18 12,35 7,40 2,35",
    "8,36 32,36 37,41 32,46 8,46 3,41",
  ];
  const digitSegments = ["1111110", "0110000", "1101101", "1111001", "0110011", "1011011", "1011111", "1110000", "1111111", "1111011"];

  function createClockPart(label) {
    const element = node("span", "countdown-part");
    const value = document.createElementNS(svgNamespace, "svg");
    value.classList.add("countdown-value");
    value.setAttribute("aria-hidden", "true");
    value.setAttribute("focusable", "false");
    if (label) element.append(node("span", "countdown-unit", label));
    element.append(value);
    return { element, value, digits: [], text: "", width: 0 };
  }

  function updateClockPart(part, amount) {
    const text = String(amount);
    if (part.text === text) return;
    if (part.digits.length !== text.length) {
      const grouped = !text.includes(":");
      let offset = 0;
      part.digits = Array.from(text, (_, index) => {
        const digit = document.createElementNS(svgNamespace, "g");
        const colon = text[index] === ":";
        if (grouped && index > 0 && (text.length - index) % 3 === 0) offset += 22;
        digit.setAttribute("transform", `translate(${offset} 0)`);
        offset += colon ? 20 : 46;
        for (const points of colon ? ["5,25 10,20 15,25 10,30", "5,57 10,52 15,57 10,62"] : segmentShapes) {
          const segment = document.createElementNS(svgNamespace, "polygon");
          segment.setAttribute("points", points);
          digit.append(segment);
        }
        return digit;
      });
      part.value.replaceChildren(...part.digits);
      const width = offset - 6;
      part.width = width;
      part.value.setAttribute("viewBox", `0 0 ${width} 82`);
      part.value.setAttribute("width", String(width * 54 / 82));
      part.value.setAttribute("height", "54");
    }
    for (let index = 0; index < text.length; index++) {
      if (part.text.length === text.length && part.text[index] === text[index]) continue;
      const segments = text[index] === ":" ? "11" : digitSegments[Number(text[index])];
      Array.from(part.digits[index].children).forEach((segment, position) => {
        segment.setAttribute("class", segments[position] === "1" ? "segment lit" : "segment");
      });
    }
    part.text = text;
  }

  function updateClock(card, seconds) {
    const amounts = card.units.map((unit) => Math.floor(seconds / unit.seconds));
    amounts.forEach((amount, index) => updateClockPart(card.parts[index], amount));
    // One digit scale per clock: CSS fits the widest total into its column.
    let clockWidth = 0;
    for (const part of card.parts) clockWidth = Math.max(clockWidth, part.width);
    if (card.clockWidth !== clockWidth) {
      card.face.style.setProperty("--clock-w", String(clockWidth));
      card.clockWidth = clockWidth;
    }
    const whole = Math.floor(seconds);
    const hours = Math.floor(whole / 3600) % 24;
    const minutes = Math.floor(whole / 60) % 60;
    const remainder = whole % 60;
    const time = `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`;
    updateClockPart(card.time, time);
    const description = amounts.map((amount, index) => `${formatWhole(amount)} ${card.units[index].label}`).join(", ")
      + `, ${hours} h ${minutes} min ${remainder} s`;
    if (card.readable.textContent !== description) card.readable.textContent = description;
  }

  function createClock(isLife) {
    const displayUnits = isLife ? lifeUnits : units;
    const element = node("div", "countdown-row");
    const readable = node("span", "sr-only");
    const face = node("div", "clock-face");
    face.setAttribute("aria-hidden", "true");
    const parts = displayUnits.map((unit) => createClockPart(unit.label));
    const time = createClockPart();
    time.element.classList.add("clock-time");
    face.append(...parts.map((part) => part.element), time.element);
    element.append(readable, face);
    const clock = { element, face, readable, parts, time, units: displayUnits };
    if (!isLife) {
      clock.complete = node("div", "clock-complete");
      clock.complete.hidden = true;
      clock.complete.append(node("strong", "", "L’échéance est passée."), node("span", "", "Il est encore temps de faire le bien."));
      element.append(clock.complete);
    }
    return clock;
  }

  function renderCards() {
    const activeIds = new Set(timers.map((timer) => timer.id));
    for (const [id, card] of cards) {
      if (!activeIds.has(id)) {
        card.life?.disconnect();
        card.element.remove();
        cards.delete(id);
      }
    }
    let previous = null;
    for (const timer of timers) {
      let card = cards.get(timer.id);
      if (!card) {
        const element = node("article", "timer-card");
        const top = node("div", "card-top");
        const heading = node("div");
        const title = node("h3", "timer-title");
        const target = node("p", "target-date");
        heading.append(title, target);
        const remove = node("button", "delete-button");
        const trash = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        trash.setAttribute("viewBox", "0 0 24 24");
        trash.setAttribute("aria-hidden", "true");
        const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
        path.setAttribute("d", "M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7");
        trash.append(path);
        remove.append(trash);
        remove.type = "button";
        remove.addEventListener("click", () => openDelete(timer.id));
        top.append(heading, remove);
        card = { element, title, target, remove, clock: createClock(Boolean(timer.life)) };
        element.append(top);
        if (timer.life) {
          element.classList.add("life-card");
          target.remove();
          card.life = createLifeView(timer.life, card.clock.element);
          element.append(card.life.element);
        } else {
          const main = node("div", "card-main");
          main.append(card.clock.element);
          element.append(main);
        }
        cards.set(timer.id, card);
      }
      if (!card.element.isConnected || card.element.previousElementSibling !== previous) {
        $("timers").insertBefore(card.element, previous ? previous.nextElementSibling : $("timers").firstElementChild);
      }
      previous = card.element;
      card.title.textContent = timer.title;
      if (!card.life) card.target.textContent = `Le ${dateFormat.format(new Date(timer.ends_at))} · heure locale`;
      card.remove.setAttribute("aria-label", `Supprimer ${timer.title}`);
    }
    $("timer-count").textContent = formatWhole(timers.length);
    $("fullscreen").hidden = timers.length === 0;
    if (slideshow.open) syncSlides();
    tick();
  }

  const slideshow = $("slideshow");
  const stage = $("stage");
  const pauseSlides = $("pause-slides");
  let slideId = null;
  let rotation = null;
  let paused = false;

  function syncSlides(step = 0, swipeLeft = false) {
    if (!timers.length) { slideshow.close(); return; }
    let index = timers.findIndex((timer) => timer.id === slideId);
    if (step && index >= 0 && timers.length > 1) {
      stage.querySelector(".leaving")?.classList.remove("leaving");
      stage.classList.toggle("swipe-left", swipeLeft);
      const previous = cards.get(slideId).element;
      previous.classList.remove("current");
      if (!matchMedia("(prefers-reduced-motion: reduce)").matches) previous.classList.add("leaving");
      index = (index + step + timers.length) % timers.length;
    }
    if (index < 0) index = 0;
    slideId = timers[index].id;
    cards.get(slideId).element.classList.add("current");
    $("slide-position").textContent = `${index + 1} / ${timers.length}`;
    pauseSlides.hidden = timers.length === 1;
    pauseSlides.textContent = paused ? "Reprendre" : "Pause";
    if (step || paused || timers.length === 1) {
      clearTimeout(rotation);
      rotation = null;
    }
    if (!paused && timers.length > 1 && rotation === null) {
      rotation = setTimeout(() => syncSlides(1), 10000);
    }
  }

  let swipe = null;
  stage.addEventListener("pointerdown", (event) => {
    swipe = null;
    if (!event.isPrimary || event.button !== 0 || timers.length < 2 || event.target.closest(".slide-controls")) return;
    stage.setPointerCapture(event.pointerId);
    swipe = { id: event.pointerId, x: event.clientX, y: event.clientY, slideId };
  });
  stage.addEventListener("pointercancel", () => { swipe = null; });
  stage.addEventListener("pointerup", (event) => {
    if (swipe?.id !== event.pointerId) return;
    const start = swipe;
    swipe = null;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (start.slideId !== slideId || Math.abs(dx) < 48 || Math.abs(dx) <= Math.abs(dy) * 1.5) return;
    syncSlides(dx < 0 ? 1 : -1, dx < 0);
  });

  $("fullscreen").addEventListener("click", () => {
    // Move the live cards so the same clock and sync logic drive both views.
    stage.append($("timers"));
    slideshow.showModal();
    syncSlides();
    if (document.fullscreenEnabled) {
      stage.requestFullscreen().catch(() => {
        // The viewport-sized dialog stays usable if the browser denies fullscreen.
      });
    }
  });
  pauseSlides.addEventListener("click", () => {
    paused = !paused;
    syncSlides();
  });
  $("exit-slides").addEventListener("click", () => slideshow.close());
  stage.addEventListener("fullscreenchange", () => {
    if (!document.fullscreenElement) slideshow.close();
  });
  stage.addEventListener("animationend", (event) => {
    if (event.animationName === "slide-out") event.target.classList.remove("leaving");
  });
  slideshow.addEventListener("close", () => {
    clearTimeout(rotation);
    rotation = null;
    swipe = null;
    paused = false;
    slideId = null;
    if (document.fullscreenElement === stage) document.exitFullscreen();
    for (const slide of stage.querySelectorAll(".current, .leaving")) {
      slide.classList.remove("current", "leaving");
    }
    $("timer-grid").append($("timers"));
  });

  function tick() {
    if (!authenticated) return;
    const now = Date.now();
    for (const timer of timers) {
      const card = cards.get(timer.id);
      if (!card) continue;
      const clock = card.clock;
      if (card.life) {
        updateClock(clock, card.life.remainingSeconds(now));
        card.life.updateGrid(now);
        continue;
      }
      const seconds = Math.max(0, (Date.parse(timer.ends_at) - now) / 1000);
      const finished = seconds === 0;
      if (!finished) updateClock(clock, seconds);
      if (clock.finished !== finished) {
        clock.face.hidden = finished;
        clock.readable.hidden = finished;
        clock.complete.hidden = !finished;
        card.element.classList.toggle("finished", finished);
        if (clock.finished === false && finished) announce(`${timer.title} : l’échéance est atteinte.`);
        clock.finished = finished;
      }
    }
  }

  function display(state) {
    timers = state.timers;
    renderCards();
    showStatus(state.pending.length);
  }

  function withLock(name, work) {
    return navigator.locks ? navigator.locks.request(name, work) : work();
  }

  async function sendChange(change) {
    if (change.create) {
      try {
        await api("/api/timers", { method: "POST", body: JSON.stringify(change.create) });
      } catch (error) {
        if (error.status !== 410) throw error; // A prior replay succeeded and was since deleted.
      }
      return;
    }
    try {
      await api(`/api/timers/${encodeURIComponent(change.id)}`, { method: "DELETE", body: "{}" });
    } catch (error) {
      if (error.status !== 404) throw error; // Already deleted on another device.
    }
  }

  async function sync(epoch) {
    // Serialize network replays across tabs. Never hold the storage lock during I/O.
    while (authenticated && epoch === sessionEpoch) {
      const state = snapshot();
      if (state?.locked) return;
      const change = state?.pending[0];
      if (change) await sendChange(change);
      const data = change ? null : await api("/api/timers");
      const done = await withLock(storageKey, () => {
        if (!authenticated || epoch !== sessionEpoch) return true;
        const current = snapshot();
        if (current?.locked || (state && !current)) return true;
        if (change) {
          // A deletion may have replaced an in-flight creation.
          const head = current.pending[0];
          if (head?.id === change.id && Boolean(head.create) === Boolean(change.create)) {
            current.pending.shift();
            saveSnapshot(current);
          }
          return false;
        }
        if (current?.pending.length) return false;
        const fresh = { timers: data.timers, pending: [], protectedSpace };
        offline = false;
        retryDelay = 2000;
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
        if (storageAvailable) saveSnapshot(fresh, false);
        display(fresh);
        setError("list-error");
        return true;
      });
      if (done) return;
    }
  }

  // Wi-Fi can stay connected through a network outage, so there may be no online event.
  function scheduleReconnect() {
    if (reconnectTimer || !navigator.onLine || document.hidden) return;
    reconnectTimer = setTimeout(reconnect, retryDelay);
    retryDelay = Math.min(60000, retryDelay * 2);
  }

  function reconnect() {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
    if (authenticated) refreshTimers();
    else if (!$("boot").hidden && !$("retry").hidden) start();
  }

  function refreshTimers() {
    if (!authenticated || refreshPending) return refreshPending;
    const epoch = sessionEpoch;
    $("list-loading").hidden = timers.length !== 0;
    refreshPending = withLock(`${storageKey}.sync`, () => sync(epoch)).catch((error) => {
      if (epoch !== sessionEpoch) return;
      offline = error.status === 0 || error.status >= 500;
      const state = snapshot();
      showStatus(state?.pending.length);
      if (!offline || !state) setError("list-error", error.message);
      if (offline) scheduleReconnect();
    }).finally(() => {
      $("list-loading").hidden = true;
      refreshPending = null;
    });
    return refreshPending;
  }

  async function start() {
    $("retry").hidden = true;
    try {
      const session = await api("/api/session");
      protectedSpace = session.password_required;
      if (protectedSpace && !session.authenticated) { lockSnapshot(); showLogin(); return; }
      offline = false;
    } catch (error) {
      const saved = snapshot();
      offline = error.status === 0 || error.status >= 500;
      if (offline) scheduleReconnect();
      if (!saved || saved.locked || !offline) {
        $("boot").querySelector("p").textContent = error.message;
        $("boot").querySelector(".spinner").hidden = true;
        $("retry").hidden = false;
        return;
      }
      protectedSpace = saved.protectedSpace;
    }
    authenticated = true;
    sessionEpoch += 1;
    $("boot").hidden = true;
    $("login-panel").hidden = true;
    $("workspace").hidden = false;
    $("logout").hidden = !protectedSpace;
    $("new-timer").hidden = false;
    $("new-life").hidden = false;
    const saved = snapshot();
    if (saved) {
      if (saved.locked) {
        saved.locked = false;
        saveSnapshot(saved);
      }
      display(saved);
    }
    if (!offline) await refreshTimers();
  }

  $("login-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = event.currentTarget.querySelector("button");
    if (button.disabled) return;
    button.disabled = true;
    setError("login-error");
    try {
      await api("/api/login", { method: "POST", body: JSON.stringify({ password: $("password").value }) });
      $("password").value = "";
      await start();
      if (authenticated) $("new-timer").focus();
    } catch (error) { setError("login-error", error.message); }
    finally { button.disabled = false; }
  });

  $("logout").addEventListener("click", async () => {
    $("logout").disabled = true;
    try {
      if (snapshot()?.pending.length) await refreshTimers();
      if (snapshot()?.pending.length) {
        setError("list-error", "Reconnectez-vous pour synchroniser vos modifications avant de vous déconnecter.");
        return;
      }
      await api("/api/logout", { method: "POST", body: "{}" });
      if (snapshot()) localStorage.removeItem(storageKey);
      showLogin();
      setError("login-error");
    }
    catch (error) { if (error.status !== 401) setError("list-error", error.message); }
    finally { $("logout").disabled = false; }
  });

  function localTimer(data, id) {
    const now = new Date();
    if (data.life) {
      const end = lifeDeadline(data.life);
      return { id, ...data, created_at: now.toISOString(), ends_at: end.toISOString() };
    }
    const end = new Date(now);
    // Match add_duration: clamp to the target UTC month before adding days.
    end.setUTCMonth(now.getUTCMonth() + data.years * 12 + data.months + 1, 0);
    end.setUTCDate(Math.min(now.getUTCDate(), end.getUTCDate()) + data.days);
    end.setUTCMinutes(now.getUTCMinutes() + data.hours * 60 + data.minutes);
    if (end.getUTCFullYear() > 9999) throw new Error("Cette durée dépasse l’année 9999.");
    return { id, title: data.title, created_at: now.toISOString(), ends_at: end.toISOString() };
  }

  async function changeTimer(id, data) {
    const epoch = sessionEpoch;
    if (!storageAvailable || !crypto.randomUUID) {
      // Online-only browsers can still use the original server API.
      await sendChange({ id, create: data });
      if (refreshPending) await refreshPending;
      await refreshTimers();
      return;
    }
    await withLock(storageKey, () => {
      if (!authenticated || sessionEpoch !== epoch) return;
      const state = snapshot() || { timers, pending: [], protectedSpace };
      if (state.locked) { showLogin(); return; }
      if (data) {
        const timer = localTimer(data, crypto.randomUUID().replaceAll("-", ""));
        state.timers.unshift(timer);
        state.pending.push({ id: timer.id, create: { ...data, id: timer.id, created_at: timer.created_at } });
      } else {
        state.timers = state.timers.filter((timer) => timer.id !== id);
        state.pending = state.pending.filter((item) => item.id !== id);
        state.pending.push({ id });
      }
      // Persist both the visible list and the outbox in one write before acknowledging.
      saveSnapshot(state);
      display(state);
    });
    if (navigator.onLine) refreshTimers();
  }

  function openCreate() {
    if (!authenticated) return;
    $("create-dialog").showModal();
    $("title").focus();
  }

  $("new-timer").addEventListener("click", openCreate);
  $("add-timer").addEventListener("click", openCreate);
  function lifeInputs() {
    return {
      birth_date: $("birth-date").value,
      lifespan: Number($("lifespan").value),
      sleep_minutes: Math.round(Number($("sleep-hours").value) * 60),
      eating_minutes: Number($("eating-minutes").value),
      hygiene_minutes: Number($("hygiene-minutes").value),
      screen_minutes: Math.round(Number($("screen-hours").value) * 60),
    };
  }

  function previewLife() {
    const life = lifeInputs();
    const minutes = dailyMinutes(life);
    const message = minutes < 0 ? "Les durées cumulées dépassent 24 h par jour." : "";
    $("screen-hours").setCustomValidity(message);
    $("life-preview").textContent = message || `${availableLifetime(life)} · ${formatMinutes(minutes)} par jour`;
    $("life-preview").classList.toggle("invalid", Boolean(message));
  }

  function openLife() {
    if (!authenticated) return;
    $("birth-date").max = new Date().toISOString().slice(0, 10);
    previewLife();
    $("life-dialog").showModal();
    $("birth-date").focus();
  }

  $("new-life").addEventListener("click", openLife);
  $("add-life").addEventListener("click", openLife);
  $("life-form").addEventListener("input", previewLife);

  for (const name of ["create", "life"]) {
    const dialog = $(`${name}-dialog`);
    const close = $(`${name}-close`);
    close.addEventListener("click", () => dialog.close());
    dialog.addEventListener("cancel", (event) => { if (close.disabled) event.preventDefault(); });
    $(`${name}-form`).addEventListener("submit", async (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const button = form.querySelector("button[type=submit]");
      if (button.disabled) return;
      const errorId = `${name}-error`;
      setError(errorId);
      const title = form.elements.namedItem("title").value.trim();
      if (!title) {
        setError(errorId, "Donnez un nom à ce rappel.");
        form.elements.namedItem("title").focus();
        return;
      }
      const data = { title };
      if (name === "life") {
        data.life = lifeInputs();
      } else {
        let total = 0;
        for (const key of ["years", "months", "days", "hours", "minutes"]) {
          data[key] = Number($(key).value);
          total += data[key];
        }
        if (!total) { setError(errorId, "Choisissez une durée supérieure à zéro."); $("minutes").focus(); return; }
      }
      button.disabled = close.disabled = true;
      const epoch = sessionEpoch;
      try {
        await changeTimer(null, data);
        if (!authenticated || epoch !== sessionEpoch) return;
        form.reset();
        dialog.close();
        announce(`${title} a été créé.`);
      } catch (error) { setError(errorId, error.message); }
      finally { button.disabled = close.disabled = false; }
    });
  }


  function openDelete(id) {
    const timer = timers.find((item) => item.id === id);
    if (!timer) return;
    deleteId = id;
    $("delete-description").textContent = `« ${timer.title} » sera retiré de votre espace.`;
    setError("delete-error");
    $("delete-dialog").showModal();
    $("delete-cancel").focus();
  }

  $("delete-confirm").addEventListener("click", async () => {
    const id = deleteId;
    if (!id || $("delete-confirm").disabled) return;
    $("delete-confirm").disabled = true;
    $("delete-cancel").disabled = true;
    const epoch = sessionEpoch;
    try {
      await changeTimer(id);
      if (!authenticated || epoch !== sessionEpoch) return;
      $("delete-dialog").close();
      $("new-timer").focus();
      announce("Le rappel a été supprimé.");
    } catch (error) { setError("delete-error", error.message); }
    finally { $("delete-confirm").disabled = false; $("delete-cancel").disabled = false; }
  });
  $("delete-dialog").addEventListener("cancel", (event) => { if ($("delete-confirm").disabled) event.preventDefault(); });
  $("retry").addEventListener("click", start);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) { tick(); reconnect(); } });
  window.addEventListener("storage", (event) => {
    if (!authenticated || (event.key !== storageKey && event.key !== null)) return;
    const state = snapshot();
    if (!state || state.locked) { showLogin(); return; }
    display(state);
  });
  window.addEventListener("offline", () => {
    offline = true;
    if (authenticated) showStatus(snapshot()?.pending.length);
  });
  window.addEventListener("online", reconnect);
  setInterval(tick, 1000);
  start();
})();
