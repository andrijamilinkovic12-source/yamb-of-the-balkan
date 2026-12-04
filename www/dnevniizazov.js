// dnevniizazov.js - Daily Challenge shared layout and theme assets

(function initYambDailyDateHelpers() {
    if (window.YambDailyDate) return;

    const TIME_ZONE = 'Europe/Belgrade';
    const pad = (value) => String(value).padStart(2, '0');
    const getDayKey = (date = new Date()) => {
        try {
            const parts = new Intl.DateTimeFormat('en-US', {
                timeZone: TIME_ZONE,
                year: 'numeric',
                month: '2-digit',
                day: '2-digit'
            }).formatToParts(date);
            const mapped = Object.fromEntries(parts
                .filter(part => part.type !== 'literal')
                .map(part => [part.type, part.value]));
            if (mapped.year && mapped.month && mapped.day) {
                return `${mapped.year}-${pad(mapped.month)}-${pad(mapped.day)}`;
            }
        } catch (err) {
            console.warn('Daily day key fallback:', err);
        }
        return date.toISOString().slice(0, 10);
    };

    const getLegacyDayKey = (date = new Date()) => date.toDateString();
    const isToday = (value, date = new Date()) => value === getDayKey(date) || value === getLegacyDayKey(date);
    const normalize = (value, date = new Date()) => value ? (isToday(value, date) ? getDayKey(date) : value) : "";

    window.YambDailyDate = {
        timeZone: TIME_ZONE,
        getDayKey,
        getLegacyDayKey,
        isToday,
        normalize
    };
})();

class DnevniIzazov {
    constructor(app) {
        this.app = app;
        this.currentIndex = 0;
        this.interval = null;
        this.diceValues = [0, 0, 0, 0, 0, 0];
        this.isActive = false;
        this.isIntroPlaying = false;
        this.calculatedReward = 0;
        this.claimInProgress = false;
        this.rewardClaimed = false;
        this.adInProgress = false;
        this.loadingChallenge = false;
        this.serverDiceValues = [];
        this.currentDayKey = "";
        this.claimToken = '';
        this.currentBaseReward = 0;
        this.currentYambBonus = 0;
        this.dailyAssetLoads = new Map();
        this.sessionRevision = 0;
        this.challengeSession = null;
        this.introStartTimer = null;
        this.introEndTimer = null;
        this.finishTimer = null;
        
        this.injectGlassCSS();
        this.buildUI();
    }

    getDailyTheme() {
        const themes = ['light', 'medium', 'winter', 'neon', 'amethyst', 'easter', 'desert', 'moon', 'severna'];
        return themes.find(theme => document.body?.classList.contains(`${theme}-theme`))
            || (themes.includes(localStorage.getItem('yamb_theme')) ? localStorage.getItem('yamb_theme') : 'dark');
    }

    getDailyAsset(role, theme = this.getDailyTheme()) {
        if (role.startsWith('button-')) {
            const root = theme === 'dark' ? 'assets/green-soft-clay' : `assets/theme-packs/${theme}`;
            return `${root}/canonical/daily-buttons/${role.slice(7)}-v1.png?v=1`;
        }
        if (theme === 'dark') {
            if (role === 'room') return 'assets/green-soft-clay/canonical/daily-room-identity/daily-room-v1.png?v=1';
            if (role === 'reward-video') {
                const source = 'assets/green-soft-clay/daily/reward-video-v3.png?v=1';
                return globalThis.resolveThemeQualityAsset?.(source) || source;
            }
            if (role === 'ducat') return 'assets/green-soft-clay/canonical/ducat/ducat-inline-v1.png?v=1';
            return `assets/green-soft-clay/canonical/daily-states/${role}-v1.png?v=1`;
        }
        if (role === 'room') return `assets/theme-packs/${theme}/canonical/daily-room-identity/daily-room-v1.png`;
        if (role === 'reward-video') {
            const source = `assets/theme-packs/${theme}/daily/reward-video-v3.png`;
            return globalThis.resolveThemeQualityAsset?.(source) || source;
        }
        if (role === 'ducat') return `assets/theme-packs/${theme}/canonical/ducat/ducat-inline-v${['easter', 'desert', 'severna'].includes(theme) ? 2 : 1}.png`;
        return `assets/theme-packs/${theme}/canonical/daily-states/${role}-v1.png`;
    }

    syncDailyThemeAssets() {
        const overlay = document.getElementById('glass-daily-overlay');
        overlay?.querySelectorAll('img[data-daily-role]').forEach(img => {
            const src = this.getDailyAsset(img.dataset.dailyRole);
            if (img.getAttribute('src') !== src) img.src = src;
        });
    }

    clearDailyResult() {
        document.getElementById('glass-daily-result')?.remove();
        const scoreBox = document.querySelector('#glass-daily-card .daily-glass-score-box');
        scoreBox?.querySelector('.daily-complete-mark')?.remove();
        scoreBox?.classList.remove('is-complete');
        document.getElementById('glass-daily-card')?.classList.remove('has-yamb-bonus');
        const label = scoreBox?.querySelector('.daily-glass-score-lbl');
        if (label) label.textContent = t('dc_sum');
    }

    prepareDailyAssets(theme = this.getDailyTheme()) {
        this.dailyAssetLoads ||= new Map();
        if (this.dailyAssetLoads.has(theme)) return this.dailyAssetLoads.get(theme);
        const sources = ['room', 'task', 'complete', 'already-played', 'reward-video', 'ducat', 'button-stop', 'button-double', 'button-claim']
            .map(role => this.getDailyAsset(role, theme));
        const loading = Promise.all(sources.map(src => new Promise(resolve => {
            const img = new Image();
            img.onload = async () => {
                if (img.decode) await img.decode().catch(() => {});
                resolve(img.naturalWidth > 0);
            };
            img.onerror = () => resolve(false);
            img.src = src;
        }))).then(results => {
            if (results.some(loaded => !loaded)) this.dailyAssetLoads.delete(theme);
            return results;
        });
        this.dailyAssetLoads.set(theme, loading);
        return loading;
    }

