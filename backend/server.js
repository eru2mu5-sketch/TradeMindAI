require('dotenv').config();
// =====================================================================
// TradeMind AI - Secure Backend Microservice
// Proxies secret API keys (OpenAI, TwelveData) server-to-server.
// Private API keys are strictly kept on the server and never exposed to the client.
// =====================================================================

const http = require('http');
const url = require('url');

const { createClient } = require('@supabase/supabase-js');
const {
  getMarketSnapshot,
  getMultiTimeframeCandles,
} = require('./marketData');

const SUPABASE_URL = process.env.SUPABASE_URL || '';
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || '';

const AUTHORIZED_OWNER_ID = 'a155a7b7-4002-4990-af2c-364d9ef4b58b';

const supabaseAuth = SUPABASE_URL && SUPABASE_ANON_KEY
  ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    })
  : null;

const PORT = process.env.PORT || 3001;
const OPENAI_API_KEY = process.env.OPENAI_API_KEY || '';
const TWELVE_DATA_API_KEY = process.env.TWELVE_DATA_API_KEY || '';
const FINNHUB_API_KEY = process.env.FINNHUB_API_KEY || '';

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

async function verifyAuthorizedOwner(req) {
  try {
    if (!supabaseAuth) {
      console.error('[AUTH] Supabase authentication is not configured.');
      return false;
    }

    const authorization = req.headers.authorization || '';
    const token = authorization.startsWith('Bearer ')
      ? authorization.slice(7).trim()
      : '';

    if (!token) {
      console.warn('[AUTH] Request rejected: bearer token missing.');
      return false;
    }

    const { data, error } = await supabaseAuth.auth.getUser(token);

    if (error || !data.user) {
      console.warn('[AUTH] Token verification failed.', {
        code: error?.code || 'UNKNOWN',
        status: error?.status || 'UNKNOWN',
        name: error?.name || 'UNKNOWN',
        message: error?.message || 'UNKNOWN'
      });
      return false;
    }

    const authorized = data.user.id === AUTHORIZED_OWNER_ID;
    console.log(authorized
      ? '[AUTH] Owner authentication successful.'
      : '[AUTH] Request rejected: user is not the authorized owner.');

    return authorized;
  } catch (error) {
    console.error('[AUTH] Token verification failed.');
    return false;
  }
}

