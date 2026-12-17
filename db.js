// Customer-facing catalog. Prices are intentionally not mapped into products.
const SHEET_URL = "https://docs.google.com/spreadsheets/d/e/2PACX-1vRFWYImNbJ0ao5z0VDk_VZwhOP1pnY2UZdFuwxtYOvKaNfEX4sInJh7uk-MlRSH9kffdZ5TjzhudLao/pub?gid=1967485424&single=true&output=csv";
const BAGS_SHEET_URL = SHEET_URL.replace('gid=1967485424','gid=614120026');
const ELECTRONICS_SHEET_URL = SHEET_URL.replace('gid=1967485424','gid=612031028');
const PRODUCT_CACHE_KEY = "bestProducts1FastCatalogProductsV4_Bags";
const PRODUCT_TIME_KEY = "bestProducts1FastCatalogTimeV4_Bags";
const CART_STORAGE_KEY = "bestProducts1FastCatalogCartV1";
const CACHE_DURATION = 5 * 60 * 1000;
const MIN_STOCK = 19;
window.perfumeDB = [];

function parseCsvRows(csvText) {
  const rows = [];
  let row = [];
  let value = "";
  let quoted = false;
  const text = String(csvText || "").replace(/^\uFEFF/, "");
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '"') {
      if (quoted && text[index + 1] === '"') {
        value += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (char === "," && !quoted) {
      row.push(value.trim());
      value = "";
    } else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && text[index + 1] === "\n") index += 1;
      row.push(value.trim());
      if (row.some(Boolean)) rows.push(row);
      row = [];
      value = "";
    } else {
      value += char;
    }
  }
  if (quoted) throw new Error("Incomplete quoted product data");
  row.push(value.trim());
  if (row.some(Boolean)) rows.push(row);
  return rows;
}

function parseCSV(csvText, dualPrice = false, bags = false) {
  const rows = parseCsvRows(csvText);
  if (rows.length < 2) return [];
  const headers = rows.shift().map((header) => header.toLowerCase());
  return rows.map((values) => {
    const record = Object.fromEntries(headers.map((header, index) => [header, values[index] || ""]));
    let id = String(record.sku || "").trim().toUpperCase();
    if (bags && !/^(?:IL-BAG|TX-BAG|BAG)-/.test(id)) id = 'BAG-' + id;
    const warehouse = id.match(/^(IL|TX|BAG)-/);
    if (bags && (!/^(?:(?:IL|TX)-)?BAG-[A-Z0-9]+(?:[-_][A-Z0-9]+)*$/.test(id) ||
        !/^\d+(?:\.\d+)?$/.test(record.stock) || !/^\d+(?:\.\d+)?$/.test(record.price_perfume_list))) return null;
    const stock = Number(record.stock);
    if (!warehouse || !record.name || !Number.isFinite(stock) || stock < MIN_STOCK || !(Number(dualPrice ? record.price_perfume_list : record.price) > 0)) return null;
    return {
      id,
      name: record.name,
      brand: record.brand || "",
      gender: record.target || "",
      ml: record.ml || "",
      img: record.image_url || "",
      stock,
      inventory: stock,
      warehouse: warehouse[1],
      top: Number(record.hot_selling_weight) || 0,
      new: Number(record.new_arrival_weight) || 0,
      notes: record.notes || "",
    };
  }).filter(Boolean);
}

function readFastCart() {
  try {
    const cart = JSON.parse(localStorage.getItem(CART_STORAGE_KEY) || "[]");
    return Array.isArray(cart) ? cart : [];
  } catch {
    return [];
  }
}

function writeFastCart(cart) {
  localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(Array.isArray(cart) ? cart : []));
}

function clearFastCart() {
  localStorage.removeItem(CART_STORAGE_KEY);
}

function getBrandCategories(products) {
  const categories = new Map();
  for (const product of products) {
    const name = String(product.brand || "").trim();
    if (!name) continue;
    const key = name.toLocaleLowerCase();
    const current = categories.get(key);
    if (current) current.count += 1;
    else categories.set(key, { name, count: 1 });
  }
  return [...categories.values()].sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }));
}

function runPageLogic() {
  if (typeof renderHome === "function") renderHome();
  if (typeof renderGridPage === "function") renderGridPage();
  if (typeof renderCart === "function") renderCart();
}

async function initProductData() {
  const cachedAt = Number(localStorage.getItem(PRODUCT_TIME_KEY));
  let cachedProducts = [];
  try {
    const parsed = JSON.parse(localStorage.getItem(PRODUCT_CACHE_KEY) || "[]");
    if (Array.isArray(parsed)) cachedProducts = parsed;
  } catch {
    // Ignore broken cache and fetch the current sheet.
  }
  if (cachedProducts.length && Date.now() - cachedAt < CACHE_DURATION) {
    window.perfumeDB = cachedProducts;
    runPageLogic();
    return;
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    let feeds;
    try {
      feeds = await Promise.all([SHEET_URL, ELECTRONICS_SHEET_URL, BAGS_SHEET_URL].map(async (url, index) => {
        const response = await fetch(`${url}&_=${Date.now()}`, { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error(`Product sheet returned ${response.status}`);
        const csv = await response.text(), rows = parseCsvRows(csv);
        const headers = (rows[0] || []).map(h => h.toLowerCase());
        const required = index ? ['sku','brand','name','price_catalog','price_perfume_list','stock','image_url','sku2'] : ['sku','name','price','stock'];
        if (!required.every(h => headers.includes(h))) throw new Error("Incomplete product sheet headers");
        const products = parseCSV(csv, Boolean(index), index === 2);
        if (index === 2 && products.some(p => !/^(?:(?:IL|TX)-)?BAG-/.test(p.id))) throw new Error("Unexpected bag row");
        if (index === 1 && products.some(p => !/^[A-Z]+-EL-/.test(p.id))) throw new Error("Unexpected electronics row");
        return index ? products : products.filter(p => !/^[A-Z]+-(?:EL|BAG)-/.test(p.id));
      }));
    } finally { controller.abort(); clearTimeout(timer); }
    const products = feeds.flat();
    if (new Set(products.map(p => p.id)).size !== products.length) throw new Error("Duplicate product SKUs");
    if (!products.length) throw new Error("Product sheet contains no available products");
    window.perfumeDB = products;
    localStorage.setItem(PRODUCT_CACHE_KEY, JSON.stringify(products));
    localStorage.setItem(PRODUCT_TIME_KEY, String(Date.now()));
    runPageLogic();
  } catch (error) {
    console.error("Could not refresh products:", error);
    if (cachedProducts.length) {
      window.perfumeDB = cachedProducts;
      runPageLogic();
    }
  }
}

document.addEventListener("DOMContentLoaded", initProductData);