    injectGlassCSS() {
        if (document.getElementById('glass-daily-css')) return;
        const style = document.createElement('style');
        style.id = 'glass-daily-css';
        style.innerHTML = `
            .daily-glass-overlay,
            .daily-glass-overlay * {
                box-sizing: border-box;
            }

            .daily-glass-overlay {
                position: fixed;
                inset: 0;
                width: 100vw;
                height: 100dvh;
                padding: max(18px, env(safe-area-inset-top)) 16px max(18px, env(safe-area-inset-bottom));
                background:
                    repeating-linear-gradient(90deg, rgba(255,255,255,0.035) 0 1px, transparent 1px 56px),
                    repeating-linear-gradient(0deg, rgba(255,255,255,0.026) 0 1px, transparent 1px 56px),
                    linear-gradient(180deg, rgba(5, 10, 16, 0.76), rgba(0, 4, 8, 0.9));
                backdrop-filter: blur(22px) saturate(135%);
                -webkit-backdrop-filter: blur(22px) saturate(135%);
                z-index: 99999;
                display: none;
                align-items: center;
                justify-content: center;
                opacity: 0;
                transform: none;
                transition: opacity 0.28s ease;
            }

            .daily-glass-overlay::before {
                content: '';
                position: absolute;
                inset: 0;
                pointer-events: none;
                opacity: 0.28;
                background:
                    radial-gradient(circle, rgba(255,255,255,0.36) 0 2px, transparent 3px) 14% 18% / 78px 78px,
                    radial-gradient(circle, rgba(224,201,149,0.30) 0 2px, transparent 3px) 86% 74% / 88px 88px;
                filter: blur(0.3px);
            }

            .daily-glass-overlay.active { display: flex; opacity: 1; }

            .daily-glass-overlay.daily-glass-overlay--blank .daily-glass-card {
                display: none;
                pointer-events: none;
            }

            .daily-glass-card {
                width: min(430px, calc(100vw - 32px));
                max-height: calc(100dvh - 34px);
                padding: 24px 18px 18px;
                display: flex;
                flex-direction: column;
                align-items: center;
                position: relative;
                overflow: hidden;
                overflow-y: auto;
                isolation: isolate;
                border-radius: 24px;
                border: 1px solid rgba(0, 0, 0, 0.22);
                border-top: 1px solid rgba(255, 255, 255, 0.18);
                border-left: 1px solid rgba(255, 255, 255, 0.11);
                background: rgba(255, 255, 255, 0.035);
                box-shadow:
                    0 24px 55px rgba(0, 0, 0, 0.46),
                    0 0 30px rgba(255, 255, 255, 0.035),
                    inset 0 1px 1px rgba(255,255,255,0.22);
                backdrop-filter: blur(30px) saturate(145%);
                -webkit-backdrop-filter: blur(30px) saturate(145%);
                transform: none;
            }

            .daily-glass-card::before {
                content: '';
                position: absolute;
                inset: 0;
                background:
                    linear-gradient(90deg, transparent, rgba(224, 201, 149, 0.18), transparent) top / 100% 1px no-repeat,
                    linear-gradient(180deg, rgba(255,255,255,0.12), transparent 42%),
                    repeating-linear-gradient(135deg, rgba(255,255,255,0.035) 0 1px, transparent 1px 18px);
                pointer-events: none;
                z-index: 0;
            }

            .daily-glass-card::after {
                content: '';
                position: absolute;
                inset: 12px;
                border-radius: 18px;
                border: 1px solid rgba(255,255,255,0.055);
                pointer-events: none;
                z-index: 0;
            }

            .daily-glass-header {
                z-index: 1;
                width: 100%;
                text-align: center;
                margin-bottom: 18px;
                padding: 0 10px;
                position: relative;
            }

            .daily-glass-title {
                color: var(--gold-main);
                font-size: clamp(1.45rem, 7vw, 1.95rem);
                font-weight: 950;
                letter-spacing: 0;
                text-shadow: 0 2px 0 rgba(0,0,0,0.48), 0 0 18px rgba(224, 201, 149, 0.28);
                margin: 0;
                line-height: 1.08;
            }

            .daily-glass-subtitle {
                color: rgba(255,255,255,0.72);
                font-size: 0.78rem;
                text-transform: uppercase;
                letter-spacing: 1px;
                line-height: 1.45;
                margin-top: 8px;
            }

            .daily-glass-dice-grid {
                display: grid;
                grid-template-columns: repeat(3, minmax(0, 1fr));
                gap: 12px;
                z-index: 1;
                width: 100%;
                margin-bottom: 18px;
                padding: 12px;
                position: relative;
                border-radius: 20px;
                border: 1px solid rgba(255,255,255,0.13);
                background:
                    linear-gradient(180deg, rgba(255,255,255,0.08), rgba(255,255,255,0.03)),
                    rgba(0,0,0,0.18);
                box-shadow:
                    inset 0 1px 0 rgba(255,255,255,0.11),
                    inset 0 -18px 38px rgba(0,0,0,0.16),
                    0 12px 28px rgba(0,0,0,0.18);
                backdrop-filter: blur(18px) saturate(125%);
                -webkit-backdrop-filter: blur(18px) saturate(125%);
            }

            .daily-glass-dice-grid::before {
                content: '';
                position: absolute;
                inset: 8px;
                border-radius: 16px;
                border: 1px solid rgba(224,201,149,0.09);
                pointer-events: none;
            }

            .daily-glass-die {
                min-width: 0;
                aspect-ratio: 1;
                display: flex;
                align-items: center;
                justify-content: center;
                position: relative;
                overflow: hidden;
                border-radius: 16px;
                border: 1px solid rgba(255,255,255,0.42);
                background: linear-gradient(145deg, rgba(255,255,255,0.48), rgba(255,255,255,0.13));
                color: rgba(255,255,255,0.94);
                font-size: 2.1rem;
                font-weight: 900;
                box-shadow:
                    0 14px 28px rgba(0,0,0,0.28),
                    inset 0 2px 0 rgba(255,255,255,0.34),
                    inset 0 -18px 28px rgba(0,0,0,0.12);
                text-shadow: 0 2px 8px rgba(0,0,0,0.55);
                transform: translateY(0);
                line-height: 1;
                backdrop-filter: blur(14px) saturate(145%);
                -webkit-backdrop-filter: blur(14px) saturate(145%);
                transition: transform 0.18s ease, filter 0.18s ease, box-shadow 0.18s ease, border-color 0.18s ease;
            }

            .daily-glass-die::after {
                content: '';
                position: absolute;
                inset: 0;
                background: linear-gradient(135deg, rgba(255,255,255,0.36), transparent 38%, rgba(255,255,255,0.06));
                pointer-events: none;
            }

            .daily-glass-die .dice-dots-wrapper {
                width: 68%;
                height: 68%;
                padding: 0;
                position: relative;
                z-index: 1;
            }

            .daily-glass-die .dice-dot {
                background: currentColor;
                box-shadow: 0 1px 0 rgba(255,255,255,0.28) inset, 0 1px 6px rgba(0,0,0,0.26);
            }

            .daily-glass-die.rolling {
                color: var(--gold-main);
                background: linear-gradient(145deg, rgba(255, 247, 210, 0.74), rgba(224, 201, 149, 0.30));
                border-color: rgba(224, 201, 149, 0.62);
                filter: saturate(1.12) brightness(1.05);
                animation: dailyDicePulse 0.32s ease-in-out infinite;
                box-shadow:
                    0 16px 30px rgba(0,0,0,0.28),
                    0 0 26px rgba(224, 201, 149, 0.44),
                    inset 0 2px 0 rgba(255,255,255,0.46);
            }

            .daily-glass-die.locked {
                transform: translateY(-2px);
                border-color: rgba(224, 201, 149, 0.62);
                box-shadow:
                    0 16px 28px rgba(0,0,0,0.32),
                    0 0 18px rgba(224, 201, 149, 0.24),
                    inset 0 2px 0 rgba(255,255,255,0.38);
            }

            .daily-glass-score-box {
                width: 100%;
                z-index: 1;
                margin-bottom: 18px;
                padding: 14px 18px;
                display: grid;
                grid-template-columns: 1fr auto;
                align-items: center;
                gap: 14px;
                border-radius: 16px;
                border: 1px solid rgba(224, 201, 149, 0.22);
                background:
                    linear-gradient(180deg, rgba(255,255,255,0.095), rgba(255,255,255,0.035)),
                    rgba(0,0,0,0.12);
                box-shadow: inset 0 1px 0 rgba(255,255,255,0.11), 0 10px 22px rgba(0,0,0,0.16);
                backdrop-filter: blur(18px);
                -webkit-backdrop-filter: blur(18px);
            }

            .daily-glass-score-lbl {
                min-width: 0;
                color: rgba(255,255,255,0.66);
                font-size: 0.72rem;
                font-weight: 800;
                text-transform: uppercase;
                letter-spacing: 1px;
                text-align: left;
            }

            .daily-glass-score-val {
                color: var(--gold-main);
                font-size: 2.25rem;
                font-weight: 950;
                line-height: 1;
                min-width: 72px;
                text-align: right;
                text-shadow: 0 2px 0 rgba(0,0,0,0.44), 0 0 16px rgba(224, 201, 149, 0.24);
            }

            .daily-glass-btn {
                width: 100%;
                min-height: 54px;
                z-index: 1;
                display: inline-flex;
                align-items: center;
                justify-content: center;
                gap: 10px;
                padding: 15px 20px;
                border: 1px solid rgba(255,255,255,0.34);
                border-top-color: rgba(255,255,255,0.56);
                border-left-color: rgba(255,255,255,0.42);
                border-radius: 18px;
                background:
                    linear-gradient(180deg, rgba(255,255,255,0.22), rgba(255,255,255,0.03)),
                    linear-gradient(135deg, #f8d970 0%, #d79a22 55%, #8f3727 100%);
                color: #161008;
                font-weight: 950;
                font-size: 1rem;
                letter-spacing: 0;
                text-transform: uppercase;
                cursor: pointer;
                box-shadow: 0 10px 24px rgba(0,0,0,0.34), 0 0 18px rgba(224,201,149,0.18), inset 0 2px 0 rgba(255,255,255,0.32);
                backdrop-filter: blur(18px) saturate(135%);
                -webkit-backdrop-filter: blur(18px) saturate(135%);
                transition: transform 0.1s ease, filter 0.2s ease, box-shadow 0.1s ease, border-color 0.2s ease;
            }

            .daily-glass-btn:active {
                transform: translateY(2px) scale(0.99);
                box-shadow: 0 7px 16px rgba(0,0,0,0.34), inset 0 3px 8px rgba(88,55,6,0.22);
            }

            .daily-glass-btn:disabled {
                filter: grayscale(85%);
                opacity: 0.62;
                cursor: not-allowed;
                transform: none;
            }

            .glass-daily-result {
                width: 100%;
                z-index: 2;
                display: flex;
                flex-direction: column;
                gap: 10px;
                margin-top: 2px;
                position: relative;
            }

            /* Tematske završne nagrade koriste isti dukat asset kao soba Dukati. */
            .daily-glass-btn-double {
                background:
                    linear-gradient(180deg, rgba(255,255,255,0.24), rgba(255,255,255,0.04)),
                    linear-gradient(135deg, #ffe27a, #e4a72a);
            }

            .daily-glass-btn-claim {
                background: linear-gradient(180deg, rgba(255,255,255,0.14), rgba(255,255,255,0.055));
                color: #fff;
                border-color: rgba(255,255,255,0.2);
                box-shadow: 0 12px 24px rgba(0,0,0,0.24), inset 0 1px 0 rgba(255,255,255,0.12);
            }

            .daily-glass-btn-claim:active {
                box-shadow: 0 8px 16px rgba(0,0,0,0.22), inset 0 3px 8px rgba(0,0,0,0.20);
            }

            @media (max-width: 380px) {
                .daily-glass-card { padding: 22px 14px 18px; border-radius: 20px; }
                .daily-glass-dice-grid { gap: 9px; padding: 9px; }
                .daily-glass-die { border-radius: 13px; font-size: 1.75rem; }
                .daily-glass-score-val { font-size: 2rem; min-width: 58px; }
                .daily-glass-btn { min-height: 50px; font-size: 0.92rem; }
            }

            @media (max-height: 620px) {
                .daily-glass-card { padding-top: 18px; padding-bottom: 14px; }
                .daily-glass-header { margin-bottom: 12px; }
                .daily-glass-dice-grid,
                .daily-glass-score-box { margin-bottom: 12px; }
            }

            @keyframes dailyDicePulse {
                0%, 100% { transform: translateY(0) scale(1); }
                50% { transform: translateY(-2px) scale(1.035); }
            }
        `;
        document.head.appendChild(style);
    }

