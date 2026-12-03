import express from 'express';
import puppeteer from 'puppeteer-extra';
import StealthPlugin from 'puppeteer-extra-plugin-stealth';
import * as cheerio from 'cheerio';
import cors from 'cors';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const TWOCAPTCHA_API_KEY = process.env.TWOCAPTCHA_API_KEY || '2ce058ef757a1700d76f028f651265c3';

puppeteer.use(StealthPlugin());

const app = express();
app.use(cors());
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));

// ... (mantenha todo o código de arquivos JSON, login, eventos, config, bloqueio de IP que já estava funcionando) ...

// ============ BROWSER PERSISTENTE ============
let browser;

async function getBrowser() {
  if (!browser || !browser.connected) {
    console.log("⏳ Iniciando navegador (Ambiente Linux Railway - Tela Virtual)...");
    browser = await puppeteer.launch({
      headless: false, 
      ignoreHTTPSErrors: true,
      protocolTimeout: 60000, // 1 minuto, suficiente para o clique e navegação
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-blink-features=AutomationControlled',
        '--lang=pt-BR',
        '--no-proxy-server',
        '--proxy-bypass-list=*',
        '--ignore-certificate-errors',
        '--window-position=0,0',
        '--window-size=1280,900'
      ],
      defaultViewport: null,
    });
    console.log("✅ Navegador iniciado!");
  }
  return browser;
}

// ============ FUNÇÃO PARA RESOLVER CAPTCHA DIRETAMENTE NO 2CAPTCHA ============
async function solveInvisibleCaptchaDirectly(sitekey, pageUrl) {
  console.log(`[2Captcha] Enviando tarefa direta. Sitekey: ${sitekey.substring(0, 10)}...`);
  
  const createTaskPayload = {
    clientKey: TWOCAPTCHA_API_KEY,
    task: {
      type: 'RecaptchaV2TaskProxyless',
      websiteURL: pageUrl,
      websiteKey: sitekey,
      isInvisible: true
    }
  };

  const createRes = await fetch('https://api.2captcha.com/createTask', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(createTaskPayload)
  });
  const createData = await createRes.json();

  if (createData.errorId !== 0) {
    throw new Error(`Erro ao criar tarefa no 2Captcha: ${createData.errorCode} - ${createData.errorDescription}`);
  }

  const taskId = createData.taskId;
  console.log(`[2Captcha] Tarefa criada: ${taskId}. Aguardando solução...`);

  const maxAttempts = 30;
  for (let i = 0; i < maxAttempts; i++) {
    await new Promise(r => setTimeout(r, 5000));

    const resultRes = await fetch('https://api.2captcha.com/getTaskResult', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientKey: TWOCAPTCHA_API_KEY, taskId: taskId })
    });
    const resultData = await resultRes.json();

    if (resultData.errorId !== 0) {
      throw new Error(`Erro ao consultar tarefa: ${resultData.errorCode}`);
    }

    if (resultData.status === 'ready') {
      console.log(`[2Captcha] Token recebido com sucesso!`);
      return resultData.solution.gRecaptchaResponse;
    }
    
    console.log(`[2Captcha] Ainda processando... (tentativa ${i + 1})`);
  }

  throw new Error('Timeout: 2Captcha não retornou o token a tempo.');
}

