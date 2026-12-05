"use strict";

(() => {
  const $ = (id) => document.getElementById(id);
  const units = [{ label: "années", seconds: 31556952 }, { label: "mois", seconds: 2629746 }, { label: "semaines", seconds: 604800 }, { label: "jours", seconds: 86400 }];
  const formatWhole = (amount) => String(amount).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  const dateFormat = new Intl.DateTimeFormat("fr-FR", { dateStyle: "long", timeStyle: "short" });
  let authenticated = false;
  let protectedSpace = false;
  let sessionEpoch = 0;
  let refreshPending = null;
  let timers = [];
  let deleteId = null;
  const cards = new Map();

  class ApiError extends Error {
    constructor(message, status) { super(message); this.status = status; }
  }

  function setError(id, message = "") {
    $(id).textContent = message;
    if (id === "list-error") $(id).hidden = !message;
  }

  function announce(message) { $("announcement").textContent = message; }

  function showLogin() {
    authenticated = false;
    sessionEpoch += 1;
    timers = [];
    cards.clear();
    $("timers").replaceChildren($("add-timer"));
    $("workspace").hidden = true;
    $("boot").hidden = true;
    $("logout").hidden = true;
    $("new-timer").hidden = true;
    $("login-panel").hidden = false;
    if ($("delete-dialog").open) $("delete-dialog").close();
    if ($("create-dialog").open) $("create-dialog").close();
    $("password").focus();
  }

  async function api(path, options = {}) {
    let response;
    try {
      response = await fetch(path, { credentials: "same-origin", cache: "no-store", ...options, headers: { "Content-Type": "application/json", "X-Requested-With": "Minuteur", ...options.headers } });
    } catch (_) { throw new ApiError("Connexion impossible. Vérifiez votre réseau puis réessayez.", 0); }
    let data = null;
    if (response.status !== 204) {
      try { data = await response.json(); } catch (_) { /* A proxy may return a non-JSON error page. */ }
    }
    if (!response.ok) {
      if (response.status === 401 && path !== "/api/login") {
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
    return { element, value, digits: [], text: "" };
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
    const amounts = units.map((unit) => Math.floor(seconds / unit.seconds));
    amounts.forEach((amount, index) => updateClockPart(card.parts[index], amount));
    const whole = Math.floor(seconds);
    const hours = Math.floor(whole / 3600) % 24;
    const minutes = Math.floor(whole / 60) % 60;
    const remainder = whole % 60;
    const time = `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`;
    updateClockPart(card.time, time);
    const description = amounts.map((amount, index) => `${formatWhole(amount)} ${units[index].label}`).join(", ")
      + `, ${hours} h ${minutes} min ${remainder} s`;
    if (card.readable.textContent !== description) card.readable.textContent = description;
  }

  function renderCards() {
    const activeIds = new Set(timers.map((timer) => timer.id));
    for (const [id, card] of cards) {
      if (!activeIds.has(id)) { card.element.remove(); cards.delete(id); }
    }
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
        const main = node("div", "card-main");
        const count = node("div", "countdown-row");
        const readable = node("span", "sr-only");
        const face = node("div", "clock-face");
        face.setAttribute("aria-hidden", "true");
        const parts = units.map((unit) => createClockPart(unit.label));
        const time = createClockPart();
        time.element.classList.add("clock-time");
        face.append(...parts.map((part) => part.element), time.element);
        const complete = node("div", "clock-complete");
        complete.hidden = true;
        complete.append(node("strong", "", "Le moment est là !"), node("span", "", "L’attente est terminée. Profitez de l’instant."));
        count.append(readable, face, complete);
        main.append(count);
        element.append(top, main);
        card = { element, title, target, remove, face, readable, complete, parts, time, finished: null };
        cards.set(timer.id, card);
        $("timers").insertBefore(element, $("add-timer"));
      }
      card.title.textContent = timer.title;
      card.target.textContent = `Le ${dateFormat.format(new Date(timer.ends_at))} · heure locale`;
      card.remove.setAttribute("aria-label", `Supprimer ${timer.title}`);
    }
    $("timer-count").textContent = formatWhole(timers.length);
    $("empty").hidden = timers.length !== 0;
    tick();
  }

  function tick() {
    if (!authenticated) return;
    const now = Date.now();
    for (const timer of timers) {
      const card = cards.get(timer.id);
      if (!card) continue;
      const seconds = Math.max(0, (Date.parse(timer.ends_at) - now) / 1000);
      const finished = seconds === 0;
      if (!finished) updateClock(card, seconds);
      if (card.finished !== finished) {
        card.face.hidden = finished;
        card.readable.hidden = finished;
        card.complete.hidden = !finished;
        card.element.classList.toggle("finished", finished);
        if (card.finished === false && finished) announce(`${timer.title} : le moment est arrivé !`);
        card.finished = finished;
      }
    }
  }

  async function refreshTimers() {
    if (!authenticated) return;
    if (refreshPending) return refreshPending;
    const epoch = sessionEpoch;
    $("list-loading").hidden = false;
    refreshPending = (async () => {
      try {
        const data = await api("/api/timers");
        if (!authenticated || epoch !== sessionEpoch) return;
        timers = data.timers;
        renderCards();
        setError("list-error");
      } catch (error) {
        if (error.status !== 401 && epoch === sessionEpoch) setError("list-error", `${error.message} Vos moments seront actualisés au retour sur cet onglet.`);
      } finally {
        $("list-loading").hidden = true;
        refreshPending = null;
      }
    })();
    return refreshPending;
  }

  async function start() {
    $("retry").hidden = true;
    try {
      const session = await api("/api/session");
      protectedSpace = session.password_required;
      if (protectedSpace && !session.authenticated) { showLogin(); return; }
      authenticated = true;
      sessionEpoch += 1;
      $("boot").hidden = true;
      $("login-panel").hidden = true;
      $("workspace").hidden = false;
      $("logout").hidden = !protectedSpace;
      $("new-timer").hidden = false;
      await refreshTimers();
    } catch (error) {
      $("boot").querySelector("p").textContent = error.message;
      $("boot").querySelector(".spinner").hidden = true;
      $("retry").hidden = false;
    }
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
    try { await api("/api/logout", { method: "POST", body: "{}" }); showLogin(); setError("login-error"); }
    catch (error) { if (error.status !== 401) setError("list-error", error.message); }
    finally { $("logout").disabled = false; }
  });

  function openCreate() {
    if (!authenticated) return;
    $("create-dialog").showModal();
    $("title").focus();
  }

  $("new-timer").addEventListener("click", openCreate);
  $("add-timer").addEventListener("click", openCreate);
  $("create-close").addEventListener("click", () => {
    if (!$("create-form").querySelector("button[type=submit]").disabled) $("create-dialog").close();
  });
  $("create-dialog").addEventListener("cancel", (event) => {
    if ($("create-form").querySelector("button[type=submit]").disabled) event.preventDefault();
  });

  $("create-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector("button[type=submit]");
    if (button.disabled) return;
    setError("create-error");
    const data = Object.fromEntries(new FormData(form));
    data.title = data.title.trim();
    let total = 0;
    for (const key of ["years", "months", "days", "hours", "minutes"]) { data[key] = Number(data[key]); total += data[key]; }
    if (!data.title) { setError("create-error", "Donnez un nom à ce moment."); $("title").focus(); return; }
    if (!total) { setError("create-error", "Choisissez une durée supérieure à zéro."); $("minutes").focus(); return; }
    button.disabled = true;
    $("create-close").disabled = true;
    const epoch = sessionEpoch;
    try {
      const result = await api("/api/timers", { method: "POST", body: JSON.stringify(data) });
      if (!authenticated || epoch !== sessionEpoch) return;
      if (refreshPending) await refreshPending;
      if (!authenticated || epoch !== sessionEpoch) return;
      timers = [result.timer, ...timers.filter((timer) => timer.id !== result.timer.id)];
      form.reset();
      renderCards();
      $("timers").prepend(cards.get(result.timer.id).element);
      $("create-dialog").close();
      announce(`${result.timer.title} a été créé.`);
    } catch (error) { setError("create-error", error.message); }
    finally { button.disabled = false; $("create-close").disabled = false; }
  });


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
      await api(`/api/timers/${encodeURIComponent(id)}`, { method: "DELETE", body: "{}" });
      if (refreshPending) await refreshPending;
      if (!authenticated || epoch !== sessionEpoch) return;
      timers = timers.filter((timer) => timer.id !== id);
      renderCards();
      $("delete-dialog").close();
      $("new-timer").focus();
      announce("Le moment a été supprimé.");
    } catch (error) { setError("delete-error", error.message); }
    finally { $("delete-confirm").disabled = false; $("delete-cancel").disabled = false; }
  });
  $("delete-dialog").addEventListener("cancel", (event) => { if ($("delete-confirm").disabled) event.preventDefault(); });
  $("retry").addEventListener("click", start);
  $("start-first").addEventListener("click", openCreate);
  document.addEventListener("visibilitychange", () => { if (!document.hidden && authenticated) { tick(); refreshTimers(); } });
  window.addEventListener("online", () => { if (authenticated) refreshTimers(); });
  setInterval(tick, 1000);
  start();
})();
