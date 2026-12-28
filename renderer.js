const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const TABS = [["documentos", "Documentos"], ["inventario", "Inventário"], ["eventos", "Eventos"], ["exportacao", "Exportação WhatsApp"], ["agente", "Assistente IA"], ["defs", "Definições"]];
let S, tab = "documentos", chat = [], busy = false;
async function call(n, a) {
  let r;
  if (window.api) r = await window.api.call(n, a);
  else if (["addTemplate", "importData", "invImport"].includes(n)) {
    const file = await chooseFile(n === "addTemplate" ? ".pdf,application/pdf" : ".csv,.xlsx");
    if (!file) return false;
    const form = new FormData();
    form.set("action", n);
    form.set("file", file);
    const response = await fetch("/api/upload", { method: "POST", body: form });
    const result = await response.json();
    r = response.ok ? result : { __error: result.error || "Falha ao carregar o ficheiro." };
  } else {
    const response = await fetch("/api/call", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: n, args: a || {} })
    });
    const result = await response.json();
    if (response.status === 401) {
      window.location.replace("/login.html");
      throw new Error("A sessão expirou.");
    }
    r = response.ok ? result : { __error: result.error || "O pedido falhou." };
  }
  if (r && r.__error) { alert(r.__error); throw new Error(r.__error); }
  return r;
}
function chooseFile(accept) {
  return new Promise(resolve => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.addEventListener("change", () => resolve(input.files[0] || null), { once: true });
    input.addEventListener("cancel", () => resolve(null), { once: true });
    input.click();
  });
}
function downloadFile(id) {
  const link = document.createElement("a");
  link.href = `/api/download/${encodeURIComponent(id)}`;
  link.download = "";
  document.body.append(link);
  link.click();
  link.remove();
}
function downloadInventory() {
  const link = document.createElement("a");
  link.href = "/api/inventory.csv";
  link.download = "inventario.csv";
  document.body.append(link);
  link.click();
  link.remove();
}
async function refresh() { S = await call("state"); draw(); }
function draw() {
  $("#nav").innerHTML = TABS.map(([k, l]) => `<button data-tab="${k}" class="${k === tab ? "on" : ""}">${l}</button>`).join("") +
    (window.api ? "" : `<button data-act="logout" style="margin-left:auto">Sair</button>`);
  $("#main").innerHTML = ({ documentos, inventario, eventos, exportacao, agente, defs })[tab]();
  const c = $("#chat"); if (c) c.scrollTop = c.scrollHeight;
}
const modelos = () => `<div class="card"><button class="b" data-act="addTemplate">Adicionar PDF preenchível</button></div>` +
  (S.templates.map(t => `<div class="card"><b>${esc(t.name)}</b> <small>${t.fields.length} campos</small>
  <button class="b r" style="float:right" data-act="removeTemplate" data-id="${t.id}">Remover</button>
  <div class="muted">${t.fields.map(f => esc(f.name)).join(" · ") || "Sem campos de formulário"}</div></div>`).join("") || `<p class="muted">Adiciona um PDF com campos de formulário.</p>`);
