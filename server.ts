import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import {
  handleBacktestCsv,
  handleBacktestFeeds,
  handleBacktestHydrate,
  handleBacktestRun,
  handleBacktestSync,
  handleDashboard,
  handleHealth,
  handleQuotes,
  handleQuotesStream,
  handleReset,
  handleTick,
} from './lib/aurix/handlers.js';
import { runTickEvaluation } from './lib/aurix/engine.js';

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

async function startServer() {
  const app = express();
  const httpServer = http.createServer(app);
  app.use(express.json({ limit: '4mb' }));

  // API Routes
  app.get('/api/health', handleHealth);
  app.get('/api/dashboard', handleDashboard);
  app.get('/api/quotes', handleQuotes);
  app.get('/api/quotes/stream', handleQuotesStream);
  app.post('/api/tick', handleTick);
  app.get('/api/tick', handleTick);
  app.get('/api/backtest', handleBacktestRun);
  app.post('/api/backtest', handleBacktestRun);
  app.post('/api/backtest/sync', handleBacktestSync);
  app.get('/api/backtest/feeds', handleBacktestFeeds);
  app.post('/api/backtest/hydrate', handleBacktestHydrate);
  app.get('/api/backtest/csv', handleBacktestCsv);
  app.post('/api/reset', handleReset);
  app.get('/api/reset', handleReset);

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.ENABLE_HMR === 'true' ? { server: httpServer } : false,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build output not found. Run npm run build.');
      }
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`[Aurix Gold] Server listening on http://0.0.0.0:${PORT}`);

    // Persistent 24/5 background tick worker (60s cadence) when hosted on Express
    setTimeout(() => {
      runTickEvaluation().catch(() => {});
    }, 3000);

    setInterval(() => {
      runTickEvaluation().catch(() => {});
    }, 60_000);
  });
}

startServer().catch((err) => {
  console.error('[Aurix Gold] Fatal server error:', err);
  process.exit(1);
});
