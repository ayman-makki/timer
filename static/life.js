const day = 86400000;
const week = 7 * day;
const dateFormat = new Intl.DateTimeFormat("fr-FR", { dateStyle: "long", timeZone: "UTC" });
const numberFormat = new Intl.NumberFormat("fr-FR");

export function birthday(birthDate, age) {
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

function drawWeeks(canvas, years, current, share) {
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
  const reserved = style.getPropertyValue("--reserved");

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
      if (cell <= current) {
        ctx.fillStyle = cell === current ? present : past;
        ctx.fillRect(x, y, size, size);
      } else {
        ctx.fillStyle = reserved;
        ctx.fillRect(x, y, size, size);
        ctx.fillStyle = free;
        ctx.fillRect(x, y + size * (1 - share), size, size * share);
      }
    }
  }
}

export function createLifeView(timer) {
  const { life } = timer;
  const end = Date.parse(timer.ends_at);
  const available = dailyMinutes(life);
  const element = document.getElementById("life-view").content.firstElementChild.cloneNode(true);
  const canvas = element.querySelector("canvas");
  const weeks = element.querySelector(".life-weeks");
  const remainder = element.querySelector(".life-remainder");
  const position = element.querySelector(".life-position");
  element.querySelector(".life-horizon").textContent = `Horizon : ${life.lifespan} ans · ${dateFormat.format(end)}`;
  element.querySelector(".life-daily").textContent = `${formatMinutes(available)} disponibles par jour`;
  const deductions = [["Sommeil", life.sleep_minutes], ["Repas", life.eating_minutes], ["Hygiène", life.hygiene_minutes]];
  element.querySelector(".life-deductions").textContent = deductions.filter(([, value]) => value)
    .map(([label, value]) => `${label} ${formatMinutes(value)}`).join(" · ");
  element.querySelector(".reserved-key").hidden = available === 1440;
  element.querySelector(".free-key").hidden = available === 0;

  let current;
  let lastDay;
  let lastSecond;
  const draw = () => drawWeeks(canvas, life.lifespan, current, available / 1440);
  const observer = new ResizeObserver(draw);
  observer.observe(canvas);
  function update(now) {
    // Scale the exact remaining interval, not the birthday or the number of grid cells.
    const seconds = Math.floor(Math.max(0, end - now) * available / 1440 / 1000);
    if (lastSecond !== seconds) {
      const count = Math.floor(seconds / 604800);
      if (Math.floor(lastSecond / 604800) !== count) weeks.textContent = numberFormat.format(count);
      const days = Math.floor(seconds / 86400) % 7;
      const clock = [Math.floor(seconds / 3600) % 24, Math.floor(seconds / 60) % 60, seconds % 60]
        .map((n) => String(n).padStart(2, "0")).join(":");
      remainder.textContent = `+ ${days} j ${clock}`;
      lastSecond = seconds;
    }
    const today = Math.floor(now / day);
    if (lastDay === today) return;
    lastDay = today;
    const cell = currentCell(life.birth_date, now);
    if (cell === current) return;
    current = cell;
    position.textContent = now >= end ? "Horizon atteint" : `${Math.floor(cell / 52)} ans · Semaine ${cell % 52 + 1}`;
    draw();
  }
  return { element, update, disconnect: () => observer.disconnect() };
}
