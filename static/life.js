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

const monthsPerYear = 12;

function drawMonths(canvas, years, activities, current) {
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
  let activity = 0;
  let color;

  // Keep five-year groups intact and fit as many side by side as readability allows.
  const groups = Math.ceil(years / 5);
  const quarterGap = .4;
  const groupGap = .7;
  const blockWidth = 4 + monthsPerYear + 3 * quarterGap + 1;
  let blocks = 1;
  let pitch = 0;
  let gridHeight = 0;
  for (let count = 1; count <= groups; count++) {
    const maxGroups = Math.ceil(groups / count);
    const rows = Math.min(years, maxGroups * 5);
    const units = rows + (maxGroups - 1) * groupGap;
    const fit = Math.min(width / (count * blockWidth), (height - 6) / units);
    if (fit > pitch) {
      blocks = count;
      pitch = fit;
      gridHeight = units * pitch;
    }
  }
  if (!pitch) return;
  const size = pitch * .72;
  const left = (width - blocks * blockWidth * pitch) / 2;
  const top = (height - gridHeight) / 2;
  ctx.font = `${Math.min(18, Math.max(10, pitch))}px system-ui`;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  let column = 0;
  let start = 0;
  for (let age = 0; age < years; age++) {
    if (age === Math.floor((column + 1) * groups / blocks) * 5) {
      column++;
      start = age;
    }
    const row = age - start;
    const x0 = left + (column * blockWidth + 4) * pitch;
    const y = top + (row + Math.floor(row / 5) * groupGap) * pitch;
    if (row % 5 === 0) {
      ctx.fillStyle = style.color;
      ctx.fillText(age, x0 - pitch * .8, y + size / 2, 3 * pitch);
    }
    for (let month = 0; month < monthsPerYear; month++) {
      const cell = age * monthsPerYear + month;
      const x = x0 + (month + Math.floor(month / 3) * quarterGap) * pitch;
      if (activity < activities.length) {
        const block = activities[activity];
        if (cell === block.start) color = style.getPropertyValue(block.color);
        ctx.fillStyle = color;
        if (cell + 1 === block.end) activity++;
      } else {
        ctx.fillStyle = cell === current ? present : cell < current ? past : free;
      }
      ctx.beginPath();
      ctx.roundRect(x, y, size, size, size * .2);
      ctx.fill();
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
  const deductions = element.querySelector(".life-deductions");
  const activities = [
    { label: "Sommeil", minutes: life.sleep_minutes, color: "--sleep" },
    { label: "Repas", minutes: life.eating_minutes, color: "--eating" },
    { label: "Hygiène", minutes: life.hygiene_minutes, color: "--hygiene" },
    { label: "Écrans", minutes: life.screen_minutes, color: "--screen" },
  ].filter((block) => block.minutes);
  const cells = life.lifespan * monthsPerYear;
  let minutes = 0;
  let offset = 0;
  for (const [index, block] of activities.entries()) {
    const label = document.createElement("span");
    label.style.color = `var(${block.color})`;
    label.textContent = `${block.label} ${formatMinutes(block.minutes)}`;
    deductions.append(label);

    // Round cumulative shares, reserving a cell for each nonempty share on short calendars.
    minutes += block.minutes;
    const reserve = activities.length - index - 1 + (available > 0 ? 1 : 0);
    block.start = offset;
    block.end = Math.min(cells - reserve, Math.max(offset + 1, Math.floor(cells * minutes / 1440)));
    offset = block.end;
  }
  element.querySelector(".life-grid").style.setProperty("--life-rows", life.lifespan);

  let current;
  let lastDay;
  const draw = () => drawMonths(canvas, life.lifespan, activities, current);
  const observer = new ResizeObserver(draw);
  observer.observe(canvas);
  function updateGrid(now) {
    const today = Math.floor(now / day);
    if (lastDay === today) return;
    lastDay = today;
    const age = now >= end ? life.lifespan : ageInYears(life.birth_date, today * day);
    const used = age * available / 1440;
    const left = (life.lifespan - age) * available / 1440;
    position.textContent = now >= end ? "Horizon atteint"
      : `Écoulé : ${yearCount(used)} · Restant : ${yearCount(left)}`;
    const cell = now >= end || !available ? cells : Math.min(cells - 1, offset + Math.floor(used * monthsPerYear));
    if (cell === current) return;
    current = cell;
    draw();
  }

  function remainingSeconds(now) {
    return Math.max(0, end - now) * available / 1440 / 1000;
  }

  return { element, remainingSeconds, updateGrid, disconnect: () => observer.disconnect() };
}
