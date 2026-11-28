import express from 'express';
import puppeteer from 'puppeteer-core';
import chromium from '@sparticuz/chromium-min';
import * as cheerio from 'cheerio';
import cors from 'cors';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
// Serve o frontend (index.html) direto pelo domínio do Railway
app.use(express.static(__dirname));
app.use(cors());
app.use(express.json());

let browser;

// Função para iniciar o navegador na nuvem
async function getBrowser() {
    if (!browser) {
        console.log('Iniciando o Chromium...');
        // 1) Tenta usar o Chromium do sistema (instalado pelo Nixpacks no Railway)
        // O nixpacks.toml já seta PUPPETEER_EXECUTABLE_PATH=/root/.nix-profile/bin/chromium
        let executablePath = process.env.PUPPETEER_EXECUTABLE_PATH || '/root/.nix-profile/bin/chromium';
        if (!fs.existsSync(executablePath)) {
            console.log('Chromium do sistema não achado, baixando pack v158...');
            // 2) Se não achar o do sistema, baixa o pack da versão 158 (mesma do package.json)
            executablePath = await chromium.executablePath(
                "https://github.com/Sparticuz/chromium/releases/download/v158.0.0/chromium-v158.0.0-pack.tar"
            );
        } else {
            console.log('Usando Chromium do sistema:', executablePath);
        }
        browser = await puppeteer.launch({
            args: [...chromium.args, '--no-sandbox', '--disable-setuid-sandbox'],
            defaultViewport: chromium.defaultViewport,
            executablePath,
            headless: chromium.headless,
        });
    }
    return browser;
}

app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'index.html'));
});

app.post('/api/consultar-rapida', async (req, res) => {
    const { placa, renavam } = req.body;

    if (!placa || !renavam) {
        return res.status(400).json({ erro: "Por favor, envie placa e renavam no JSON." });
    }

    let page;
    try {
        const b = await getBrowser();
        page = await b.newPage();
        
        await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36');

        const urlFiltro = 'https://digital.detran.am.gov.br/site/apps/veiculo/filtroplacarenavam-consultaveiculo.jsp';
        await page.goto(urlFiltro, { waitUntil: 'domcontentloaded' });

        await page.waitForSelector('input[title="Placa"]');
        await page.type('input[title="Placa"]', placa);
        await page.type('input[title="Renavam"]', renavam);

        await Promise.all([
            page.waitForNavigation({ waitUntil: 'domcontentloaded' }), 
            page.click('#submeter')
        ]);

        const html = await page.content();
        const $ = cheerio.load(html);

        const blocoResultado = $('section.bg-white.text-dark').html();

        if (blocoResultado) {
            res.json({ 
                sucesso: true, 
                html_original: blocoResultado
            });
        } else {
            const textoPagina = $('body').text().toLowerCase();
            if (textoPagina.includes('não encontrado') || textoPagina.includes('não existe') || textoPagina.includes('inválido') || textoPagina.includes('não confere')) {
                res.status(400).json({ sucesso: false, erro: "Veículo não encontrado. Verifique se a Placa e o Renavam estão corretos." });
            } else {
                res.status(400).json({ sucesso: false, erro: "O Detran não retornou a página de resultado. Tente novamente mais tarde." });
            }
        }

    } catch (error) {
        console.error("Erro na consulta:", error);
        res.status(500).json({ sucesso: false, erro: "Erro interno no servidor. " + error.message });
    } finally {
        if (page) await page.close();
    }
});

// Railway precisa do app.listen sempre - usa a porta dele, ou 3000 no local
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log('Servidor rodando na porta ' + PORT));

export default app;
