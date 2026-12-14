/* Mini App и веб-панель парсера: плитки источников, подписки, формы, лента находок. Без сборки, чистый JS.
   Внутри Telegram вход по подписи initData, в обычном браузере по cookie после ссылки от бота (/panel). */
(() => {
  // telegram-web-app.js создаёт объект и в браузере, но initData есть только внутри Telegram
  const tg = window.Telegram?.WebApp?.initData ? window.Telegram.WebApp : null;
  const WEB = !tg;
  document.body.classList.toggle("web", WEB);
  tg?.ready();
  tg?.expand();
  const $view = document.getElementById("view");
  const $title = document.getElementById("title");
  const $sub = document.getElementById("subtitle");
  let META = null;

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const money = (v) => (v == null ? "—" : v === 0 ? "Бесплатно" : `${Math.round(v).toLocaleString("ru-RU")} ₸`);
  const haptic = (t = "light") => tg?.HapticFeedback?.impactOccurred?.(t);
  const ok = () => tg?.HapticFeedback?.notificationOccurred?.("success");
  const src = (k) => META.sources.find((s) => s.key === k) || { emoji: "•", name: k };

  function toast(msg) {
    const t = document.getElementById("toast");
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(t._h);
    t._h = setTimeout(() => t.classList.remove("show"), 2200);
  }

  class NeedLogin extends Error {}

  async function api(path, opts = {}) {
    const headers = { "Content-Type": "application/json", ...(opts.headers || {}) };
    if (tg) headers["X-Telegram-Init-Data"] = tg.initData;
    const res = await fetch(`/api${path}`, { ...opts, headers, credentials: "same-origin", body: opts.body ? JSON.stringify(opts.body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && WEB) throw new NeedLogin(data.error || "Нужен вход");
    if (!res.ok) throw new Error(data.error || `Ошибка ${res.status}`);
    return data;
  }

  async function loginView() {
    setHeader("Веб-панель", "Подписки и находки бота в браузере");
    document.body.classList.add("guest");
    let bot = null;
    try { bot = (await (await fetch("/api/public")).json()).bot; } catch {}
    const link = bot ? `https://t.me/${encodeURIComponent(bot)}?start=panel` : null;
    $view.innerHTML = `
      <div class="login__box">
        <div class="login__emoji">🔐</div>
        <h1>Вход через бота</h1>
        <p>Панель личная. Отправь боту команду <b>/panel</b>, он пришлёт одноразовую ссылку для входа. Ссылка действует 15 минут, вход держится 30 дней.</p>
        ${link ? `<a class="btn btn--green" href="${esc(link)}" target="_blank" rel="noopener">Получить ссылку в Telegram</a>` : ""}
      </div>`;
  }

  function ago(ts) {
    if (!ts) return "ещё не проверял";
    const d = Date.now() / 1000 - ts;
    if (d < 90) return "только что";
    if (d < 3600) return `${Math.floor(d / 60)} мин назад`;
    if (d < 86400) return `${Math.floor(d / 3600)} ч назад`;
    return `${Math.floor(d / 86400)} дн назад`;
  }

  function setHeader(title, sub) {
    $title.textContent = title;
    $sub.textContent = sub || "";
  }

  function hideMain() {
    tg?.MainButton?.hide();
    tg?.MainButton?.offClick?.(mainHandler);
  }
  let mainHandler = null;
  function showMain(text, fn) {
    if (!tg?.MainButton) return;
    tg.MainButton.offClick?.(mainHandler);
    mainHandler = fn;
    tg.MainButton.setParams({ text, is_visible: true, color: tg.themeParams.button_color || "#3390ec" });
    tg.MainButton.onClick(mainHandler);
  }
  function back(show) {
    if (!tg?.BackButton) return;
    show ? tg.BackButton.show() : tg.BackButton.hide();
  }
  tg?.BackButton?.onClick(() => history.length > 1 ? history.back() : (location.hash = "#home"));

  // ---------- экраны ----------
  async function home() {
    setHeader(`Привет, ${tg?.initDataUnsafe?.user?.first_name || META.user?.name || "друг"} 👋`, "Выбери, что искать. Отбор делает ИИ.");
    const st = await api("/stats");
    const tiles = META.sources.map((s) => `
      <div class="tile g-${esc(s.key)} ${s.enabled ? "" : "tile--off"}" data-new="${esc(s.key)}">
        ${s.enabled ? "" : '<div class="tile__lock">🔒</div>'}
        <div class="tile__emoji">${esc(s.emoji)}</div>
        <div><div class="tile__name">${esc(s.name)}</div><div class="tile__about">${esc(s.about)}</div></div>
      </div>`).join("");
    $view.innerHTML = `
      <div class="stats">
        <div class="stat"><b>${st.active}</b><span>активных подписок</span></div>
        <div class="stat"><b>${st.today}</b><span>находок за сутки</span></div>
        <div class="stat"><b>${st.saved}</b><span>в избранном</span></div>
      </div>
      <div class="section">Новая подписка</div>
      <div class="tiles">${tiles}</div>
      ${META.groq ? "" : '<div class="card" style="margin-top:12px">🤖 Groq не подключён: фильтр работает только по словам. Впиши GROQ_API_KEY в настройках.</div>'}`;
    $view.querySelectorAll("[data-new]").forEach((el) =>
      el.addEventListener("click", () => {
        haptic();
        const s = src(el.dataset.new);
        if (!s.enabled) return tg?.showAlert ? tg.showAlert(`Пока выключен: ${s.why}`) : toast(s.why);
        location.hash = `#new/${s.key}`;
      }));
  }

  async function subs() {
    setHeader("Подписки", "Включай, выключай и меняй условия");
    const list = await api("/subs");
    if (!list.length) {
      $view.innerHTML = `<div class="empty"><b>📭</b>Подписок пока нет.<div class="btns"><button class="btn btn--green" onclick="location.hash='#home'">➕ Создать</button></div></div>`;
      return;
    }
    $view.innerHTML = list.map((s) => `
      <div class="card">
        <div class="row">
          <div class="emoji">${esc(src(s.source).emoji)}</div>
          <div class="row__main" data-open="${s.id}">
            <div class="row__title">${esc(s.title)}</div>
            <div class="row__hint">каждые ${s.interval_min} мин · ${ago(s.last_run)}</div>
            ${s.last_status ? `<div class="row__hint">${esc(s.last_status)}</div>` : ""}
          </div>
          <label class="switch"><input type="checkbox" data-toggle="${s.id}" ${s.active ? "checked" : ""}><span></span></label>
        </div>
      </div>`).join("") + `<div class="btns"><button class="btn btn--green" onclick="location.hash='#home'">➕ Новая подписка</button></div>`;
    $view.querySelectorAll("[data-open]").forEach((el) => el.addEventListener("click", () => (location.hash = `#sub/${el.dataset.open}`)));
    $view.querySelectorAll("[data-toggle]").forEach((el) =>
      el.addEventListener("change", async () => {
        haptic();
        try {
          await api(`/subs/${el.dataset.toggle}`, { method: "PATCH", body: { active: el.checked } });
          toast(el.checked ? "▶️ Включена" : "⏸ На паузе");
        } catch (e) { toast(e.message); el.checked = !el.checked; }
      }));
  }

  function fieldHtml(f, v) {
    const id = `f_${f.key}`;
    const hint = f.hint ? `<div class="hint">${esc(f.hint)}</div>` : "";
    switch (f.type) {
      case "bool":
        return `<div class="field"><div class="toggle-row"><span>${esc(f.label)}</span><label class="switch"><input type="checkbox" id="${id}" ${v ? "checked" : ""}><span></span></label></div></div>`;
      case "choice":
        return `<div class="field"><label>${esc(f.label)}</label><div class="chips" data-choice="${esc(f.key)}">${Object.entries(f.options)
          .map(([k, l]) => `<div class="chip ${String(v ?? "") === k ? "chip--on" : ""}" data-v="${esc(k)}">${esc(l)}</div>`).join("")}</div></div>`;
      case "multi": {
        const set = new Set((v || []).map(String));
        return `<div class="field"><label>${esc(f.label)}</label><div class="chips" data-multi="${esc(f.key)}">${Object.entries(f.options)
          .map(([k, l]) => `<div class="chip ${set.has(k) ? "chip--on" : ""}" data-v="${esc(k)}">${esc(l)}</div>`).join("")}</div></div>`;
      }
      case "textarea":
        return `<div class="field"><label>${esc(f.label)}</label><textarea id="${id}">${esc(v || "")}</textarea>${hint}</div>`;
      case "list":
        return `<div class="field"><label>${esc(f.label)}</label><textarea id="${id}" placeholder="через запятую">${esc((v || []).join(", "))}</textarea>${hint}</div>`;
      case "number":
        return `<div class="field"><label>${esc(f.label)}</label><input type="number" inputmode="numeric" id="${id}" value="${v ?? ""}">${hint}</div>`;
      default:
        return `<div class="field"><label>${esc(f.label)}</label><input type="${f.type === "url" ? "url" : "text"}" id="${id}" value="${esc(v || "")}" placeholder="${esc(f.hint || "")}"></div>`;
    }
  }

  function readForm(fields) {
    const p = {};
    for (const f of fields) {
      const el = document.getElementById(`f_${f.key}`);
      if (f.type === "bool") p[f.key] = !!el?.checked;
      else if (f.type === "choice") p[f.key] = $view.querySelector(`[data-choice="${f.key}"] .chip--on`)?.dataset.v ?? "";
      else if (f.type === "multi") p[f.key] = [...$view.querySelectorAll(`[data-multi="${f.key}"] .chip--on`)].map((c) => c.dataset.v);
      else if (f.type === "list") p[f.key] = (el?.value || "").split(",").map((x) => x.trim()).filter(Boolean);
      else if (f.type === "number") p[f.key] = el?.value === "" ? null : Number(el.value);
      else p[f.key] = el?.value ?? "";
    }
    return p;
  }

  function bindChips() {
    $view.querySelectorAll("[data-choice]").forEach((g) => g.querySelectorAll(".chip").forEach((c) =>
      c.addEventListener("click", () => { haptic(); g.querySelectorAll(".chip").forEach((x) => x.classList.remove("chip--on")); c.classList.add("chip--on"); })));
    $view.querySelectorAll("[data-multi]").forEach((g) => g.querySelectorAll(".chip").forEach((c) =>
      c.addEventListener("click", () => { haptic(); c.classList.toggle("chip--on"); })));
  }

  const INTERVALS = [5, 10, 15, 30, 60, 180];
  function intervalHtml(cur) {
    return `<div class="field"><label>Как часто проверять</label><div class="chips" data-choice="__interval">${INTERVALS
      .map((m) => `<div class="chip ${m === cur ? "chip--on" : ""}" data-v="${m}">${m < 60 ? `${m} мин` : `${m / 60} ч`}</div>`).join("")}</div></div>`;
  }

  async function form(sourceKey, sub) {
    const s = src(sourceKey);
    const values = sub ? sub.params : { ...s.defaults };
    setHeader(`${s.emoji} ${sub ? "Изменить" : "Новая"}: ${s.name}`, s.about);
    back(true);
    $view.innerHTML = `
      <div class="field"><label>Название</label><input type="text" id="f___title" value="${esc(sub ? sub.title : s.name)}"></div>
      ${s.fields.map((f) => fieldHtml(f, values[f.key])).join("")}
      ${intervalHtml(sub ? sub.interval_min : META.default_interval)}
      ${sub ? `<div class="btns"><button class="btn btn--primary" id="checkNow">🔍 Проверить сейчас</button><button class="btn btn--red" id="del">🗑 Удалить</button></div>` : ""}`;
    bindChips();
    const save = async () => {
      const body = {
        title: document.getElementById("f___title").value,
        params: readForm(s.fields),
        interval_min: Number($view.querySelector('[data-choice="__interval"] .chip--on')?.dataset.v || META.default_interval),
      };
      tg?.MainButton?.showProgress?.();
      try {
        if (sub) await api(`/subs/${sub.id}`, { method: "PATCH", body });
        else await api("/subs", { method: "POST", body: { ...body, source: sourceKey } });
        ok();
        toast(sub ? "✅ Сохранено" : "🎉 Подписка создана, первые находки придут в чат");
        location.hash = "#subs";
      } catch (e) { toast(e.message); }
      finally { tg?.MainButton?.hideProgress?.(); }
    };
    showMain(sub ? "Сохранить" : "Создать подписку", save);
    if (!tg?.MainButton) $view.insertAdjacentHTML("beforeend", `<div class="btns"><button class="btn btn--green" id="saveBtn">Сохранить</button></div>`), document.getElementById("saveBtn").onclick = save;
    if (sub) {
      document.getElementById("checkNow").onclick = async () => {
        haptic("medium");
        toast("🔍 Проверяю…");
        try { const r = await api(`/subs/${sub.id}/check`, { method: "POST" }); toast(r.sent ? `Прислал ${r.sent} в чат` : r.status); }
        catch (e) { toast(e.message); }
      };
      document.getElementById("del").onclick = () => {
        const go = async () => { await api(`/subs/${sub.id}`, { method: "DELETE" }); ok(); toast("🗑 Удалена"); location.hash = "#subs"; };
        tg?.showConfirm ? tg.showConfirm(`Удалить «${sub.title}»?`, (yes) => yes && go()) : confirm("Удалить?") && go();
      };
    }
  }

  async function feed() {
    setHeader("Находки", "Последнее, что я присылал");
    const items = await api("/feed");
    if (!items.length) { $view.innerHTML = `<div class="empty"><b>📬</b>Пока пусто. Находки появятся здесь и в чате.</div>`; return; }
    $view.innerHTML = items.map((it) => `
      <div class="card"><div class="item">
        <div class="emoji">${esc(src(it.source).emoji)}</div>
        <a class="row__main" href="${esc(it.url)}" data-link="${esc(it.url)}">
          <div class="row__title">${esc(it.title)}</div>
          <div class="row__hint"><span class="item__price">${money(it.price)}</span> · ${ago(it.ts)}${it.feedback === -1 ? " · 👎" : it.feedback === 1 ? " · 👍" : ""}</div>
        </a>
        <button class="item__star" data-star="${it.id}" data-on="${it.saved ? 1 : 0}">${it.saved ? "⭐" : "☆"}</button>
      </div></div>`).join("");
    $view.querySelectorAll("[data-link]").forEach((a) => {
      if (WEB) { a.target = "_blank"; a.rel = "noopener noreferrer"; }
      a.addEventListener("click", (e) => {
        if (tg?.openLink && /^https:\/\//.test(a.dataset.link)) { e.preventDefault(); tg.openLink(a.dataset.link); }
      });
    });
    $view.querySelectorAll("[data-star]").forEach((b) => b.addEventListener("click", async () => {
      haptic();
      const on = b.dataset.on !== "1";
      try { await api(`/sent/${b.dataset.star}/save`, { method: "POST", body: { saved: on } }); b.dataset.on = on ? "1" : "0"; b.textContent = on ? "⭐" : "☆"; }
      catch (e) { toast(e.message); }
    }));
  }

  async function settingsView() {
    setHeader("Настройки", "Уведомления и источники");
    const u = META.user;
    $view.innerHTML = `
      <div class="field"><div class="toggle-row"><span>🌙 Ночью (23:00–08:00) без звука</span><label class="switch"><input type="checkbox" id="quiet" ${u.quiet ? "checked" : ""}><span></span></label></div></div>
      <div class="field"><div class="toggle-row"><span>🔔 Уведомления включены</span><label class="switch"><input type="checkbox" id="notif" ${u.paused ? "" : "checked"}><span></span></label></div></div>
      <div class="section">Источники</div>
      ${META.sources.map((s) => `<div class="card"><div class="row"><div class="emoji">${esc(s.emoji)}</div><div class="row__main"><div class="row__title">${esc(s.name)}</div>${s.enabled ? "" : `<div class="row__hint">${esc(s.why)}</div>`}</div><span class="badge ${s.enabled ? "badge--ok" : "badge--off"}">${s.enabled ? "работает" : "выключен"}</span></div></div>`).join("")}
      <div class="card">🤖 Groq: ${META.groq ? '<span class="badge badge--ok">подключён</span>' : '<span class="badge badge--off">нет ключа</span>'}</div>
      ${WEB ? '<div class="btns"><button class="btn btn--red" id="logout">Выйти на всех устройствах</button></div>' : ""}`;
    document.getElementById("logout")?.addEventListener("click", async () => {
      if (!confirm("Выйти из веб-панели во всех браузерах?")) return;
      try { await api("/logout", { method: "POST" }); } catch {}
      META = null;
      location.hash = "#home";
      route();
    });
    const patch = async (body) => { try { META.user = await api("/user", { method: "PATCH", body }); toast("Сохранено"); } catch (e) { toast(e.message); } };
    document.getElementById("quiet").onchange = (e) => patch({ quiet: e.target.checked });
    document.getElementById("notif").onchange = (e) => patch({ paused: !e.target.checked });
  }

  // ---------- роутер ----------
  async function route() {
    hideMain();
    back(false);
    const [name, arg] = (location.hash.slice(1) || "home").split("/");
    document.querySelectorAll(".tabs a").forEach((a) => a.classList.toggle("on", a.dataset.tab === (name === "sub" ? "subs" : name === "new" ? "home" : name)));
    $view.innerHTML = '<div class="loader"></div>';
    try {
      if (!META) META = await api("/meta");
      if (name === "subs") await subs();
      else if (name === "feed") await feed();
      else if (name === "settings") await settingsView();
      else if (name === "new" && arg) await form(arg, null);
      else if (name === "sub" && arg) {
        const list = await api("/subs");
        const s = list.find((x) => String(x.id) === arg);
        s ? await form(s.source, s) : (location.hash = "#subs");
      } else await home();
      document.body.classList.remove("guest");
    } catch (e) {
      if (e instanceof NeedLogin) await loginView();
      else $view.innerHTML = `<div class="empty"><b>🔒</b>${esc(e.message)}</div>`;
    }
    window.scrollTo(0, 0);
  }
  window.addEventListener("hashchange", route);
  route();
})();
