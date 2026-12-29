const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { PDFDocument } = require("pdf-lib");

const password = "integration-test-password";
const port = 31000 + Math.floor(Math.random() * 10000);
const base = `http://127.0.0.1:${port}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "omes-web-test-"));
let child;
let cookie;

test("web service requires auth and supports uploads, PDF generation, and downloads", async t => {
  t.after(async () => {
    child?.kill("SIGTERM");
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  child = spawn(process.execPath, [path.join(__dirname, "..", "web-server.js")], {
    env: { ...process.env, SITE_PASSWORD: password, DATA_DIR: dataDir, PORT: String(port) },
    stdio: "ignore"
  });
  let ready = false;
  for (let attempt = 0; attempt < 80; attempt++) {
    if (child.exitCode !== null) throw new Error(`web server exited (${child.exitCode})`);
    try {
      const response = await fetch(`${base}/health`);
      if (response.ok) { ready = true; break; }
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal(ready, true, "web server should start");

  const root = await fetch(base);
  assert.equal(root.status, 200);
  assert.match(await root.text(), /Iniciar sessão/);
  assert.match(root.headers.get("content-disposition"), /^inline/);
  const logo = await fetch(`${base}/omes-logo.png`);
  assert.equal(logo.status, 200);
  assert.match(logo.headers.get("content-type"), /image\/png/);
  assert.deepEqual(Buffer.from(await logo.arrayBuffer()).subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  assert.equal((await fetch(`${base}/api/call`, { method: "POST", body: "{}" })).status, 401);

  const login = async pass => fetch(`${base}/api/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: pass })
  });
  assert.equal((await login("incorrect-password")).status, 401);
  const loggedIn = await login(password);
  assert.equal(loggedIn.status, 200);
  cookie = loggedIn.headers.get("set-cookie").split(";")[0];
  const appPage = await fetch(base, { headers: { Cookie: cookie } });
  assert.match(await appPage.text(), /src="\/omes-logo\.png"/);

  const call = async (name, args = {}) => {
    const response = await fetch(`${base}/api/call`, {
      method: "POST",
      headers: { Cookie: cookie, Origin: base, "Content-Type": "application/json" },
      body: JSON.stringify({ name, args })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    return result;
  };
  const inventoryItem = await call("invAdd", { item: { nome: "Caixa", quantidade: 3 } });
  assert.equal(inventoryItem.nome, "Caixa");

  const dataForm = new FormData();
  dataForm.set("action", "importData");
  dataForm.set("file", new Blob(["grupo,Nome\nG-1,Ana\n"], { type: "text/csv" }), "dados.csv");
  let response = await fetch(`${base}/api/upload`, {
    method: "POST", headers: { Cookie: cookie, Origin: base }, body: dataForm
  });
  assert.equal(response.status, 200);

  const pdf = await PDFDocument.create();
  const page = pdf.addPage();
  pdf.getForm().createTextField("Nome").addToPage(page, { x: 50, y: 700, width: 200, height: 20 });
  const templateForm = new FormData();
  templateForm.set("action", "addTemplate");
  templateForm.set("file", new Blob([await pdf.save()], { type: "application/pdf" }), "modelo.pdf");
  response = await fetch(`${base}/api/upload`, {
    method: "POST", headers: { Cookie: cookie, Origin: base }, body: templateForm
  });
  assert.equal(response.status, 200);
  const template = await response.json();
  await call("autoMap", { templateId: template.id });
  assert.equal((await call("generate", { templateId: template.id })).gerados, 1);

  const appState = await call("state");
  assert.equal(appState.queue.length, 1);
  assert.equal(appState.queue[0].file, "G-1_1.pdf");
  assert.equal(appState.queue[0].file.includes(dataDir), false);
  const downloaded = await fetch(`${base}/api/download/${appState.queue[0].id}`, { headers: { Cookie: cookie } });
  assert.equal(downloaded.status, 200);
  assert.match(downloaded.headers.get("content-type"), /application\/pdf/);
  await PDFDocument.load(Buffer.from(await downloaded.arrayBuffer()));

  const exported = await fetch(`${base}/api/inventory.csv`, { headers: { Cookie: cookie } });
  assert.equal(exported.status, 200);
  assert.match(await exported.text(), /Caixa/);
  const forged = await fetch(`${base}/api/call`, {
    method: "POST",
    headers: { Cookie: cookie, Origin: "https://attacker.example", "Content-Type": "application/json" },
    body: JSON.stringify({ name: "state" })
  });
  assert.equal(forged.status, 403);
});

test("web service refuses to start without a site password", async () => {
  const result = await new Promise(resolve => {
    const process = spawn(global.process.execPath, [path.join(__dirname, "..", "web-server.js")], {
      env: { ...global.process.env, SITE_PASSWORD: "" },
      stdio: "ignore"
    });
    process.once("exit", (code, signal) => resolve({ code, signal }));
  });
  assert.equal(result.code, 1);
});
