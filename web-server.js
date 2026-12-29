const http = require("node:http");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { PDFDocument, PDFTextField, PDFCheckBox, PDFDropdown, PDFRadioGroup } = require("pdf-lib");
const { readRows, toCsv } = require("./spreadsheet");
const AnthropicPkg = require("@anthropic-ai/sdk");
const Anthropic = AnthropicPkg.default || AnthropicPkg;

const ROOT = __dirname;
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT, "data"));
const TEMPLATE_DIR = path.join(DATA_DIR, "templates");
const OUTPUT_DIR = path.join(DATA_DIR, "output");
const STATE_FILE = path.join(DATA_DIR, "state.json");
const PORT = Number(process.env.PORT || 3000);
const SITE_PASSWORD = process.env.SITE_PASSWORD;
const MAX_UPLOAD = 25 * 1024 * 1024;
const SESSION_TTL = 12 * 60 * 60 * 1000;
const sessions = new Map();
const loginAttempts = new Map();
let state;
let saveQueue = Promise.resolve();

if (!SITE_PASSWORD || SITE_PASSWORD.length < 12) {
  console.error("Set SITE_PASSWORD to a value with at least 12 characters before starting the web app.");
  process.exit(1);
}

const DEF = {
  templates: [], dataset: null, mapping: {}, queue: [], inventory: [], events: [],
  settings: { model: process.env.ANTHROPIC_MODEL || "", sendValues: false, groupColumn: "grupo",
    captionTemplate: "Olá {grupo}! Segue o documento.", flatten: false, outDir: "" }
};
const uid = () => crypto.randomBytes(12).toString("hex");
const safe = s => String(s).replace(/[\\/:*?"<>|]+/g, "_").slice(0, 60);
const fill = (tpl, row) => String(tpl).replace(/\{([^}]+)\}/g, (m, k) => row && row[k] !== undefined ? row[k] : m);
const norm = s => String(s).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "");
const INV_F = ["nome", "categoria", "quantidade", "unidade", "local", "estado", "notas"];
const EV_F = ["titulo", "data", "inicio", "fim", "local", "responsavel", "notas"];
const clean = (o, fields) => {
  const result = {};
  for (const key of fields) {
    if (o && o[key] !== undefined) {
      result[key] = key === "quantidade" && o[key] !== "" && !isNaN(o[key]) ? Number(o[key]) : o[key];
    }
  }
  return result;
};
const okDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s);

