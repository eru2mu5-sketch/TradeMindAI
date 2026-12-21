
const TIMEFRAMES = {
  '4h': { bybit: '240', okx: '4H', binance: '4h', ms: 14400000 },
  '1h': { bybit: '60', okx: '1H', binance: '1h', ms: 3600000 },
  '15m': { bybit: '15', okx: '15m', binance: '15m', ms: 900000 },
  '5m': { bybit: '5', okx: '5m', binance: '5m', ms: 300000 },
};

const PROVIDERS = ['Bybit', 'OKX', 'Binance'];

function normalizeSymbol(symbol) {
  const normalized = String(symbol || '')
    .replace('/', '')
    .replace('-', '')
    .toUpperCase();

  if (!/^[A-Z0-9]{5,30}$/.test(normalized)) {
    throw new Error('Invalid crypto symbol');
  }

  return normalized;
}

function getMarketMode(mode) {
  if (mode !== 'spot' && mode !== 'futures') {
    throw new Error('Market mode must be spot or futures');
  }
  return mode;
}

async function requestJson(url) {
  const response = await fetch(url, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(10000),
  });

  if (!response.ok) {
    throw new Error(`Exchange HTTP ${response.status}`);
  }

  return response.json();
}

function validateNumber(value, field) {
  const number = Number(value);
  if (!Number.isFinite(number)) {
    throw new Error(`Invalid ${field} returned by exchange`);
  }
  return number;
}

function normalizeCandles(rows, format, timeframe) {
  if (!Array.isArray(rows) || rows.length < 20) {
    throw new Error('Insufficient candle data');
  }

  const intervalMs = TIMEFRAMES[timeframe].ms;
  const now = Date.now();

  const candles = rows.map((row) => {
    let timestamp;
    let open;
    let high;
    let low;
    let close;
    let volume;

    if (format === 'bybit') {
      timestamp = Number(row[0]);
      open = Number(row[1]);
      high = Number(row[2]);
      low = Number(row[3]);
      close = Number(row[4]);
      volume = Number(row[5]);
    } else if (format === 'okx') {
      timestamp = Number(row[0]);
      open = Number(row[1]);
      high = Number(row[2]);
      low = Number(row[3]);
      close = Number(row[4]);
      volume = Number(row[5]);
    } else {
      timestamp = Number(row[0]);
      open = Number(row[1]);
      high = Number(row[2]);
      low = Number(row[3]);
      close = Number(row[4]);
      volume = Number(row[5]);
    }

    if (
      !Number.isFinite(timestamp) ||
      ![open, high, low, close, volume].every(Number.isFinite) ||
      open <= 0 ||
      high <= 0 ||
      low <= 0 ||
      close <= 0 ||
      volume < 0 ||
      high < Math.max(open, close, low) ||
      low > Math.min(open, close, high)
    ) {
      throw new Error('Invalid candle received from exchange');
    }

    const closeTime = timestamp + intervalMs - 1;

    return {
      timestamp,
      closeTime,
      open,
      high,
      low,
      close,
      volume,
      isClosed: now > closeTime,
    };
  });

  candles.sort((a, b) => a.timestamp - b.timestamp);

  for (let i = 1; i < candles.length; i++) {
    if (candles[i].timestamp <= candles[i - 1].timestamp) {
      throw new Error('Duplicate or unordered candle timestamps');
    }
  }

  return candles;
}

async function fetchBybitTicker(symbol, mode) {
  const category = mode === 'spot' ? 'spot' : 'linear';

  const data = await requestJson(
    `https://api.bybit.com/v5/market/tickers?category=${category}&symbol=${symbol}`
  );

  if (data.retCode !== 0 || !data.result?.list?.[0]) {
    throw new Error('Bybit ticker unavailable');
  }

  const item = data.result.list[0];

  return {
    price: validateNumber(item.lastPrice, 'price'),
    change24h: validateNumber(item.price24hPcnt, 'change') * 100,
    high24h: validateNumber(item.highPrice24h, 'high'),
    low24h: validateNumber(item.lowPrice24h, 'low'),
    volume24h: validateNumber(item.volume24h, 'volume'),
    timestamp: Date.now(),
  };
}

async function fetchBybitCandles(symbol, mode, timeframe) {
  const category = mode === 'spot' ? 'spot' : 'linear';

  const data = await requestJson(
    `https://api.bybit.com/v5/market/kline?category=${category}&symbol=${symbol}&interval=${TIMEFRAMES[timeframe].bybit}&limit=100`
  );

  if (data.retCode !== 0) {
    throw new Error('Bybit candle request failed');
  }

  return normalizeCandles(data.result?.list, 'bybit', timeframe);
}

