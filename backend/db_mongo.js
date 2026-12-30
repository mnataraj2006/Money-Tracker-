const mongoose = require('mongoose');

const LOCAL_MONGODB_URI = 'mongodb://127.0.0.1:27017/money_tracker';

const connectDB = async (uri) => {
  const isProduction = process.env.NODE_ENV === 'production';
  const configuredUri = (uri || process.env.MONGODB_URI || '').trim();

  if (isProduction && !configuredUri) {
    throw new Error('FATAL: MONGODB_URI environment variable is required in production.');
  }

  const targetUri = configuredUri || LOCAL_MONGODB_URI;
  const isLocal = targetUri.includes('127.0.0.1') || targetUri.includes('localhost');

  try {
    await mongoose.connect(targetUri, { serverSelectionTimeoutMS: 5000 });
    console.log(`MongoDB connected successfully! (${isLocal ? 'Local MongoDB' : 'Configured Remote MongoDB'})`);
  } catch (err) {
    console.error(`MongoDB connection failed: ${err.message}`);
    throw err;
  }
};

// User Schema
const userSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  googleId: { type: String, unique: true, sparse: true, index: true },
  fullName: { type: String, required: true },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  profileImage: { type: String, default: '' },
  passwordHash: { type: String, default: '' },
  googleDrive: {
    connected: { type: Boolean, default: false },
    googleEmail: { type: String, default: null },
    googleUserId: { type: String, default: null },
    connectedAt: { type: Date, default: null },
    lastBackupAt: { type: Date, default: null },
    lastBackupStatus: { type: String, enum: ['SUCCESS', 'FAILED', 'PENDING', null], default: null },
    backupFrequency: { type: String, enum: ['daily', 'weekly', 'manual', 'disabled'], default: 'weekly' }
  },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
});

// Transaction Schema
const transactionSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  userId: { type: String, required: true, index: true },
  type: { type: String, enum: ['INCOME', 'EXPENSE', 'CASH_WITHDRAWAL'], required: true },
  amount: { type: Number, required: true, min: 0.01 },
  transactionName: { type: String, default: '' },
  name: { type: String, default: '' },
  category: { type: String, default: '' },
  paymentMethod: { type: String, enum: ['CASH', 'UPI', 'BANK', 'CARD', 'OTHER'], required: true },
  accountId: { type: String, default: null, index: true },
  description: { type: String, default: '' },
  date: { type: String, required: true, index: true }, // YYYY-MM-DD
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
});

transactionSchema.pre('save', function (next) {
  const val = (this.transactionName || this.name || '').trim();
  this.transactionName = val;
  this.name = val;
  next();
});

transactionSchema.index({ userId: 1, date: -1, createdAt: -1 });
transactionSchema.index({ userId: 1, type: 1 });
transactionSchema.index({ userId: 1, accountId: 1 });
transactionSchema.index({ userId: 1, accountId: 1, type: 1, amount: 1 });

// Bank Account Schema
const bankAccountSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  userId: { type: String, required: true, index: true },
  name: { type: String, required: true, trim: true },
  openingBalance: { type: Number, default: 0 },
  // Internal monotonic lock counter for serializing concurrent bulk withdrawals (hidden from queries)
  __bulkLockVersion: { type: Number, default: 0, select: false },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
});

bankAccountSchema.index({ userId: 1, name: 1 });

// Account Balance Check (Verification) Schema
const accountBalanceCheckSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  userId: { type: String, required: true, index: true },
  accountId: { type: String, required: true, index: true },
  expectedBalance: { type: Number, required: true },
  actualBalance: { type: Number, required: true },
  difference: { type: Number, required: true },
  checkedAt: { type: Date, default: Date.now }
});

accountBalanceCheckSchema.index({ userId: 1, accountId: 1, checkedAt: -1 });

// Cash Count Schema
const cashCountSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  userId: { type: String, required: true, index: true },
  date: { type: String, required: true, index: true },
  n500: { type: Number, default: 0 },
  n200: { type: Number, default: 0 },
  n100: { type: Number, default: 0 },
  n50: { type: Number, default: 0 },
  n20: { type: Number, default: 0 },
  n10: { type: Number, default: 0 },
  c10: { type: Number, default: 0 },
  n5: { type: Number, default: 0 },
  n2: { type: Number, default: 0 },
  n1: { type: Number, default: 0 },
  physicalCash: { type: Number, required: true },
  createdAt: { type: Date, default: Date.now }
});