const dados = () => {
  const d = S.dataset;
  let h = `<div class="card"><button class="b" data-act="importData">Importar CSV / Excel</button> <button class="b g" data-act="useInv">Usar inventário</button> <button class="b g" data-act="useEv">Usar eventos</button>
  ${d ? `<p><b>${esc(d.name)}</b> · ${d.count} linhas · colunas: ${d.columns.map(esc).join(", ")}</p>
  <div style="overflow:auto"><table><tr>${d.columns.map(c => `<th>${esc(c)}</th>`).join("")}</tr>${d.sample.map(r => `<tr>${d.columns.map(c => `<td>${esc(r[c])}</td>`).join("")}</tr>`).join("")}</table></div>` : `<p class="muted">Precisas de uma coluna com o nome do grupo (por defeito «${esc(S.settings.groupColumn)}»).</p>`}</div>`;
  if (d) h += S.templates.map(t => `<div class="card"><b>${esc(t.name)}</b>
    <div class="row"><button class="b g" data-act="autoMap" data-id="${t.id}">Mapear automaticamente</button><button class="b" data-act="generate" data-id="${t.id}">Gerar ${d.count} documentos</button></div>
    <table>${t.fields.map(f => `<tr><td>${esc(f.name)} <small>${esc(f.type.replace("PDF", ""))}</small></td><td><select data-map="${t.id}" data-field="${esc(f.name)}"><option value="">—</option>${d.columns.map(c => `<option ${((S.mapping[t.id] || {})[f.name] === c) ? "selected" : ""}>${esc(c)}</option>`).join("")}</select></td></tr>`).join("")}</table></div>`).join("");
  return h;
};
const fila = () => {
  const c = k => S.queue.filter(q => q.status === k).length;
  return `<div class="card"><div class="row"><button class="b" data-act="openWhatsApp">Abrir WhatsApp Desktop</button><button class="b g" data-act="clearQueue">Limpar fila</button>
  <span>${c("pendente")} pendentes · ${c("enviado")} enviados · ${c("ignorado")} ignorados</span></div>
  <p class="muted">Para cada grupo: 1) Copiar ficheiro → cola na conversa. 2) Copiar legenda → cola na legenda. Envia e marca ✓.</p></div>` +
  `<div class="card"><table>${S.queue.map(q => `<tr><td><b>${esc(q.group)}</b><br><small>${esc(q.file.split(/[\\/]/).pop())}</small></td>
  <td><input style="width:100%" data-cap="${q.id}" value="${esc(q.caption)}"></td><td><span class="tag ${q.status}">${q.status}</span></td>
  <td><div class="row"><button class="b" data-act="copyFile" data-id="${q.id}">1 Ficheiro</button><button class="b" data-act="copyCaption" data-id="${q.id}">2 Legenda</button>
  <button class="b g" data-act="reveal" data-id="${q.id}">Mostrar</button><button class="b" data-act="mark" data-id="${q.id}" data-st="enviado">✓</button><button class="b g" data-act="mark" data-id="${q.id}" data-st="ignorado">Ignorar</button></div></td></tr>`).join("") || `<tr><td class="muted">Fila vazia.</td></tr>`}</table></div>`;
};
const agente = () => `<div class="card"><div id="chat" style="height:420px;overflow:auto">${chat.map(m => `<div class="msg ${m.r}">${esc(m.t)}</div>`).join("") ||
  `<small>${window.api ? `Ex.: «Mapeia os campos do modelo e gera os documentos com a legenda "Olá {grupo}, segue o documento"».` : "Pede sugestões sobre organização logística; o assistente web não altera os dados."}</small>`}</div>
  <div class="row"><input id="ci" style="flex:1" placeholder="Escreve ao assistente…"><button class="b" data-act="send" ${busy ? "disabled" : ""}>${busy ? "…" : "Enviar"}</button><button class="b g" data-act="resetAgent">Nova conversa</button></div>
  <small>${S.hasKey ? "" : window.api ? "⚠ Define a chave da API em Definições. " : "⚠ O assistente não está configurado no servidor. "}
  ${window.api ? "O assistente não envia nada: só prepara." : "O assistente web dá sugestões e não altera os dados."}</small></div>`;
const defs = () => { const s = S.settings; return `<div class="card">
  <div class="row"><label>Coluna do grupo <input id="s_gc" value="${esc(s.groupColumn)}"></label></div>
  <div class="row"><label style="flex:1">Legenda por defeito (use {coluna})<br><input id="s_cap" style="width:100%" value="${esc(s.captionTemplate)}"></label></div>
  <div class="row"><label><input type="checkbox" id="s_fl" ${s.flatten ? "checked" : ""}> Achatar PDF (se ativo, os campos deixam de ser editáveis)</label></div>
  ${window.api ? `<div class="row"><label><input type="checkbox" id="s_sv" ${s.sendValues ? "checked" : ""}> Permitir ao assistente ver amostras de valores dos dados (por defeito só vê os nomes das colunas)</label></div>` : ""}
  ${window.api ? `<div class="row">Pasta de saída: <b>${esc(s.outDir) || "—"}</b> <button class="b g" data-act="chooseOutDir">Escolher</button></div>` : `<div class="row">Ficheiros guardados no armazenamento privado do servidor.</div>`}
  <div class="row"><label>Modelo Claude <input id="s_model" size="34" value="${esc(s.model)}" placeholder="identificador do modelo"></label></div>
  ${window.api ? `<div class="row"><label>Chave API <input id="s_key" type="password" size="34" placeholder="${S.hasKey ? "guardada (cofre do sistema)" : "sk-ant-..."}"></label></div>` : `<div class="row">${S.hasKey ? "Assistente IA configurado pelo servidor." : "Assistente IA indisponível: falta configurar ANTHROPIC_API_KEY no servidor."}</div>`}
  <button class="b" data-act="saveSettings">Guardar</button></div>`; };