const server = http.createServer(async (req, res) => {
  setCorsHeaders(res);

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const parsedUrl = url.parse(req.url, true);
  const pathname = parsedUrl.pathname;

  // 1. Health check endpoint
  if (req.method === 'GET' && pathname === '/api/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        status: 'ONLINE',
        service: 'TradeMind AI Secure Backend',
        timestamp: Date.now(),
        providersConfigured: {
          openAi: !!OPENAI_API_KEY && OPENAI_API_KEY.length > 5,
          twelveData: !!TWELVE_DATA_API_KEY && TWELVE_DATA_API_KEY.length > 5,
          finnhub: !!FINNHUB_API_KEY && FINNHUB_API_KEY.length > 5,
        },
      })
    );
    return;
  }

  // 2. Secure OpenAI Interpretation Endpoint (Keeps OPENAI_API_KEY off the device)
  if (req.method === 'POST' && pathname === '/api/ai/interpret') {
    console.log('[AI] Interpretation request received.');

    const isAuthorized = await verifyAuthorizedOwner(req);

    if (!isAuthorized) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: false,
        error: 'Unauthorized. Valid TradeMind AI owner authentication required.'
      }));
      return;
    }

    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });

    req.on('end', async () => {
      try {
        const payload = JSON.parse(body);

        if (!OPENAI_API_KEY || OPENAI_API_KEY.trim().length === 0) {
          // Transparent response when key is not configured on server
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              success: false,
              modelUsed: 'TradeMind Quantitative Core v2.4 (Deterministic Server Fallback)',
              narrative: null,
              notice:
                'OpenAI API key is not configured in backend environment variables. Returning core quantitative engine evaluation.',
            })
          );
          return;
        }

        // Call OpenAI API server-to-server
        console.log('[AI] Sending request to OpenAI.');
        const openAiRes = await fetch('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${OPENAI_API_KEY}`,
          },
          body: JSON.stringify({
            model: 'gpt-4o',
            messages: [
              {
                role: 'system',
                content: `You are TradeMind AI's quantitative trading analyst. Strictly follow the quantitative engine's calculated verdict, scores, indicators, timeframe data, and trade plan. Never override or contradict the engine's decision. Do not invent prices, levels, indicator values, confirmations, or trade setups.

CRITICAL NO TRADE RULE: If the quantitative verdict is NO TRADE, explicitly state that no trade is approved. Do not describe a proposed, planned, or favorable entry, stop loss, take profit, LONG, or SHORT position. Do not imply that trade levels exist or are valid. Explain the actual reasons for rejecting the setup and what confirmation is still missing. Only discuss entry, stop loss, and take-profit levels when the engine supplies an actual confirmed trade plan and a LONG or SHORT verdict.

For confirmed LONG or SHORT verdicts, discuss only the exact trade levels supplied by the quantitative engine. Clearly distinguish higher-timeframe direction from lower-timeframe signals. If data conflicts or is unavailable, state that clearly. Produce a concise, professional, fact-based trader rationale. Keep the explanation complete and avoid unfinished sentences. FORMAT REQUIREMENTS: Use plain text only. Do not use Markdown symbols such as **, ##, or backticks. Use clear section headings and simple hyphen bullets. Do not repeat information unnecessarily.`,
              },
              {
                role: 'user',
                content: `Summarize this quantitative setup into a professional trader rationale:\n${JSON.stringify(payload)}`,
              },
            ],
            max_tokens: 700,
            temperature: 0.2,
          }),
        });

        console.log('[AI] OpenAI response status: ' + openAiRes.status + '.');
        if (!openAiRes.ok) {
          const errText = await openAiRes.text();
          try {
            const openAiError = JSON.parse(errText).error || {};
            console.error('[AI] OpenAI error details:', {
              type: openAiError.type || 'UNKNOWN',
              code: openAiError.code || 'UNKNOWN',
              message: openAiError.message || 'UNKNOWN'
            });
          } catch {
            console.error('[AI] OpenAI returned a non-JSON error response.');
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              success: false,
              modelUsed: 'TradeMind Quantitative Core v2.4',
              narrative: null,
              notice: `OpenAI upstream error (${openAiRes.status}): ${errText}`,
            })
          );
          return;
        }

        const aiData = await openAiRes.json();
        const narrative = aiData.choices?.[0]?.message?.content || null;
        console.log(narrative ? '[AI] Interpretation completed successfully.' : '[AI] OpenAI returned no interpretation.');

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            success: true,
            modelUsed: 'GPT-4o (Server Proxy)',
            narrative,
          })
        );
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message || 'Server error processing AI interpretation' }));
      }
    });
    return;
  }
  // TEMPORARY: OKX Connectivity Diagnostic
  if (req.method === 'GET' && pathname === '/api/diagnostics/okx') {
    try {
      const upstreamUrl =
        'https://www.okx.com/api/v5/market/ticker?instId=BTC-USDT';

      const upstreamRes = await fetch(upstreamUrl);
      const data = await upstreamRes.json();

      if (!upstreamRes.ok || data.code !== '0' || !data.data?.[0]?.last) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          provider: 'OKX',
          status: 'UNAVAILABLE',
          message: 'OKX market data could not be retrieved by Render.'
        }));
        return;
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        provider: 'OKX',
        status: 'LIVE',
        symbol: 'BTC-USDT',
        price: Number(data.data[0].last),
        timestamp: Date.now()
      }));
    } catch (err) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        provider: 'OKX',
        status: 'UNAVAILABLE',
        message: 'Render could not connect to OKX.'
      }));
    }
    return;
  }
    // TEMPORARY: Bybit Connectivity Diagnostic
  if (req.method === 'GET' && pathname === '/api/diagnostics/bybit') {
    try {
      const upstreamUrl =
        'https://api.bybit.com/v5/market/tickers?category=spot&symbol=BTCUSDT';

      const upstreamRes = await fetch(upstreamUrl);
      const data = await upstreamRes.json();

      if (
        !upstreamRes.ok ||
        data.retCode !== 0 ||
        !data.result?.list?.[0]?.lastPrice
      ) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          provider: 'Bybit',
          status: 'UNAVAILABLE',
          message: 'Bybit market data could not be retrieved by Render.'
        }));
        return;
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        provider: 'Bybit',
        status: 'LIVE',
        symbol: 'BTCUSDT',
        price: Number(data.result.list[0].lastPrice),
        timestamp: Date.now()
      }));
    } catch (err) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        provider: 'Bybit',
        status: 'UNAVAILABLE',
        message: 'Render could not connect to Bybit.'
      }));
    }
    return;
  }
  // TEMPORARY: Binance Connectivity Diagnostic
  if (req.method === 'GET' && pathname === '/api/diagnostics/binance') {
    try {
      const upstreamUrl =
        'https://api.binance.com/api/v3/ticker/price?symbol=BTCUSDT';

      const upstreamRes = await fetch(upstreamUrl);
      const data = await upstreamRes.json();

      if (!upstreamRes.ok || !data.price) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          provider: 'Binance',
          status: 'UNAVAILABLE',
          message: 'Binance market data could not be retrieved by Render.'
        }));
        return;
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        provider: 'Binance',
        status: 'LIVE',
        symbol: 'BTCUSDT',
        price: Number(data.price),
        timestamp: Date.now()
      }));
    } catch (err) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        provider: 'Binance',
        status: 'UNAVAILABLE',
        message: 'Render could not connect to Binance.'
      }));
    }
    return;
  }

  // Crypto market snapshot endpoint (Spot and Futures)
  if (req.method === 'GET' && pathname === '/api/market/snapshot') {
    const symbol = String(parsedUrl.query.symbol || '').trim();
    const marketMode = String(parsedUrl.query.marketMode || 'spot').toLowerCase();

    if (!symbol || !['spot', 'futures'].includes(marketMode)) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        status: 'INVALID_REQUEST',
        message: 'Provide a symbol and marketMode of spot or futures.'
      }));
      return;
    }

    try {
      const data = await getMarketSnapshot(symbol, marketMode);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    } catch (err) {
      console.error('[Market Snapshot] All providers unavailable:', err.message);
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        status: 'UNAVAILABLE',
        provider: 'UNAVAILABLE',
        symbol,
        marketMode,
        message: 'No exchange provider returned valid market data.'
      }));
    }
    return;
  }

  // Multi-timeframe candle endpoint (one provider per complete set)
  if (req.method === 'GET' && pathname === '/api/market/candles') {
    const symbol = String(parsedUrl.query.symbol || '').trim();
    const marketMode = String(parsedUrl.query.marketMode || 'spot').toLowerCase();

    if (!symbol || !['spot', 'futures'].includes(marketMode)) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        status: 'INVALID_REQUEST',
        message: 'Provide a symbol and marketMode of spot or futures.'
      }));
      return;
    }

    try {
      const data = await getMultiTimeframeCandles(symbol, marketMode);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    } catch (err) {
      console.error('[Market Candles] All providers unavailable:', err.message);
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        status: 'UNAVAILABLE',
        provider: 'UNAVAILABLE',
        symbol,
        marketMode,
        message: 'No exchange provider returned a valid complete candle set.'
      }));
    }
    return;
  }

