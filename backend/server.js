const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
require('dotenv').config({ path: path.join(__dirname, '.env') });
const { connectDB } = require('./db_mongo');

const authRoutes = require('./routes/auth');
const transactionRoutes = require('./routes/transactions');
const bankAccountRoutes = require('./routes/bankAccounts');
const cashRoutes = require('./routes/cash');
const summaryRoutes = require('./routes/summary');
const settingsRoutes = require('./routes/settings');
const appUpdateRoutes = require('./routes/appUpdate');
const voiceRoutes = require('./routes/voice');

const app = express();
const PORT = process.env.PORT || 5000;
const isProduction = process.env.NODE_ENV === 'production';
const MONGODB_URI = (process.env.MONGODB_URI || '').trim();

const DEFAULT_ALLOWED_ORIGINS = [
  'https://localhost',
  'http://localhost',
  'capacitor://localhost',
  'ionic://localhost'
];
const envAllowedOrigins = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((o) => o.trim().replace(/\/+$/, ''))
  .filter(Boolean);
const allowedOriginsSet = new Set([...DEFAULT_ALLOWED_ORIGINS, ...envAllowedOrigins]);

const corsOptions = {
  origin(origin, callback) {
    // Allow native mobile / curl / server-to-server requests with no Origin header
    if (!origin) return callback(null, true);
    const normalized = origin.replace(/\/+$/, '');
    if (allowedOriginsSet.has(normalized)) return callback(null, true);
    if (!isProduction && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(normalized)) {
      return callback(null, true);
    }
    return callback(null, false);
  },
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Origin', 'X-Requested-With', 'Content-Type', 'Accept', 'Authorization', 'Idempotency-Key'],
  credentials: true
};

app.use(cors(corsOptions));
app.options('*', cors(corsOptions));
app.use(express.json({ limit: '2mb' }));

// Routes
app.use('/api/auth', authRoutes);
app.use('/api/transactions', transactionRoutes);
app.use('/api/bank-accounts', bankAccountRoutes);
app.use('/api/cash', cashRoutes.router || cashRoutes);
app.use('/api/summary', summaryRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/app-update', appUpdateRoutes);
app.use('/api/voice', voiceRoutes);

// Static hosting for APK releases (optional direct hosting)
const releasesDir = path.join(__dirname, 'public', 'releases');
if (!fs.existsSync(releasesDir)) {
  fs.mkdirSync(releasesDir, { recursive: true });
}
app.use('/releases', express.static(releasesDir));

// Health check
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Connect DB & Start Server (fail fast if required production config is missing)
connectDB(MONGODB_URI)
  .then(() => {
    app.listen(PORT, '0.0.0.0', () => {
      console.log(`Money Tracker Backend API listening on port ${PORT} (0.0.0.0)`);
    });
  })
  .catch((err) => {
    console.error('Server startup aborted due to database connection error:', err.message);
    process.exit(1);
  });

