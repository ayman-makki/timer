const day = 86400000;
const dateFormat = new Intl.DateTimeFormat("fr-FR", { dateStyle: "long", timeZone: "UTC" });
const yearFormat = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 3 });

function birthday(birthDate, age) {
  const date = new Date(birthDate);
  const month = date.getUTCMonth();
  date.setUTCFullYear(date.getUTCFullYear() + age);
  // February 29 falls on February 28 in non-leap years, as on the server.
  if (date.getUTCMonth() !== month) date.setUTCDate(0);
  return date;
}

export function dailyMinutes(life) {
  return 1440 - life.sleep_minutes - life.eating_minutes - life.hygiene_minutes - (life.screen_minutes ?? 0);
}

export function lifeDeadline(life) {
  return birthday(life.birth_date, life.lifespan);
}

export function availableLifetime(life) {
  const years = life.lifespan * dailyMinutes(life) / 1440;
  return `${yearFormat.format(years)} ${years === 1 ? "an disponible" : "ans disponibles"} au total`;
}

export function formatMinutes(minutes) {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (!hours) return `${rest} min`;
  return rest ? `${hours} h ${String(rest).padStart(2, "0")}` : `${hours} h`;
}

// Interpolate between birthdays so the year totals are exact on anniversaries.
function ageInYears(birthDate, now) {
  let age = new Date(now).getUTCFullYear() - new Date(birthDate).getUTCFullYear();
  if (birthday(birthDate, age) > now) age--;
  const start = birthday(birthDate, age).getTime();
  return age + (now - start) / (birthday(birthDate, age + 1) - start);
}

function yearCount(years) {
  return `${yearFormat.format(years)} ${years === 1 ? "an" : "ans"}`;
}

function drawWeeks(canvas, cells, current) {
  const years = Math.ceil(cells / 52);
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!width || !height) return;
  const scale = window.devicePixelRatio;
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext("2d");
  ctx.scale(scale, scale);
  const style = getComputedStyle(canvas);
  const past = style.getPropertyValue("--past");
  const present = style.getPropertyValue("--present");
  const free = style.getPropertyValue("--free");

  // Fit consecutive blocks of years side by side on wide cards, one on phones.
  const blocks = Math.max(1, Math.round(Math.sqrt(width * years / (height * 58))));
  const rows = Math.ceil(years / blocks);
  const pitch = Math.min(width / (blocks * 58), (height - 10) / (rows + Math.floor((rows - 1) / 5) * .45));
  const size = pitch * .78;
  const left = (width - blocks * 58 * pitch) / 2;
  const top = (height - (rows + Math.floor((rows - 1) / 5) * .45) * pitch) / 2;
  ctx.font = `${Math.min(16, Math.max(9, pitch * 1.45))}px sans-serif`;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (let age = 0; age < years; age++) {
    const row = age % rows;
    const x0 = left + (Math.floor(age / rows) * 58 + 4) * pitch;
    const y = top + (row + Math.floor(row / 5) * .45) * pitch;
    if (row % 5 === 0) {
      ctx.fillStyle = style.color;
      ctx.fillText(age, x0 - pitch * .8, y + size / 2, 3 * pitch);
    }
    for (let column = 0; column < 52; column++) {
      const cell = age * 52 + column;
      const x = x0 + (column + Math.floor(column / 13) * .45) * pitch;
      if (cell >= cells) break;
      ctx.fillStyle = cell === current ? present : cell < current ? past : free;
      ctx.fillRect(x, y, size, size);
    }
  }
}

export function createLifeView(life, clock) {
  // Derive this from the inputs even for offline snapshots saved before deductions changed.
  const end = lifeDeadline(life).getTime();
  const available = dailyMinutes(life);
  const element = document.getElementById("life-view").content.firstElementChild.cloneNode(true);
  const canvas = element.querySelector("canvas");
  const position = element.querySelector(".life-position");
  element.querySelector(".eyebrow").after(clock);
  element.querySelector(".life-horizon").textContent = `${availableLifetime(life)} · ${dateFormat.format(end)}`;
  element.querySelector(".life-daily").textContent = `${formatMinutes(available)} disponibles par jour`;
  const deductions = [
    ["Sommeil", life.sleep_minutes], ["Repas", life.eating_minutes],
    ["Hygiène", life.hygiene_minutes], ["Écrans", life.screen_minutes],
  ];
  element.querySelector(".life-deductions").textContent = deductions.filter(([, value]) => value)
    .map(([label, value]) => `${label} ${formatMinutes(value)}`).join(" · ");
  const cells = Math.ceil(life.lifespan * available * 52 / 1440);
  const grid = element.querySelector(".life-grid");
  grid.hidden = !cells;
  grid.style.setProperty("--life-rows", Math.ceil(cells / 52));

  let current;
  let lastDay;
  const draw = () => drawWeeks(canvas, cells, current);
  const observer = new ResizeObserver(draw);
  if (cells) observer.observe(canvas);
  function updateGrid(now) {
    const today = Math.floor(now / day);
    if (!cells || lastDay === today) return;
    lastDay = today;
    const age = now >= end ? life.lifespan : ageInYears(life.birth_date, today * day);
    const used = age * available / 1440;
    const left = (life.lifespan - age) * available / 1440;
    position.textContent = now >= end ? "Horizon atteint"
      : `Écoulé : ${yearCount(used)} · Restant : ${yearCount(left)}`;
    const cell = now >= end ? cells : Math.floor(used * 52);
    if (cell === current) return;
    current = cell;
    draw();
  }

  function remainingSeconds(now) {
    return Math.max(0, end - now) * available / 1440 / 1000;
  }

  return { element, remainingSeconds, updateGrid, disconnect: () => observer.disconnect() };
}