    buildUI() {
        const txtTitle = t('dc_title');
        const txtSub = t('dc_desc');
        const txtSum = t('dc_sum');
        const txtStop = t('dc_stop');

        const overlay = document.createElement('div');
        overlay.id = 'glass-daily-overlay';
        overlay.className = 'daily-glass-overlay';
        overlay.innerHTML = `
            <div class="daily-glass-card" id="glass-daily-card">
                <div class="daily-glass-header">
                    <img class="daily-room-mark" data-daily-role="room" src="${this.getDailyAsset('room')}" alt="" aria-hidden="true" decoding="async">
                    <img class="daily-task-mark" data-daily-role="task" src="${this.getDailyAsset('task')}" alt="" aria-hidden="true" decoding="async">
                    <h2 class="daily-glass-title" data-lang="dc_title">${txtTitle}</h2>
                    <div class="daily-glass-subtitle" data-lang="dc_desc">${txtSub}</div>
                </div>
                
                <div class="daily-glass-dice-grid">
                    <div id="gd-0" class="daily-glass-die dice">?</div>
                    <div id="gd-1" class="daily-glass-die dice">?</div>
                    <div id="gd-2" class="daily-glass-die dice">?</div>
                    <div id="gd-3" class="daily-glass-die dice">?</div>
                    <div id="gd-4" class="daily-glass-die dice">?</div>
                    <div id="gd-5" class="daily-glass-die dice">?</div>
                </div>

                <div class="daily-glass-score-box">
                    <div class="daily-glass-score-lbl" data-lang="dc_sum">${txtSum}</div>
                    <div class="daily-glass-score-val" id="glass-daily-sum">0</div>
                </div>

                <button id="glass-btn-action" class="daily-glass-btn daily-glass-btn-stop" data-lang="dc_stop" onclick="dnevniIzazov.stopDice()">${txtStop}</button>
            </div>
        `;
        document.body.appendChild(overlay);
    }

