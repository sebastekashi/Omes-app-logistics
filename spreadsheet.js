const ExcelJS = require("exceljs");
const MAX_XLSX_EXPANDED = 100 * 1024 * 1024;

function validateXlsx(buffer) {
  const eocdSignature = 0x06054b50, centralSignature = 0x02014b50;
  const searchFrom = Math.max(0, buffer.length - 22 - 0xffff);
  let eocd = -1;
  for (let offset = buffer.length - 22; offset >= searchFrom; offset--) {
    if (buffer.readUInt32LE(offset) === eocdSignature &&
        offset + 22 + buffer.readUInt16LE(offset + 20) === buffer.length) {
      eocd = offset;
      break;
    }
  }
  if (eocd < 0) throw new Error("O ficheiro Excel é inválido.");
  const entries = buffer.readUInt16LE(eocd + 10);
  const directorySize = buffer.readUInt32LE(eocd + 12);
  const directoryOffset = buffer.readUInt32LE(eocd + 16);
  if (entries === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff ||
      entries > 2048 || directoryOffset + directorySize > eocd) {
    throw new Error("O ficheiro Excel tem uma estrutura não suportada.");
  }
  let offset = directoryOffset, expandedSize = 0;
  for (let index = 0; index < entries; index++) {
    if (offset + 46 > eocd || buffer.readUInt32LE(offset) !== centralSignature) {
      throw new Error("O ficheiro Excel é inválido.");
    }
    const uncompressedSize = buffer.readUInt32LE(offset + 24);
    if (uncompressedSize === 0xffffffff) throw new Error("O ficheiro Excel tem uma estrutura não suportada.");
    expandedSize += uncompressedSize;
    if (expandedSize > MAX_XLSX_EXPANDED) throw new Error("O ficheiro Excel excede o limite de 100 MB descomprimido.");
    offset += 46 + buffer.readUInt16LE(offset + 28) + buffer.readUInt16LE(offset + 30) + buffer.readUInt16LE(offset + 32);
  }
  if (offset !== directoryOffset + directorySize) throw new Error("O ficheiro Excel é inválido.");
}

function csvRows(buffer) {
  const text = buffer.toString("utf8").replace(/^\uFEFF/, "");
  let delimiter = ",";
  let quoted = false;
  let commas = 0, semicolons = 0;
  for (const char of text.split(/\r?\n/, 1)[0]) {
    if (char === '"') quoted = !quoted;
    else if (!quoted && char === ",") commas++;
    else if (!quoted && char === ";") semicolons++;
  }
  if (semicolons > commas) delimiter = ";";

  const rows = [];
  let row = [], value = "";
  quoted = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === '"' && quoted && text[index + 1] === '"') {
      value += '"';
      index++;
    } else if (char === '"') quoted = !quoted;
    else if (!quoted && char === delimiter) {
      row.push(value);
      value = "";
    } else if (!quoted && (char === "\n" || char === "\r")) {
      if (char === "\r" && text[index + 1] === "\n") index++;
      row.push(value);
      if (row.some(cell => cell !== "")) rows.push(row);
      row = [];
      value = "";
    } else value += char;
  }
  row.push(value);
  if (row.some(cell => cell !== "")) rows.push(row);
  return rows;
}

async function readRows(buffer, filename) {
  const extension = filename.toLowerCase().split(".").pop();
  let rows;
  if (extension === "csv") {
    rows = csvRows(buffer);
  } else if (extension === "xlsx") {
    validateXlsx(buffer);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);
    const sheet = workbook.worksheets[0];
    if (!sheet) throw new Error("A folha de cálculo está vazia.");
    rows = [];
    sheet.eachRow((row, rowNumber) => {
      const values = row.values.slice(1).map((_, index) => row.getCell(index + 1).text || "");
      rows[rowNumber - 1] = values;
    });
    rows = rows.filter(Boolean);
  } else {
    throw new Error("Formato não suportado. Usa CSV ou Excel (.xlsx).");
  }

  const [headers = [], ...data] = rows;
  return data
    .map(values => Object.fromEntries(headers.map((header, index) => [header, values[index] ?? ""]).filter(([header]) => header !== "")))
    .filter(row => Object.values(row).some(value => value !== ""));
}

function toCsv(headers, rows, delimiter = ";") {
  const quote = value => {
    let text = String(value ?? "");
    if (typeof value !== "number" && /^[\s]*[=+\-@]/.test(text)) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
  };
  return "\uFEFF" + [headers, ...rows].map(row => row.map(quote).join(delimiter)).join("\r\n");
}

module.exports = { readRows, toCsv, validateXlsx };
