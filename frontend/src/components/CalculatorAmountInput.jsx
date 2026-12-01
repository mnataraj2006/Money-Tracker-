import React, { useState, useEffect, useRef } from 'react';
import { Delete, Check } from 'lucide-react';
import {
  appendDigit,
  appendDecimal,
  appendOperator,
  backspaceExpression,
  evaluateExpression,
  hasOperator,
  formatNumericDisplay,
  formatExpressionDisplay,
} from '../utils/calculatorEngine';

export default function CalculatorAmountInput({
  value,
  onChange,
  isOpen,
  onOpen,
  onClose,
  accentColor = '#16247B',
  placeholder = '0',
}) {
  const [expression, setExpression] = useState(() => (value !== '' && value !== null && value !== undefined ? String(value) : ''));
  const [calcError, setCalcError] = useState('');
  const containerRef = useRef(null);

  // Sync external value changes when calculator is closed or value is reset externally
  useEffect(() => {
    if (!isOpen) {
      setExpression(value !== '' && value !== null && value !== undefined ? String(value) : '');
      setCalcError('');
    }
  }, [value, isOpen]);

  // When opening, initialize expression from authoritative amount and scroll into view
  const handleOpen = () => {
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur();
    }
    if (!isOpen) {
      setExpression(value !== '' && value !== null && value !== undefined ? String(value) : '');
      setCalcError('');
      if (onOpen) onOpen();
      setTimeout(() => {
        if (containerRef.current && typeof containerRef.current.scrollIntoView === 'function') {
          containerRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      }, 50);
    }
  };

  const syncAmountFromExpr = (nextExpr) => {
    setCalcError('');
    if (!nextExpr) {
      onChange('');
      return;
    }
    if (hasOperator(nextExpr)) {
      const evaluated = evaluateExpression(nextExpr);
      if (evaluated !== null && evaluated !== '') {
        onChange(evaluated);
      }
    } else {
      onChange(nextExpr);
    }
  };

  const handleDigit = (d) => {
    const next = appendDigit(expression, d);
    setExpression(next);
    syncAmountFromExpr(next);
  };

  const handleDecimal = () => {
    const next = appendDecimal(expression);
    setExpression(next);
    syncAmountFromExpr(next);
  };

  const handleOperator = (op) => {
    const next = appendOperator(expression, op);
    setExpression(next);
    syncAmountFromExpr(next);
  };

  const handleBackspace = () => {
    const next = backspaceExpression(expression);
    setExpression(next);
    syncAmountFromExpr(next);
  };

  const handleClear = () => {
    setExpression('');
    setCalcError('');
    onChange('');
  };

  const handleEquals = () => {
    if (!expression) return;
    const evaluated = evaluateExpression(expression);
    if (evaluated === null) {
      setCalcError('Invalid calculation');
      return;
    }
    setCalcError('');
    setExpression(evaluated);
    onChange(evaluated);
  };

  const handleDone = () => {
    if (expression && hasOperator(expression)) {
      const evaluated = evaluateExpression(expression);
      if (evaluated === null) {
        setCalcError('Invalid calculation');
        return;
      }
      setExpression(evaluated);
      onChange(evaluated);
    }
    setCalcError('');
    if (onClose) onClose();
  };

  const showLivePreview = isOpen && hasOperator(expression);
  const liveResult = showLivePreview ? evaluateExpression(expression) : null;

  const displayText = isOpen
    ? (expression ? formatExpressionDisplay(expression) : placeholder)
    : (value !== '' && value !== null && value !== undefined ? formatNumericDisplay(value) : placeholder);

  const isPlaceholder = isOpen ? !expression : (value === '' || value === null || value === undefined);

  const keyBaseStyle = {
    minHeight: '48px',
    borderRadius: '10px',
    border: '1px solid #E2E8F0',
    fontSize: '18px',
    fontWeight: '700',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    cursor: 'pointer',
    userSelect: 'none',
    WebkitUserSelect: 'none',
    WebkitTapHighlightColor: 'transparent',
    touchAction: 'manipulation',
    transition: 'transform 0.08s ease, background-color 0.1s ease',
  };

  const numKeyStyle = {
    ...keyBaseStyle,
    backgroundColor: '#FFFFFF',
    color: '#0F172A',
  };

  const opKeyStyle = {
    ...keyBaseStyle,
    backgroundColor: '#EEF2FF',
    color: '#16247B',
    borderColor: '#C7D2FE',
    fontSize: '20px',
  };

  return (
    <div ref={containerRef} style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
      {/* Amount Display Box (no native keyboard) */}
      <div
        role="button"
        tabIndex={0}
        aria-label="Amount"
        onClick={handleOpen}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            handleOpen();
          }
        }}
        className="form-input"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          minHeight: '48px',
          height: 'auto',
          padding: '10px 14px',
          cursor: 'pointer',
          borderColor: isOpen ? accentColor : undefined,
          boxShadow: isOpen ? `0 0 0 2px ${accentColor}22` : undefined,
          userSelect: 'none',
          WebkitUserSelect: 'none',
          WebkitTapHighlightColor: 'transparent',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'baseline', gap: '6px', flex: 1, minWidth: 0, flexWrap: 'wrap' }}>
          <span style={{ fontSize: '16px', fontWeight: '700', color: '#64748B' }}>₹</span>
          <span
            style={{
              fontSize: '18px',
              fontWeight: '800',
              color: isPlaceholder ? '#94A3B8' : '#0F172A',
              wordBreak: 'break-all',
            }}
          >
            {displayText}
          </span>
        </div>

        {showLivePreview && liveResult !== null && liveResult !== '' && (
          <span
            style={{
              fontSize: '13px',
              fontWeight: '700',
              color: accentColor,
              backgroundColor: '#F1F5F9',
              padding: '3px 8px',
              borderRadius: '8px',
              marginLeft: '8px',
              whiteSpace: 'nowrap',
            }}
          >
            = ₹{formatNumericDisplay(liveResult)}
          </span>
        )}
      </div>

      {/* Inline Calculator Keypad */}
      {isOpen && (
        <div
          style={{
            backgroundColor: '#F8FAFC',
            border: '1.5px solid #CBD5E1',
            borderRadius: '14px',
            padding: '10px',
            boxShadow: '0 8px 20px rgba(15, 23, 42, 0.08)',
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
            userSelect: 'none',
            WebkitUserSelect: 'none',
          }}
        >
          {/* Top Utility Row: Clear + Error + Done */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
            <button
              type="button"
              onClick={handleClear}
              style={{
                padding: '6px 14px',
                borderRadius: '8px',
                border: '1px solid #FECACA',
                backgroundColor: '#FEF2F2',
                color: '#DC2626',
                fontSize: '13px',
                fontWeight: '700',
                cursor: 'pointer',
                touchAction: 'manipulation',
              }}
            >
              C
            </button>

            {calcError ? (
              <span style={{ fontSize: '12px', fontWeight: '600', color: '#DC2626' }}>
                {calcError}
              </span>
            ) : (
              <span style={{ fontSize: '11px', fontWeight: '600', color: '#64748B' }}>
                Calculator
              </span>
            )}

            <button
              type="button"
              onClick={handleDone}
              style={{
                padding: '6px 14px',
                borderRadius: '8px',
                border: 'none',
                backgroundColor: accentColor,
                color: '#FFFFFF',
                fontSize: '13px',
                fontWeight: '700',
                display: 'flex',
                alignItems: 'center',
                gap: '4px',
                cursor: 'pointer',
                touchAction: 'manipulation',
              }}
            >
              <Check size={14} />
              <span>Done</span>
            </button>
          </div>

          {/* 4x4 Number & Operator Grid */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '8px' }}>
            <button type="button" onClick={() => handleDigit('7')} style={numKeyStyle}>7</button>
            <button type="button" onClick={() => handleDigit('8')} style={numKeyStyle}>8</button>
            <button type="button" onClick={() => handleDigit('9')} style={numKeyStyle}>9</button>
            <button type="button" onClick={() => handleOperator('+')} style={opKeyStyle} aria-label="Add">+</button>

            <button type="button" onClick={() => handleDigit('4')} style={numKeyStyle}>4</button>
            <button type="button" onClick={() => handleDigit('5')} style={numKeyStyle}>5</button>
            <button type="button" onClick={() => handleDigit('6')} style={numKeyStyle}>6</button>
            <button type="button" onClick={() => handleOperator('-')} style={opKeyStyle} aria-label="Subtract">−</button>

            <button type="button" onClick={() => handleDigit('1')} style={numKeyStyle}>1</button>
            <button type="button" onClick={() => handleDigit('2')} style={numKeyStyle}>2</button>
            <button type="button" onClick={() => handleDigit('3')} style={numKeyStyle}>3</button>
            <button type="button" onClick={() => handleOperator('*')} style={opKeyStyle} aria-label="Multiply">×</button>

            <button type="button" onClick={() => handleDigit('0')} style={numKeyStyle}>0</button>
            <button type="button" onClick={handleDecimal} style={numKeyStyle}>.</button>
            <button
              type="button"
              onClick={handleBackspace}
              aria-label="Backspace"
              style={{
                ...keyBaseStyle,
                backgroundColor: '#F1F5F9',
                color: '#334155',
              }}
            >
              <Delete size={18} />
            </button>
            <button type="button" onClick={() => handleOperator('/')} style={opKeyStyle} aria-label="Divide">÷</button>
          </div>

          {/* Full-width Equals Button */}
          <button
            type="button"
            onClick={handleEquals}
            style={{
              ...keyBaseStyle,
              width: '100%',
              backgroundColor: '#16247B',
              color: '#FFFFFF',
              border: 'none',
              fontSize: '20px',
            }}
          >
            =
          </button>
        </div>
      )}
    </div>
  );
}