    getDiceDotsHTML(val) {
        if (this.app && typeof this.app.getDiceDotsHTML === 'function') {
            return this.app.getDiceDotsHTML(val);
        }

        if (!val || val < 1 || val > 6) return '';
        let dots = '';
        for (let i = 0; i < val; i++) {
            dots += '<div class="dice-dot"></div>';
        }
        return `<div class="dice-dots-wrapper val-${val}">${dots}</div>`;
    }

    getTodayKey(date = new Date()) {
        return window.YambDailyDate?.getDayKey
            ? window.YambDailyDate.getDayKey(date)
            : date.toISOString().slice(0, 10);
    }

    getLegacyTodayKey(date = new Date()) {
        return window.YambDailyDate?.getLegacyDayKey
            ? window.YambDailyDate.getLegacyDayKey(date)
            : date.toDateString();
    }

    isTodayKey(value, date = new Date()) {
        return window.YambDailyDate?.isToday
            ? window.YambDailyDate.isToday(value, date)
            : value === this.getTodayKey(date) || value === this.getLegacyTodayKey(date);
    }

    getCurrentUid() {
        return localStorage.getItem('yamb_uid') || this.app?.playerId || "";
    }

    getSession() {
        return { uid: this.getCurrentUid(), revision: this.sessionRevision };
    }

    isSessionCurrent(session) {
        return !!session?.uid && session.uid === this.getCurrentUid() && session.revision === this.sessionRevision;
    }

    resetSession() {
        const wasBusy = this.isActive || this.isIntroPlaying || this.app?.clientInviteBusyReason === 'daily_challenge';
        const hadOverlay = document.getElementById('glass-daily-overlay')?.classList.contains('active');
        this.sessionRevision++;
        clearInterval(this.interval);
        this.interval = null;
        for (const name of ['introStartTimer', 'introEndTimer', 'finishTimer']) {
            clearTimeout(this[name]);
            this[name] = null;
        }
        this.isActive = false;
        this.isIntroPlaying = false;
        this.loadingChallenge = false;
        this.claimInProgress = false;
        this.rewardClaimed = false;
        this.adInProgress = false;
        this.challengeSession = null;
        this.serverDiceValues = [];
        this.currentDayKey = "";
        this.claimToken = '';
        this.currentBaseReward = 0;
        this.currentYambBonus = 0;
        this.calculatedReward = 0;
        this.clearDailyResult();
        this.hideIntroBackdrop();
        const intro = document.getElementById('daily-intro');
        intro?.classList.add('hidden');
        intro?.setAttribute('aria-hidden', 'true');
        if (wasBusy) this.app?.setInviteBusyState?.(false);
        if (wasBusy || hadOverlay) this.app?.effectMgr?.stop();
    }

    normalizeDiceValues(values) {
        if (!Array.isArray(values) || values.length < 6) return [];
        const dice = values.slice(0, 6).map(value => parseInt(value, 10));
        return dice.every(value => value >= 1 && value <= 6) ? dice : [];
    }

    calculateRewardFromDice(dice = []) {
        const safeDice = this.normalizeDiceValues(dice);
        return window.dailyChallengeCore.calculateReward(safeDice).reward;
    }

    isRewardClaimedForDay(uid, dayKey = this.getTodayKey()) {
        if (!uid) return false;
        const claimedKey = localStorage.getItem('yamb_daily_reward_claimed_' + uid);
        return claimedKey === dayKey || this.isTodayKey(claimedKey);
    }

    async ensureSocketReady(timeoutMs = 6000) {
        const socket = this.app?.socket;
        if (!socket) return false;

        if (!socket.connected) {
            if (socket.disconnected) socket.connect();
            const connected = await new Promise(resolve => {
                let settled = false;
                const finish = (ok) => {
                    if (settled) return;
                    settled = true;
                    clearTimeout(timer);
                    socket.off('connect', onConnect);
                    resolve(ok);
                };
                const onConnect = () => finish(true);
                const timer = setTimeout(() => finish(false), timeoutMs);
                socket.once('connect', onConnect);
            });
            if (!connected) return false;
        }

        if (typeof this.app.authenticateSocketIdentity === 'function') {
            const authResult = await this.app.authenticateSocketIdentity();
            return !!(authResult && authResult.ok);
        }

        return true;
    }

