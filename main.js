const { app, BrowserWindow, ipcMain, dialog, clipboard, shell, safeStorage } = require("electron");
const path = require("path"), fs = require("fs"), { execFile } = require("child_process");
const { PDFDocument, PDFTextField, PDFCheckBox, PDFDropdown, PDFRadioGroup } = require("pdf-lib");
const XLSX = require("xlsx");
const AnthropicPkg = require("@anthropic-ai/sdk");
const Anthropic = AnthropicPkg.default || AnthropicPkg;

let win, state;
const U = () => app.getPath("userData");
const SF = () => path.join(U(), "state.json");
const KF = () => path.join(U(), "key.bin");
const DEF = { templates: [], dataset: null, mapping: {}, queue: [], inventory: [], events: [],
  settings: { model: "", sendValues: false, groupColumn: "grupo", captionTemplate: "Olá {grupo}! Segue o documento.", flatten: false, outDir: "" } };
const uid = () => Math.random().toString(36).slice(2, 10);
const safe = s => String(s).replace(/[\\/:*?"<>|]+/g, "_").slice(0, 60);
const fill = (tpl, row) => String(tpl).replace(/\{([^}]+)\}/g, (m, k) => (row && row[k] !== undefined ? row[k] : m));
const norm = s => String(s).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "");

function load() {
  try { state = JSON.parse(fs.readFileSync(SF(), "utf8")); } catch { state = JSON.parse(JSON.stringify(DEF)); }
  state.settings = { ...DEF.settings, ...state.settings };
  state.inventory = state.inventory || []; state.events = state.events || [];
}
const save = () => fs.writeFileSync(SF(), JSON.stringify(state));
function getKey() { try { return safeStorage.decryptString(fs.readFileSync(KF())); } catch { return null; } }

