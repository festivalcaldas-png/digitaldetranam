const express = require('express');
const puppeteer = require('puppeteer-core');
const chromium = require('@sparticuz/chromium-min');
const cheerio = require('cheerio');
const cors = require('cors');

const app = express();
app.use(cors());
app.use(express.json());

let browser;

// Função para iniciar o navegador na nuvem
async function getBrowser() {
    if (!browser) {
        console.log('Iniciando o Chromium serverless...');
        browser = await puppeteer.launch({
            args: chromium.args,
            defaultViewport: chromium.defaultViewport,
            // Baixa o Chromium compactado na primeira execução
            executablePath: await chromium.executablePath(
                "https://github.com/Sparticuz/chromium/releases/download/v141.0.0/chromium-v141.0.0-pack.tar"
            ),
            headless: chromium.headless,
        });
    }
    return browser;
}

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

// O Vercel não precisa do app.listen para funcionar, mas mantemos para testes locais
if (process.env.NODE_ENV !== 'production') {
    app.listen(3000, () => console.log('Servidor rodando na porta 3000'));
}

module.exports = app;