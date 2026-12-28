const test = require("node:test");
const assert = require("node:assert/strict");
const ExcelJS = require("exceljs");
const { readRows, toCsv, validateXlsx } = require("../spreadsheet");

test("reads quoted CSV using comma or semicolon delimiters", async () => {
  const commaRows = await readRows(Buffer.from('group,name\nG-1,"Ana, Silva"\n'), "data.csv");
  assert.deepEqual(commaRows, [{ group: "G-1", name: "Ana, Silva" }]);

  const semicolonRows = await readRows(Buffer.from('nome;notas\nCaixa;"frágil; manter seco"\n'), "data.csv");
  assert.deepEqual(semicolonRows, [{ nome: "Caixa", notas: "frágil; manter seco" }]);
});

test("reads xlsx files and rejects archives with excessive expanded size", async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Dados");
  sheet.addRow(["grupo", "quantidade"]);
  sheet.addRow(["G-1", 3]);
  const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
  assert.deepEqual(await readRows(buffer, "data.xlsx"), [{ grupo: "G-1", quantidade: "3" }]);

  const archive = Buffer.alloc(68);
  archive.writeUInt32LE(0x02014b50, 0);
  archive.writeUInt32LE(1, 20);
  archive.writeUInt32LE(100 * 1024 * 1024 + 1, 24);
  archive.writeUInt32LE(0x06054b50, 46);
  archive.writeUInt16LE(1, 54);
  archive.writeUInt16LE(1, 56);
  archive.writeUInt32LE(46, 58);
  assert.throws(() => validateXlsx(archive), /100 MB/);
});

test("exports quoted UTF-8 CSV", () => {
  assert.equal(
    toCsv(["nome", "notas", "quantidade"], [["Caixa", '=HYPERLINK("https://example.com")', -3]]),
    '\uFEFF"nome";"notas";"quantidade"\r\n"Caixa";"\'=HYPERLINK(""https://example.com"")";"-3"'
  );
});