const INV_F = ["nome", "categoria", "quantidade", "unidade", "local", "estado", "notas"];
const EV_F = ["titulo", "data", "inicio", "fim", "local", "responsavel", "notas"];
const clean = (o, F) => { const r = {}; for (const k of F) if (o && o[k] !== undefined) r[k] = k === "quantidade" && o[k] !== "" && !isNaN(o[k]) ? Number(o[k]) : o[k]; return r; };
const okDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s);
const API = {
  state() {
    const ds = state.dataset;
    return { inventory: state.inventory, events: state.events, templates: state.templates, mapping: state.mapping, queue: state.queue, settings: state.settings, hasKey: !!getKey(),
      dataset: ds ? { name: ds.name, columns: ds.columns, count: ds.rows.length, sample: ds.rows.slice(0, 5) } : null };
  },
  async addTemplate() {
    const r = await dialog.showOpenDialog(win, { filters: [{ name: "PDF", extensions: ["pdf"] }], properties: ["openFile"] });
    if (r.canceled) return false;
    const src = r.filePaths[0], id = uid();
    fs.mkdirSync(path.join(U(), "templates"), { recursive: true });
    const dest = path.join(U(), "templates", id + ".pdf");
    fs.copyFileSync(src, dest);
    const doc = await PDFDocument.load(fs.readFileSync(dest));
    const fields = doc.getForm().getFields().map(f => ({ name: f.getName(), type: f.constructor.name }));
    state.templates.push({ id, name: path.basename(src), path: dest, fields });
    save(); return { id, campos: fields.length };
  },
  removeTemplate({ id }) {
    const t = state.templates.find(x => x.id === id);
    if (t) try { fs.unlinkSync(t.path); } catch {}
    state.templates = state.templates.filter(x => x.id !== id); delete state.mapping[id]; save(); return true;
  },
  async importData() {
    const r = await dialog.showOpenDialog(win, { filters: [{ name: "Dados", extensions: ["csv", "xlsx", "xls"] }], properties: ["openFile"] });
    if (r.canceled) return false;
    const wb = XLSX.readFile(r.filePaths[0]);
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: "", raw: false });
    if (!rows.length) throw new Error("Ficheiro sem linhas");
    state.dataset = { name: path.basename(r.filePaths[0]), columns: Object.keys(rows[0]), rows };
    save(); return { linhas: rows.length, colunas: state.dataset.columns };
  },
  autoMap({ templateId }) {
    const t = state.templates.find(x => x.id === templateId);
    if (!t || !state.dataset) throw new Error("Falta modelo ou dados");
    const m = state.mapping[templateId] = state.mapping[templateId] || {};
    for (const f of t.fields) {
      const c = state.dataset.columns.find(c => norm(c) === norm(f.name));
      if (c) m[f.name] = c;
    }
    save(); return m;
  },
  setMapping({ templateId, map }) {
    if (!state.templates.some(x => x.id === templateId)) throw new Error("Modelo inexistente");
    const m = state.mapping[templateId] = state.mapping[templateId] || {};
    for (const [k, v] of Object.entries(map || {})) { if (v) m[k] = v; else delete m[k]; }
    save(); return m;
  },
  async chooseOutDir() {
    const r = await dialog.showOpenDialog(win, { properties: ["openDirectory", "createDirectory"] });
    if (r.canceled) return false;
    state.settings.outDir = r.filePaths[0]; save(); return state.settings.outDir;
  },
  async generate({ templateId }) {
    const t = state.templates.find(x => x.id === templateId);
    if (!t) throw new Error("Modelo inexistente");
    if (!state.dataset) throw new Error("Sem dados importados");
    const map = state.mapping[templateId] || {};
    if (!Object.keys(map).length) throw new Error("Sem mapeamento de campos");
    const gc = state.settings.groupColumn;
    if (!state.dataset.columns.includes(gc)) throw new Error(`A coluna do grupo "${gc}" não existe nos dados`);
    if (!state.settings.outDir) throw new Error("Escolhe a pasta de saída nas Definições");
    const dir = path.join(state.settings.outDir, "lote_" + new Date().toISOString().replace(/[:.]/g, "-"));
    fs.mkdirSync(dir, { recursive: true });
    const bytes = fs.readFileSync(t.path);
    let n = 0;
    for (const [i, row] of state.dataset.rows.entries()) {
      const doc = await PDFDocument.load(bytes), form = doc.getForm();
      for (const [field, col] of Object.entries(map)) {
        let f; try { f = form.getField(field); } catch { continue; }
        const v = String(row[col] ?? "");
        if (f instanceof PDFTextField) f.setText(v);
        else if (f instanceof PDFCheckBox) { /^(1|sim|s|true|x|yes)$/i.test(v.trim()) ? f.check() : f.uncheck(); }
        else if (f instanceof PDFDropdown || f instanceof PDFRadioGroup) { try { f.select(v); } catch {} }
      }
      if (state.settings.flatten) form.flatten();
      const grp = String(row[gc] ?? "linha" + (i + 1));
      const file = path.join(dir, safe(grp) + "_" + (i + 1) + ".pdf");
      fs.writeFileSync(file, await doc.save());
      state.queue.push({ id: uid(), group: grp, file, row: i, caption: fill(state.settings.captionTemplate, row), status: "pendente" });
      n++;
    }
    save(); return { gerados: n, pasta: dir };
  },
  setCaptionTemplate({ template }) {
    state.settings.captionTemplate = template;
    for (const q of state.queue) if (q.status === "pendente" && state.dataset) q.caption = fill(template, state.dataset.rows[q.row]);
    save(); return true;
  },
  setCaption({ id, caption }) { const q = state.queue.find(x => x.id === id); if (!q) throw new Error("Item inexistente"); q.caption = caption; save(); return true; },
  mark({ id, status }) { const q = state.queue.find(x => x.id === id); if (q) { q.status = status; save(); } return true; },
  clearQueue() { state.queue = []; save(); return true; },
  copyCaption({ id }) { const q = state.queue.find(x => x.id === id); clipboard.writeText(q.caption); return true; },
  reveal({ id }) { shell.showItemInFolder(state.queue.find(x => x.id === id).file); return true; },
  copyFile({ id }) {
    const q = state.queue.find(x => x.id === id), env = { ...process.env, HT_FILE: q.file };
    return new Promise((res, rej) => {
      if (process.platform === "win32")
        execFile("powershell", ["-NoProfile", "-Command", "Set-Clipboard -LiteralPath $env:HT_FILE"], { env }, e => e ? rej(e) : res(true));
      else if (process.platform === "darwin")
        execFile("osascript", ["-e", 'set the clipboard to (POSIX file (system attribute "HT_FILE"))'], { env }, e => e ? rej(e) : res(true));
      else rej(new Error("Neste sistema usa «Mostrar» e arrasta o ficheiro para a conversa"));
    });
  },
  async openWhatsApp() {
    try { await shell.openExternal("whatsapp://"); return true; }
    catch { throw new Error("Não consegui abrir o WhatsApp Desktop. Abre-o manualmente."); }
  },
  saveSettings({ settings }) { state.settings = { ...state.settings, ...settings }; save(); return true; },
  setKey({ key }) {
    if (!safeStorage.isEncryptionAvailable()) throw new Error("Cofre do sistema indisponível");
    fs.writeFileSync(KF(), safeStorage.encryptString(key.trim())); return true;
  },
  invAdd({ item }) { const it = { id: uid(), nome: "", categoria: "", quantidade: 0, unidade: "un", local: "", estado: "ok", notas: "", ...clean(item, INV_F) }; state.inventory.push(it); save(); return it; },
  invUpdate({ id, patch }) { const it = state.inventory.find(x => x.id === id); if (!it) throw new Error("Item inexistente"); Object.assign(it, clean(patch, INV_F)); save(); return it; },
  invDelete({ id }) { state.inventory = state.inventory.filter(x => x.id !== id); save(); return true; },
  async invImport() {
    const r = await dialog.showOpenDialog(win, { filters: [{ name: "Dados", extensions: ["csv", "xlsx", "xls"] }], properties: ["openFile"] });
    if (r.canceled) return false;
    const wb = XLSX.readFile(r.filePaths[0]);
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: "", raw: false });
    for (const row of rows) {
      const o = {};
      for (const [k, v] of Object.entries(row)) { const f = INV_F.find(f => norm(f) === norm(k)); if (f) o[f] = v; }
      if (o.nome) state.inventory.push({ id: uid(), nome: "", categoria: "", quantidade: 0, unidade: "un", local: "", estado: "ok", notas: "", ...clean(o, INV_F) });
    }
    save(); return rows.length;
  },
  async invExport() {
    const r = await dialog.showSaveDialog(win, { defaultPath: "inventario.csv", filters: [{ name: "CSV", extensions: ["csv"] }] });
    if (r.canceled) return false;
    const ws = XLSX.utils.json_to_sheet(state.inventory.map(({ id, ...x }) => x));
    fs.writeFileSync(r.filePath, "\ufeff" + XLSX.utils.sheet_to_csv(ws, { FS: ";" })); return r.filePath;
  },
  evAdd({ event }) {
    const e = { id: uid(), titulo: "", data: "", inicio: "", fim: "", local: "", responsavel: "", notas: "", ...clean(event, EV_F) };
    if (!e.titulo) throw new Error("Título em falta");
    if (!okDate(e.data)) throw new Error("Data inválida (usa AAAA-MM-DD)");
    state.events.push(e); save(); return e;
  },
  evUpdate({ id, patch }) {
    const e = state.events.find(x => x.id === id); if (!e) throw new Error("Evento inexistente");
    const p = clean(patch, EV_F); if (p.data !== undefined && !okDate(p.data)) throw new Error("Data inválida (usa AAAA-MM-DD)");
    Object.assign(e, p); save(); return e;
  },
  evDelete({ id }) { state.events = state.events.filter(x => x.id !== id); save(); return true; },
  useAsData({ source }) {
    const rows = (source === "inventario" ? state.inventory : state.events).map(({ id, ...x }) => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, String(v)])));
    if (!rows.length) throw new Error("Sem registos");
    state.dataset = { name: source, columns: Object.keys(rows[0]), rows }; save(); return { linhas: rows.length };
  },
  resetAgent() { hist = []; return true; },
  agent: ({ text }) => agentSend(text),
};