async function loadState() {
  await fs.promises.mkdir(TEMPLATE_DIR, { recursive: true });
  await fs.promises.mkdir(OUTPUT_DIR, { recursive: true });
  try {
    state = JSON.parse(await fs.promises.readFile(STATE_FILE, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    state = structuredClone(DEF);
    await save();
  }
  state.settings = { ...DEF.settings, ...state.settings };
  state.inventory ||= [];
  state.events ||= [];
}

async function save() {
  const contents = JSON.stringify(state);
  const temp = `${STATE_FILE}.${process.pid}.${uid()}.tmp`;
  const write = async () => {
    await fs.promises.writeFile(temp, contents, { mode: 0o600, flag: "wx" });
    await fs.promises.rename(temp, STATE_FILE);
  };
  const pending = saveQueue.then(write, write);
  saveQueue = pending.catch(() => {});
  return pending;
}

function json(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  res.end(body);
}

function cookieValue(req, name) {
  const cookie = req.headers.cookie || "";
  const pair = cookie.split(";").map(part => part.trim()).find(part => part.startsWith(`${name}=`));
  return pair ? pair.slice(name.length + 1) : "";
}

function getSession(req) {
  const id = cookieValue(req, "omes_sid");
  const session = sessions.get(id);
  if (!session) return null;
  if (session.expires <= Date.now()) {
    sessions.delete(id);
    return null;
  }
  session.expires = Date.now() + SESSION_TTL;
  return session;
}

function setSession(res) {
  const id = crypto.randomBytes(32).toString("base64url");
  sessions.set(id, { id, expires: Date.now() + SESSION_TTL });
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  res.setHeader("Set-Cookie", `omes_sid=${id}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_TTL / 1000}${secure}`);
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let length = 0;
    let tooLarge = false;
    req.on("data", chunk => {
      if (tooLarge) return;
      length += chunk.length;
      if (length > limit) {
        tooLarge = true;
        chunks.length = 0;
      } else chunks.push(chunk);
    });
    req.on("end", () => tooLarge
      ? reject(Object.assign(new Error("Pedido demasiado grande."), { status: 413 }))
      : resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function readJson(req) {
  const body = await readBody(req, 1024 * 1024);
  try {
    return body.length ? JSON.parse(body.toString("utf8")) : {};
  } catch {
    throw Object.assign(new Error("JSON inválido."), { status: 400 });
  }
}

async function readUpload(req) {
  const type = req.headers["content-type"] || "";
  const boundary = type.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
  if (!type.toLowerCase().startsWith("multipart/form-data") || !boundary) {
    throw Object.assign(new Error("Formato de carregamento inválido."), { status: 400 });
  }
  const marker = Buffer.from(`--${boundary[1] || boundary[2]}`);
  const body = await readBody(req, MAX_UPLOAD + 1024 * 1024);
  let position = 0;
  const fields = {};
  let file = null;
  while ((position = body.indexOf(marker, position)) !== -1) {
    position += marker.length;
    if (body.subarray(position, position + 2).toString() === "--") break;
    if (body.subarray(position, position + 2).toString() === "\r\n") position += 2;
    const headerEnd = body.indexOf(Buffer.from("\r\n\r\n"), position);
    if (headerEnd < 0) break;
    const headers = body.subarray(position, headerEnd).toString("utf8");
    const next = body.indexOf(marker, headerEnd + 4);
    if (next < 0) break;
    let end = next;
    if (body.subarray(end - 2, end).toString() === "\r\n") end -= 2;
    const content = body.subarray(headerEnd + 4, end);
    const disposition = headers.match(/content-disposition:\s*form-data;([^\r\n]+)/i);
    const name = disposition?.[1].match(/(?:^|;)\s*name="([^"]*)"/i)?.[1];
    const filename = disposition?.[1].match(/(?:^|;)\s*filename="([^"]*)"/i)?.[1];
    if (filename !== undefined) {
      if (content.length > MAX_UPLOAD) throw Object.assign(new Error("O ficheiro excede o limite de 25 MB."), { status: 413 });
      file = { name: path.basename(filename), content };
    } else if (name) fields[name] = content.toString("utf8");
    position = next;
  }
  if (!file || !file.name) throw Object.assign(new Error("Seleciona um ficheiro."), { status: 400 });
  return { fields, file };
}

function sendFile(res, filePath, downloadName, contentType = "application/octet-stream", disposition = "attachment") {
  const stream = fs.createReadStream(filePath);
  stream.on("error", error => {
    if (!res.headersSent) json(res, error.code === "ENOENT" ? 404 : 500, { error: "Ficheiro indisponível." });
    else res.destroy(error);
  });
  res.writeHead(200, {
    "Content-Type": contentType,
    "Content-Disposition": `${disposition}; filename*=UTF-8''${encodeURIComponent(downloadName)}`,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store"
  });
  stream.pipe(res);
}

async function upload(action, file) {
  if (action === "addTemplate") {
    if (!file.name.toLowerCase().endsWith(".pdf")) throw new Error("Seleciona um PDF.");
    const doc = await PDFDocument.load(file.content);
    const id = uid(), filename = `${id}.pdf`, filePath = path.join(TEMPLATE_DIR, filename);
    await fs.promises.writeFile(filePath, file.content, { mode: 0o600, flag: "wx" });
    const fields = doc.getForm().getFields().map(field => ({ name: field.getName(), type: field.constructor.name }));
    state.templates.push({ id, name: file.name, path: filePath, fields });
    await save();
    return { id, campos: fields.length };
  }
  if (action === "importData" || action === "invImport") {
    const rows = await readRows(file.content, file.name);
    if (action === "importData") {
      if (!rows.length) throw new Error("Ficheiro sem linhas.");
      state.dataset = { name: file.name, columns: Object.keys(rows[0]), rows };
      await save();
      return { linhas: rows.length, colunas: state.dataset.columns };
    }
    for (const row of rows) {
      const item = {};
      for (const [key, value] of Object.entries(row)) {
        const field = INV_F.find(candidate => norm(candidate) === norm(key));
        if (field) item[field] = value;
      }
      if (item.nome) state.inventory.push({
        id: uid(), nome: "", categoria: "", quantidade: 0, unidade: "un", local: "", estado: "ok", notas: "",
        ...clean(item, INV_F)
      });
    }
    await save();
    return rows.length;
  }
  throw new Error("Operação de carregamento desconhecida.");
}

async function generate({ templateId }) {
  const template = state.templates.find(item => item.id === templateId);
  if (!template) throw new Error("Modelo inexistente.");
  if (!state.dataset) throw new Error("Sem dados importados.");
  const mapping = state.mapping[templateId] || {};
  if (!Object.keys(mapping).length) throw new Error("Sem mapeamento de campos.");
  const groupColumn = state.settings.groupColumn;
  if (!state.dataset.columns.includes(groupColumn)) throw new Error(`A coluna do grupo "${groupColumn}" não existe nos dados.`);
  const outputDir = path.join(OUTPUT_DIR, `lote_${new Date().toISOString().replace(/[:.]/g, "-")}_${uid().slice(0, 8)}`);
  await fs.promises.mkdir(outputDir, { recursive: true });
  const bytes = await fs.promises.readFile(template.path);
  let count = 0;
  for (const [index, row] of state.dataset.rows.entries()) {
    const doc = await PDFDocument.load(bytes), form = doc.getForm();
    for (const [field, column] of Object.entries(mapping)) {
      let pdfField;
      try { pdfField = form.getField(field); } catch { continue; }
      const value = String(row[column] ?? "");
      if (pdfField instanceof PDFTextField) pdfField.setText(value);
      else if (pdfField instanceof PDFCheckBox) {
        /^(1|sim|s|true|x|yes)$/i.test(value.trim()) ? pdfField.check() : pdfField.uncheck();
      } else if (pdfField instanceof PDFDropdown || pdfField instanceof PDFRadioGroup) {
        try { pdfField.select(value); } catch {}
      }
    }
    if (state.settings.flatten) form.flatten();
    const group = String(row[groupColumn] ?? `linha${index + 1}`);
    const name = `${safe(group)}_${index + 1}.pdf`;
    const filePath = path.join(outputDir, name);
    await fs.promises.writeFile(filePath, await doc.save(), { mode: 0o600, flag: "wx" });
    state.queue.push({
      id: uid(), group, file: filePath, row: index,
      caption: fill(state.settings.captionTemplate, row), status: "pendente"
    });
    count++;
  }
  await save();
  return { gerados: count, pasta: "armazenamento seguro do site" };
}

function stateView() {
  const dataset = state.dataset;
  return {
    inventory: state.inventory, events: state.events,
    templates: state.templates.map(({ path: _path, ...template }) => template),
    mapping: state.mapping,
    queue: state.queue.map(item => ({ ...item, file: path.basename(item.file) })),
    settings: { ...state.settings, outDir: "armazenamento seguro do site" },
    hasKey: Boolean(process.env.ANTHROPIC_API_KEY),
    dataset: dataset ? { name: dataset.name, columns: dataset.columns, count: dataset.rows.length, sample: dataset.rows.slice(0, 5) } : null
  };
}

async function call(name, args, session) {
  switch (name) {
    case "state": return stateView();
    case "removeTemplate": {
      const template = state.templates.find(item => item.id === args.id);
      if (template) {
        await fs.promises.rm(template.path, { force: true });
        state.templates = state.templates.filter(item => item.id !== args.id);
        delete state.mapping[args.id];
        await save();
      }
      return true;
    }
    case "autoMap": {
      const template = state.templates.find(item => item.id === args.templateId);
      if (!template || !state.dataset) throw new Error("Falta modelo ou dados.");
      const mapping = state.mapping[args.templateId] ||= {};
      for (const field of template.fields) {
        const column = state.dataset.columns.find(candidate => norm(candidate) === norm(field.name));
        if (column) mapping[field.name] = column;
      }
      await save();
      return mapping;
    }
    case "setMapping": {
      if (!state.templates.some(item => item.id === args.templateId)) throw new Error("Modelo inexistente.");
      const mapping = state.mapping[args.templateId] ||= {};
      for (const [key, value] of Object.entries(args.map || {})) {
        if (value) mapping[key] = value;
        else delete mapping[key];
      }
      await save();
      return mapping;
    }
    case "generate": return generate(args);
    case "setCaptionTemplate":
      state.settings.captionTemplate = String(args.template || "");
      for (const item of state.queue) {
        if (item.status === "pendente" && state.dataset) item.caption = fill(args.template, state.dataset.rows[item.row]);
      }
      await save();
      return true;
    case "setCaption": {
      const item = state.queue.find(entry => entry.id === args.id);
      if (!item) throw new Error("Item inexistente.");
      item.caption = String(args.caption || "");
      await save();
      return true;
    }
    case "mark": {
      const item = state.queue.find(entry => entry.id === args.id);
      if (!item) throw new Error("Item inexistente.");
      if (!["pendente", "enviado", "ignorado"].includes(args.status)) throw new Error("Estado inválido.");
      item.status = args.status;
      await save();
      return true;
    }
    case "clearQueue":
      state.queue = [];
      await save();
      return true;
    case "copyCaption": {
      const item = state.queue.find(entry => entry.id === args.id);
      if (!item) throw new Error("Item inexistente.");
      return item.caption;
    }
    case "openWhatsApp": return "https://web.whatsapp.com/";
    case "saveSettings": {
      const settings = args.settings || {};
      state.settings = {
        ...state.settings,
        ...(typeof settings.groupColumn === "string" ? { groupColumn: settings.groupColumn } : {}),
        ...(typeof settings.captionTemplate === "string" ? { captionTemplate: settings.captionTemplate } : {}),
        ...(typeof settings.flatten === "boolean" ? { flatten: settings.flatten } : {}),
        ...(typeof settings.sendValues === "boolean" ? { sendValues: settings.sendValues } : {}),
        ...(typeof settings.model === "string" ? { model: settings.model } : {}),
        outDir: ""
      };
      await save();
      return true;
    }
    case "setKey": throw new Error("Define ANTHROPIC_API_KEY nas variáveis de ambiente do alojamento.");
    case "invAdd": {
      const item = { id: uid(), nome: "", categoria: "", quantidade: 0, unidade: "un", local: "", estado: "ok", notas: "", ...clean(args.item, INV_F) };
      state.inventory.push(item);
      await save();
      return item;
    }
    case "invUpdate": {
      const item = state.inventory.find(entry => entry.id === args.id);
      if (!item) throw new Error("Item inexistente.");
      Object.assign(item, clean(args.patch, INV_F));
      await save();
      return item;
    }
    case "invDelete":
      state.inventory = state.inventory.filter(item => item.id !== args.id);
      await save();
      return true;
    case "invExport": return true;
    case "evAdd": {
      const event = { id: uid(), titulo: "", data: "", inicio: "", fim: "", local: "", responsavel: "", notas: "", ...clean(args.event, EV_F) };
      if (!event.titulo) throw new Error("Título em falta.");
      if (!okDate(event.data)) throw new Error("Data inválida (usa AAAA-MM-DD).");
      state.events.push(event);
      await save();
      return event;
    }
    case "evUpdate": {
      const event = state.events.find(entry => entry.id === args.id);
      if (!event) throw new Error("Evento inexistente.");
      const patch = clean(args.patch, EV_F);
      if (patch.data !== undefined && !okDate(patch.data)) throw new Error("Data inválida (usa AAAA-MM-DD).");
      Object.assign(event, patch);
      await save();
      return event;
    }
    case "evDelete":
      state.events = state.events.filter(event => event.id !== args.id);
      await save();
      return true;
    case "useAsData": {
      const rows = (args.source === "inventario" ? state.inventory : state.events)
        .map(({ id: _id, ...values }) => Object.fromEntries(Object.entries(values).map(([key, value]) => [key, String(value)])));
      if (!rows.length) throw new Error("Sem registos.");
      state.dataset = { name: args.source, columns: Object.keys(rows[0]), rows };
      await save();
      return { linhas: rows.length };
    }
    case "resetAgent":
      session.history = [];
      return true;
    case "agent": return agentSend(args.text, session);
    default: throw new Error("Operação desconhecida.");
  }
}

async function agentSend(text, session) {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error("O assistente não está configurado no alojamento.");
  if (!state.settings.model) throw new Error("Define um modelo nas Definições.");
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  session.history ||= [];
  session.history.push({ role: "user", content: String(text).slice(0, 4000) });
  const context = `És um assistente de logística em português de Portugal. Dá sugestões práticas e não afirmes que alteraste dados. A aplicação contém ${state.inventory.length} itens de inventário, ${state.events.length} eventos e ${state.queue.length} documentos na fila.`;
  const response = await client.messages.create({
    model: state.settings.model, max_tokens: 1024, system: context,
    messages: session.history.slice(-12)
  });
  const answer = response.content.filter(block => block.type === "text").map(block => block.text).join("\n");
  session.history.push({ role: "assistant", content: answer });
  return { text: answer, log: [] };
}

async function handle(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const session = getSession(req);
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  res.setHeader("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
  if (process.env.NODE_ENV === "production") res.setHeader("Strict-Transport-Security", "max-age=63072000; includeSubDomains");

  if (req.method === "GET" && url.pathname === "/health") return json(res, 200, { status: "ok" });
  if (req.method === "GET" && url.pathname === "/login.html") {
    return sendFile(res, path.join(ROOT, "web", "login.html"), "login.html", "text/html; charset=utf-8", "inline");
  }
  if (req.method === "GET" && url.pathname === "/login.js") {
    return sendFile(res, path.join(ROOT, "web", "login.js"), "login.js", "text/javascript; charset=utf-8", "inline");
  }
  if (req.method === "GET" && url.pathname === "/renderer.js") {
    return sendFile(res, path.join(ROOT, "renderer.js"), "renderer.js", "text/javascript; charset=utf-8", "inline");
  }
  if (req.method === "GET" && url.pathname === "/favicon.svg") {
    return sendFile(res, path.join(ROOT, "web", "favicon.svg"), "favicon.svg", "image/svg+xml", "inline");
  }
  if (req.method === "GET" && url.pathname === "/favicon.ico") {
    res.writeHead(204, { "Cache-Control": "public, max-age=86400" });
    return res.end();
  }
  if (req.method === "GET" && url.pathname === "/styles.css") {
    return sendFile(res, path.join(ROOT, "styles.css"), "styles.css", "text/css; charset=utf-8", "inline");
  }
  if (req.method === "GET" && url.pathname === "/omes-logo.png") {
    return sendFile(res, path.join(ROOT, "web", "omes-logo.png"), "omes-logo.png", "image/png", "inline");
  }
  if (req.method === "POST" && url.pathname === "/api/login") {
    const ip = req.socket.remoteAddress || "unknown";
    for (const [address, value] of loginAttempts) {
      if (value.until <= Date.now()) loginAttempts.delete(address);
    }
    const attempts = loginAttempts.get(ip) || { count: 0, until: Date.now() + 15 * 60 * 1000 };
    if (attempts.until < Date.now()) { attempts.count = 0; attempts.until = Date.now() + 15 * 60 * 1000; }
    if (attempts.count >= 10 || (!loginAttempts.has(ip) && loginAttempts.size >= 10000)) {
      return json(res, 429, { error: "Demasiadas tentativas. Tenta novamente mais tarde." });
    }
    const body = await readJson(req);
    const expected = crypto.createHash("sha256").update(SITE_PASSWORD).digest();
    const provided = crypto.createHash("sha256").update(String(body.password || "")).digest();
    if (!crypto.timingSafeEqual(expected, provided)) {
      attempts.count++;
      loginAttempts.set(ip, attempts);
      return json(res, 401, { error: "Palavra-passe incorreta." });
    }
    loginAttempts.delete(ip);
    setSession(res);
    return json(res, 200, { ok: true });
  }
  if (req.method === "POST" && url.pathname === "/api/logout") {
    if (session) sessions.delete(session.id);
    res.setHeader("Set-Cookie", "omes_sid=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0");
    return json(res, 200, { ok: true });
  }
  if (req.method === "GET" && url.pathname === "/") {
    return sendFile(res, path.join(ROOT, session ? "index.html" : path.join("web", "login.html")),
      session ? "index.html" : "login.html", "text/html; charset=utf-8", "inline");
  }
  if (!url.pathname.startsWith("/api/")) return json(res, 404, { error: "Não encontrado." });
  if (!session) return json(res, 401, { error: "Sessão expirada." });
  if (req.method !== "GET" && !sameOrigin(req)) return json(res, 403, { error: "Origem inválida." });

  if (req.method === "POST" && url.pathname === "/api/call") {
    const body = await readJson(req);
    const result = await call(body.name, body.args || {}, session);
    return json(res, 200, result);
  }
  if (req.method === "POST" && url.pathname === "/api/upload") {
    const { fields, file } = await readUpload(req);
    return json(res, 200, await upload(fields.action, file));
  }
  if (req.method === "GET" && url.pathname.startsWith("/api/download/")) {
    const id = decodeURIComponent(url.pathname.slice("/api/download/".length));
    const item = state.queue.find(entry => entry.id === id);
    if (!item) return json(res, 404, { error: "Documento inexistente." });
    return sendFile(res, item.file, path.basename(item.file), "application/pdf");
  }
  if (req.method === "GET" && url.pathname === "/api/inventory.csv") {
    const csv = toCsv(INV_F, state.inventory.map(item => INV_F.map(field => item[field] ?? "")));
    res.writeHead(200, {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": "attachment; filename=\"inventario.csv\"",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    });
    return res.end(csv);
  }
  return json(res, 404, { error: "Não encontrado." });
}

async function start() {
  await loadState();
  const server = http.createServer((req, res) => {
    handle(req, res).catch(error => {
      console.error(error);
      if (!res.headersSent) json(res, error.status || 400, { error: error.message || "Erro interno." });
      else res.destroy(error);
    });
  });
  server.listen(PORT, "0.0.0.0", () => console.log(`OMES Logistics web app listening on port ${PORT}`));
}

start().catch(error => {
  console.error("Unable to start web app:", error);
  process.exitCode = 1;
});