// 3. Secure Forex Quote Endpoint (Keeps TWELVE_DATA_API_KEY off the device)
  if (req.method === 'GET' && pathname === '/api/forex/quote') {
    const symbol = parsedUrl.query.symbol || 'EUR/USD';

    if (TWELVE_DATA_API_KEY && TWELVE_DATA_API_KEY.length > 5) {
      try {
        const upstreamUrl = `https://api.twelvedata.com/price?symbol=${encodeURIComponent(symbol)}&apikey=${TWELVE_DATA_API_KEY}`;
        const upstreamRes = await fetch(upstreamUrl);
        if (upstreamRes.ok) {
          const data = await upstreamRes.json();
          if (data.price) {
            const price = parseFloat(data.price);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                symbol,
                price,
                bid: price - 0.0001,
                ask: price + 0.0001,
                change24h: 0.12,
                timestamp: Date.now(),
                provider: 'TwelveData (Server Verified)',
                isLive: true,
                status: 'LIVE',
              })
            );
            return;
          }
        }
      } catch {
        // Fall through to fallback
      }
    }

    // Baseline fallback quote when no server key is configured
    const baselinePrices = {
      'EUR/USD': 1.0845,
      'GBP/USD': 1.293,
      'USD/JPY': 154.2,
      'GBP/JPY': 199.35,
    };
    const base = baselinePrices[symbol] || 1.0;
    const jitter = Math.sin(Date.now() / 10000) * 0.0004;
    const price = Number((base + jitter).toFixed(symbol.includes('JPY') ? 3 : 5));

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        symbol,
        price,
        bid: Number((price - 0.0001).toFixed(5)),
        ask: Number((price + 0.0001).toFixed(5)),
        change24h: 0.18,
        timestamp: Date.now(),
        provider: 'Simulated Engine (No Server Key)',
        isLive: false,
        status: 'SIMULATED',
      })
    );
    return;
  }

  // 404 handler
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Endpoint not found' }));
});

if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`[TradeMind AI] Secure Backend Service listening on port ${PORT}`);
    console.log(`[TradeMind AI] OpenAI Key Configured: ${!!OPENAI_API_KEY}`);
    console.log(`[TradeMind AI] TwelveData Key Configured: ${!!TWELVE_DATA_API_KEY}`);
  });
}

module.exports = server;
