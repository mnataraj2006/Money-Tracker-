import React from 'react';
import { Home, Receipt, Landmark, History, Settings } from 'lucide-react';
import { useLanguage } from '../context/LanguageContext';

export default function BottomNav({ activeTab, onTabChange }) {
  const { t, language } = useLanguage();

  const tabs = [
    { id: 'home', labelKey: 'home', icon: Home },
    { id: 'transactions', labelKey: 'transactions', icon: Receipt },
    { id: 'banks', labelKey: 'banks', icon: Landmark },
    { id: 'history', labelKey: 'history', icon: History },
    { id: 'settings', labelKey: 'settings', icon: Settings },
  ];

  // Helper to format navigation label with natural syllable wrap opportunities for Tamil
  const getNavLabel = (labelKey) => {
    const raw = t(labelKey);
    if (language === 'ta') {
      if (labelKey === 'transactions') {
        // Natural syllable break opportunity for 'பரிவர்த்த' + 'னைகள்'
        return raw.includes('\u200B') ? raw : raw.replace('பரிவர்த்த', 'பரிவர்த்த\u200B');
      }
      if (labelKey === 'settings') {
        // Natural syllable break opportunity for 'அமைப்' + 'புகள்'
        return raw.includes('\u200B') ? raw : raw.replace('அமைப்', 'அமைப்\u200B');
      }
    }
    return raw;
  };

  const activeIndex = tabs.findIndex((tab) => tab.id === activeTab);

  return (
    <nav
      className={`bottom-nav ${language === 'ta' ? 'lang-ta' : ''}`}
      data-lang={language}
      aria-label="Bottom Navigation"
    >
      {/* Sliding green active-tab indicator pill */}
      <div
        className="nav-indicator-track"
        style={{
          transform: `translateX(${activeIndex >= 0 ? activeIndex * 100 : 0}%)`,
          opacity: activeIndex >= 0 ? 1 : 0
        }}
        aria-hidden="true"
      >
        <div className="nav-indicator-pill" />
      </div>

      {tabs.map((tab) => {
        const IconComponent = tab.icon;
        const isActive = activeTab === tab.id;
        return (
          <button
            key={tab.id}
            className={`nav-item ${isActive ? 'active' : ''}`}
            onClick={() => onTabChange(tab.id)}
            type="button"
            aria-label={t(tab.labelKey)}
            aria-selected={isActive}
          >
            <div className="nav-icon-box">
              <IconComponent size={20} strokeWidth={isActive ? 2.5 : 2} />
            </div>
            <span className="nav-item-label">{getNavLabel(tab.labelKey)}</span>
          </button>
        );
      })}
    </nav>
  );
}
