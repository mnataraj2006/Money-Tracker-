/**
 * Lightweight per-user rate limiter and bounded concurrency guard
 * for protecting Gemini API quota and backend memory.
 */

function createRateLimiter({ maxRequests = 10, windowMs = 60_000, now = () => Date.now() } = {}) {
  const hitsByKey = new Map();
  let lastPruneAt = now();

  function prune(currentTime) {
    if (currentTime - lastPruneAt < windowMs) return;
    lastPruneAt = currentTime;
    const cutoff = currentTime - windowMs;
    for (const [key, timestamps] of hitsByKey.entries()) {
      const fresh = timestamps.filter((t) => t > cutoff);
      if (fresh.length === 0) {
        hitsByKey.delete(key);
      } else {
        hitsByKey.set(key, fresh);
      }
    }
  }

  function check(key) {
    const currentTime = now();
    prune(currentTime);
    const cutoff = currentTime - windowMs;
    const existing = (hitsByKey.get(key) || []).filter((t) => t > cutoff);

    if (existing.length >= maxRequests) {
      const oldest = existing[0];
      const retryAfterMs = Math.max(1000, windowMs - (currentTime - oldest));
      hitsByKey.set(key, existing);
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.ceil(retryAfterMs / 1000)
      };
    }

    existing.push(currentTime);
    hitsByKey.set(key, existing);
    return {
      allowed: true,
      remaining: Math.max(0, maxRequests - existing.length),
      retryAfterSeconds: 0
    };
  }

  return { check, _store: hitsByKey };
}

function createConcurrencyLimiter({ maxConcurrent = 4, maxConcurrentPerUser = 1 } = {}) {
  let activeTotal = 0;
  const activeByUser = new Map();

  function acquire(userId) {
    const userActive = activeByUser.get(userId) || 0;
    if (userActive >= maxConcurrentPerUser) {
      return {
        acquired: false,
        reason: 'USER_CONCURRENCY_LIMIT',
        message: 'A voice extraction request is already in progress. Please wait for it to finish.'
      };
    }
    if (activeTotal >= maxConcurrent) {
      return {
        acquired: false,
        reason: 'GLOBAL_CONCURRENCY_LIMIT',
        message: 'Voice processing is currently busy. Please try again in a few seconds.'
      };
    }

    activeTotal += 1;
    activeByUser.set(userId, userActive + 1);

    let released = false;
    return {
      acquired: true,
      release() {
        if (released) return;
        released = true;
        activeTotal = Math.max(0, activeTotal - 1);
        const remaining = (activeByUser.get(userId) || 1) - 1;
        if (remaining <= 0) {
          activeByUser.delete(userId);
        } else {
          activeByUser.set(userId, remaining);
        }
      }
    };
  }

  function getStats() {
    return {
      activeTotal,
      activeUsers: activeByUser.size
    };
  }

  return { acquire, getStats };
}

module.exports = {
  createRateLimiter,
  createConcurrencyLimiter
};