const documentos = () => modelos() + dados();
const exportacao = () => `<div class="card muted">Os PDFs são exportados ${S.settings.flatten ? "<b>não editáveis</b> (achatados)" : "<b>editáveis</b> (campos mantidos)"}. Altera em Definições.</div>` + fila();
let invQ = "", cal = { y: new Date().getFullYear(), m: new Date().getMonth() }, evDraft = null;
const pad = n => String(n).padStart(2, "0");
const MES = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];
const INVF = [["nome", "Nome", 170], ["categoria", "Categoria", 110], ["quantidade", "Qtd", 60], ["unidade", "Un.", 50], ["local", "Local", 110], ["estado", "Estado", 80], ["notas", "Notas", 160]];
const inventario = () => {
  const q = invQ.toLowerCase(), rows = S.inventory.filter(i => !q || JSON.stringify(i).toLowerCase().includes(q));
  return `<div class="card"><div class="row"><input data-filter placeholder="Pesquisar (Enter)…" value="${esc(invQ)}"><button class="b" data-act="invAdd">+ Item</button>
  <button class="b g" data-act="invImport">Importar CSV/Excel</button><button class="b g" data-act="invExport">Exportar CSV</button><span class="muted">${S.inventory.length} itens</span></div>
  <div style="overflow:auto"><table><tr>${INVF.map(f => `<th>${f[1]}</th>`).join("")}<th></th></tr>
  ${rows.map(i => `<tr>${INVF.map(([k, , w]) => `<td><input style="width:${w}px" data-inv="${i.id}" data-f="${k}" value="${esc(i[k])}"></td>`).join("")}<td><button class="b r" data-act="invDelete" data-id="${i.id}">✕</button></td></tr>`).join("") || `<tr><td class="muted">Sem itens.</td></tr>`}</table></div></div>`;
};
const eventos = () => {
  const { y, m } = cal, off = (new Date(y, m, 1).getDay() + 6) % 7, n = new Date(y, m + 1, 0).getDate(), today = new Date().toISOString().slice(0, 10);
  let cells = ["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"].map(w => `<div class="wd">${w}</div>`).join("");
  for (let i = 0; i < Math.ceil((off + n) / 7) * 7; i++) {
    const d = i - off + 1; if (d < 1 || d > n) { cells += `<div class="day off"></div>`; continue; }
    const ds = `${y}-${pad(m + 1)}-${pad(d)}`, evs = S.events.filter(e => e.data === ds).sort((a, b) => (a.inicio || "").localeCompare(b.inicio || ""));
    cells += `<div class="day ${ds === today ? "today" : ""}" data-act="newEv" data-date="${ds}"><b>${d}</b>${evs.map(e => `<div class="ev" data-act="editEv" data-id="${e.id}">${esc(e.inicio)} ${esc(e.titulo)}</div>`).join("")}</div>`;
  }
  const D = evDraft, f = (k, t = "text") => `<input id="ev_${k}" type="${t}" value="${esc(D[k])}">`;
  return `<div class="card"><div class="row"><button class="b g" data-act="calPrev">◀</button><b style="min-width:150px;text-align:center">${MES[m]} ${y}</b><button class="b g" data-act="calNext">▶</button><button class="b g" data-act="calToday">Hoje</button><span class="muted">Clica num dia para criar, num evento para editar.</span></div><div class="cal">${cells}</div></div>` +
    (D ? `<div class="card"><b>${D.id ? "Editar evento" : "Novo evento"}</b><div class="row"><label>Título ${f("titulo")}</label><label>Data ${f("data", "date")}</label><label>Início ${f("inicio", "time")}</label><label>Fim ${f("fim", "time")}</label></div>
    <div class="row"><label>Local ${f("local")}</label><label>Responsável ${f("responsavel")}</label><label style="flex:1">Notas <input id="ev_notas" style="width:100%" value="${esc(D.notas)}"></label></div>
    <div class="row"><button class="b" data-act="saveEv">Guardar</button><button class="b g" data-act="cancelEv">Cancelar</button>${D.id ? `<button class="b r" data-act="delEv">Apagar</button>` : ""}</div></div>` : "");
};
async function send() {
  const i = $("#ci"), t = i.value.trim(); if (!t || busy) return;
  chat.push({ r: "u", t }); busy = true; draw();
  try { const r = await call("agent", { text: t }); chat.push({ r: "a", t: (r.log.length ? "[" + r.log.join(", ") + "]\n" : "") + r.text }); }
  catch (e) { chat.push({ r: "a", t: "Erro: " + e.message }); }
  busy = false; await refresh();
}
document.addEventListener("click", async e => {
  const t = e.target.closest("[data-tab]"); if (t) { tab = t.dataset.tab; return refresh(); }
  const b = e.target.closest("[data-act]"); if (!b) return;
  const act = b.dataset.act, id = b.dataset.id;
  try {
    if (act === "logout") {
      await fetch("/api/logout", { method: "POST" });
      window.location.replace("/login.html");
      return;
    }
    if (act === "invAdd") { await call("invAdd", { item: {} }); return refresh(); }
    if (act === "invDelete") { if (!confirm("Apagar item?")) return; await call("invDelete", { id }); return refresh(); }
    if (act === "invImport") { const n = await call("invImport"); if (n) alert(n + " linhas lidas"); return refresh(); }
    if (act === "invExport") {
      if (window.api) { const p = await call("invExport"); if (p) alert("Exportado para\n" + p); }
      else { await call("invExport"); downloadInventory(); }
      return;
    }
    if (act === "useInv" || act === "useEv") { const r = await call("useAsData", { source: act === "useInv" ? "inventario" : "eventos" }); alert(r.linhas + " linhas carregadas como dados"); return refresh(); }
    if (act === "calPrev") { cal.m--; if (cal.m < 0) { cal.m = 11; cal.y--; } return draw(); }
    if (act === "calNext") { cal.m++; if (cal.m > 11) { cal.m = 0; cal.y++; } return draw(); }
    if (act === "calToday") { cal = { y: new Date().getFullYear(), m: new Date().getMonth() }; return draw(); }
    if (act === "newEv") { evDraft = { titulo: "", data: b.dataset.date, inicio: "", fim: "", local: "", responsavel: "", notas: "" }; return draw(); }
    if (act === "editEv") { evDraft = { ...S.events.find(x => x.id === id) }; return draw(); }
    if (act === "cancelEv") { evDraft = null; return draw(); }
    if (act === "delEv") { if (!confirm("Apagar evento?")) return; await call("evDelete", { id: evDraft.id }); evDraft = null; return refresh(); }
    if (act === "saveEv") {
      const g = k => $("#ev_" + k).value, ev = { titulo: g("titulo"), data: g("data"), inicio: g("inicio"), fim: g("fim"), local: g("local"), responsavel: g("responsavel"), notas: g("notas") };
      if (evDraft.id) await call("evUpdate", { id: evDraft.id, patch: ev }); else await call("evAdd", { event: ev });
      evDraft = null; return refresh();
    }
    if (act === "send") return send();
    if (act === "resetAgent") { await call("resetAgent"); chat = []; return refresh(); }
    if (act === "saveSettings") {
      await call("saveSettings", { settings: { groupColumn: $("#s_gc").value.trim(), captionTemplate: $("#s_cap").value, flatten: $("#s_fl").checked, sendValues: window.api ? $("#s_sv").checked : false, model: $("#s_model").value.trim() } });
      if (window.api && $("#s_key").value) await call("setKey", { key: $("#s_key").value });
      alert("Guardado");
    } else if (act === "mark") await call("mark", { id, status: b.dataset.st });
    else if (act === "generate") {
      const r = await call("generate", { templateId: id });
      alert(window.api ? `${r.gerados} documentos gerados em\n${r.pasta}` : `${r.gerados} documentos gerados.`);
      tab = "exportacao";
    }
    else if (act === "autoMap") await call("autoMap", { templateId: id });
    else if (act === "removeTemplate" && !confirm("Remover modelo?")) return;
    else if (act === "clearQueue" && !confirm("Limpar a fila?")) return;
    else if (act === "copyFile" || act === "reveal") {
      if (window.api) await call(act, { id });
      else downloadFile(id);
      b.textContent = window.api ? "Copiado ✓" : "Transferido ✓";
      return;
    } else if (act === "copyCaption") {
      const caption = await call(act, { id });
      if (!window.api) await navigator.clipboard.writeText(caption);
      b.textContent = "Copiado ✓";
      return;
    } else if (act === "openWhatsApp" && !window.api) {
      window.open("https://web.whatsapp.com/", "_blank", "noopener,noreferrer");
      return;
    }
    else await call(act, { id, templateId: id });
  } catch { return; }
  refresh();
});
document.addEventListener("change", async e => {
  const m = e.target.dataset;
  if (m.map) await call("setMapping", { templateId: m.map, map: { [m.field]: e.target.value } });
  if (m.cap) await call("setCaption", { id: m.cap, caption: e.target.value });
  if (m.inv) await call("invUpdate", { id: m.inv, patch: { [m.f]: e.target.value } });
  if ("filter" in m) { invQ = e.target.value; draw(); }
});
document.addEventListener("keydown", e => { if (e.key === "Enter" && e.target.id === "ci") send(); });
const menuButton = $("#menuButton");
const sidebar = $("#sidebar");
if (menuButton && sidebar) {
  menuButton.addEventListener("click", () => sidebar.classList.toggle("open"));
  document.addEventListener("click", event => {
    if (event.target.closest("[data-tab]") && window.innerWidth <= 760) sidebar.classList.remove("open");
  });
}
refresh();
