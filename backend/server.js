const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const { connectDB } = require('./db_mongo');

const authRoutes = require('./routes/auth');
const transactionRoutes = require('./routes/transactions');
const bankAccountRoutes = require('./routes/bankAccounts');
const cashRoutes = require('./routes/cash');
const summaryRoutes = require('./routes/summary');
const settingsRoutes = require('./routes/settings');
const appUpdateRoutes = require('./routes/appUpdate');

const app = express();
const PORT = process.env.PORT || 5000;
const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/money_tracker';

app.use(cors());
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(200);
  }
  next();
});
app.use(express.json());

// Routes
app.use('/api/auth', authRoutes);
app.use('/api/transactions', transactionRoutes);
app.use('/api/bank-accounts', bankAccountRoutes);
app.use('/api/cash', cashRoutes.router || cashRoutes);
app.use('/api/summary', summaryRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/app-update', appUpdateRoutes);

// Static hosting for APK releases (optional direct hosting)
const releasesDir = path.join(__dirname, 'public', 'releases');
if (!fs.existsSync(releasesDir)) {
  fs.mkdirSync(releasesDir, { recursive: true });
}
app.use('/releases', express.static(releasesDir));

// Health check
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', database: 'MongoDB Atlas', timestamp: new Date().toISOString() });
});

// Connect DB & Start Server
connectDB(MONGODB_URI).then(() => {
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Money Tracker Backend API connected to MongoDB Atlas on port ${PORT} (0.0.0.0)`);
  });
});

