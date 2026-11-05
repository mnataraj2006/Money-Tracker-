import React, { useState, useEffect, useRef } from 'react';

/**
 * Global cache to remember displayed monetary values across component mounts and tab switches.
 * This prevents re-animating when the user navigates away and returns to the dashboard
 * without any underlying financial changes.
 */
const animatedValuesCache = new Map();

/**
 * Reset the animated currency cache (useful on user logout or testing).
 */
export function clearAnimatedCurrencyCache() {
  animatedValuesCache.clear();
}

/**
 * Formats a numeric value into standard Indian currency format (e.g. ₹1,25,000).
 * Preserves integer rupee rounding standard across Cashly.
 *
 * @param {number|string} val
 * @param {boolean} showSign - Whether to prefix positive numbers with '+'
 * @returns {string}
 */
export function formatIndianCurrency(val, showSign = false) {
  const num = typeof val === 'number' ? Math.round(val) : Math.round(Number(val) || 0);
  const absNum = Math.abs(num);
  const formatted = absNum.toLocaleString('en-IN');

  if (num < 0) {
    return `-₹${formatted}`;
  }
  if (showSign && num > 0) {
    return `+₹${formatted}`;
  }
  return `₹${formatted}`;
}

/**
 * Smooth ease-out cubic curve (standard for premium financial interfaces):
 * Rapid start that gently decelerates into the authoritative final number.
 * 
 * @param {number} t - Progress between 0 and 1
 * @returns {number}
 */
function easeOutCubic(t) {
  return 1 - Math.pow(1 - t, 3);
}

/**
 * Custom React Hook to smoothly animate a financial number towards its target value.
 *
 * @param {number|string} targetValue - Authoritative financial value
 * @param {object} options
 * @param {string} [options.id] - Unique identifier for persistence across tab switches
 * @param {number} [options.duration=500] - Animation duration in milliseconds (400-600ms)
 * @param {boolean} [options.disabled=false] - Disable animation (e.g. for testing)
 * @returns {number} The current interpolated number to display
 */
export function useAnimatedNumber(targetValue, options = {}) {
  const { id, duration = 500, disabled = false } = options;

  // Authoritative numeric target (rounded to integer rupee per Cashly convention)
  const numTarget = typeof targetValue === 'number' && !isNaN(targetValue)
    ? Math.round(targetValue)
    : (targetValue ? Math.round(Number(targetValue) || 0) : 0);

  const hasCached = id ? animatedValuesCache.has(id) : false;
  const cachedValue = id && hasCached ? animatedValuesCache.get(id) : null;

  // Initialize display value
  const [displayValue, setDisplayValue] = useState(() => {
    if (hasCached && cachedValue !== null) {
      return cachedValue;
    }
    // If target is 0 on mount, stay at 0 immediately
    if (numTarget === 0) {
      return 0;
    }
    // Start at 0 for initial dashboard entrance
    return 0;
  });

  const animFrameRef = useRef(null);
  const currentValRef = useRef(displayValue);
  currentValRef.current = displayValue;
  const targetRef = useRef(numTarget);

  useEffect(() => {
    // 1. If tab switched back and value has not changed, remain completely stable
    if (hasCached && cachedValue === numTarget && currentValRef.current === numTarget) {
      return;
    }

    // 2. Check for reduced motion accessibility preference
    const prefersReducedMotion = typeof window !== 'undefined'
      && window.matchMedia
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (disabled || prefersReducedMotion) {
      if (id) animatedValuesCache.set(id, numTarget);
      targetRef.current = numTarget;
      setDisplayValue(numTarget);
      return;
    }

    const fromVal = currentValRef.current;
    targetRef.current = numTarget;

    // 3. If already at target value, sync cache and return
    if (fromVal === numTarget) {
      if (id) animatedValuesCache.set(id, numTarget);
      return;
    }

    // 4. Initial load with 0: display ₹0 immediately without unnecessary animation
    if (!hasCached && numTarget === 0) {
      if (id) animatedValuesCache.set(id, 0);
      setDisplayValue(0);
      return;
    }

    // 5. Cancel any in-flight animation before starting or retargeting
    if (animFrameRef.current) {
      cancelAnimationFrame(animFrameRef.current);
      animFrameRef.current = null;
    }

    const startTime = performance.now();
    const startVal = fromVal;
    const diff = numTarget - startVal;

    const tick = (now) => {
      const elapsed = now - startTime;
      const progress = Math.min(elapsed / duration, 1);

      // Smooth ease-out curve
      const eased = easeOutCubic(progress);
      const nextVal = Math.round(startVal + diff * eased);

      setDisplayValue(nextVal);

      if (progress < 1) {
        animFrameRef.current = requestAnimationFrame(tick);
      } else {
        // Guarantee 100% exact authoritative value on final frame
        setDisplayValue(numTarget);
        if (id) animatedValuesCache.set(id, numTarget);
        animFrameRef.current = null;
      }
    };

    animFrameRef.current = requestAnimationFrame(tick);

    return () => {
      if (animFrameRef.current) {
        cancelAnimationFrame(animFrameRef.current);
        animFrameRef.current = null;
      }
    };
  }, [numTarget, id, duration, disabled, hasCached, cachedValue]);

  return displayValue;
}

/**
 * Reusable Animated Currency Component for Cashly.
 * 
 * Renders smooth counting animations when numbers first load or change,
 * while ensuring screen readers receive the authoritative final value directly.
 */
export default function AnimatedCurrency({
  value,
  id,
  duration = 500,
  showSign = false,
  className = '',
  style = {}
}) {
  const animatedNumber = useAnimatedNumber(value, { id, duration });
  const formatted = formatIndianCurrency(animatedNumber, showSign);
  const authoritativeFormatted = formatIndianCurrency(value, showSign);

  return (
    <span
      className={`animated-currency ${className}`}
      style={{
        fontVariantNumeric: 'tabular-nums',
        display: 'inline-block',
        ...style
      }}
      aria-label={authoritativeFormatted}
    >
      {formatted}
    </span>
  );
}
