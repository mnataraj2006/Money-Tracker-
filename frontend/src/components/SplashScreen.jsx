import React, { useState, useEffect, useRef } from 'react';

/**
 * Premium 3D Wallet Splash Screen Animation for Cashly
 * 
 * Animation Stages:
 * Stage 1: Initial Appearance (0ms - 400ms) - Light dotted background, wallet fades in with soft ground shadow.
 * Stage 2: Wallet 3D Tilt (400ms - 850ms) - Gentle 3D perspective rotation around X, Y, and Z axes.
 * Stage 3: Wallet Opens (750ms - 1100ms) - Hinged top flap swings open in 3D, revealing the coin pocket.
 * Stage 4: Gold Coins Spill (980ms - 1900ms) - 5 shiny gold coins with embossed ₹ emerge in staggered parabolic arcs with 3D edge spins and sparks.
 * Stage 5: Settle & Brand Reveal (1700ms - 2200ms) - Coins settle into place, Cashly brand name & tagline fade in, loading dots pulse.
 * Transition: Once animation completes and isReady is true, smooth 240ms fade-out into the app.
 */
export default function SplashScreen({ isReady = true, onFinish }) {
  const [fadingOut, setFadingOut] = useState(false);
  const [animationCompleted, setAnimationCompleted] = useState(false);
  const finishCalledRef = useRef(false);

  // Mark animation completed at 2200ms
  useEffect(() => {
    // Check for reduced motion preference
    const prefersReducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const animationDuration = prefersReducedMotion ? 400 : 2200;

    const animTimer = setTimeout(() => {
      setAnimationCompleted(true);
    }, animationDuration);

    // Hard fallback safety timer (3500ms max) to ensure app never hangs
    const safetyTimer = setTimeout(() => {
      if (!finishCalledRef.current) {
        finishCalledRef.current = true;
        setFadingOut(true);
        setTimeout(() => {
          onFinish?.();
        }, 240);
      }
    }, 3500);

    return () => {
      clearTimeout(animTimer);
      clearTimeout(safetyTimer);
    };
  }, [onFinish]);

  // Transition out when both animation has finished and auth/app is ready
  useEffect(() => {
    if (animationCompleted && isReady && !finishCalledRef.current) {
      finishCalledRef.current = true;
      setFadingOut(true);
      const exitTimer = setTimeout(() => {
        onFinish?.();
      }, 240);
      return () => clearTimeout(exitTimer);
    }
  }, [animationCompleted, isReady, onFinish]);

  return (
    <div
      className={`cashly-splash-container ${fadingOut ? 'splash-fade-out' : ''}`}
      role="progressbar"
      aria-label="Loading Cashly"
    >
      {/* Ambient Radial Vignette */}
      <div className="splash-ambient-glow" />

      {/* Main Centered Content */}
      <div className="splash-content">
        {/* 3D Wallet & Coins Stage */}
        <div className="wallet-3d-scene">
          {/* Reactive Ground Shadow beneath wallet */}
          <div className="wallet-ground-shadow" />

          {/* 3D Tilting Assembly */}
          <div className="wallet-3d-assembly">
            {/* Wallet Back Wall & Cavity Interior */}
            <div className="wallet-back-wall">
              <div className="wallet-interior-divider" />
              <div className="wallet-interior-gold-rim" />
            </div>

            {/* Coin Emitter inside wallet opening */}
            <div className="wallet-coins-emitter">
              {/* Coin 1: Left Arc */}
              <div className="coin-item coin-1">
                <div className="coin-face">
                  <div className="coin-inner-rim">
                    <span className="coin-symbol">₹</span>
                  </div>
                  <div className="coin-shine" />
                </div>
                <div className="coin-shadow" />
              </div>

              {/* Coin 2: Right Arc */}
              <div className="coin-item coin-2">
                <div className="coin-face">
                  <div className="coin-inner-rim">
                    <span className="coin-symbol">₹</span>
                  </div>
                  <div className="coin-shine" />
                </div>
                <div className="coin-shadow" />
              </div>

              {/* Coin 3: Center-Left Drop */}
              <div className="coin-item coin-3">
                <div className="coin-face">
                  <div className="coin-inner-rim">
                    <span className="coin-symbol">₹</span>
                  </div>
                  <div className="coin-shine" />
                </div>
                <div className="coin-shadow" />
              </div>

              {/* Coin 4: Center-Right Drop */}
              <div className="coin-item coin-4">
                <div className="coin-face">
                  <div className="coin-inner-rim">
                    <span className="coin-symbol">₹</span>
                  </div>
                  <div className="coin-shine" />
                </div>
                <div className="coin-shadow" />
              </div>

              {/* Coin 5: Premier Foreground Coin */}
              <div className="coin-item coin-5">
                <div className="coin-face">
                  <div className="coin-inner-rim">
                    <span className="coin-symbol">₹</span>
                  </div>
                  <div className="coin-shine" />
                </div>
                <div className="coin-shadow" />
              </div>

              {/* Delicate Gold Glint Particles */}
              <div className="spark-particle spark-1">✦</div>
              <div className="spark-particle spark-2">✦</div>
              <div className="spark-particle spark-3">✦</div>
              <div className="spark-particle spark-4">✦</div>
              <div className="spark-particle spark-5">✦</div>
            </div>

            {/* Front Leather Pocket Body */}
            <div className="wallet-front-pocket">
              <div className="wallet-pocket-stitch" />
              <div className="wallet-pocket-clasp-receiver">
                <div className="wallet-gold-stud" />
              </div>
            </div>

            {/* Hinged Top Flap (Opens in 3D) */}
            <div className="wallet-flap">
              <div className="wallet-flap-content">
                <div className="wallet-flap-stitch" />
                <div className="wallet-flap-clasp">
                  <div className="wallet-flap-clasp-inner">
                    <span className="wallet-clasp-symbol">✦</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Brand Text & Loading Section */}
        <div className="splash-brand-section">
          <h1 className="splash-title">Cashly</h1>
          <p className="splash-tagline">Your money, simply managed.</p>

          {/* Three Animated Loading Dots */}
          <div className="splash-dots" aria-hidden="true">
            <span className="splash-dot" />
            <span className="splash-dot" />
            <span className="splash-dot" />
          </div>
        </div>
      </div>

      <style>{`
        /* ==========================================================================
           CASHLY 3D WALLET & COIN SPLASH ANIMATION SYSTEM
           ========================================================================== */

        .cashly-splash-container {
          position: fixed;
          top: 0;
          left: 0;
          right: 0;
          bottom: 0;
          width: 100vw;
          height: 100vh;
          height: 100dvh;
          background-color: #F8FAFC;
          background-image: radial-gradient(rgba(22, 36, 123, 0.04) 1.5px, transparent 1.5px);
          background-size: 24px 24px;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          z-index: 99999;
          padding: calc(24px + env(safe-area-inset-top, 0px)) 20px calc(24px + env(safe-area-inset-bottom, 0px)) 20px;
          user-select: none;
          font-family: 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
          overflow: hidden;
          box-sizing: border-box;
          transition: opacity 0.24s cubic-bezier(0.4, 0, 0.2, 1);
        }

        .cashly-splash-container.splash-fade-out {
          opacity: 0;
          pointer-events: none;
        }

        .splash-ambient-glow {
          position: absolute;
          width: 320px;
          height: 320px;
          border-radius: 50%;
          background: radial-gradient(circle at center, rgba(22, 36, 123, 0.06) 0%, rgba(22, 36, 123, 0.01) 60%, transparent 80%);
          pointer-events: none;
          transform: translateY(-20px);
        }

        .splash-content {
          display: flex;
          flex-direction: column;
          align-items: center;
          text-align: center;
          max-width: 320px;
          width: 100%;
          position: relative;
          z-index: 2;
        }

        /* 3D Scene Container */
        .wallet-3d-scene {
          perspective: 850px;
          perspective-origin: 50% 40%;
          width: 160px;
          height: 120px;
          position: relative;
          display: flex;
          align-items: center;
          justify-content: center;
        }

        /* Ground Shadow */
        .wallet-ground-shadow {
          position: absolute;
          bottom: 2px;
          width: 130px;
          height: 22px;
          border-radius: 50%;
          background: radial-gradient(ellipse at center, rgba(13, 22, 78, 0.3) 0%, rgba(13, 22, 78, 0.08) 55%, transparent 75%);
          filter: blur(5px);
          animation: groundShadowAnim 2.2s cubic-bezier(0.2, 0.8, 0.25, 1) forwards;
        }

        /* 3D Assembly */
        .wallet-3d-assembly {
          width: 124px;
          height: 88px;
          position: relative;
          transform-style: preserve-3d;
          animation: walletAssemblyAnim 2.2s cubic-bezier(0.2, 0.8, 0.25, 1) forwards;
        }

        /* Wallet Back Wall (Interior) */
        .wallet-back-wall {
          position: absolute;
          top: 0;
          left: 0;
          width: 124px;
          height: 88px;
          border-radius: 18px 18px 14px 14px;
          background: linear-gradient(145deg, #0A113C 0%, #101B58 100%);
          border: 1px solid rgba(255, 255, 255, 0.1);
          box-shadow: inset 0 2px 6px rgba(0, 0, 0, 0.5);
          overflow: hidden;
          transform: translateZ(0px);
        }

        .wallet-interior-divider {
          position: absolute;
          top: 14px;
          left: 8px;
          right: 8px;
          height: 2px;
          background: rgba(255, 255, 255, 0.08);
          border-radius: 1px;
        }

        .wallet-interior-gold-rim {
          position: absolute;
          top: 18px;
          left: 12px;
          right: 12px;
          height: 1px;
          background: linear-gradient(90deg, transparent 0%, rgba(245, 158, 11, 0.4) 50%, transparent 100%);
        }

        /* Front Leather Pocket Body */
        .wallet-front-pocket {
          position: absolute;
          bottom: 0;
          left: 0;
          width: 124px;
          height: 60px;
          border-radius: 0 0 14px 14px;
          background: linear-gradient(155deg, #1E2B8A 0%, #16247B 45%, #0D164E 100%);
          border: 1px solid rgba(255, 255, 255, 0.16);
          border-top: 1.5px solid rgba(255, 255, 255, 0.28);
          box-shadow: 
            0 14px 28px rgba(13, 22, 78, 0.28),
            0 4px 10px rgba(13, 22, 78, 0.16),
            inset 0 1px 2px rgba(255, 255, 255, 0.25);
          transform: translateZ(14px);
          overflow: hidden;
        }

        .wallet-pocket-stitch {
          position: absolute;
          bottom: 4px;
          left: 6px;
          right: 6px;
          height: 48px;
          border: 1px dashed rgba(255, 255, 255, 0.14);
          border-top: none;
          border-radius: 0 0 10px 10px;
          pointer-events: none;
        }

        .wallet-pocket-clasp-receiver {
          position: absolute;
          top: 10px;
          left: 50%;
          transform: translateX(-50%);
          width: 16px;
          height: 16px;
          border-radius: 50%;
          background: radial-gradient(circle at 40% 35%, #FDE68A 0%, #F59E0B 50%, #92400E 100%);
          box-shadow: 0 1px 3px rgba(0, 0, 0, 0.4), inset 0 1px 1px #FFFBEB;
          display: flex;
          align-items: center;
          justify-content: center;
        }

        .wallet-gold-stud {
          width: 6px;
          height: 6px;
          border-radius: 50%;
          background: #78350F;
          box-shadow: inset 0 1px 1px rgba(0,0,0,0.6);
        }

        /* Hinged Flap */
        .wallet-flap {
          position: absolute;
          top: 0;
          left: 0;
          width: 124px;
          height: 52px;
          transform-origin: top center;
          transform-style: preserve-3d;
          transform: translateZ(16px);
          animation: walletFlapAnim 2.2s cubic-bezier(0.2, 0.8, 0.25, 1) forwards;
        }

        .wallet-flap-content {
          width: 100%;
          height: 100%;
          border-radius: 18px 18px 24px 24px;
          background: linear-gradient(165deg, #243599 0%, #182882 55%, #0E1752 100%);
          border: 1px solid rgba(255, 255, 255, 0.2);
          box-shadow: 
            0 8px 16px rgba(13, 22, 78, 0.25),
            inset 0 1.5px 2px rgba(255, 255, 255, 0.35);
          position: relative;
          display: flex;
          justify-content: center;
        }

        .wallet-flap-stitch {
          position: absolute;
          top: 5px;
          left: 6px;
          right: 6px;
          bottom: 6px;
          border: 1px dashed rgba(255, 255, 255, 0.16);
          border-radius: 12px 12px 18px 18px;
          pointer-events: none;
        }

        .wallet-flap-clasp {
          position: absolute;
          bottom: 4px;
          width: 22px;
          height: 22px;
          border-radius: 50%;
          background: radial-gradient(circle at 35% 35%, #FFFBEB 0%, #FBBF24 35%, #F59E0B 70%, #92400E 100%);
          box-shadow: 0 2px 5px rgba(0, 0, 0, 0.35), inset 0 1px 1.5px #FFFFFF;
          display: flex;
          align-items: center;
          justify-content: center;
          border: 1px solid #B45309;
        }

        .wallet-flap-clasp-inner {
          width: 15px;
          height: 15px;
          border-radius: 50%;
          border: 1px solid rgba(254, 240, 138, 0.6);
          display: flex;
          align-items: center;
          justify-content: center;
        }

        .wallet-clasp-symbol {
          font-size: 8px;
          color: #78350F;
          font-weight: 800;
          line-height: 1;
        }

        /* Coins Emitter */
        .wallet-coins-emitter {
          position: absolute;
          top: 14px;
          left: 10px;
          width: 104px;
          height: 24px;
          transform-style: preserve-3d;
          pointer-events: none;
        }

        /* Coin Individual Base */
        .coin-item {
          position: absolute;
          top: 0;
          left: 36px;
          width: 32px;
          height: 32px;
          transform-style: preserve-3d;
          opacity: 0;
        }

        .coin-face {
          width: 32px;
          height: 32px;
          border-radius: 50%;
          background: radial-gradient(circle at 35% 35%, #FFFDE7 0%, #FBBF24 30%, #F59E0B 65%, #92400E 100%);
          display: flex;
          align-items: center;
          justify-content: center;
          position: relative;
          box-shadow: 
            0 1px 2px rgba(146, 64, 14, 0.4),
            inset 0 1.5px 2px rgba(255, 255, 255, 0.9),
            inset 0 -1.5px 2px rgba(120, 53, 15, 0.8);
          border: 1px solid #B45309;
        }

        .coin-inner-rim {
          width: 23px;
          height: 23px;
          border-radius: 50%;
          border: 1px dashed rgba(254, 243, 199, 0.75);
          box-shadow: inset 0 0 2px rgba(180, 83, 9, 0.4);
          display: flex;
          align-items: center;
          justify-content: center;
        }

        .coin-symbol {
          font-size: 15px;
          font-weight: 900;
          color: #78350F;
          text-shadow: 0 1px 0 rgba(255, 255, 255, 0.7), 0 -1px 0 rgba(120, 53, 15, 0.4);
          line-height: 1;
          transform: translateY(-0.5px);
        }

        .coin-shine {
          position: absolute;
          top: 2px;
          left: 4px;
          width: 14px;
          height: 8px;
          border-radius: 50%;
          background: linear-gradient(180deg, rgba(255, 255, 255, 0.8) 0%, rgba(255, 255, 255, 0) 100%);
          transform: rotate(-35deg);
          pointer-events: none;
        }

        .coin-shadow {
          position: absolute;
          bottom: -5px;
          left: 2px;
          width: 28px;
          height: 8px;
          border-radius: 50%;
          background: radial-gradient(ellipse at center, rgba(13, 22, 78, 0.28) 0%, transparent 75%);
          filter: blur(2px);
          z-index: -1;
        }

        /* Spark Particles */
        .spark-particle {
          position: absolute;
          font-size: 12px;
          color: #F59E0B;
          text-shadow: 0 0 4px #FDE68A;
          pointer-events: none;
          opacity: 0;
        }

        .spark-1 { top: 20px; left: 10px; animation: sparkAnim1 2.2s ease-out forwards; }
        .spark-2 { top: 35px; left: 78px; animation: sparkAnim2 2.2s ease-out forwards; }
        .spark-3 { top: 60px; left: 24px; animation: sparkAnim3 2.2s ease-out forwards; }
        .spark-4 { top: 55px; left: 65px; animation: sparkAnim4 2.2s ease-out forwards; }
        .spark-5 { top: 40px; left: 45px; animation: sparkAnim5 2.2s ease-out forwards; }

        /* Coin Animations (Emergence from wallet interior) */
        .coin-1 { animation: coinFlight1 2.2s cubic-bezier(0.2, 0.8, 0.25, 1) forwards; }
        .coin-2 { animation: coinFlight2 2.2s cubic-bezier(0.2, 0.8, 0.25, 1) forwards; }
        .coin-3 { animation: coinFlight3 2.2s cubic-bezier(0.2, 0.8, 0.25, 1) forwards; }
        .coin-4 { animation: coinFlight4 2.2s cubic-bezier(0.2, 0.8, 0.25, 1) forwards; }
        .coin-5 { animation: coinFlight5 2.2s cubic-bezier(0.2, 0.8, 0.25, 1) forwards; }

        /* Brand & Tagline Section */
        .splash-brand-section {
          margin-top: 52px;
          display: flex;
          flex-direction: column;
          align-items: center;
          opacity: 0;
          animation: brandSectionReveal 0.5s ease-out 1.65s forwards;
        }

        .splash-title {
          font-size: 34px;
          font-weight: 800;
          color: #0F172A;
          letter-spacing: -0.6px;
          margin: 0 0 8px 0;
          line-height: 1.15;
        }

        .splash-tagline {
          font-size: 15px;
          font-weight: 500;
          color: #64748B;
          margin: 0 0 32px 0;
          letter-spacing: -0.1px;
        }

        /* Loading Dots */
        .splash-dots {
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 8px;
        }

        .splash-dot {
          width: 8px;
          height: 8px;
          border-radius: 50%;
          background-color: #16247B;
          opacity: 0.8;
          animation: splashPulse 1.2s infinite ease-in-out;
        }

        .splash-dot:nth-child(2) { animation-delay: 0.2s; }
        .splash-dot:nth-child(3) { animation-delay: 0.4s; }

        /* ==========================================================================
           KEYFRAME SEQUENCES
           ========================================================================== */

        /* Wallet Assembly Entrance & 3D Tilt */
        @keyframes walletAssemblyAnim {
          0% {
            opacity: 0;
            transform: scale(0.85) rotateX(0deg) rotateY(0deg) rotateZ(0deg) translateY(10px);
          }
          18% { /* ~400ms */
            opacity: 1;
            transform: scale(1) rotateX(0deg) rotateY(0deg) rotateZ(0deg) translateY(0);
          }
          40% { /* ~880ms */
            transform: scale(1) rotateX(18deg) rotateY(-22deg) rotateZ(-12deg) translateY(-8px);
          }
          75% { /* ~1650ms */
            transform: scale(1) rotateX(20deg) rotateY(-24deg) rotateZ(-14deg) translateY(-8px);
          }
          90%, 100% { /* ~1980ms - 2200ms */
            opacity: 1;
            transform: scale(1) rotateX(12deg) rotateY(-14deg) rotateZ(-7deg) translateY(-3px);
          }
        }

        /* Ground Shadow Response */
        @keyframes groundShadowAnim {
          0% {
            opacity: 0;
            transform: scale(0.7);
          }
          18% {
            opacity: 0.8;
            transform: scale(1) translateX(0);
          }
          40% {
            opacity: 0.95;
            transform: scale(1.05) translateX(8px) skewX(-10deg);
          }
          75% {
            opacity: 1;
            transform: scale(1.1) translateX(10px) skewX(-12deg);
          }
          90%, 100% {
            opacity: 0.85;
            transform: scale(1.02) translateX(6px) skewX(-6deg);
          }
        }

        /* Flap Opening Hinge */
        @keyframes walletFlapAnim {
          0%, 35% { /* Closed until ~770ms */
            transform: translateZ(16px) rotateX(0deg);
          }
          52% { /* Flap fully open by ~1140ms */
            transform: translateZ(16px) rotateX(-135deg);
          }
          78% {
            transform: translateZ(16px) rotateX(-135deg);
          }
          90%, 100% {
            transform: translateZ(16px) rotateX(-125deg);
          }
        }

        /* Coin 1: Left Arc */
        @keyframes coinFlight1 {
          0%, 42% {
            opacity: 0;
            transform: translate3d(0, 0, -5px) scale(0.3) rotateX(0deg) rotateY(0deg);
          }
          46% {
            opacity: 1;
            transform: translate3d(-18px, 15px, 20px) scale(0.7) rotateX(30deg) rotateY(-25deg);
          }
          60% {
            opacity: 1;
            transform: translate3d(-52px, 62px, 25px) scale(1) rotateX(36deg) rotateY(-22deg) rotateZ(-15deg);
          }
          72% {
            transform: translate3d(-56px, 72px, 15px) scale(1) rotateX(28deg) rotateY(-16deg) rotateZ(-12deg);
          }
          85%, 100% {
            opacity: 1;
            transform: translate3d(-54px, 70px, 15px) scale(1) rotateX(26deg) rotateY(-15deg) rotateZ(-10deg);
          }
        }

        /* Coin 2: Right Arc */
        @keyframes coinFlight2 {
          0%, 47% {
            opacity: 0;
            transform: translate3d(0, 0, -5px) scale(0.3) rotateX(0deg) rotateY(0deg);
          }
          51% {
            opacity: 1;
            transform: translate3d(20px, 12px, 25px) scale(0.7) rotateX(35deg) rotateY(30deg);
          }
          65% {
            opacity: 1;
            transform: translate3d(54px, 56px, 25px) scale(1) rotateX(32deg) rotateY(34deg) rotateZ(20deg);
          }
          76% {
            transform: translate3d(58px, 66px, 18px) scale(1) rotateX(24deg) rotateY(26deg) rotateZ(16deg);
          }
          88%, 100% {
            opacity: 1;
            transform: translate3d(56px, 64px, 18px) scale(1) rotateX(22deg) rotateY(24deg) rotateZ(14deg);
          }
        }

        /* Coin 3: Center-Left Drop */
        @keyframes coinFlight3 {
          0%, 52% {
            opacity: 0;
            transform: translate3d(0, 0, -5px) scale(0.3) rotateX(0deg);
          }
          56% {
            opacity: 1;
            transform: translate3d(-8px, 22px, 30px) scale(0.75) rotateX(40deg) rotateY(-10deg);
          }
          70% {
            opacity: 1;
            transform: translate3d(-20px, 76px, 28px) scale(1) rotateX(25deg) rotateY(-10deg) rotateZ(8deg);
          }
          80% {
            transform: translate3d(-24px, 86px, 22px) scale(1) rotateX(20deg) rotateY(-6deg) rotateZ(6deg);
          }
          90%, 100% {
            opacity: 1;
            transform: translate3d(-22px, 84px, 22px) scale(1) rotateX(18deg) rotateY(-5deg) rotateZ(5deg);
          }
        }

        /* Coin 4: Center-Right Drop */
        @keyframes coinFlight4 {
          0%, 57% {
            opacity: 0;
            transform: translate3d(0, 0, -5px) scale(0.3) rotateX(0deg);
          }
          61% {
            opacity: 1;
            transform: translate3d(12px, 25px, 30px) scale(0.75) rotateX(35deg) rotateY(18deg);
          }
          75% {
            opacity: 1;
            transform: translate3d(28px, 78px, 25px) scale(1) rotateX(28deg) rotateY(16deg) rotateZ(-10deg);
          }
          84% {
            transform: translate3d(32px, 90px, 18px) scale(1) rotateX(24deg) rotateY(12deg) rotateZ(-8deg);
          }
          92%, 100% {
            opacity: 1;
            transform: translate3d(30px, 88px, 18px) scale(1) rotateX(22deg) rotateY(10deg) rotateZ(-7deg);
          }
        }

        /* Coin 5: Premier Foreground Coin */
        @keyframes coinFlight5 {
          0%, 62% {
            opacity: 0;
            transform: translate3d(0, 0, -5px) scale(0.3) rotateX(0deg);
          }
          66% {
            opacity: 1;
            transform: translate3d(2px, 20px, 40px) scale(0.8) rotateX(25deg) rotateY(5deg);
          }
          79% {
            opacity: 1;
            transform: translate3d(4px, 66px, 35px) scale(1.05) rotateX(16deg) rotateY(4deg);
          }
          88% {
            transform: translate3d(4px, 74px, 30px) scale(1.05) rotateX(12deg) rotateY(2deg);
          }
          95%, 100% {
            opacity: 1;
            transform: translate3d(4px, 72px, 30px) scale(1.05) rotateX(10deg) rotateY(2deg);
          }
        }

        /* Sparks */
        @keyframes sparkAnim1 {
          0%, 46% { opacity: 0; transform: scale(0) rotate(0deg); }
          52% { opacity: 1; transform: scale(1.3) rotate(45deg); }
          60%, 100% { opacity: 0; transform: scale(0.3) rotate(90deg); }
        }

        @keyframes sparkAnim2 {
          0%, 51% { opacity: 0; transform: scale(0) rotate(0deg); }
          57% { opacity: 1; transform: scale(1.3) rotate(45deg); }
          65%, 100% { opacity: 0; transform: scale(0.3) rotate(90deg); }
        }

        @keyframes sparkAnim3 {
          0%, 56% { opacity: 0; transform: scale(0) rotate(0deg); }
          62% { opacity: 1; transform: scale(1.3) rotate(45deg); }
          70%, 100% { opacity: 0; transform: scale(0.3) rotate(90deg); }
        }

        @keyframes sparkAnim4 {
          0%, 61% { opacity: 0; transform: scale(0) rotate(0deg); }
          67% { opacity: 1; transform: scale(1.3) rotate(45deg); }
          75%, 100% { opacity: 0; transform: scale(0.3) rotate(90deg); }
        }

        @keyframes sparkAnim5 {
          0%, 66% { opacity: 0; transform: scale(0) rotate(0deg); }
          72% { opacity: 1; transform: scale(1.4) rotate(45deg); }
          80%, 100% { opacity: 0; transform: scale(0.3) rotate(90deg); }
        }

        /* Brand Reveal */
        @keyframes brandSectionReveal {
          0% {
            opacity: 0;
            transform: translateY(12px);
          }
          100% {
            opacity: 1;
            transform: translateY(0);
          }
        }

        /* Pulse for Loading Dots */
        @keyframes splashPulse {
          0%, 80%, 100% { transform: scale(0.65); opacity: 0.3; }
          40% { transform: scale(1.15); opacity: 1; }
        }

        /* ==========================================================================
           ACCESSIBILITY: REDUCED MOTION PREFERENCE
           ========================================================================== */
        @media (prefers-reduced-motion: reduce) {
          .wallet-3d-assembly {
            animation: none !important;
            transform: scale(1) rotateX(12deg) rotateY(-14deg) rotateZ(-7deg) translateY(-3px) !important;
            opacity: 1 !important;
          }
          .wallet-ground-shadow {
            animation: none !important;
            transform: scale(1.02) translateX(6px) skewX(-6deg) !important;
            opacity: 0.85 !important;
          }
          .wallet-flap {
            animation: none !important;
            transform: translateZ(16px) rotateX(-125deg) !important;
          }
          .coin-1, .coin-2, .coin-3, .coin-4, .coin-5 {
            animation: none !important;
            opacity: 1 !important;
          }
          .coin-1 { transform: translate3d(-54px, 70px, 15px) scale(1) rotateX(26deg) rotateY(-15deg) !important; }
          .coin-2 { transform: translate3d(56px, 64px, 18px) scale(1) rotateX(22deg) rotateY(24deg) !important; }
          .coin-3 { transform: translate3d(-22px, 84px, 22px) scale(1) rotateX(18deg) rotateY(-5deg) !important; }
          .coin-4 { transform: translate3d(30px, 88px, 18px) scale(1) rotateX(22deg) rotateY(10deg) !important; }
          .coin-5 { transform: translate3d(4px, 72px, 30px) scale(1.05) rotateX(10deg) rotateY(2deg) !important; }
          .spark-particle {
            display: none !important;
          }
          .splash-brand-section {
            animation: none !important;
            opacity: 1 !important;
          }
        }
      `}</style>
    </div>
  );
}