const SYS = `És o assistente de uma app desktop com 4 áreas: Documentos (PDFs preenchíveis em lote), Inventário (logística da OMES), Eventos (calendário) e Exportação (fila de envio assistido para grupos de WhatsApp).
Responde em português de Portugal, curto e prático. Tu NÃO envias mensagens: preparas documentos e a fila, e o utilizador envia manualmente.
Fluxo habitual: get_overview -> get_template_fields -> get_data_overview -> auto_map -> (ajustar set_mapping) -> set_caption_template -> generate_documents.
Se faltarem campos sem coluna correspondente, diz quais. Não inventes dados.`;
const obj = (p, req = []) => ({ type: "object", properties: p, required: req });
const TOOLS = [
  { name: "get_overview", description: "Modelos, estado dos dados, mapeamentos e resumo da fila.", input_schema: obj({}) },
  { name: "get_template_fields", description: "Campos preenchíveis de um modelo PDF.", input_schema: obj({ templateId: { type: "string" } }, ["templateId"]) },
  { name: "get_data_overview", description: "Colunas e número de linhas dos dados importados (e amostra, se o utilizador permitir).", input_schema: obj({}) },
  { name: "auto_map", description: "Mapeia automaticamente campos do PDF para colunas com nomes equivalentes.", input_schema: obj({ templateId: { type: "string" } }, ["templateId"]) },
  { name: "set_mapping", description: "Define o mapeamento campo do PDF -> coluna. Valor vazio remove.", input_schema: obj({ templateId: { type: "string" }, map: { type: "object", additionalProperties: { type: "string" } } }, ["templateId", "map"]) },
  { name: "set_caption_template", description: "Define a legenda com marcadores {coluna}, ex: 'Olá {grupo}, segue o documento de {mes}'.", input_schema: obj({ template: { type: "string" } }, ["template"]) },
  { name: "set_caption", description: "Edita a legenda de um item da fila.", input_schema: obj({ id: { type: "string" }, caption: { type: "string" } }, ["id", "caption"]) },
  { name: "generate_documents", description: "Gera um PDF por linha de dados e adiciona-os à fila de envio.", input_schema: obj({ templateId: { type: "string" } }, ["templateId"]) },
  { name: "queue_status", description: "Estado da fila de envio.", input_schema: obj({}) },
  { name: "list_inventory", description: "Lista itens do inventário (opcionalmente filtrados por texto).", input_schema: obj({ query: { type: "string" } }) },
  { name: "add_inventory_item", description: "Adiciona um item ao inventário.", input_schema: obj({ item: { type: "object", properties: { nome: { type: "string" }, categoria: { type: "string" }, quantidade: { type: "number" }, unidade: { type: "string" }, local: { type: "string" }, estado: { type: "string" }, notas: { type: "string" } }, required: ["nome"] } }, ["item"]) },
  { name: "update_inventory_item", description: "Altera campos de um item do inventário (nome, categoria, quantidade, unidade, local, estado, notas).", input_schema: obj({ id: { type: "string" }, patch: { type: "object" } }, ["id", "patch"]) },
  { name: "list_events", description: "Lista eventos do calendário entre duas datas (AAAA-MM-DD, opcionais).", input_schema: obj({ from: { type: "string" }, to: { type: "string" } }) },
  { name: "add_event", description: "Cria um evento. data=AAAA-MM-DD, inicio/fim=HH:MM.", input_schema: obj({ event: { type: "object", properties: { titulo: { type: "string" }, data: { type: "string" }, inicio: { type: "string" }, fim: { type: "string" }, local: { type: "string" }, responsavel: { type: "string" }, notas: { type: "string" } }, required: ["titulo", "data"] } }, ["event"]) },
  { name: "update_event", description: "Altera campos de um evento.", input_schema: obj({ id: { type: "string" }, patch: { type: "object" } }, ["id", "patch"]) },
  { name: "delete_event", description: "Apaga um evento.", input_schema: obj({ id: { type: "string" } }, ["id"]) },
];
const WRITE = new Set(["add_inventory_item", "update_inventory_item", "add_event", "update_event", "delete_event", "auto_map", "set_mapping", "set_caption_template", "set_caption", "generate_documents"]);
function runTool(n, a) {
  const q = () => state.queue.reduce((o, x) => (o[x.status] = (o[x.status] || 0) + 1, o), {});
  switch (n) {
    case "get_overview": return { modelos: state.templates.map(t => ({ id: t.id, nome: t.name, campos: t.fields.length, mapeados: Object.keys(state.mapping[t.id] || {}).length })),
      dados: state.dataset ? { colunas: state.dataset.columns, linhas: state.dataset.rows.length } : null, colunaGrupo: state.settings.groupColumn, legenda: state.settings.captionTemplate, fila: q(), inventario: state.inventory.length, eventos: state.events.length };
    case "get_template_fields": return state.templates.find(t => t.id === a.templateId)?.fields ?? { erro: "inexistente" };
    case "get_data_overview": if (!state.dataset) return { erro: "sem dados" };
      return { colunas: state.dataset.columns, linhas: state.dataset.rows.length, amostra: state.settings.sendValues ? state.dataset.rows.slice(0, 3) : "valores não partilhados (definição de privacidade)" };
    case "auto_map": return API.autoMap(a);
    case "set_mapping": return API.setMapping(a);
    case "set_caption_template": return API.setCaptionTemplate(a);
    case "set_caption": return API.setCaption(a);
    case "generate_documents": return API.generate(a);
    case "queue_status": return { resumo: q(), itens: state.queue.slice(0, 50).map(x => ({ id: x.id, grupo: x.group, estado: x.status })) };
    case "list_inventory": { const s = (a.query || "").toLowerCase(); return state.inventory.filter(i => !s || JSON.stringify(i).toLowerCase().includes(s)).slice(0, 200); }
    case "add_inventory_item": return API.invAdd(a);
    case "update_inventory_item": return API.invUpdate(a);
    case "list_events": return state.events.filter(e => (!a.from || e.data >= a.from) && (!a.to || e.data <= a.to)).sort((x, y) => (x.data + x.inicio).localeCompare(y.data + y.inicio)).slice(0, 100);
    case "add_event": return API.evAdd(a);
    case "update_event": return API.evUpdate(a);
    case "delete_event": return API.evDelete(a);
  }
  return { erro: "ferramenta desconhecida" };
}
let hist = [];
async function agentSend(text) {
  const key = getKey();
  if (!key) throw new Error("Define a chave da API nas Definições.");
  if (!state.settings.model) throw new Error("Define o modelo nas Definições.");
  const client = new Anthropic({ apiKey: key }), log = [];
  hist.push({ role: "user", content: text });
  for (let i = 0; i < 8; i++) {
    const r = await client.messages.create({ model: state.settings.model, max_tokens: 1024, system: SYS, messages: hist, tools: TOOLS });
    hist.push({ role: "assistant", content: r.content });
    if (r.stop_reason !== "tool_use") return { text: r.content.filter(b => b.type === "text").map(b => b.text).join("\n"), log };
    const res = [];
    for (const b of r.content.filter(b => b.type === "tool_use")) {
      let out;
      try {
        if (WRITE.has(b.name) && dialog.showMessageBoxSync(win, { type: "question", buttons: ["Permitir", "Recusar"], defaultId: 1, cancelId: 1,
          message: "O assistente quer executar: " + b.name, detail: JSON.stringify(b.input, null, 2).slice(0, 600) }) !== 0) out = { erro: "Recusado pelo utilizador" };
        else { out = await runTool(b.name, b.input); log.push(b.name); }
      } catch (e) { out = { erro: e.message }; }
      res.push({ type: "tool_result", tool_use_id: b.id, content: JSON.stringify(out) });
    }
    hist.push({ role: "user", content: res });
  }
  return { text: "Limite de passos atingido.", log };
}

app.whenReady().then(() => {
  load();
  ipcMain.handle("call", async (_, name, args) => {
    try { if (!API[name]) throw new Error("Operação desconhecida"); return (await API[name](args || {})) ?? null; }
    catch (e) { return { __error: e.message }; }
  });
  win = new BrowserWindow({ width: 1100, height: 760, title: "Envio de Documentos",
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, nodeIntegration: false } });
  win.loadFile(path.join(__dirname, "renderer", "index.html"));
});
app.on("window-all-closed", () => app.quit());