    async requestDailyChallengeFromServer() {
        const session = this.getSession();
        const socket = this.app?.socket;
        if (!socket) return { ok: false, reason: 'err_server_conn' };

        const ready = await this.ensureSocketReady(7000);
        if (!this.isSessionCurrent(session)) return { ok: false, reason: 'auth_required' };
        if (!ready) return { ok: false, reason: 'auth_required' };

        return new Promise(resolve => {
            let settled = false;
            const timer = setTimeout(() => {
                if (settled) return;
                settled = true;
                resolve({ ok: false, reason: 'err_server_conn' });
            }, 10000);

            socket.emit('request_daily_challenge', {}, (result) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve(result || { ok: false, reason: 'err_server_conn' });
            });
        });
    }

    setChallengeState(challenge = {}) {
        this.challengeSession = this.getSession();
        const dice = this.normalizeDiceValues(challenge.dice);
        this.serverDiceValues = dice;
        this.currentDayKey = challenge.dayKey || this.getTodayKey();
        this.claimToken = challenge.claimToken || '';
        this.currentBaseReward = Math.max(0, parseInt(challenge.reward, 10) || this.calculateRewardFromDice(dice));
        const breakdown = window.dailyChallengeCore.calculateReward(dice);
        this.currentYambBonus = this.currentBaseReward === breakdown.reward ? breakdown.yambBonus : 0;
    }

    async open() {
        if (!this.app.requireLogin()) return;
        if (typeof this.app.reportMonitorRoomVisit === 'function') this.app.reportMonitorRoomVisit('daily');
        if (this.isIntroPlaying || this.isActive || this.loadingChallenge || this.claimInProgress || this.adInProgress) return;
        if (typeof this.app.prepareThemeRoomAssets === 'function') this.app.prepareThemeRoomAssets('dailyChallenge');

        this.resetSession();
        const session = this.getSession();
        if (!session.uid) return;
        const assetsReady = this.prepareDailyAssets();

        const uid = session.uid;
        const locallyClaimedToday = this.isRewardClaimedForDay(uid);
        this.loadingChallenge = true;

        let challenge;
        try {
            challenge = await this.requestDailyChallengeFromServer();
            if (!this.isSessionCurrent(session)) return;
            await assetsReady;
            if (!this.isSessionCurrent(session)) return;
            let loadedTheme;
            do {
                loadedTheme = this.getDailyTheme();
                await this.prepareDailyAssets(loadedTheme);
                if (!this.isSessionCurrent(session)) return;
            } while (loadedTheme !== this.getDailyTheme());
            this.syncDailyThemeAssets();
        } catch (err) {
            console.warn('Daily challenge loading failed:', err);
            challenge = { ok: false, reason: 'err_server_conn' };
        } finally {
            if (session.revision === this.sessionRevision) this.loadingChallenge = false;
        }
        if (!this.isSessionCurrent(session)) return;

        if (!challenge || !challenge.ok) {
            if (locallyClaimedToday) {
                this.showIntroBackdrop();
                this.playIntro(() => this.showAlreadyPlayedInfo(), { openBehindOverlayAt: null });
                return;
            }

            const message = challenge?.reason === 'auth_required'
                ? (t('auth_required') || t('economy_auth_required'))
                : (t('err_server_conn') || t('dc_ads_unavailable'));
            this.app.modal.alert(message, t('info_title'), { contextClass: 'daily' });
            return;
        }

        this.setChallengeState(challenge);
        const today = this.currentDayKey || this.getTodayKey();
        const alreadyPlayed = !!challenge.alreadyClaimed || this.isRewardClaimedForDay(uid, today);

        if (challenge.balance !== undefined) {
            const serverBalance = Math.max(0, parseInt(challenge.balance, 10) || 0);
            localStorage.setItem('yamb_dukati', serverBalance);
            if (window.statsManager) {
                window.statsManager.stats.balance = serverBalance;
                window.statsManager.saveStats();
            }
            if (typeof updateMainMenuDashboard === 'function') updateMainMenuDashboard();
        }

        if (alreadyPlayed) {
            localStorage.setItem('yamb_last_daily_' + uid, today);
            localStorage.setItem('yamb_daily_reward_claimed_' + uid, today);
            this.showIntroBackdrop();
        } else {
            this.markDailyAttempt(uid, today);
        }

        this.playIntro(() => {
            if (alreadyPlayed) {
                this.showAlreadyPlayedInfo();
                return;
            }
            this.startDailyChallenge();
        }, { openBehindOverlayAt: alreadyPlayed ? null : (window.ROOM_INTRO_TIMING?.openAtMs ?? 2400) });
    }

    playIntro(onComplete, options = {}) {
        const session = this.getSession();
        const overlay = document.getElementById('daily-intro');
        const leftWord = overlay?.querySelector('.daily-intro-word-left');
        const rightWord = overlay?.querySelector('.daily-intro-word-right');

        if (!overlay) {
            onComplete();
            return;
        }

        this.isIntroPlaying = true;
        this.applyIntroTheme(overlay);
        const title = overlay.querySelector('.daily-intro-title');
        if (leftWord) leftWord.textContent = '';
        if (rightWord) rightWord.textContent = '';
        title?.replaceChildren();
        title?.setAttribute('aria-hidden', 'true');
        overlay.classList.remove('hidden');
        overlay.setAttribute('aria-hidden', 'false');

        let completed = false;
        const openBehindOverlayAt = options.openBehindOverlayAt === null
            ? null
            : (Number.isFinite(options.openBehindOverlayAt) ? options.openBehindOverlayAt : (window.ROOM_INTRO_TIMING?.openAtMs ?? 2400));
        const introDuration = window.ROOM_INTRO_TIMING?.durationMs ?? 3200;
        const completeOnce = () => {
            if (completed || !this.isSessionCurrent(session)) return;
            completed = true;
            onComplete();
        };

        if (openBehindOverlayAt !== null && openBehindOverlayAt < introDuration) {
            this.introStartTimer = setTimeout(completeOnce, Math.max(0, openBehindOverlayAt));
        }

        this.introEndTimer = setTimeout(() => {
            if (!this.isSessionCurrent(session)) return;
            completeOnce();
            overlay.classList.add('hidden');
            overlay.setAttribute('aria-hidden', 'true');
            this.isIntroPlaying = false;
        }, introDuration);
    }

    showIntroBackdrop() {
        const overlay = document.getElementById('glass-daily-overlay');
        if (!overlay) return;

        this.clearDailyResult();

        const btn = document.getElementById('glass-btn-action');
        if (btn) {
            btn.style.display = 'block';
            btn.disabled = false;
        }

        overlay.classList.add('daily-glass-overlay--blank');
        overlay.classList.add('active');
    }

    hideIntroBackdrop() {
        const overlay = document.getElementById('glass-daily-overlay');
        if (!overlay) return;

        overlay.classList.remove('active');
        overlay.classList.remove('daily-glass-overlay--blank');
    }

    showAlreadyPlayedInfo() {
        const session = this.getSession();
        const message = `<div class="daily-already"><img class="daily-already-icon" src="${this.getDailyAsset('already-played')}" alt="" aria-hidden="true" decoding="async"><span>${t('dc_done')}</span></div>`;
        const alertPromise = this.app?.modal?.alert
            ? this.app.modal.alert(message, t('info_title'), { contextClass: 'daily' })
            : Promise.resolve(window.alert(t('dc_done')));

        Promise.resolve(alertPromise).finally(() => {
            if (this.isSessionCurrent(session)) this.hideIntroBackdrop();
        });
    }

    async recoverExpiredChallenge(session) {
        if (!this.isSessionCurrent(session)) return;
        this.resetSession();
        const recoverySession = this.getSession();
        await this.app.modal.alert(t('dc_expired'), t('info_title'), { contextClass: 'daily' });
        if (this.isSessionCurrent(recoverySession)) await this.open();
    }

    applyIntroTheme(overlay) {
        const knownThemes = ['dark', 'light', 'medium', 'winter', 'neon', 'amethyst', 'easter', 'desert', 'moon', 'severna'];
        const activeTheme = this.getDailyTheme();
        const introTheme = knownThemes.includes(activeTheme) ? activeTheme : 'dark';

        knownThemes.forEach(theme => overlay.classList.remove(`theme-${theme}`));
        overlay.classList.add(`theme-${introTheme}`);
        const introMark = overlay.querySelector('.daily-intro-mark-green');
        const roomSource = this.getDailyAsset('room', introTheme);
        if (introMark && introMark.getAttribute('src') !== roomSource) introMark.src = roomSource;
    }

    setIntroTitle(leftWord, rightWord) {
        if (!leftWord || !rightWord) return;

        const gt = (key, fallback) => (typeof t === 'function' && t(key) !== key) ? t(key) : fallback;
        const label = gt('dc_title', 'DNEVNI IZAZOV').trim().split(/\s+/);

        leftWord.textContent = gt('dc_intro_left', label[0] || 'DNEVNI');
        rightWord.textContent = gt('dc_intro_right', label.slice(1).join(' ') || 'IZAZOV');
    }

    setEasterIntroWaveTitle(overlay) {
        if (!overlay) return;

        const waveTitles = overlay.querySelectorAll('.daily-intro-easter-wave, .daily-intro-nebula-wave');
        if (!waveTitles.length) return;

        const gt = (key, fallback) => (typeof t === 'function' && t(key) !== key) ? t(key) : fallback;
        const title = gt('dc_title', 'DNEVNI IZAZOV').trim().toUpperCase();

        waveTitles.forEach(waveTitle => {
            waveTitle.replaceChildren(...Array.from(title).map((character, index) => {
                const letter = document.createElement('span');
                letter.className = character === ' ' ? 'daily-intro-wave-space' : 'daily-intro-wave-letter';
                letter.textContent = character === ' ' ? '\u00A0' : character;
                letter.style.setProperty('--wave-index', index);
                return letter;
            }));
            waveTitle.setAttribute('aria-label', title);
            waveTitle.removeAttribute('aria-hidden');
        });
    }

    markDailyAttempt(uid, today) {
        localStorage.setItem('yamb_last_daily_' + uid, today);
        this.syncDailyProgress({ lastDaily: today });
    }

    syncDailyProgress(extraStats = {}) {
        const session = this.getSession();
        const socket = this.app?.socket;
        if (!socket) return;

        const emitVerifiedProfile = () => {
            if (!this.isSessionCurrent(session)) return;
            if (typeof this.app.emitPlayerData === 'function') {
                this.app.emitPlayerData(false).catch(err => {
                    console.warn('Daily sync nije potvrđen:', err);
                });
                return;
            }

            let currentStats = {};
            if (typeof getFullLocalStats === 'function') {
                currentStats = getFullLocalStats();
            } else if (typeof this.app.getFullLocalStats === 'function') {
                currentStats = this.app.getFullLocalStats();
            }

            this.app.socket.emit('set_player_data', {
                uid: localStorage.getItem('yamb_uid') || this.app.playerId,
                name: this.app.playerName,
                stats: { ...currentStats, ...extraStats },
                playerId: this.app.playerId
            });
        };

        if (socket.connected) {
            emitVerifiedProfile();
            return;
        }

        socket.once('connect', emitVerifiedProfile);
        socket.connect();
    }

    startDailyChallenge() {
        const overlay = document.getElementById('glass-daily-overlay');
        if (overlay) {
            overlay.classList.remove('daily-glass-overlay--blank');
            overlay.classList.add('active');
        }
        if (this.app && typeof this.app.setInviteBusyState === 'function') {
            this.app.setInviteBusyState(true, 'daily_challenge');
        }

        this.resetGame();
        this.startRolling(0);
    }

    close() {
        if (this.isActive) return; // Ne daj izlaz usred rolanja
        const overlay = document.getElementById('glass-daily-overlay');
        if (overlay && overlay.classList.contains('active')) {
            overlay.classList.remove('active');
            overlay.classList.remove('daily-glass-overlay--blank');
            if (this.app.effectMgr) this.app.effectMgr.stop();
        }
    }

    resetGame() {
        this.currentIndex = 0;
        this.diceValues = [0, 0, 0, 0, 0, 0];
        this.isActive = true;
        this.calculatedReward = 0;
        this.claimInProgress = false;
        this.rewardClaimed = false;
        this.adInProgress = false;
        this.currentBaseReward = this.currentBaseReward || this.calculateRewardFromDice(this.serverDiceValues);
        
        document.getElementById('glass-daily-sum').innerText = "0";
        
        const btn = document.getElementById('glass-btn-action');
        btn.disabled = false;
        btn.style.display = 'block';
        
        // Reset kockica i primena skinova
        for(let i=0; i<6; i++) {
            const el = document.getElementById(`gd-${i}`);
            el.innerHTML = "?";
            el.className = 'daily-glass-die dice'; // Reset klasa
            if (this.app.features) this.app.features.applySkinToElement(el);
        }

        this.clearDailyResult();
    }

    startRolling(index) {
        if (index >= 6) {
            this.finishGame();
            return;
        }

        const dieEl = document.getElementById(`gd-${index}`);
        dieEl.classList.add('rolling');
        
        this.interval = setInterval(() => {
            const rnd = Math.floor(Math.random() * 6) + 1;
            dieEl.innerHTML = this.getDiceDotsHTML(rnd);
            dieEl.dataset.val = rnd; 
        }, 50); 
    }

    stopDice() {
        if (!this.isActive) return;

        clearInterval(this.interval);
        if (this.app.soundMgr) this.app.soundMgr.click();
        if (this.app.vibrate) this.app.vibrate(20);

        const dieEl = document.getElementById(`gd-${this.currentIndex}`);
        const serverVal = parseInt(this.serverDiceValues[this.currentIndex], 10);
        let finalVal = (serverVal >= 1 && serverVal <= 6)
            ? serverVal
            : (parseInt(dieEl.dataset.val, 10) || Math.floor(Math.random() * 6) + 1);
        
        this.diceValues[this.currentIndex] = finalVal;
        dieEl.innerHTML = this.getDiceDotsHTML(finalVal);
        
        dieEl.classList.remove('rolling');
        dieEl.classList.add('locked');

        this.calculateTempScore();

        this.currentIndex++;
        if (this.currentIndex < 6) {
            this.startRolling(this.currentIndex);
        } else {
            this.isActive = false; 
            document.getElementById('glass-btn-action').disabled = true; 
            const session = this.getSession();
            this.finishTimer = setTimeout(() => {
                if (this.isSessionCurrent(session)) this.finishGame();
            }, 600);
        }
    }

    calculateTempScore() {
        let tempVal = 0;
        let d = this.diceValues;
        let sumPrvaCetiri = d[0] + d[1] + d[2] + d[3];

        if (this.currentIndex <= 3) {
            tempVal = d.slice(0, this.currentIndex + 1).reduce((a,b)=>a+b, 0);
        } else if (this.currentIndex === 4) {
            tempVal = sumPrvaCetiri * d[4];
        } else if (this.currentIndex === 5) {
            tempVal = sumPrvaCetiri * d[4] * d[5];
        }

        document.getElementById('glass-daily-sum').innerText = tempVal;
        this.calculatedReward = tempVal;
    }

    finishGame() {
        this.isActive = false;
        if (this.app && typeof this.app.setInviteBusyState === 'function') {
            this.app.setInviteBusyState(false);
        }

        // Više nema potrebe za upisom datuma ovde, jer smo to uradili na samom početku (open metoda)
        const expectedReward = this.currentBaseReward || this.calculateRewardFromDice(this.diceValues);
        if (expectedReward > 0) {
            this.calculatedReward = expectedReward;
            const breakdown = window.dailyChallengeCore.calculateReward(this.serverDiceValues);
            this.currentYambBonus = expectedReward === breakdown.reward ? breakdown.yambBonus : 0;
            const scoreEl = document.getElementById('glass-daily-sum');
            if (scoreEl) scoreEl.innerText = expectedReward;
        }

        if (this.app.soundMgr) this.app.soundMgr.win();
        if (this.app.effectMgr) this.app.effectMgr.celebrateWin('gold_rain');

        this.showResultModal();
    }

    showResultModal() {
        const card = document.getElementById('glass-daily-card');
        card.classList.toggle('has-yamb-bonus', this.currentYambBonus > 0);
        document.getElementById('glass-btn-action').style.display = 'none';
        
        const resDiv = document.createElement('div');
        resDiv.id = 'glass-daily-result';
        resDiv.className = 'glass-daily-result';
        resDiv.setAttribute('role', 'status');
        resDiv.setAttribute('aria-label', t('dc_success'));

        resDiv.innerHTML = `
            <img class="daily-complete-mark" data-daily-role="complete" src="${this.getDailyAsset('complete')}" alt="" aria-hidden="true" decoding="async">
            ${this.getYambRewardBreakdownHtml()}
            <button class="daily-glass-btn daily-glass-btn-double" onclick="dnevniIzazov.watchAdToDouble()">
                <img class="daily-reward-video-mark" data-daily-role="reward-video" src="${this.getDailyAsset('reward-video')}" alt="" aria-hidden="true" decoding="async">
                ${t('btn_double_short')} ${this.getDailyRewardDukatIconHtml()}
            </button>
            <button class="daily-glass-btn daily-glass-btn-claim" onclick="dnevniIzazov.claim(false)">
                ${t('btn_claim_short')}
            </button>
        `;
        
        card.appendChild(resDiv);
        const scoreBox = card.querySelector('.daily-glass-score-box');
        const completeMark = resDiv.querySelector('.daily-complete-mark');
        const bonusHeading = resDiv.querySelector('.daily-yamb-heading');
        if (bonusHeading && completeMark) {
            bonusHeading.prepend(completeMark);
        } else if (scoreBox && completeMark) {
            scoreBox.classList.add('is-complete');
            scoreBox.appendChild(completeMark);
        }

        if (window.adMobGlobal && typeof window.adMobGlobal.prepareReward === 'function') {
            window.adMobGlobal.rememberEconomyClaim?.({ context: 'daily_base', uid: this.getSession().uid, active: true,
                claimData: { dayKey: this.currentDayKey, amount: this.calculatedReward, claimToken: this.claimToken } });
            window.adMobGlobal.prepareReward(this.getDoubleRewardOptions());
        }
    }

    getDailyRewardDukatIconHtml(options = {}) {
        const src = this.getDailyAsset('ducat');
        const endClass = options.rewardEnd === true ? ' daily-ducat-icon--reward-end' : '';
        return `<img class="daily-ducat-icon${endClass}" data-daily-role="ducat" src="${src}" alt="" aria-hidden="true" decoding="async">`;
    }

    formatDailyRewardAmount(amount) {
        return amount.toLocaleString(localStorage.getItem('yamb_lang') === 'en' ? 'en-US' : 'sr-RS');
    }

    getYambRewardBreakdownHtml(doubled = false) {
        if (!this.currentYambBonus) return '';
        const { yambCount } = window.dailyChallengeCore.calculateReward(this.serverDiceValues);
        const factor = doubled ? 2 : 1;
        const icon = this.getDailyRewardDukatIconHtml();
        const base = this.formatDailyRewardAmount((this.calculatedReward - this.currentYambBonus) * factor);
        const bonus = this.formatDailyRewardAmount(this.currentYambBonus * factor);
        const total = this.formatDailyRewardAmount(this.calculatedReward * factor);
        return `<div class="daily-yamb-summary">
            <div class="daily-yamb-heading"><strong>YAMB!</strong><span>${t(yambCount === 6 ? 'dc_yamb_six' : 'dc_yamb_five')}</span></div>
            <dl class="daily-reward-breakdown">
                <div><dt>${t('dc_base_reward')}</dt><dd>${base} ${icon}</dd></div>
                <div class="daily-yamb-bonus"><dt>${t('dc_yamb_bonus')}${doubled ? ' &times;2' : ''}</dt><dd>+${bonus} ${icon}</dd></div>
                <div class="daily-reward-total"><dt>${t('dc_total_reward')}</dt><dd>${total} ${icon}</dd></div>
            </dl>
        </div>`;
    }

    getDailyRewardMessage(key, amount) {
        const bonusSummary = this.getYambRewardBreakdownHtml(key === 'dc_reward_doubled');
        if (bonusSummary) {
            const notice = t(key === 'dc_reward_doubled' ? 'dc_bonus_doubled' : 'dc_bonus_claimed');
            return `<div class="daily-bonus-confirmation">${notice}</div>${bonusSummary}`;
        }
        const genericIcon = dukatIconHtml();
        const isEasterTheme = document.body && document.body.classList.contains('easter-theme');
        const isGreenTheme = (localStorage.getItem('yamb_theme') || 'dark') === 'dark';
        if (isEasterTheme || isGreenTheme) {
            const iconMarker = '__DAILY_DUCAT__';
            const amountText = String(amount);
            const themedIcon = this.getDailyRewardDukatIconHtml({ rewardEnd: true });
            let message = t(key)
                .replace(genericIcon, iconMarker)
                .replace('{DUKAT_ICON}', iconMarker)
                .replace('{0}', amountText);

            // Green i Vaskrs: broj stoji pre ikone, bez suvišne reči „dukata/ducats“.
            // Uzvičnik iz prevoda ostaje neposredno iza ikone: „130 [ikona]!“.
            message = message
                .replace(`${iconMarker} ${amountText} dukata`, `${amountText} ${themedIcon}`)
                .replace(`${iconMarker} ${amountText} ducats`, `${amountText} ${themedIcon}`);
            return message.replace(iconMarker, themedIcon);
        }
        return t(key)
            .replace('{0}', amount)
            .replace(genericIcon, this.getDailyRewardDukatIconHtml());
    }

    getDoubleRewardOptions() {
        return {
            context: 'daily_double',
            amount: Math.max(0, (parseInt(this.calculatedReward) || 0) * 2),
            claimData: { dayKey: this.currentDayKey, claimToken: this.claimToken,
                amount: Math.max(0, (parseInt(this.calculatedReward) || 0) * 2) }
        };
    }

    async watchAdToDouble() {
        if (this.rewardClaimed || this.claimInProgress || this.adInProgress) return;
        const session = this.challengeSession || this.getSession();
        if (!this.isSessionCurrent(session)) return;

        this.adInProgress = true;
        this.setResultButtonsDisabled(true);

        if (window.adMobGlobal) {
            try {
                const rewardOptions = this.getDoubleRewardOptions();
                const success = await window.adMobGlobal.showRewardVideo(rewardOptions);
                if (!this.isSessionCurrent(session)) return;
                if (success) {
                    const ssvNonce = typeof window.adMobGlobal.consumeLastRewardSsvNonce === 'function'
                        ? window.adMobGlobal.consumeLastRewardSsvNonce()
                        : '';
                    await this.claim(true, ssvNonce);
                    return;
                }
            } finally {
                if (this.isSessionCurrent(session)) {
                    this.adInProgress = false;
                    if (!this.rewardClaimed) this.setResultButtonsDisabled(false);
                }
            }
        } else {
            this.app.modal.alert(t('dc_ads_unavailable'), t('info_title'), { contextClass: 'daily' });
            this.adInProgress = false;
            await this.claim(false);
        }
    }

    setResultButtonsDisabled(disabled) {
        document.querySelectorAll('#glass-daily-result .daily-glass-btn').forEach(btn => {
            btn.disabled = disabled;
        });
    }

    async claimDailyRewardOnServer(amount, doubled = false, ssvNonce = '', session = this.getSession(), dayKey = this.currentDayKey || this.getTodayKey()) {
        const claimToken = this.claimToken || '';
        if (!this.isSessionCurrent(session)) return { ok: false, reason: 'auth_required' };
        const app = this.app;
        const socket = app?.socket;
        if (!socket) return { ok: false, reason: 'err_server_conn' };

        if (!socket.connected) {
            if (socket.disconnected) socket.connect();
            const connected = await new Promise(resolve => {
                let settled = false;
                const finish = (ok) => {
                    if (settled) return;
                    settled = true;
                    clearTimeout(timer);
                    socket.off('connect', onConnect);
                    resolve(ok);
                };
                const onConnect = () => finish(true);
                const timer = setTimeout(() => finish(false), 5000);
                socket.once('connect', onConnect);
            });

            if (!connected) return { ok: false, reason: 'err_server_conn' };
        }
        if (!this.isSessionCurrent(session)) return { ok: false, reason: 'auth_required' };

        if (typeof app.authenticateSocketIdentity === 'function') {
            const authResult = await app.authenticateSocketIdentity();
            if (!authResult || !authResult.ok) {
                return { ok: false, reason: 'auth_required' };
            }
        }
        if (!this.isSessionCurrent(session)) return { ok: false, reason: 'auth_required' };

        return new Promise(resolve => {
            let settled = false;
            const claimTimeoutMs = doubled ? 45000 : 18000;
            const timer = setTimeout(() => {
                if (settled) return;
                settled = true;
                resolve({ ok: false, reason: 'err_server_conn' });
            }, claimTimeoutMs);

            socket.emit('claim_daily_reward', { amount, doubled: !!doubled, ssvNonce, clientRewarded: !!doubled, dayKey, claimToken }, (result) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve(result || { ok: false, reason: 'err_server_conn' });
            });
        });
    }

    setLocalRewardState(uid, today, amount, balance) {
        localStorage.setItem('yamb_dukati', balance);
        localStorage.setItem('yamb_last_daily_' + uid, today);
        localStorage.setItem('yamb_daily_reward_claimed_' + uid, today);
        localStorage.setItem('yamb_daily_reward_amount_' + uid, String(amount));

        if (window.statsManager) {
            window.statsManager.stats.balance = balance;
            window.statsManager.saveStats();
        }

        if (typeof updateMainMenuDashboard === 'function') {
            updateMainMenuDashboard();
        }
    }

    async claim(doubled, ssvNonce = '') {
        if (this.rewardClaimed || this.claimInProgress) return;
        const session = this.challengeSession || this.getSession();
        if (!this.isSessionCurrent(session)) return;

        this.claimInProgress = true;
        this.rewardClaimed = true;
        this.setResultButtonsDisabled(true);

        const baseAmount = Math.max(0, parseInt(this.calculatedReward, 10) || 0);
        let finalAmount = doubled ? baseAmount * 2 : baseAmount;
        const uid = session.uid;
        const today = this.currentDayKey || this.getTodayKey();
        const baseEntry = !doubled ? window.adMobGlobal?.rememberEconomyClaim?.({ context: 'daily_base', uid, active: false,
            claimData: { dayKey: today, amount: baseAmount, claimToken: this.claimToken } }) : null;
        
        let rewardResult;
        try {
            rewardResult = doubled && window.adMobGlobal && typeof window.adMobGlobal.claimRewardWithSsvRetry === 'function'
                ? await window.adMobGlobal.claimRewardWithSsvRetry(
                    () => this.claimDailyRewardOnServer(finalAmount, doubled, ssvNonce, session, today),
                    { nonce: ssvNonce, context: 'daily_double', shouldCancel: () => !this.isSessionCurrent(session) }
                )
                : await this.claimDailyRewardOnServer(finalAmount, doubled, ssvNonce, session, today);
        } catch (err) {
            console.warn('Daily reward claim failed:', err);
            rewardResult = { ok: false, reason: 'err_server_conn' };
        }
        if (!this.isSessionCurrent(session)) return;
        this.claimInProgress = false;
        if (baseEntry) {
            window.adMobGlobal.finishEconomyClaim(baseEntry, rewardResult);
            window.adMobGlobal.scheduleEconomyRecovery();
        }
        if (rewardResult.ok || rewardResult.reason === 'daily_already_claimed') {
            window.adMobGlobal?.finishEconomyClaim?.({ uid, key: `daily_base:${today}` }, { ok: true });
        }
        if (!rewardResult.ok) {
            if (rewardResult.reason === 'daily_challenge_expired') {
                await this.recoverExpiredChallenge(session);
                return;
            }
            if (rewardResult.reason === 'daily_already_claimed') {
                const parsedBalance = parseInt(rewardResult.balance, 10);
                const serverBalance = Math.max(0, Number.isFinite(parsedBalance) ? parsedBalance : (parseInt(localStorage.getItem('yamb_dukati'), 10) || 0));
                this.setLocalRewardState(uid, today, 0, serverBalance);
                this.close();
                this.showAlreadyPlayedInfo();
                return;
            }

            this.claimInProgress = false;
            this.rewardClaimed = false;
            this.setResultButtonsDisabled(false);

            const message = rewardResult.reason === 'auth_required'
                ? (t('auth_required') || t('economy_auth_required'))
                : (rewardResult.reason === 'ad_verification_required' || rewardResult.reason === 'ad_verification_pending'
                    ? (t('ad_confirmation_retry') || 'Potvrda reklame još nije stigla. Pokušajte preuzimanje nagrade za par sekundi.')
                    : (t('err_server_conn') || t('dc_ads_unavailable')));
            this.app.modal.alert(message, t('info_title'), { contextClass: 'daily' });
            return;
        }

        const awardedAmount = parseInt(rewardResult.reward) || finalAmount;
        const breakdown = window.dailyChallengeCore.calculateReward(this.serverDiceValues);
        if (awardedAmount === breakdown.reward * (doubled ? 2 : 1)) {
            this.calculatedReward = breakdown.reward;
            this.currentYambBonus = breakdown.yambBonus;
        }
        let currentDukati = parseInt(localStorage.getItem('yamb_dukati')) || 0;
        if (rewardResult.balance !== undefined) {
            currentDukati = Math.max(0, parseInt(rewardResult.balance) || 0);
        } else {
            currentDukati += awardedAmount;
        }

        this.setLocalRewardState(uid, today, awardedAmount, currentDukati);

        if (rewardResult.localFallback) {
            this.syncDailyProgress({
                lastDaily: today,
                dailyRewardClaimed: today,
                dailyRewardAmount: awardedAmount
            });
        }

        // 5. Zatvori izazov i prikaži poruku
        this.close();

        if (doubled) {
            if (this.app.effectMgr) this.app.effectMgr.celebrateWin('gold_rain');
            this.app.modal.alert(this.getDailyRewardMessage('dc_reward_doubled', rewardResult.totalReward || awardedAmount), t('dc_congrats'), { contextClass: 'daily' });
        } else {
            this.app.modal.alert(this.getDailyRewardMessage('dc_reward_won', awardedAmount), t('dc_success'), { contextClass: 'daily' });
        }
    }
}