cashCountSchema.index({ userId: 1, date: -1, createdAt: -1 });

// Daily Closing Schema
const dailyClosingSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  userId: { type: String, required: true, index: true },
  date: { type: String, required: true, index: true },
  openingCash: { type: Number, default: 0 },
  cashIncome: { type: Number, default: 0 },
  cashExpense: { type: Number, default: 0 },
  cashWithdrawal: { type: Number, default: 0 },
  expectedClosingCash: { type: Number, default: 0 },
  physicalCash: { type: Number, default: 0 },
  difference: { type: Number, default: 0 },
  status: { type: String, enum: ['TALLIED', 'SHORT', 'EXTRA'], default: 'TALLIED' },
  isClosed: { type: Boolean, default: true },
  createdAt: { type: Date, default: Date.now }
});

dailyClosingSchema.index({ userId: 1, date: 1 }, { unique: true });

// Settings Schema
const settingsSchema = new mongoose.Schema({
  userId: { type: String, required: true, unique: true },
  currency: { type: String, default: 'INR' },
  notifications: { type: Boolean, default: true },
  appearance: { type: String, default: 'Light' },
  language: { type: String, default: 'en' }
});

// Voice Pronunciation Alias Schema (Phase 3 — strictly user-scoped)
const voiceNameAliasSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  userId: { type: String, required: true, index: true },
  rawAlias: { type: String, required: true, trim: true },
  normalizedAlias: { type: String, required: true, trim: true },
  canonicalName: { type: String, required: true, trim: true },
  confirmationCount: { type: Number, default: 1, min: 1 },
  createdAt: { type: Date, default: Date.now },
  lastConfirmedAt: { type: Date, default: Date.now }
});

voiceNameAliasSchema.index({ userId: 1, normalizedAlias: 1 }, { unique: true });
voiceNameAliasSchema.index({ userId: 1, canonicalName: 1 });

// Durable Bulk Save Idempotency Schema (Phase 7 — strictly user-scoped)
const bulkSaveIdempotencySchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  userId: { type: String, required: true, index: true },
  idempotencyKey: { type: String, required: true, trim: true },
  payloadHash: { type: String, required: true },
  status: { type: String, enum: ['COMMITTED'], default: 'COMMITTED' },
  transactionCount: { type: Number, required: true, min: 1 },
  savedTransactionIds: { type: [String], default: [] },
  earliestDate: { type: String, required: true },
  financialSummary: { type: mongoose.Schema.Types.Mixed, default: {} },
  recalculationStatus: { type: String, enum: ['COMPLETE', 'PENDING'], default: 'PENDING' },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
});

bulkSaveIdempotencySchema.index({ userId: 1, idempotencyKey: 1 }, { unique: true });

// Durable Pending Daily Closing Recalculation Marker (Phase 7 + Phase 8 generation/lease hardening)
const pendingRecalculationSchema = new mongoose.Schema({
  userId: { type: String, required: true, unique: true },
  earliestDate: { type: String, required: true },
  generation: { type: Number, default: 1, min: 1 },
  processingToken: { type: String, default: null },
  processingUntil: { type: Date, default: null },
  status: { type: String, enum: ['PENDING', 'FAILED'], default: 'PENDING' },
  attempts: { type: Number, default: 0 },
  lastError: { type: String, default: '' },
  updatedAt: { type: Date, default: Date.now }
});

const User = mongoose.model('User', userSchema);
const Transaction = mongoose.model('Transaction', transactionSchema);
const BankAccount = mongoose.model('BankAccount', bankAccountSchema);
const AccountBalanceCheck = mongoose.model('AccountBalanceCheck', accountBalanceCheckSchema);
const CashCount = mongoose.model('CashCount', cashCountSchema);
const DailyClosing = mongoose.model('DailyClosing', dailyClosingSchema);
const Settings = mongoose.model('Settings', settingsSchema);
const VoiceNameAlias = mongoose.model('VoiceNameAlias', voiceNameAliasSchema);
const BulkSaveIdempotency = mongoose.model('BulkSaveIdempotency', bulkSaveIdempotencySchema);
const PendingRecalculation = mongoose.model('PendingRecalculation', pendingRecalculationSchema);

module.exports = {
  connectDB,
  User,
  Transaction,
  BankAccount,
  AccountBalanceCheck,
  CashCount,
  DailyClosing,
  Settings,
  VoiceNameAlias,
  BulkSaveIdempotency,
  PendingRecalculation
};
