const day = 86400000;
const week = 7 * day;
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
  return 1440 - life.sleep_minutes - life.eating_minutes - life.hygiene_minutes;
}

export function lifeDeadline(life) {
  // Use the actual interval between birthdays for any fractional year.
  const budget = life.lifespan * dailyMinutes(life);
  const years = Math.floor(budget / 1440);
  const end = birthday(life.birth_date, years);
  const fraction = budget % 1440;
  if (fraction) {
    const interval = birthday(life.birth_date, years + 1) - end;
    end.setTime(end.getTime() + interval * fraction / 1440);
  }
  return end;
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

// A row starts on the birthday. The 52nd cell includes the extra day or two.
function currentCell(birthDate, now) {
  let age = new Date(now).getUTCFullYear() - new Date(birthDate).getUTCFullYear();
  if (birthday(birthDate, age) > now) age--;
  const elapsed = now - birthday(birthDate, age);
  return age * 52 + Math.min(51, Math.floor(elapsed / week));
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
  const deductions = [["Sommeil", life.sleep_minutes], ["Repas", life.eating_minutes], ["Hygiène", life.hygiene_minutes]];
  element.querySelector(".life-deductions").textContent = deductions.filter(([, value]) => value)
    .map(([label, value]) => `${label} ${formatMinutes(value)}`).join(" · ");
  const cells = available ? currentCell(life.birth_date, end - 1) + 1 : 0;
  const grid = element.querySelector(".life-grid");
  grid.hidden = !cells;
  grid.style.setProperty("--life-rows", Math.ceil(cells / 52));

  let current;
  let lastDay;
  const draw = () => drawWeeks(canvas, cells, current);
  const observer = new ResizeObserver(draw);
  if (cells) observer.observe(canvas);
  function update(now) {
    const finished = now >= end;
    const today = finished ? Infinity : Math.floor(now / day);
    if (!cells || lastDay === today) return;
    lastDay = today;
    const cell = finished ? cells : currentCell(life.birth_date, now);
    if (cell === current) return;
    current = cell;
    position.textContent = finished ? "Horizon atteint" : `${Math.floor(cell / 52)} ans · Semaine ${cell % 52 + 1}`;
    draw();
  }
  return { element, end, update, disconnect: () => observer.disconnect() };
}
