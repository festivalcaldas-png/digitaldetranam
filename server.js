import express from 'express';
import puppeteer from 'puppeteer-extra';
import StealthPlugin from 'puppeteer-extra-plugin-stealth';
import chromium from '@sparticuz/chromium';
import * as cheerio from 'cheerio';
import cors from 'cors';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Ativa o plugin de disfarce
puppeteer.use(StealthPlugin());

const app = express();
app.use(cors());
app.use(express.json({ limit: '5mb' })); // Aumentado para suportar o HTML grande
app.use(express.urlencoded({ extended: true }));

// ============ ARQUIVOS DE DADOS ============
const DATA_DIR = __dirname;
const EVENTS_FILE = path.join(DATA_DIR, 'events.json');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const BLOCKED_FILE = path.join(DATA_DIR, 'blocked.json');

function readJSON(file, def) {
  try { if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf-8')); } catch(e) {}
  return def;
}
function writeJSON(file, data) {
  try { fs.writeFileSync(file, JSON.stringify(data, null, 2)); } catch(e) { console.error('Erro salvar', file, e.message); }
}
let events = readJSON(EVENTS_FILE, []);
let configData = readJSON(CONFIG_FILE, { key: '', type: 'aleatoria', name: 'DETRAN AM', city: 'MANAUS', whatsapp: '', waMsg: 'Olá! Vim pelo site do Detran e preciso de ajuda com débitos.', updatedAt: Date.now() });
let blockedIPs = readJSON(BLOCKED_FILE, []);
let rateMap = new Map();
let botLog = [];

// ============ LOGIN ADMIN ============
const ADMIN_EMAIL = 'dg@dg.com';
const ADMIN_PASS = 'anonovo';
const ADMIN_TOKEN = Buffer.from(ADMIN_EMAIL + ':' + ADMIN_PASS).toString('base64');
function checkAuth(req, res, next) {
  const auth = req.headers.authorization || '';
  if (auth === 'Bearer ' + ADMIN_TOKEN) return next();
  return res.status(401).json({ erro: 'Não autorizado. Faça login.' });
}
app.post('/api/login', (req, res) => {
  const { email, senha } = req.body || {};
  if (email === ADMIN_EMAIL && senha === ADMIN_PASS) {
    return res.json({ ok: true, token: ADMIN_TOKEN, email });
  }
  return res.status(401).json({ ok: false, erro: 'E-mail ou senha incorretos.' });
});

// ============ ROBOTS.TXT ============
app.get('/robots.txt', (req, res) => {
  res.type('text/plain').send('User-agent: *\nDisallow: /\n');
});

// ============ ANTIBOT ============
const BOT_UAS = ['googlebot','bingbot','yandexbot','baiduspider','duckduckbot','facebookexternalhit','twitterbot','applebot','slurp','sogou','exabot','facebot','ia_archiver','semrushbot','ahrefsbot','mj12bot','dotbot','petalbot','bytespider','gptbot','claudebot','perplexitybot','ccbot'];
function isBotUA(ua) {
  if (!ua) return true;
  const low = ua.toLowerCase();
  if (low.includes('python') || low.includes('curl') || low.includes('wget') || low.includes('headless') || low.includes('phantomjs') || low.includes('selenium')) return true;
  return BOT_UAS.some(b => low.includes(b));
}
function getIP(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (fwd) return String(fwd).split(',')[0].trim();
  return req.ip || req.socket?.remoteAddress || 'desconhecido';
}
app.use((req, res, next) => {
  if (req.path.startsWith('/api/events') && req.method === 'GET') return next();
  if (req.path === '/api/login') return next();
  if (req.path === '/painel.html' || req.path === '/painel-detran.html') return next();
  const ua = req.headers['user-agent'] || '';
  const ip = getIP(req);
  if (blockedIPs.some(b => b.ip === ip)) {
    return res.status(403).send('Acesso bloqueado.');
  }
  if (isBotUA(ua) && !req.path.startsWith('/api/config')) {
    const ev = { id: Date.now() + '-' + Math.random().toString(36).slice(2,8), t: Date.now(), type: 'bot_bloqueado', label: ua.slice(0,120), value: 0, meta: { ip, ua: ua.slice(0,200), path: req.path, bot: BOT_UAS.find(b => ua.toLowerCase().includes(b)) || 'bot-generico' } };
    events.push(ev); if (events.length > 5000) events = events.slice(-5000);
    writeJSON(EVENTS_FILE, events);
    botLog.push(ev); if (botLog.length > 200) botLog = botLog.slice(-200);
    return res.status(403).send('Acesso negado.');
  }
  next();
});

// ============ GEOLOCALIZAÇÃO ============
async function getGeo(ip) {
  if (!ip || ip === 'desconhecido' || ip.startsWith('127.') || ip === '::1' || ip.startsWith('::ffff:127')) {
    return { cidade: 'Local', uf: '', pais: 'BR', lat: '', lon: '', isp: 'Local', ip };
  }
  const cleanIp = ip.replace('::ffff:', '');
  try {
    const r = await fetch(`http://ip-api.com/json/${cleanIp}?fields=status,message,country,countryCode,regionName,city,lat,lon,isp,query`);
    const j = await r.json();
    if (j.status === 'success') {
      return { cidade: j.city || '', uf: j.regionName || '', pais: j.countryCode || 'BR', lat: j.lat, lon: j.lon, isp: j.isp || '', ip: cleanIp };
    }
  } catch(e) {}
  try {
    const r2 = await fetch(`https://ipapi.co/${cleanIp}/json/`);
    const j2 = await r2.json();
    if (!j2.error) return { cidade: j2.city || '', uf: j2.region || '', pais: j2.country_code || 'BR', lat: j2.latitude, lon: j2.longitude, isp: j2.org || '', ip: cleanIp };
  } catch(e) {}
  return { cidade: '', uf: '', pais: 'BR', lat: '', lon: '', isp: '', ip: cleanIp };
}

// ============ RATE LIMIT ============
function checkRate(ip) {
  const now = Date.now();
  const arr = (rateMap.get(ip) || []).filter(t => now - t < 3600000);
  const last10 = arr.filter(t => now - t < 600000);
  if (last10.length >= 5) return { ok: false, msg: 'Muitas consultas. Aguarde 10 minutos.' };
  if (arr.length >= 20) return { ok: false, msg: 'Muitas consultas. Aguarde 1 hora.' };
  arr.push(now); rateMap.set(ip, arr);
  return { ok: true };
}

// ============ API EVENTS ============
app.get('/api/events', checkAuth, (req, res) => { res.json(events); });
app.post('/api/events', async (req, res) => {
  try {
    const { type, label, value, meta } = req.body || {};
    if (!type) return res.status(400).json({ erro: 'type obrigatório' });
    const ip = getIP(req);
    const ua = req.headers['user-agent'] || '';
    let geo = {};
    if (type === 'visita' || type === 'consulta' || type === 'bot_bloqueado') geo = await getGeo(ip);
    const ev = { id: Date.now() + '-' + Math.random().toString(36).slice(2,8), t: Date.now(), type, label: label || '', value: Number(value) || 0, meta: { ...(meta || {}), ip, ua: ua.slice(0,200), cidade: meta?.cidade || geo.cidade || '', uf: meta?.uf || geo.uf || '', lat: geo.lat || '', lon: geo.lon || '', isp: geo.isp || '', dispositivo: meta?.dispositivo || (ua.includes('Mobile') ? 'Celular' : 'PC') } };
    events.push(ev); if (events.length > 5000) events = events.slice(-5000); writeJSON(EVENTS_FILE, events);
    res.json({ ok: true, id: ev.id });
  } catch(e) { res.status(500).json({ erro: e.message }); }
});
app.delete('/api/events', checkAuth, (req, res) => { events = []; writeJSON(EVENTS_FILE, events); res.json({ ok: true }); });
app.post('/api/clear', checkAuth, (req, res) => { events = []; writeJSON(EVENTS_FILE, events); res.json({ ok: true }); });

// ============ API CONFIG ============
app.get('/api/config', (req, res) => { res.json(configData); });
app.post('/api/config', checkAuth, (req, res) => {
  const { key, type, name, city, whatsapp, wa, waMsg, whatsappMsg } = req.body || {};
  if (key) configData.key = String(key).trim();
  if (type) configData.type = type;
  if (name) configData.name = String(name).trim().slice(0,25);
  if (city) configData.city = String(city).trim().slice(0,15);
  if (whatsapp || wa) configData.whatsapp = String(whatsapp || wa).replace(/\D/g,'');
  if (waMsg || whatsappMsg) configData.waMsg = String(waMsg || whatsappMsg);
  configData.updatedAt = Date.now();
  writeJSON(CONFIG_FILE, configData);
  res.json({ ok: true, config: configData });
});

// ============ BLOQUEIO DE IP ============
app.post('/api/block-ip', checkAuth, (req, res) => {
  const { ip, motivo } = req.body || {};
  if (!ip) return res.status(400).json({ erro: 'IP obrigatório' });
  if (!blockedIPs.some(b => b.ip === ip)) { blockedIPs.push({ ip, motivo: motivo || 'Bloqueado no painel', t: Date.now() }); writeJSON(BLOCKED_FILE, blockedIPs); }
  res.json({ ok: true });
});
app.post('/api/unblock-ip', checkAuth, (req, res) => {
  const { ip } = req.body || {};
  blockedIPs = blockedIPs.filter(b => b.ip !== ip); writeJSON(BLOCKED_FILE, blockedIPs); res.json({ ok: true });
});
app.get('/api/blocked', checkAuth, (req, res) => { res.json(blockedIPs); });

// ============ CONSULTAR RAPIDA (COM ESPIÃO E FIX DE CSS) ============
let browser;
async function getBrowser() {
  if (!browser) {
    console.log("⏳ Iniciando navegador Chromium...");
    browser = await puppeteer.launch({
      args: [
        ...chromium.args,
        '--disable-dev-shm-usage',
        '--no-sandbox',
        '--disable-gpu',
      ],
      defaultViewport: chromium.defaultViewport,
      executablePath: await chromium.executablePath(),
      headless: true, 
      protocolTimeout: 180000,
    });
    console.log("✅ Chromium iniciado!");
  }
  return browser;
}

app.post('/api/consultar-rapida', async (req, res) => {
  const { placa, renavam } = req.body || {};
  const ip = getIP(req);
  const ua = req.headers['user-agent'] || '';
  
  if (!placa || !renavam) return res.status(400).json({ erro: "Envie placa e renavam." });
  const rate = checkRate(ip);
  if (!rate.ok) return res.status(429).json({ sucesso: false, erro: rate.msg });

  let page;
  try {
    const b = await getBrowser();
    page = await b.newPage();
    
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      const type = req.resourceType();
      if (['image', 'font', 'media'].includes(type)) {
        req.abort();
      } else {
        req.continue();
      }
    });

    await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36');
    
    console.log("🌐 Acessando Detran...");
    await page.goto('https://digital.detran.am.gov.br/site/apps/veiculo/filtroplacarenavam-consultaveiculo.jsp', { waitUntil: 'domcontentloaded', timeout: 60000 });
    
    console.log("⌨️ Preenchendo Placa...");
    await page.waitForSelector('input[title="Placa"]');
    await page.type('input[title="Placa"]', placa, { delay: 150 });

    console.log("⌨️ Preenchendo Renavam...");
    await page.evaluate((val) => {
      const input = document.querySelector('input[title="Renavam"]');
      input.value = val;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, renavam);
    
    await new Promise(r => setTimeout(r, 1000));

    console.log("🖱️ Clicando em Consultar...");
    await page.click('#submeter');
    
    console.log("⏳ Lendo resultado (máximo 30s)...");
    
    try {
      await page.waitForSelector('section.bg-white.text-dark', { timeout: 30000 });
    } catch (timeoutError) {
      console.log("⚠️ Timeout esperando a tabela. Lendo o que tiver na tela...");
    }

    let blocoResultado = null;
    try {
      blocoResultado = await page.$eval('section.bg-white.text-dark', el => el.innerHTML);
    } catch (e) {
      const bodyHtml = await page.evaluate(() => document.body.innerHTML);
      const $body = cheerio.load(bodyHtml);
      
      if ($body.text().includes('Código de autenticação inválido')) {
         return res.status(400).json({ sucesso: false, erro: "O Detran bloqueou a consulta (Código inválido)." });
      }
      if ($body.text().toLowerCase().includes('não encontrado')) {
         return res.status(400).json({ sucesso: false, erro: "Veículo não encontrado." });
      }
      return res.status(400).json({ sucesso: false, erro: "O Detran não retornou a tabela de resultados." });
    }

    if (blocoResultado) {
      console.log("🎉 Sucesso!");
      
      // === ESPIÃO: Extrai o texto limpo para ver no log ===
      const $result = cheerio.load(blocoResultado);
      const textoResultado = $result.text().replace(/\s+/g, ' ').trim();
      console.log("🕵️ CONTEÚDO DO DETRAN:");
      console.log(textoResultado.substring(0, 1000) + "...");
      
      // === FIX DO CSS: Remove classes que escondem a tabela, força a exibição ===
      // Limpa os atributos 'style' e 'class' que o Detran usa para esconder no seu site
      $result('*').removeAttr('style').removeAttr('hidden');
      const htmlLimpo = $result.html();

      const geo = await getGeo(ip);
      const ev = { id: Date.now()+'-'+Math.random().toString(36).slice(2,8), t: Date.now(), type: 'consulta', label: placa, value: 0, meta: { placa, renavam, ip, ua: ua.slice(0,200), cidade: geo.cidade||'', uf: geo.uf||'', lat: geo.lat||'', lon: geo.lon||'', isp: geo.isp||'', dispositivo: ua.includes('Mobile')?'Celular':'PC', achou: true } };
      events.push(ev); if (events.length>5000) events=events.slice(-5000); writeJSON(EVENTS_FILE, events);
      
      // Devolve o HTML limpo
      return res.json({ sucesso: true, html_original: htmlLimpo });
    } else {
      return res.status(400).json({ sucesso: false, erro: "O Detran não retornou a página de resultado." });
    }
  } catch (error) {
    console.error("❌ ERRO NO SERVIDOR:", error.message);
    res.status(500).json({ sucesso: false, erro: "Erro: " + error.message });
  } finally {
    if (page) await page.close();
  }
});

// Servir arquivos estáticos
app.use(express.static(__dirname));
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
app.get('/painel', (req, res) => res.sendFile(path.join(__dirname, 'painel.html')));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log('Servidor Detran + Painel rodando na porta ' + PORT));
export default app;