async function fetchOkxTicker(symbol, mode) {
  const instId = mode === 'spot'
    ? symbol.replace(/([A-Z0-9]+)(USDT)$/, '$1-USDT')
    : symbol.replace(/([A-Z0-9]+)(USDT)$/, '$1-USDT-SWAP');

  const data = await requestJson(
    `https://www.okx.com/api/v5/market/ticker?instId=${instId}`
  );

  if (data.code !== '0' || !data.data?.[0]) {
    throw new Error('OKX ticker unavailable');
  }

  const item = data.data[0];
  const price = validateNumber(item.last, 'price');
  const open = validateNumber(item.open24h, '24-hour open');

  return {
    price,
    change24h: open > 0 ? ((price - open) / open) * 100 : 0,
    high24h: validateNumber(item.high24h, 'high'),
    low24h: validateNumber(item.low24h, 'low'),
    volume24h: validateNumber(
      mode === 'spot' ? item.vol24h : item.volCcy24h,
      'volume'
    ),
    timestamp: Number(item.ts) || Date.now(),
  };
}

async function fetchOkxCandles(symbol, mode, timeframe) {
  const instId = mode === 'spot'
    ? symbol.replace(/([A-Z0-9]+)(USDT)$/, '$1-USDT')
    : symbol.replace(/([A-Z0-9]+)(USDT)$/, '$1-USDT-SWAP');

  const data = await requestJson(
    `https://www.okx.com/api/v5/market/candles?instId=${instId}&bar=${TIMEFRAMES[timeframe].okx}&limit=100`
  );

  if (data.code !== '0') {
    throw new Error('OKX candle request failed');
  }

  return normalizeCandles(data.data, 'okx', timeframe);
}

async function fetchBinanceTicker(symbol, mode) {
  const baseUrl = mode === 'spot'
    ? 'https://api.binance.com/api/v3'
    : 'https://fapi.binance.com/fapi/v1';

  const data = await requestJson(
    `${baseUrl}/ticker/24hr?symbol=${symbol}`
  );

  return {
    price: validateNumber(data.lastPrice, 'price'),
    change24h: validateNumber(data.priceChangePercent, 'change'),
    high24h: validateNumber(data.highPrice, 'high'),
    low24h: validateNumber(data.lowPrice, 'low'),
    volume24h: validateNumber(data.volume, 'volume'),
    timestamp: Number(data.closeTime) || Date.now(),
  };
}

async function fetchBinanceCandles(symbol, mode, timeframe) {
  const baseUrl = mode === 'spot'
    ? 'https://api.binance.com/api/v3'
    : 'https://fapi.binance.com/fapi/v1';

  const data = await requestJson(
    `${baseUrl}/klines?symbol=${symbol}&interval=${TIMEFRAMES[timeframe].binance}&limit=100`
  );

  return normalizeCandles(data, 'binance', timeframe);
}

async function tryProviders(operation) {
  const errors = [];

  for (const provider of PROVIDERS) {
    try {
      const result = await operation(provider);
      return { provider, result };
    } catch (error) {
      errors.push(`${provider}: ${error.message}`);
      console.warn(`[MarketData] ${provider} unavailable: ${error.message}`);
    }
  }

  throw new Error(`All exchanges unavailable. ${errors.join('; ')}`);
}

async function getMarketSnapshot(symbol, marketMode = 'spot') {
  const normalizedSymbol = normalizeSymbol(symbol);
  const mode = getMarketMode(marketMode);

  const { provider, result } = await tryProviders(async (name) => {
    if (name === 'Bybit') return fetchBybitTicker(normalizedSymbol, mode);
    if (name === 'OKX') return fetchOkxTicker(normalizedSymbol, mode);
    return fetchBinanceTicker(normalizedSymbol, mode);
  });

  return {
    symbol,
    price: result.price,
    change24h: result.change24h,
    high24h: result.high24h,
    low24h: result.low24h,
    volume24h: result.volume24h,
    timestamp: result.timestamp,
    provider,
    status: 'LIVE',
  };
}

async function getMultiTimeframeCandles(symbol, marketMode = 'spot') {
  const normalizedSymbol = normalizeSymbol(symbol);
  const mode = getMarketMode(marketMode);

  const { provider, result } = await tryProviders(async (name) => {
    const fetchCandles = name === 'Bybit'
      ? fetchBybitCandles
      : name === 'OKX'
        ? fetchOkxCandles
        : fetchBinanceCandles;

    const [fourHour, oneHour, fifteenMinute, fiveMinute] =
      await Promise.all([
        fetchCandles(normalizedSymbol, mode, '4h'),
        fetchCandles(normalizedSymbol, mode, '1h'),
        fetchCandles(normalizedSymbol, mode, '15m'),
        fetchCandles(normalizedSymbol, mode, '5m'),
      ]);

    return {
      fourHour,
      oneHour,
      fifteenMinute,
      fiveMinute,
    };
  });

  return {
    provider,
    marketMode: mode,
    candles: result,
    status: 'LIVE',
  };
}

module.exports = {
  getMarketSnapshot,
  getMultiTimeframeCandles,
};