// ============ CONSULTAR RÁPIDA ============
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
    // Timeout curto para a página não travar
    page.setDefaultTimeout(45000); 
    
    await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36');
    await page.setExtraHTTPHeaders({ 'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.8' });

    console.log(`[${placa}] 🌐 Acessando Detran...`);
    const detranUrl = 'https://digital.detran.am.gov.br/site/apps/veiculo/filtroplacarenavam-consultaveiculo.jsp';
    await page.goto(detranUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });

    await page.waitForSelector('input[title="Placa"]', { timeout: 30000 });
    
    console.log(`[${placa}] ⌨️ Preenchendo Placa e Renavam...`);
    await page.evaluate((p, r) => {
      const elPlaca = document.querySelector('input[title="Placa"]');
      if (elPlaca) { elPlaca.value = p; elPlaca.dispatchEvent(new Event('input', { bubbles: true })); }
      const elRenavam = document.querySelector('input[title="Renavam"]');
      if (elRenavam) { elRenavam.value = r; elRenavam.dispatchEvent(new Event('input', { bubbles: true })); elRenavam.dispatchEvent(new Event('change', { bubbles: true })); elRenavam.dispatchEvent(new Event('blur', { bubbles: true })); }
    }, placa, renavam);

    console.log(`[${placa}] 🔍 Procurando sitekey do reCAPTCHA...`);
    const sitekey = await page.evaluate(() => {
      const el = document.querySelector('.g-recaptcha');
      return el ? el.getAttribute('data-sitekey') : null;
    });

    if (!sitekey) throw new Error('Não foi possível encontrar o sitekey do reCAPTCHA na página.');
    console.log(`[${placa}] Sitekey encontrado: ${sitekey}`);

    console.log(`[${placa}] 🤖 Resolvendo reCAPTCHA via API direta do 2Captcha...`);
    const token = await solveInvisibleCaptchaDirectly(sitekey, detranUrl);

    console.log(`[${placa}] 💉 Injetando token no campo g-recaptcha-response...`);
    await page.evaluate((t) => {
      const el = document.getElementById('g-recaptcha-response');
      if (el) {
        el.value = t;
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }
      if (window.enviar && typeof window.enviar === 'function') {
        try { window.enviar(t); } catch(e) { console.log('Callback enviar falhou:', e.message); }
      }
    }, token);

    console.log(`[${placa}] ⏳ Aguardando o site processar o token...`);
    await new Promise(r => setTimeout(r, 2000));

    console.log(`[${placa}] 🖱️ Clicando em Consultar...`);
    let dialogMessage = '';
    page.on('dialog', async dialog => {
      dialogMessage = dialog.message();
      console.log(`[${placa}] ⚠️ POPUP DETRAN:`, dialogMessage);
      try { await dialog.accept(); } catch(e) {}
    });

    // Clica forçando o submit para não travar
    await page.evaluate(() => {
      const form = document.getElementById('form');
      if (form) form.submit();
    }).catch(() => {
      console.log(`[${placa}] ℹ️ Clique disparado. A página está navegando...`);
    });

    // Espera no máximo 15 segundos pela navegação. Se não rolar, ele segue e lê a página.
    await page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {
      console.log(`[${placa}] Aviso: Tempo de navegação esgotado, lendo resultado da página atual...`);
    });

    await new Promise(r => setTimeout(r, 2000));

    const html = await page.content();
    const $ = cheerio.load(html);
    
    if (dialogMessage.includes('Código de autenticação inválido') || html.includes('Código de autenticação inválido')) {
      console.log(`[${placa}] ❌ O Detran bloqueou a consulta.`);
      return res.status(400).json({ sucesso: false, erro: "O Detran bloqueou a consulta." });
    }

    const blocoResultado = $('section.bg-white.text-dark').html();

    if (blocoResultado) {
      console.log(`[${placa}] 🎉 Sucesso!`);
      const geo = await getGeo(ip);
      const ev = { id: Date.now() + '-' + Math.random().toString(36).slice(2,8), t: Date.now(), type: 'consulta', label: placa, value: 0, meta: { placa, renavam, ip, ua: ua.slice(0,200), cidade: geo.cidade||'', uf: geo.uf||'', lat: geo.lat||'', lon: geo.lon||'', isp: geo.isp||'', dispositivo: ua.includes('Mobile')?'Celular':'PC', achou: true } };
      events.push(ev); if (events.length > 5000) events = events.slice(-5000); writeJSON(EVENTS_FILE, events);
      return res.json({ sucesso: true, html_original: blocoResultado });
    }

    console.log(`[${placa}] ⚠️ Veículo não encontrado ou sem resultado.`);
    return res.status(400).json({ sucesso: false, erro: "Veículo não encontrado." });

  } catch (error) {
    console.error(`[${placa}] ❌ ERRO NO SERVIDOR:`, error.message);
    res.status(500).json({ sucesso: false, erro: "Erro: " + error.message });
  } finally {
    if (page && !page.isClosed()) await page.close();
  }
});

// ... (resto do código: static, painel, listen) ...
