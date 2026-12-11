// game.js - MAIN GAME LOGIC (STRICT AUTHENTICATION + NO GUEST MODE + TOURNAMENT + ANTI-SPAM CHAT + LIVE CALENDAR + FULL CLOUD SAVE + ERROR HANDLING + POWER INDEX + VS MATCHMAKING SCREEN + FRIENDS SYSTEM + AVATAR SYNC + AUTO REFRESH ONLINE STATUS + REJECT FRIEND SYNC + FRIEND REQUEST CARDS + STATE SYNC + ANTI TROLL TIMER + RAGE QUIT PUNISHMENT + SPECTATOR MODE + LOCAL ROOM SYNC + MULTI-SAVE MODE PER ACCOUNT + QUARTERLY REWARDS + PREVIOUS QUARTER WINNER + H2H STATS SPLIT UI + H2H WIN STREAK FIX + CORRECT TIMEOUT REWARDS + EXPLOIT FIX FOR ECONOMY/LEADERBOARD + ONLINE UNDO TOKENS + NAJAVA CANCEL FIX + GRACE PERIOD + ANTI-DESYNC DEADLOCK FIX)

/* --- POMOĆNE FUNKCIJE --- */
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const sum = (arr) => arr.reduce((a, b) => a + b, 0);
const TOURNEY_FINAL_WINNER_REWARD = 44000;
const TOURNEY_FINAL_RUNNER_UP_REWARD = 5500;
const QUARTER_WINNER_DATE_FORMAT = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Europe/Belgrade', year: 'numeric', month: 'numeric', day: 'numeric'
});

// STRIKTNO PRAVILO: Samo Google nalozi (Nema generisanja usr_ ID-a)
function getPlayerId() {
    const uid = localStorage.getItem('yamb_uid') ||
        (window.yambAuthState && window.yambAuthState.uid) ||
        null;
    if (!uid || uid === 'undefined' || uid === 'null') return null;
    return uid;
}

function normalizeAudioProfileSettings(settings) {
    const result = {};
    for (const field of ['soundEnabled', 'vibrationEnabled', 'musicEnabled']) {
        if (typeof settings?.[field] === 'boolean') result[field] = settings[field];
    }
    if (typeof settings?.musicVolume === 'number' && Number.isFinite(settings.musicVolume)) {
        result.musicVolume = Math.max(0, Math.min(1, settings.musicVolume));
    }
    return result;
}

const gt = (key) => {
    if (typeof t === 'function') return t(key);
    return key; 
};

// The game controls share the theme's canonical lock with the Treasury.
// The header controller supplies the PNG; this text remains an accessible fallback.
function setOpponentActionLock(button, key) {
    if (!button) return;
    const label = gt(key);
    button.dataset.opponentLocked = key;
    button.innerText = label;
    button.setAttribute('aria-label', label);
}

function getFallbackPlayerName() {
    const name = gt('player_guest');
    return name && name !== 'player_guest' ? name : 'Igrač';
}

/* --- FILTER VULGARNOSTI (KLIJENT STRANA) --- */
const zabranjeneReci = [
    "idiot", "budala", "kreten", "glupan", "majmun", "debil", "stoka",
    "kurv", "jeb", "pizd", "kurac", "sranj", "govn", "pick", "pedere", "pederu",
    "verskauvreda1", "nacionalnauvreda1", "rasnauvreda1", "balij", "ustas", "chetnik", "siptar", "cigan",
    "fuck", "shit", "bitch", "asshole", "cunt", "dick", "pussy", "slut", "whore", 
    "faggot", "nigger", "nigga", "bastard", "retard", "crap", "douche", "motherfucker"
];

const charMap = {
    'a': '[aA@4]', 'b': '[bB8]', 'c': '[cCčČćĆ]', 'd': '[dDđĐ]', 'e': '[eE3]',
    'g': '[gG6]', 'i': '[iI1l!L]', 'l': '[lL1iI]', 'o': '[oO0]', 's': '[sSšŠ5\\$]',
    't': '[tT7]', 'z': '[zZžŽ]'
};

function napraviPametniRegex(rec) {
    let regexStr = '';
    for (let i = 0; i < rec.length; i++) {
        let slovo = rec[i].toLowerCase();
        let pattern = charMap[slovo] || `[${slovo.toLowerCase()}${slovo.toUpperCase()}]`;
        regexStr += pattern + '+';
        if (i < rec.length - 1) regexStr += '[\\W_]*';
    }
    return new RegExp(regexStr, 'gi');
}

const zabranjeniRegexi = zabranjeneReci.map(rec => napraviPametniRegex(rec));

function cenzurisiPoruku(poruka) {
    let filtriranaPoruka = poruka;
    zabranjeniRegexi.forEach(regex => {
        filtriranaPoruka = filtriranaPoruka.replace(regex, '***');
    });
    return filtriranaPoruka;
}


/* --- GLAVNA APLIKACIJA (YAMB APP) --- */
class YambApp {
    constructor() {
        console.log("YambApp v17.6 - GLOBAL CHAT MANAGER INTEGRATION");

        this.soundMgr = new SoundManager(); 
        this.modal = new ModalManager(); 
        this.effectMgr = new EffectManager(); 
        this.topListManager = new TopListManager(this);
        
        if(window.TrophyManager) {
            window.trophyManager = new TrophyManager(window.statsManager, this.soundMgr);
        }
        
        this.features = new YambFeatures(this);
        
        if (typeof TournamentManager !== 'undefined') {
            this.tournamentManager = new TournamentManager(this);
        }

        // --- DODATO: Inicijalizacija Undo menadžera ---
        this.initUndoManager();

        // --- DODATO: Inicijalizacija Globalnog Chata ---
        if (typeof GlobalChatManager !== 'undefined') {
            this.globalChat = new GlobalChatManager(this);
            console.log("✅ GlobalChatManager uspešno povezan.");
        }

        this.players = []; 
        this.allScores = []; 
        this.currentPlayerIdx = 0;
        this.gameActive = false; 

        this.kockiceVals = [0,0,0,0,0,0]; 
        this.zadrzane = [false,false,false,false,false,false];
        this.brojBacanja = 0; 
        this.najavaAktivna = false; 
        this.najavljenoPolje = null;
        this.modeTag = "Solo"; 

        this.lastGameType = 'normal';
        this.lastMoveSnapshot = null; 
        this.pendingNewGamePlayers = 1;
        this.friendsListUids = [];
        this.friendProfilesByUid = new Map();
        this.friendRequestsSnapshot = [];
        this.friendRemovalPending = null;
        this.publicPlayerPowerCache = new Map();
        this.pendingPublicPlayerPower = new Set();
        this.localGameElapsedMs = 0;
        this.localGameActiveStartedAt = 0;
        this.localGameSessionToken = '';
        
        this.socket = null; 
        this.socketVerifiedUid = null;
        this.authRetryInProgress = false;
        this.onlineMode = false; 
        this.isSpectator = false; 
        this.roomId = null;
        this.myOnlineIndex = 0;
        this.onlineDuelType = null;
        this.lastOnlineGameResult = null;
        this.onlineGameOverDelayMs = 3000;
        this.onlineGameOverDelayActive = false;
        this.onlineGameOverDelayTimer = null;
        this.onlineGameOverCountdownTimer = null;
        this.onlineGameOverDelayDeadline = 0;
        this.onlineGameOverFinishInProgress = false;
        this.spectateSyncRetryTimer = null;
        this.spectateSyncRetryAttempts = 0;
        this.tournamentFinalCeremonyActive = false;
        this.tournamentFinalCeremonyTimer = null;
        this.tournamentFinalCeremonyCountdownTimer = null;
        this.tournamentFinalWinnerSubmittedRooms = new Set();
        this.pendingTournamentPrizes = new Map();
        this.tournamentPrizeNoticeTimer = null;
        this.tournamentPrizeNoticeOpen = false;
        this.onlineRecoveryPromptOpen = false;
        this.coldStartRecoveryRoomId = '';
        this.onlineRoomTerminalNoticeId = '';
        this.localRecoveryPromptOpen = false;
        this.onlineUsersCount = 1; 
        this.isAnimating = false;
        this.easterRoomIntroPlaying = false;
        this.themeLoadingToken = 0;
        this.themeLoadingHideTimer = null;
        this.themeWarmups = new Map();
        this.themeRoomWarmups = new Map();
        this.gameThemeWarmups = new Map();
        this.gameThemeImages = new Map();
        this.gameThemeLoading = new Set();
        this.themeImageObserver = null;
        this.installThemeImageHydrationObserver();
        this.manualThemeSelection = null;
        this.skinManualSwitchUntil = 0;
        this.dualBoardLastFollowedPlayerIdx = null;
        this.onlineRollPending = false;
        this.onlineTurnTimerPaused = false;
        this.appLifecyclePaused = false;
        this.appLifecycleSequence = 0;
        this.appLifecycleEpisodeCounter = 0;
        this.appLifecycleEpisodeId = '';
        this.appLifecycleNativeConfirmed = false;
        this.appLifecycleLastResumeAt = 0;
        this.appLifecycleForegroundSignalAfterPause = false;
        this.appLifecyclePauseGeneration = 0;
        this.appLifecycleLastResumeSyncGeneration = -1;
        this.appLifecycleLastResumeSyncRoomId = '';
        this.appLifecycleSessionId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
        this.opponentReconnectGraceTimer = null;
        this.opponentReconnectNoticeTimer = null;
        this.opponentReconnectNoticeVisible = false;
        this.opponentReconnectGraceDeadline = 0;
        this.currentHostingRoomId = null;
        this.waitingHofPeriod = 'weekly';
        this.waitingHofInterval = null;
        this.settingsSyncTimer = null;
        this.matchResultSyncPromise = null;
        this.localGameSessionStartPromise = null;
        
        this.currentOpponentPhoto = '';
        this.currentOpponentUid = null;

        // Klijentski tajmer za Anti-Troll zaštitu
        this.timeLeft = 90; 
        this.turnTimerInterval = null;
        this.turnTimerDeadline = 0;

        this.aiMode = false;
        this.aiDifficulty = "medium";
        
        this.inviteDetected = false;

        this.playerName = localStorage.getItem('yamb_player_name') || "";
        this.playerId = getPlayerId();
        
        // ZABRANA ZA GOSTE NA NIVOU CELOG UI-A PRI POKRETANJU
        if (!this.playerId) {
            this.navigateTo('splash-screen');
        }

        const savedSound = localStorage.getItem('yamb_sound');
        this.soundEnabled = savedSound !== 'false';
        if(this.soundMgr) {
            this.soundMgr.enabled = this.soundEnabled;
            const splashScreen = document.getElementById('splash-screen');
            if (splashScreen && splashScreen.classList.contains('active')) {
                this.soundMgr.playIntro();
            }
        }

        // NOVO: Podrška za vibraciju
        const savedVib = localStorage.getItem('yamb_vibration');
        this.vibrationEnabled = savedVib !== 'false'; // Podrazumevano uključeno
        
        let freshStats = this.readLocalJson('yamb_stats', null);
        this.stats = freshStats || { games: 0, wins: 0, losses: 0, highscore: 0, totalScoreSum: 0, penaltyPoints: 0 };
        
        this.diceBtns = []; 
        this.consecutiveNajava = 0; 
        this.hasSvetiIlija = false;
        this.hasProphet = false;

        this.adMob = window.adMobGlobal;
        this.pendingScore = 0;
        this.pendingRewardMatchId = '';
        this.rewardRuntimeId = `${Date.now()}_${Math.random().toString(36).slice(2)}`;
        this.rewardClaimed = false;
        this.rewardClaimInProgress = false;
        this.rewardClaimMode = '';
        this.rewardBaseClaimRequested = false;
        this.rewardAdAttemptId = 0;
        this.rewardAdAttemptInProgress = false;
        this.pendingRewardRejectedReason = '';

        const dayEl = document.getElementById('live-day');
        const monthEl = document.getElementById('live-month');
        if (dayEl && monthEl) {
            const now = new Date();
            const meseci = ['JAN', 'FEB', 'MAR', 'APR', 'MAJ', 'JUN', 'JUL', 'AVG', 'SEP', 'OKT', 'NOV', 'DEC'];
            dayEl.innerText = String(now.getDate()).padStart(2, '0');
            monthEl.innerText = meseci[now.getMonth()];
        }

        if (typeof DuelChat === 'function') this.duelChat = new DuelChat(this);

        const savedTheme = localStorage.getItem('yamb_theme') || 'dark';
        const rememberedSplashTheme = localStorage.getItem('yamb_last_theme') || savedTheme;
        const startupTheme = this.playerId
            ? (this.isThemeUnlocked(savedTheme) ? savedTheme : 'dark')
            : (this.getValidThemeIds().includes(rememberedSplashTheme) ? rememberedSplashTheme : 'dark');
        if (this.playerId && startupTheme !== savedTheme) localStorage.setItem('yamb_theme', startupTheme);
        this.applyTheme(startupTheme, { initialLoad: true });
        const themedSplashDelay = window.Capacitor ? 950 : 120;
        if (this.getValidThemeIds().includes(startupTheme)) {
            window.yambSplashHoldUntil = Date.now() + themedSplashDelay + 4500;
        }
        const startThemedSplash = () => setTimeout(
            () => this.restartThemedSplashLogoAnimation(),
            themedSplashDelay
        );
        if (document.readyState === 'complete') {
            startThemedSplash();
        } else {
            window.addEventListener('load', startThemedSplash, { once: true });
        }
        
        this.initSocketConnection();

        if (window.Capacitor) {
            window.Capacitor.Plugins.App.addListener('appUrlOpen', async (data) => {
                try {
                    window.yambReferrals?.acceptLink(data.url);
                    const url = new URL(data.url);
                    const roomId = url.searchParams.get('room');
                    if (roomId) {
                        if (this.isDoNotDisturbActive()) return;
                        this.inviteDetected = true;
                        if (!this.requireLogin()) return; // Gosti ne mogu prihvatiti poziv
                        const rewardReady = await this.claimPendingRewardBeforeExternalNavigation();
                        if (!rewardReady) return;

                        if (this.splashTimeout) { clearTimeout(this.splashTimeout); this.splashTimeout = null; }
                        this.navigateTo('splash-screen');
                        setTimeout(() => { this.joinPrivateGame(this.playerName, roomId); }, 800);
                    }
                } catch (err) { console.error("Link error:", err); }
            });

            window.Capacitor.Plugins.App.addListener('appStateChange', ({ isActive } = {}) => {
                this.nativeAppActive = isActive;
                if (isActive === false) {
                    this.handleAppPause('capacitor_app_state', { nativeConfirmed: true });
                } else if (isActive === true) {
                    this.scheduleAppResume(0, { nativeVerified: true });
                }
            });
        }

        document.addEventListener("pause", () => { this.handlePotentialAppPause('document_pause'); }, false);
        document.addEventListener("resume", () => { this.scheduleAppResume(); }, false);
        document.addEventListener("visibilitychange", () => {
            if (document.visibilityState === 'hidden') {
                this.handlePotentialAppPause('visibility_hidden');
            } else if (document.visibilityState === 'visible') {
                this.scheduleAppResume();
            }
        });
        window.addEventListener('pagehide', () => { this.handlePotentialAppPause('pagehide'); });
        window.addEventListener('pageshow', () => { this.scheduleAppResume(); });
        window.addEventListener('beforeunload', () => { this.handlePotentialAppPause('beforeunload'); });

        // Independent of the turn timer: that timer is stopped during reconnect grace.
        this.onlineForegroundRecoveryTimer = setInterval(() => this.checkOnlineForegroundRecovery(), 2000);

        this.scheduleAppResume();

        this.handleRotationLock();
        window.addEventListener('resize', () => this.handleRotationLock());
        window.addEventListener('orientationchange', () => this.handleRotationLock());
        window.screen?.orientation?.addEventListener?.('change', () => this.handleRotationLock());

        this.uiInit();
        this.syncBalance();
    }

    initUndoManager() {
        if (typeof UndoManager !== 'undefined') {
            this.undoManager = new UndoManager(this);
            window.undoManager = this.undoManager;
            console.log("✅ UndoManager uspešno povezan.");
        } else {
            console.warn("⚠️ UndoManager skripta nije učitana!");
        }
    }

    escapeHtml(value) {
        if (window.YambSecurity && typeof window.YambSecurity.escapeHtml === 'function') {
            return window.YambSecurity.escapeHtml(value);
        }
        return String(value ?? '').replace(/[&<>"']/g, char => ({
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            '"': '&quot;',
            "'": '&#39;'
        }[char]));
    }

    getDailyChallengeDayKey(date = new Date()) {
        return window.YambDailyDate?.getDayKey
            ? window.YambDailyDate.getDayKey(date)
            : date.toISOString().slice(0, 10);
    }

    getLegacyDailyChallengeDayKey(date = new Date()) {
        return window.YambDailyDate?.getLegacyDayKey
            ? window.YambDailyDate.getLegacyDayKey(date)
            : date.toDateString();
    }

    isDailyChallengeDay(value, date = new Date()) {
        return window.YambDailyDate?.isToday
            ? window.YambDailyDate.isToday(value, date)
            : value === this.getDailyChallengeDayKey(date) || value === this.getLegacyDailyChallengeDayKey(date);
    }

    normalizeDailyChallengeDay(value, date = new Date()) {
        if (!value) return "";
        return this.isDailyChallengeDay(value, date) ? this.getDailyChallengeDayKey(date) : value;
    }

    h2hMatchLabel(count) {
        const safeCount = Math.max(0, parseInt(count, 10) || 0);
        const lang = localStorage.getItem('yamb_lang') || 'sr';

        if (lang === 'en') {
            return safeCount === 1
                ? (gt('stat_match_one') || 'match')
                : (gt('stat_match_many') || gt('stat_matches') || 'matches');
        }

        const lastTwo = safeCount % 100;
        const lastOne = safeCount % 10;
        if (lastOne === 1 && lastTwo !== 11) return gt('stat_match_one') || 'meč';
        if (lastOne >= 2 && lastOne <= 4 && (lastTwo < 12 || lastTwo > 14)) return gt('stat_match_few') || 'meča';
        return gt('stat_match_many') || gt('stat_matches') || 'mečeva';
    }

    h2hMatchText(count) {
        const safeCount = Math.max(0, parseInt(count, 10) || 0);
        return `${safeCount} ${this.h2hMatchLabel(safeCount)}`;
    }

    // --- NOVO: HEADER LOGIKA (MENI, ZVUK, VIB, OKO, AVATAR, MUZIKA) ---

    toggleGameMenu() {
        const menu = document.getElementById('game-dropdown-menu');
        if(menu) {
            menu.classList.toggle('active');
            const open = menu.classList.contains('active');
            document.getElementById('btn-game-menu-toggle')?.setAttribute?.('aria-expanded', String(open));
            if (open) {
                this.renderQuickSkinChoices();
                this.warmGameSwitchAssets();
            }
            this.soundMgr.click();
        }
    }

    availableQuickSkins() {
        const items = typeof SHOP_DATA !== 'undefined' && Array.isArray(SHOP_DATA.SKINS) ? SHOP_DATA.SKINS : [];
        const stored = key => {
            const value = this.readLocalJson(key, []);
            return Array.isArray(value) ? value : [];
        };
        const inventory = new Set([
            ...stored('yamb_unlocked_skins'),
            ...stored('yamb_unlocked'),
            ...(Array.isArray(this.stats?.unlockedSkins) ? this.stats.unlockedSkins : []),
            ...(Array.isArray(window.statsManager?.stats?.unlockedSkins) ? window.statsManager.stats.unlockedSkins : [])
        ]);
        return items.filter(item => item.themeGift
            ? this.isThemeUnlocked(item.themeGift)
            : Number(item.price) === 0 || inventory.has(item.id));
    }

    renderQuickSkinChoices() {
        const language = document.documentElement.lang === 'en' ? 'en' : 'sr';
        const available = this.availableQuickSkins();
        const selected = localStorage.getItem('yamb_active_skin') || 'default';
        const active = available.find(item => item.id === selected) || available.find(item => item.id === 'default');
        const current = document.getElementById('game-quick-skin-current');
        if (current) current.textContent = active?.name?.[language] || active?.name?.sr || '';

        const picker = document.getElementById('game-skin-picker');
        const list = document.getElementById('game-skin-picker-list');
        if (!picker || picker.hidden || !list) return;
        const choices = available.map(item => {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'game-skin-choice';
            button.dataset.skinId = item.id;
            const isActive = item.id === active?.id;
            button.setAttribute('aria-pressed', String(isActive));
            button.addEventListener('click', () => this.equipQuickSkin(item.id));
            const warmSkin = () => { window.skinActionButtons?.prepare(item.id)?.catch(() => {}); };
            button.addEventListener('pointerenter', warmSkin, { once: true });
            button.addEventListener('focus', warmSkin, { once: true });

            const preview = document.createElement('img');
            preview.src = `assets/treasury-skin-previews/${item.id}-face-v1.png`;
            preview.alt = '';
            preview.loading = 'lazy';
            preview.decoding = 'async';
            const name = document.createElement('span');
            name.className = 'game-skin-choice-name';
            name.textContent = item.name?.[language] || item.name?.sr || item.id;
            button.append(preview, name);
            if (isActive) {
                const badge = document.createElement('span');
                badge.className = 'game-skin-choice-active';
                badge.textContent = gt('game_skin_active');
                button.append(badge);
            }
            return button;
        });
        if (!choices.length) {
            const empty = document.createElement('p');
            empty.className = 'game-skin-picker-empty';
            empty.textContent = gt('game_skin_empty');
            choices.push(empty);
        }
        list.replaceChildren(...choices);
        if (this.quickSkinPreviewObserver) this.quickSkinPreviewObserver.disconnect();
        if (typeof IntersectionObserver === 'function') {
            this.quickSkinPreviewObserver = new IntersectionObserver(entries => {
                entries.forEach(entry => {
                    if (!entry.isIntersecting) return;
                    this.quickSkinPreviewObserver.unobserve(entry.target);
                    window.skinActionButtons?.prepare(entry.target.dataset.skinId)?.catch(() => {});
                });
            }, { root: list, rootMargin: '300px' });
            choices.filter(choice => choice.dataset.skinId).forEach(choice => this.quickSkinPreviewObserver.observe(choice));
        }
    }

    openQuickSkinPicker() {
        const picker = document.getElementById('game-skin-picker');
        if (!picker || !picker.hidden) return;
        document.getElementById('game-dropdown-menu')?.classList.remove('active');
        document.getElementById('btn-game-menu-toggle')?.setAttribute('aria-expanded', 'false');
        picker.hidden = false;
        const status = document.getElementById('game-skin-picker-status');
        if (status) status.textContent = '';
        this.renderQuickSkinChoices();
        this.quickSkinPickerKeyHandler = event => {
            if (event.key === 'Escape') {
                event.preventDefault();
                this.closeQuickSkinPicker();
            } else if (event.key === 'Tab') {
                const focusable = [...picker.querySelectorAll('button')];
                if (!focusable.length) return;
                const first = focusable[0];
                const last = focusable[focusable.length - 1];
                if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
                else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
            }
        };
        document.addEventListener('keydown', this.quickSkinPickerKeyHandler);
        const focusTarget = picker.querySelector('.game-skin-choice[aria-pressed="true"]')
            || document.getElementById('game-skin-picker-close');
        focusTarget?.focus();
    }

    closeQuickSkinPicker(restoreFocus = true) {
        const picker = document.getElementById('game-skin-picker');
        if (!picker || picker.hidden) return;
        picker.hidden = true;
        delete picker.dataset.loadingSkin;
        if (this.quickSkinPickerKeyHandler) {
            document.removeEventListener('keydown', this.quickSkinPickerKeyHandler);
            this.quickSkinPickerKeyHandler = null;
        }
        this.quickSkinPreviewObserver?.disconnect();
        this.quickSkinPreviewObserver = null;
        if (restoreFocus) document.getElementById('btn-game-menu-toggle')?.focus();
    }

    async equipQuickSkin(id) {
        const item = this.availableQuickSkins().find(skin => skin.id === id);
        if (!item) { this.renderQuickSkinChoices(); return; }
        const selection = this.quickSkinSelectionToken = (this.quickSkinSelectionToken || 0) + 1;
        const picker = document.getElementById('game-skin-picker');
        if (picker && !picker.hidden) picker.dataset.loadingSkin = id;
        const status = document.getElementById('game-skin-picker-status');
        if (status) status.textContent = gt('game_skin_loading');
        try {
            await window.skinActionButtons.prepare(item.id);
        } catch (error) {
            if (selection === this.quickSkinSelectionToken && picker) {
                delete picker.dataset.loadingSkin;
                if (status) status.textContent = gt('game_skin_load_error');
            }
            return;
        }
        if (selection !== this.quickSkinSelectionToken) return;
        if (picker) delete picker.dataset.loadingSkin;
        if (status) status.textContent = '';
        if (!this.availableQuickSkins().some(skin => skin.id === item.id)) return;
        localStorage.setItem('yamb_active_skin', item.id);
        localStorage.setItem('yamb_manual_active_skin', item.id);
        localStorage.setItem('yamb_manual_active_skin_at', String(Date.now()));
        this.skinManualSwitchUntil = Date.now() + 3500;
        window.skinActionButtons?.activatePrepared?.(item.id);
        this.updateDiceVisuals();
        document.querySelectorAll('.daily-glass-die.dice').forEach(element => {
            this.features?.applySkinToElement(element, element.classList.contains('held'));
        });
        window.skinActionButtons?.sync();
        if (this.soundEnabled) this.soundMgr?.click();
        this.renderQuickSkinChoices();
        this.closeQuickSkinPicker();
        if (this.socket?.connected && localStorage.getItem('yamb_uid')) this.emitPlayerData();
    }

    toggleQuickSound() {
        this.soundEnabled = !this.soundEnabled;
        if (this.soundMgr) this.soundMgr.enabled = this.soundEnabled;
        localStorage.setItem('yamb_sound', this.soundEnabled);
        this.rememberManualAudioSettings({ soundEnabled: this.soundEnabled });
        
        this.updateQuickMenuIcons();
        
        if(this.soundEnabled) {
            this.soundMgr.click();
            const splashScreen = document.getElementById('splash-screen');
            if (splashScreen && splashScreen.classList.contains('active') && this.soundMgr.playIntro) {
                this.soundMgr.playIntro();
            }
        } else if (this.soundMgr && this.soundMgr.stopIntro) {
            this.soundMgr.stopIntro();
        }
        
        this.syncProfileSettingsToCloud();
    }

    toggleQuickVib() {
        this.vibrationEnabled = !this.vibrationEnabled;
        localStorage.setItem('yamb_vibration', this.vibrationEnabled);
        this.rememberManualAudioSettings({ vibrationEnabled: this.vibrationEnabled });
        
        this.updateQuickMenuIcons();
        
        if(this.vibrationEnabled) this.vibrate(30);

        this.syncProfileSettingsToCloud();
    }

    toggleQuickMusic() {
        if (!this.soundMgr) return;
        
        const isEnabled = !this.soundMgr.musicEnabled;
        this.soundMgr.setMusicEnabled(isEnabled, { restoreVolume: true });
        localStorage.setItem('yamb_music', isEnabled);
        this.rememberManualAudioSettings({ musicEnabled: isEnabled, musicVolume: this.soundMgr.musicVolume });
        
        this.updateQuickMenuIcons();
        
        this.syncProfileSettingsToCloud();
    }

    changeMusicVolume(val) {
        if (!this.soundMgr) return;
        
        this.soundMgr.setMusicVolume(val);
        
        // Ako korisnik svuče slajder na 0, tretiraj kao 'Muted'
        if (this.soundMgr.musicVolume === 0) {
            this.soundMgr.setMusicEnabled(false);
            localStorage.setItem('yamb_music', 'false');
        } else {
            // Ako korisnik pojača sa 0, automatski upali muziku
            if (!this.soundMgr.musicEnabled) {
                this.soundMgr.setMusicEnabled(true);
                localStorage.setItem('yamb_music', 'true');
            }
        }
        this.rememberManualAudioSettings({ musicEnabled: this.soundMgr.musicEnabled, musicVolume: this.soundMgr.musicVolume });
        this.updateQuickMenuIcons();
        this.syncProfileSettingsToCloud();
    }

    rememberManualAudioSettings(settings) {
        const uid = localStorage.getItem('yamb_uid') || '';
        const key = uid ? `yamb_audio_pending_sync_${uid}` : '';
        const pending = normalizeAudioProfileSettings(key ? this.readLocalJson(key, {}) : {});
        const selected = this.manualAudioSettings?.uid === uid ? this.manualAudioSettings.values : {};
        const changes = normalizeAudioProfileSettings(settings);
        if (changes.musicVolume !== undefined) localStorage.setItem('yamb_music_volume', changes.musicVolume);
        this.manualAudioSettings = { uid, values: { ...pending, ...selected, ...changes } };
        if (key) localStorage.setItem(key, JSON.stringify({ ...pending, ...changes }));
    }

    resolveSyncedAudioSettings(data) {
        const uid = localStorage.getItem('yamb_uid') || '';
        const key = uid ? `yamb_audio_pending_sync_${uid}` : '';
        const pending = normalizeAudioProfileSettings(key ? this.readLocalJson(key, {}) : {});
        const selected = this.manualAudioSettings?.uid === uid ? this.manualAudioSettings.values : {};
        const values = { ...pending, ...selected };
        const settings = normalizeAudioProfileSettings(data);
        for (const [field, cloudValue] of Object.entries(settings)) {
            if (cloudValue === pending[field]) delete pending[field];
            if (values[field] !== undefined) settings[field] = values[field];
        }
        // Keep acknowledged choices for this session: an older reply may arrive later.
        this.manualAudioSettings = { uid, values };
        if (key) {
            if (Object.keys(pending).length) localStorage.setItem(key, JSON.stringify(pending));
            else localStorage.removeItem(key);
        }
        return settings;
    }

    syncProfileSettingsToCloud(delayMs = 350) {
        if (this.settingsSyncTimer) clearTimeout(this.settingsSyncTimer);
        this.settingsSyncTimer = null;
        const uid = getPlayerId();
        if (!uid) return;
        if (!this.socket || !this.socket.connected) return;

        this.settingsSyncTimer = setTimeout(() => {
            this.settingsSyncTimer = null;
            if (getPlayerId() !== uid || !this.socket?.connected) return;
            this.emitPlayerData(false).catch(err => {
                console.warn("Podešavanja nisu odmah sinhronizovana:", err);
            });
        }, delayMs);
    }

    updateQuickMenuIcons() {
        const setState = (id, enabled, labelKey, settingId) => {
            const setting = document.getElementById(settingId);
            if (setting) setting.checked = !!enabled;
            const button = document.getElementById(id);
            if (!button) return;
            button.dataset.enabled = String(!!enabled);
            button.setAttribute('aria-pressed', String(!!enabled));
            button.title = `${gt(labelKey)}: ${gt(enabled ? 'game_control_on' : 'game_control_off')}`;
        };
        setState('btn-gh-sound', this.soundEnabled, 'tooltip_sound', 'setting-sound');
        setState('btn-gh-vib', this.vibrationEnabled, 'tooltip_vibration', 'setting-vibration');
        setState('btn-gh-music', this.soundMgr?.musicEnabled, 'tooltip_music', 'setting-music');
        
        const sliderMusic = document.getElementById('music-volume-slider');
        if(sliderMusic && this.soundMgr) {
            sliderMusic.value = this.soundMgr.musicVolume;
        }
    }

    // Generiše HTML za tačkice umesto Unicode fonta
    getDiceDotsHTML(val) {
        if (!val || val < 1 || val > 6) return '';
        let dots = '';
        for (let i = 0; i < val; i++) {
            dots += '<div class="dice-dot"></div>';
        }
        return `<div class="dice-dots-wrapper val-${val}">${dots}</div>`;
    }

    toggleTheme() {
        const unlockedThemes = this.getUnlockedThemeIds();

        // 2. Pronađi trenutnu temu i odredi sledeću
        const currentTheme = localStorage.getItem('yamb_theme') || 'dark';
        let currentIndex = unlockedThemes.indexOf(currentTheme);
        
        if (currentIndex === -1) currentIndex = 0; 
        
        const nextIndex = (currentIndex + 1) % unlockedThemes.length;
        const nextTheme = unlockedThemes[nextIndex];

        // 3. Primeni novu temu i sačuvaj je (ova funkcija već radi sve što treba)
        if (document.getElementById('game-scene')?.classList.contains('active')) {
            this.switchGameTheme(nextTheme);
        } else {
            this.saveSettingAuto('theme', nextTheme);
        }
        
        // Zvuk klika
        if (this.soundEnabled && this.soundMgr) {
            this.soundMgr.click();
        }
    }

    getProspectiveThemeSkin(theme) {
        const gift = SHOP_DATA.SKINS.find(item => item.themeGift === theme)?.id;
        if (!gift || !this.isThemeUnlocked(theme)) return null;
        const themeGiftIds = SHOP_DATA.SKINS.filter(item => item.themeGift).map(item => item.id);
        const active = localStorage.getItem('yamb_active_skin') || 'default';
        const retired = ['desert_glass', 'easter_neumorphic', 'severna_nebula'];
        const manual = localStorage.getItem('yamb_manual_active_skin') === active;
        return (retired.includes(active) || (!manual && Date.now() >= this.skinManualSwitchUntil
            && (active === 'default' || themeGiftIds.includes(active)))) ? gift : null;
    }

    getGameThemeSources(theme) {
        const background = this.getThemeLoadingPack(theme)?.background;
        const eye = window.themeOnlinePlayers?.asset('spectate', theme);
        const special = theme === 'neon'
            ? ['assets/theme-packs/neon/canonical/game-board/announce-megaphone-v1.png?v=1']
            : theme === 'easter' ? ['assets/theme-packs/easter/canonical/game-board/announce-megaphone-v1.png?v=1'] : [];
        return [...new Set([background, eye, ...special].filter(Boolean))];
    }

    prepareGameTheme(theme) {
        if (this.gameThemeWarmups.has(theme)
            && (this.gameThemeImages.has(theme) || this.gameThemeLoading.has(theme))) {
            return this.gameThemeWarmups.get(theme);
        }
        this.gameThemeLoading.add(theme);
        const images = [];
        const loadImage = source => new Promise((resolve, reject) => {
            const image = new Image();
            let settled = false;
            image.decoding = 'async';
            image.fetchPriority = 'high';
            image.onload = async () => {
                if (settled) return;
                settled = true;
                try { if (typeof image.decode === 'function') await image.decode(); }
                catch (_) { /* A loaded image can still be painted. */ }
                if (!image.naturalWidth) { reject(new Error(`Theme image unavailable: ${source}`)); return; }
                images.push(image);
                resolve();
            };
            image.onerror = () => {
                if (settled) return;
                settled = true;
                reject(new Error(`Theme image unavailable: ${source}`));
            };
            image.src = source;
            if (image.complete && image.naturalWidth) image.onload();
        });
        const gift = this.getProspectiveThemeSkin(theme);
        const warmup = Promise.all([
            ...this.getGameThemeSources(theme).map(loadImage),
            window.themeGameHeader?.prepare(theme),
            window.themeOnlinePlayers?.preload?.(theme, ['spectate']),
            gift ? window.skinActionButtons?.prepare(gift) : Promise.resolve()
        ]).then(() => {
            this.gameThemeLoading.delete(theme);
            this.gameThemeImages.set(theme, images);
            // Retain decoded images for the current and upcoming themes only.
            while (this.gameThemeImages.size > 3) this.gameThemeImages.delete(this.gameThemeImages.keys().next().value);
            return true;
        }).catch(error => {
            this.gameThemeLoading.delete(theme);
            this.gameThemeWarmups.delete(theme);
            console.warn('Game theme preload failed:', theme, error);
            return false;
        });
        this.gameThemeWarmups.set(theme, warmup);
        return warmup;
    }

    warmQuickSkinChoices() {
        if (!window.skinActionButtons?.prepare) return;
        const selected = localStorage.getItem('yamb_active_skin') || 'default';
        const available = this.availableQuickSkins();
        const ordered = [...available.filter(item => item.id === selected),
            ...available.filter(item => item.id !== selected)];
        // Eight complete skins fit in the decoded PNG cache; visible choices beyond that warm on scroll.
        ordered.slice(0, 8).reduce((pending, item) => pending.then(() =>
            window.skinActionButtons.prepare(item.id).catch(() => {})), Promise.resolve());
    }

    warmGameSwitchAssets() {
        const unlocked = this.getUnlockedThemeIds();
        const current = localStorage.getItem('yamb_theme') || 'dark';
        // Prepare the current header during the quote/waiting screen, rather
        // than competing with the main menu at application startup.
        if (window.themeGameHeader?.prepare) {
            void window.themeGameHeader.prepare(current).catch(() => {});
        }
        const index = Math.max(0, unlocked.indexOf(current));
        const next = unlocked[(index + 1) % unlocked.length];
        if (next && next !== current) this.prepareGameTheme(next);
        this.warmQuickSkinChoices();
    }

    prepareTreasuryTheme(theme) {
        const root = theme === 'dark' ? 'assets/green-soft-clay' : `assets/theme-packs/${theme}`;
        const ducatVersion = ['easter', 'desert', 'severna'].includes(theme) ? 2 : 1;
        const sources = [
            ...this.getThemeRoomSources(theme, 'treasury'),
            ...this.getRewardedVideoPackSources(theme, 'treasury'),
            this.getMainRoomPackSource(theme, 'treasury'),
            window.themeGameHeader?.asset('close', theme),
            `${root}/canonical/ducat/ducat-inline-v${ducatVersion}.png`
        ].filter(Boolean);
        return Promise.all([
            this.warmThemePack(theme).critical,
            this.preloadThemeSources(sources, { concurrency: 6, priority: 'high', timeoutMs: 6000 })
        ]).then(results => results.every(value => value !== false));
    }

    async switchGameTheme(theme) {
        const token = this.themeSwitchRequestToken = (this.themeSwitchRequestToken || 0) + 1;
        const button = document.querySelector('#game-dropdown-menu button[onclick*="toggleTheme"]');
        const menuButton = document.getElementById('btn-game-menu-toggle');
        button?.setAttribute('aria-busy', 'true');
        menuButton?.setAttribute('aria-busy', 'true');
        const ready = await this.prepareGameTheme(theme);
        if (token !== this.themeSwitchRequestToken) return;
        if (!ready) {
            button?.removeAttribute('aria-busy');
            menuButton?.removeAttribute('aria-busy');
            return;
        }
        const gift = this.getProspectiveThemeSkin(theme);
        if (gift) {
            try { await window.skinActionButtons?.prepare(gift); }
            catch (error) {
                button?.removeAttribute('aria-busy');
                menuButton?.removeAttribute('aria-busy');
                console.warn('Theme skin preload failed:', gift, error);
                return;
            }
        }
        if (token !== this.themeSwitchRequestToken) return;
        button?.removeAttribute('aria-busy');
        menuButton?.removeAttribute('aria-busy');
        this.rememberManualThemeSelection(theme);
        localStorage.setItem('yamb_theme', theme);
        this.applyTheme(theme);
        const activeSkin = localStorage.getItem('yamb_active_skin');
        if (activeSkin) window.skinActionButtons?.activatePrepared?.(activeSkin);
        if (this.socket?.connected) this.emitPlayerData();
        this.warmGameSwitchAssets();
    }

    updateHeaderAvatar() {
        const avatarEl = document.getElementById('gh-current-avatar');
        if (!avatarEl) return;
        
        const currPlayerName = this.players[this.currentPlayerIdx];
        if (!currPlayerName) return;

        const isHotseat = this.modeTag === 'Hotseat' && !this.onlineMode;
        const activeTheme = localStorage.getItem('yamb_theme') || 'dark';
        const avatarTheme = ['light', 'medium', 'winter', 'neon', 'amethyst', 'easter', 'desert', 'moon', 'severna'].includes(activeTheme)
            ? activeTheme : 'dark';
        let src = isHotseat
            ? `assets/theme-packs/${avatarTheme}/canonical/online-players-internal/avatar-v1.png?v=2`
            : `https://ui-avatars.com/api/?name=${encodeURIComponent(currPlayerName)}&background=333&color=E0C995`;
        
        if (currPlayerName === this.playerName) {
            const myPhoto = localStorage.getItem('yamb_player_photo');
            if (myPhoto && myPhoto.length > 5) src = myPhoto;
        } else if (this.onlineMode && this.currentOpponentPhoto && this.currentOpponentPhoto.length > 5) {
            src = this.currentOpponentPhoto;
        }
        
        avatarEl.src = src;
        avatarEl.title = currPlayerName;
        avatarEl.style.display = 'block';
    }

    updateSpectatorIcon(count) {
        const eye = document.getElementById('gh-spectator-icon');
        if(!eye) return;
        if (count > 0) {
            eye.classList.remove('gh-btn-inactive');
            eye.classList.add('gh-btn-active');
            eye.style.filter = '';
            eye.title = (gt('spectator_count') || '{0} gledalaca').replace('{0}', count);
        } else {
            eye.classList.add('gh-btn-inactive');
            eye.classList.remove('gh-btn-active');
            eye.style.filter = '';
            eye.title = gt('spectator_empty') || 'Nema gledalaca';
        }
    }

    // --- FUNKCIJE ZA H2H DETALJNU STATISTIKU ---

    normalizeH2HDisplayName(value) {
        const name = String(value || '').trim();
        if (!name || name === 'undefined' || name === 'null' || name === 'Nepoznat' || name === 'Sistem') return '';
        return name;
    }

    normalizeH2HNameKey(value) {
        return this.normalizeH2HDisplayName(value)
            .toLowerCase()
            .replace(/\./g, '_')
            .replace(/\$/g, '_')
            .replace(/\s+/g, '_');
    }

    isGuestH2HName(value) {
        const key = this.normalizeH2HNameKey(value);
        return key === 'gost' ||
            key.startsWith('gost_') ||
            key === 'guest' ||
            key.startsWith('guest_');
    }

    getH2HRecordParts(record = {}, fallbackStats = null) {
        const count = (value) => Math.max(0, parseInt(value, 10) || 0);
        return {
            wins: record.wins !== undefined ? count(record.wins) : count(fallbackStats && fallbackStats.h2hWins),
            draws: record.draws !== undefined ? count(record.draws) : count(fallbackStats && fallbackStats.h2hDraws),
            losses: record.losses !== undefined ? count(record.losses) : count(fallbackStats && fallbackStats.h2hLosses)
        };
    }

    formatH2HRecordLine(record = {}, fallbackStats = null) {
        const { wins, draws, losses } = this.getH2HRecordParts(record, fallbackStats);
        return `${wins} / ${draws} / ${losses}`;
    }

    renderWaitingH2HRecord(player, record = {}, fallbackStats = null) {
        const { wins, draws, losses } = this.getH2HRecordParts(record, fallbackStats);
        const summary = document.getElementById(`waiting-${player}-wl`);
        const winsEl = document.getElementById(`waiting-${player}-wins`);
        const drawsEl = document.getElementById(`waiting-${player}-draws`);
        const lossesEl = document.getElementById(`waiting-${player}-losses`);

        if (summary) summary.textContent = `${wins} / ${draws} / ${losses}`;
        if (winsEl) winsEl.textContent = wins;
        if (drawsEl) drawsEl.textContent = draws;
        if (lossesEl) lossesEl.textContent = losses;
    }

    getCurrentPlayerUid() {
        return String(this.playerId || localStorage.getItem('yamb_uid') || '').trim();
    }

    isUsableH2HUid(value) {
        const uid = String(value || '').trim();
        const myUid = this.getCurrentPlayerUid();
        return !!uid &&
            uid !== myUid &&
            uid !== 'undefined' &&
            uid !== 'null' &&
            !uid.startsWith('guest_') &&
            uid.length >= 16 &&
            !/\s/.test(uid);
    }

    mergeH2HRecord(base = {}, incoming = {}, identity = {}, options = {}) {
        const count = (value) => Math.max(0, parseInt(value) || 0);
        const baseTotal = count(base.wins) + count(base.losses) + count(base.draws);
        const incomingTotal = count(incoming.wins) + count(incoming.losses) + count(incoming.draws);
        const baseContainsIncoming = count(base.wins) >= count(incoming.wins) &&
            count(base.losses) >= count(incoming.losses) &&
            count(base.draws) >= count(incoming.draws) &&
            count(base.gamesWithScore) >= count(incoming.gamesWithScore) &&
            count(base.myTotalScore) >= count(incoming.myTotalScore);
        const incomingContainsBase = count(incoming.wins) >= count(base.wins) &&
            count(incoming.losses) >= count(base.losses) &&
            count(incoming.draws) >= count(base.draws) &&
            count(incoming.gamesWithScore) >= count(base.gamesWithScore) &&
            count(incoming.myTotalScore) >= count(base.myTotalScore);
        const combineCounts = !!options.combineCounts &&
            baseTotal > 0 &&
            incomingTotal > 0 &&
            !baseContainsIncoming &&
            !incomingContainsBase;
        const currentWinStreak = options.preferIncomingCurrentWinStreak
            ? count(incoming.currentWinStreak)
            : (incomingTotal > baseTotal
                ? count(incoming.currentWinStreak)
                : (baseTotal > incomingTotal
                    ? count(base.currentWinStreak)
                    : Math.max(count(base.currentWinStreak), count(incoming.currentWinStreak))));
        const maxWinStreak = Math.max(
            count(base.maxWinStreak),
            count(incoming.maxWinStreak),
            currentWinStreak
        );
        const merged = {
            ...base,
            ...incoming,
            name: identity.name || this.normalizeH2HDisplayName(incoming.name || base.name),
            uid: identity.uid || incoming.uid || base.uid || '',
            photo: (incoming.photo && incoming.photo.length > 5) ? incoming.photo : (base.photo || ''),
            wins: combineCounts ? count(base.wins) + count(incoming.wins) : Math.max(count(base.wins), count(incoming.wins)),
            losses: combineCounts ? count(base.losses) + count(incoming.losses) : Math.max(count(base.losses), count(incoming.losses)),
            draws: combineCounts ? count(base.draws) + count(incoming.draws) : Math.max(count(base.draws), count(incoming.draws)),
            myTotalScore: combineCounts ? count(base.myTotalScore) + count(incoming.myTotalScore) : Math.max(count(base.myTotalScore), count(incoming.myTotalScore)),
            gamesWithScore: combineCounts ? count(base.gamesWithScore) + count(incoming.gamesWithScore) : Math.max(count(base.gamesWithScore), count(incoming.gamesWithScore)),
            myHighScore: Math.max(count(base.myHighScore), count(incoming.myHighScore)),
            maxWinMargin: Math.max(count(base.maxWinMargin), count(incoming.maxWinMargin)),
            maxLossMargin: Math.max(count(base.maxLossMargin), count(incoming.maxLossMargin)),
            currentWinStreak,
            maxWinStreak
        };
        return merged;
    }

    getH2HIdentity(oppName, oppUid = null, existingH2H = {}) {
        const name = this.normalizeH2HDisplayName(oppName);
        const rawUid = String(oppUid || '').trim();
        if (!name || this.isGuestH2HName(name) || rawUid.startsWith('guest_') || name.includes(gt('player_guest'))) return null;

        const myUid = this.getCurrentPlayerUid();
        if (rawUid && myUid && rawUid === myUid) return null;
        const myNameKey = this.normalizeH2HNameKey(this.playerName || localStorage.getItem('yamb_player_name') || '');
        if (!rawUid && myNameKey && this.normalizeH2HNameKey(name) === myNameKey) return null;

        let uid = this.isUsableH2HUid(oppUid) ? String(oppUid).trim() : '';
        const oppNameKey = this.normalizeH2HNameKey(name);

        if (!uid) {
            for (const [key, record] of Object.entries(existingH2H || {})) {
                if (!record || typeof record !== 'object') continue;
                const recordNameKey = this.normalizeH2HNameKey(record.name);
                const recordUid = this.isUsableH2HUid(record.uid) ? String(record.uid).trim() : (this.isUsableH2HUid(key) ? String(key).trim() : '');
                if (recordNameKey && recordNameKey === oppNameKey && recordUid) {
                    uid = recordUid;
                    break;
                }
            }
        }

        if (!uid && oppNameKey && myNameKey && oppNameKey === myNameKey) return null;

        return {
            key: uid || `name_${oppNameKey}`,
            name,
            uid
        };
    }

    normalizeH2HStats(h2hStats = {}) {
        const normalized = {};
        if (!h2hStats || typeof h2hStats !== 'object') return normalized;

        for (const [rawKey, rawRecord] of Object.entries(h2hStats)) {
            if (!rawRecord || typeof rawRecord !== 'object') continue;
            const rawKeyUid = this.isUsableH2HUid(rawKey) ? rawKey : '';
            const identity = this.getH2HIdentity(rawRecord.name || rawKey, rawRecord.uid || rawKeyUid, normalized);
            if (!identity) continue;

            let targetKey = identity.key;
            for (const [existingKey, existingRecord] of Object.entries(normalized)) {
                if (existingKey === targetKey || !existingRecord) continue;
                const sameName = this.normalizeH2HNameKey(existingRecord.name) === this.normalizeH2HNameKey(identity.name);
                if (!sameName) continue;

                const existingUid = this.isUsableH2HUid(existingRecord.uid) ? existingRecord.uid : (this.isUsableH2HUid(existingKey) ? existingKey : '');
                if (identity.uid && existingUid && identity.uid !== existingUid) continue;
                if (identity.uid || existingUid) {
                    targetKey = identity.uid || existingUid;
                    identity.uid = identity.uid || existingUid;
                }

                normalized[targetKey] = this.mergeH2HRecord(normalized[targetKey], existingRecord, identity, { combineCounts: true });
                delete normalized[existingKey];
            }

            const cleanRecord = {
                ...rawRecord,
                name: identity.name,
                uid: identity.uid || rawRecord.uid || ''
            };
            normalized[targetKey] = this.mergeH2HRecord(normalized[targetKey], cleanRecord, identity, { combineCounts: true });
        }

        return normalized;
    }

    updateH2HStats(oppName, oppPhoto, resultType, myScore = 0, oppScore = 0, oppUid = null) {
        if (this.isSpectator) return;

        const safeScore = (value) => {
            const num = Number(value);
            return Number.isFinite(num) ? Math.max(0, Math.floor(num)) : 0;
        };
        const safeMyScore = safeScore(myScore);
        const safeOppScore = safeScore(oppScore);

        let h2h = this.normalizeH2HStats(this.readLocalJson('yamb_h2h_stats', {}));
        const identity = this.getH2HIdentity(oppName, oppUid, h2h);
        if (!identity) return;
        const h2hKey = identity.key;

        if (!h2h[h2hKey]) {
            h2h[h2hKey] = {
                name: identity.name,
                uid: identity.uid || '',
                photo: oppPhoto || '', 
                wins: 0, 
                losses: 0,
                draws: 0,
                myTotalScore: 0, 
                gamesWithScore: 0, 
                myHighScore: 0, 
                maxWinMargin: 0, 
                maxLossMargin: 0,
                currentWinStreak: 0,
                maxWinStreak: 0
            };
        } else {
            h2h[h2hKey].wins = Math.max(0, parseInt(h2h[h2hKey].wins) || 0);
            h2h[h2hKey].losses = Math.max(0, parseInt(h2h[h2hKey].losses) || 0);
            h2h[h2hKey].draws = Math.max(0, parseInt(h2h[h2hKey].draws) || 0);
            if (oppPhoto && oppPhoto.length > 5) h2h[h2hKey].photo = oppPhoto;
            h2h[h2hKey].name = identity.name;
            if (identity.uid && !h2h[h2hKey].uid) h2h[h2hKey].uid = identity.uid;
        }

        if (resultType === 'win') {
            h2h[h2hKey].wins++;
            h2h[h2hKey].currentWinStreak = (h2h[h2hKey].currentWinStreak || 0) + 1;
            if (h2h[h2hKey].currentWinStreak > (h2h[h2hKey].maxWinStreak || 0)) {
                h2h[h2hKey].maxWinStreak = h2h[h2hKey].currentWinStreak;
            }
        } else if (resultType === 'loss') {
            h2h[h2hKey].losses++;
            h2h[h2hKey].currentWinStreak = 0;
        } else if (resultType === 'draw') {
            h2h[h2hKey].draws++;
            h2h[h2hKey].currentWinStreak = 0;
        }

        if (safeMyScore > 0 || safeOppScore > 0) {
            h2h[h2hKey].myTotalScore = (h2h[h2hKey].myTotalScore || 0) + safeMyScore;
            h2h[h2hKey].gamesWithScore = (h2h[h2hKey].gamesWithScore || 0) + 1;

            if (safeMyScore > (h2h[h2hKey].myHighScore || 0)) {
                h2h[h2hKey].myHighScore = safeMyScore;
            }

            let margin = safeMyScore - safeOppScore;
            if (resultType === 'win' && margin > (h2h[h2hKey].maxWinMargin || 0)) {
                h2h[h2hKey].maxWinMargin = margin;
            } else if (resultType === 'loss' && (safeOppScore - safeMyScore) > (h2h[h2hKey].maxLossMargin || 0)) {
                h2h[h2hKey].maxLossMargin = (safeOppScore - safeMyScore);
            }
        }

        localStorage.setItem('yamb_h2h_stats', JSON.stringify(this.normalizeH2HStats(h2h)));
    }

    renderH2HStats() {
        const container = document.getElementById('h2h-list-container');
        if (!container) return;

        const rawH2H = this.readLocalJson('yamb_h2h_stats', {});
        const h2h = this.normalizeH2HStats(rawH2H);
        if (JSON.stringify(rawH2H) !== JSON.stringify(h2h)) {
            localStorage.setItem('yamb_h2h_stats', JSON.stringify(h2h));
        }

        let rivals = Object.values(h2h).filter(r => (
            r &&
            r.name &&
            String(r.name) !== 'undefined' &&
            String(r.name) !== 'null'
        ));

        if (rivals.length === 0) {
            const h2hEmptyIcon = window.themeStatisticsRoom?.asset('h2h-empty')
                || 'assets/green-soft-clay/canonical/h2h-statistics/h2h-empty-v1.png';
            container.innerHTML = `<div class="h2h-empty-state" role="status" aria-live="polite"><img class="h2h-empty-soft-clay-icon" data-stat-icon="h2h-empty" src="${h2hEmptyIcon}" alt="" aria-hidden="true"><span>${this.escapeHtml(gt('stat_h2h_empty') || "Nema odigranih duela...")}</span></div>`;
            return;
        }

        const toSafeCount = (value) => Math.max(0, parseInt(value) || 0);
        const sec = window.YambSecurity;
        const safeAttr = (value) => sec && typeof sec.escapeAttr === 'function'
            ? sec.escapeAttr(value)
            : this.escapeHtml(value);
        const safeUrl = (value, fallback) => sec && typeof sec.safeUrl === 'function'
            ? sec.safeUrl(value, fallback)
            : (value || fallback);
        const avatarFallback = (name) => `https://ui-avatars.com/api/?name=${encodeURIComponent(name || 'Igrac')}&background=333&color=E0C995`;
        const avatarFor = (name, photo) => {
            const fallback = avatarFallback(name);
            const rawAvatar = photo && String(photo).length > 5 ? photo : fallback;
            return safeAttr(safeUrl(rawAvatar, fallback));
        };

        rivals = rivals.map(r => ({
            ...r,
            wins: toSafeCount(r.wins),
            losses: toSafeCount(r.losses),
            draws: toSafeCount(r.draws),
            myTotalScore: toSafeCount(r.myTotalScore),
            gamesWithScore: toSafeCount(r.gamesWithScore),
            myHighScore: toSafeCount(r.myHighScore),
            maxWinMargin: toSafeCount(r.maxWinMargin),
            maxLossMargin: toSafeCount(r.maxLossMargin),
            currentWinStreak: toSafeCount(r.currentWinStreak),
            maxWinStreak: toSafeCount(r.maxWinStreak)
        }));

        rivals.sort((a, b) => ((b.wins + b.losses + b.draws) - (a.wins + a.losses + a.draws)));

        let html = '';
        rivals.forEach((r, index) => {
            const total = r.wins + r.losses + r.draws;
            const safeOppName = this.escapeHtml(r.name || 'Igrac');
            const oppAvatar = avatarFor(r.name, r.photo);
            const safeMatchText = this.escapeHtml(this.h2hMatchText(total));
            const safeWinShort = this.escapeHtml(gt('h2h_wins_short') || 'W');
            const safeLossShort = this.escapeHtml(gt('h2h_losses_short') || 'L');
            const safeDrawShort = this.escapeHtml(gt('h2h_draws_short') || 'D');
            const recordParts = [
                `<span class="w-color">${r.wins} ${safeWinShort}</span>`
            ];
            if (r.draws > 0) recordParts.push(`<span class="c-gold">${r.draws} ${safeDrawShort}</span>`);
            recordParts.push(`<span class="l-color">${r.losses} ${safeLossShort}</span>`);

            html += `
            <button type="button" class="h2h-rival-tile" data-h2h-index="${index}" aria-label="${safeOppName}">
                <span class="h2h-rival-avatar-wrap">
                    <img src="${oppAvatar}" class="h2h-rival-avatar" alt="${safeOppName}" loading="lazy">
                    <span class="h2h-rival-count">${total}</span>
                </span>
                <span class="h2h-rival-name">${safeOppName}</span>
                <span class="h2h-rival-record">${recordParts.join(' / ')}</span>
                <span class="h2h-rival-matches">${safeMatchText}</span>
            </button>`;
        });

        container.innerHTML = html;
        container.querySelectorAll('.h2h-rival-tile').forEach(tile => {
            tile.addEventListener('click', () => {
                const index = parseInt(tile.dataset.h2hIndex, 10);
                this.openH2HDetail(rivals[index], tile);
            });
        });
    }

    ensureH2HDetailModal() {
        let modal = document.getElementById('h2h-detail-modal');
        if (!modal) {
            modal = document.createElement('div');
            modal.id = 'h2h-detail-modal';
            modal.className = 'h2h-detail-modal';
            modal.setAttribute('aria-hidden', 'true');
            modal.innerHTML = `
                <button type="button" class="h2h-detail-backdrop" aria-label="${this.escapeHtml(gt('aria_close_h2h') || 'Zatvori H2H statistiku')}"></button>
                <div class="h2h-detail-card" role="dialog" aria-modal="true" aria-labelledby="h2h-detail-title">
                    <button type="button" class="h2h-detail-close" aria-label="${this.escapeHtml(gt('aria_close_h2h') || 'Zatvori H2H statistiku')}">×</button>
                    <div id="h2h-detail-content"></div>
                </div>`;
            document.body.appendChild(modal);
        }

        if (!modal.dataset.bound) {
            const backdrop = modal.querySelector('.h2h-detail-backdrop');
            const closeBtn = modal.querySelector('.h2h-detail-close');
            if (backdrop) backdrop.addEventListener('click', () => this.closeH2HDetail());
            if (closeBtn) closeBtn.addEventListener('click', () => this.closeH2HDetail());
            document.addEventListener('keydown', (event) => {
                if (event.key === 'Escape' && modal.classList.contains('active')) {
                    this.closeH2HDetail();
                }
            });
            modal.dataset.bound = 'true';
        }

        return modal;
    }

    openH2HDetail(record, triggerEl = null) {
        if (!record) return;

        const toSafeCount = (value) => Math.max(0, parseInt(value) || 0);
        const modal = this.ensureH2HDetailModal();
        const content = document.getElementById('h2h-detail-content');
        if (!content) return;

        const sec = window.YambSecurity;
        const safeAttr = (value) => sec && typeof sec.escapeAttr === 'function'
            ? sec.escapeAttr(value)
            : this.escapeHtml(value);
        const safeUrl = (value, fallback) => sec && typeof sec.safeUrl === 'function'
            ? sec.safeUrl(value, fallback)
            : (value || fallback);
        const avatarFallback = (name) => `https://ui-avatars.com/api/?name=${encodeURIComponent(name || 'Igrac')}&background=333&color=E0C995`;
        const avatarFor = (name, photo) => {
            const fallback = avatarFallback(name);
            const rawAvatar = photo && String(photo).length > 5 ? photo : fallback;
            return safeAttr(safeUrl(rawAvatar, fallback));
        };

        const r = {
            ...record,
            wins: toSafeCount(record.wins),
            losses: toSafeCount(record.losses),
            draws: toSafeCount(record.draws),
            myTotalScore: toSafeCount(record.myTotalScore),
            gamesWithScore: toSafeCount(record.gamesWithScore),
            myHighScore: toSafeCount(record.myHighScore),
            maxWinMargin: toSafeCount(record.maxWinMargin),
            maxLossMargin: toSafeCount(record.maxLossMargin),
            currentWinStreak: toSafeCount(record.currentWinStreak),
            maxWinStreak: toSafeCount(record.maxWinStreak)
        };

        const myName = this.playerName || gt('h2h_me') || 'Ja';
        const oppName = r.name || 'Igrac';
        const total = r.wins + r.losses + r.draws;
        const winPct = total > 0 ? Math.round((r.wins / total) * 100) : 0;
        const drawPct = total > 0 ? Math.round((r.draws / total) * 100) : 0;
        const lossPct = total > 0 ? Math.max(0, 100 - winPct - drawPct) : 0;
        const avg = r.gamesWithScore > 0 ? Math.round((r.myTotalScore || 0) / r.gamesWithScore) : 0;
        const myAvatar = avatarFor(myName, localStorage.getItem('yamb_player_photo') || '');
        const oppAvatar = avatarFor(oppName, r.photo);
        const safeMyName = this.escapeHtml(myName);
        const safeOppName = this.escapeHtml(oppName);
        const matchText = this.escapeHtml(this.h2hMatchText(total));
        const winShort = this.escapeHtml(gt('h2h_wins_short') || 'W');
        const lossShort = this.escapeHtml(gt('h2h_losses_short') || 'L');
        const maxShort = this.escapeHtml(gt('h2h_max_short') || 'Max');
        const shareLabel = this.escapeHtml(gt('h2h_share_btn') || 'Podeli karticu');
        const shareAria = this.escapeHtml(gt('h2h_share_aria') || gt('h2h_share_btn') || 'Podeli karticu');
        const detailLabel = (key, fallback) => {
            const label = String(gt(key) || fallback).trim();
            return this.escapeHtml(label.replace(/^[^\p{L}\p{N}]+/u, '').trim());
        };
        const h2hDetailRoles = {
            'highest-score': 'highest-score', 'max-margin': 'max-win-margin', 'worst-loss': 'worst-loss-margin',
            'win-streak': 'fire-streak', draw: 'draws', average: 'average'
        };
        const themedDetailIcons = (fileName) => {
            const role = h2hDetailRoles[fileName];
            const greenFamily = ['highest-score', 'max-win-margin', 'worst-loss-margin'].includes(role)
                ? 'h2h-statistics' : 'statistics-overview';
            const source = window.themeStatisticsRoom?.asset(role)
                || `assets/green-soft-clay/canonical/${greenFamily}/${role}-v1.png`;
            return `<img class="h2h-detail-stat-icon" data-stat-icon="${role}" src="${source}" alt="" aria-hidden="true" decoding="async">`;
        };

        this.currentH2HShareData = {
            ...r,
            myName,
            oppName,
            total,
            matchText: this.h2hMatchText(total),
            winPct,
            drawPct,
            lossPct,
            avg
        };

        content.innerHTML = `
            <div class="h2h-detail-title" id="h2h-detail-title">${this.escapeHtml(gt('stat_h2h_title') || 'MEĐUSOBNI DUELI')}</div>
            <div class="h2h-detail-players">
                <div class="h2h-detail-player">
                    <img src="${myAvatar}" class="h2h-detail-avatar" alt="${safeMyName}">
                    <div class="h2h-detail-name">${safeMyName}</div>
                    <div class="h2h-detail-score w-color">${r.wins} ${winShort}</div>
                </div>
                <div class="h2h-detail-vs">
                    <img class="h2h-detail-vs-icon" data-stat-icon="versus" src="${window.themeStatisticsRoom?.asset('versus') || 'assets/green-soft-clay/canonical/h2h-statistics/versus-v1.png'}" alt="" aria-hidden="true" decoding="async">
                </div>
                <div class="h2h-detail-player">
                    <img src="${oppAvatar}" class="h2h-detail-avatar h2h-detail-avatar-opp" alt="${safeOppName}">
                    <div class="h2h-detail-name">${safeOppName}</div>
                    <div class="h2h-detail-score l-color">${r.losses} ${lossShort}</div>
                </div>
            </div>
            <div class="h2h-detail-total">${matchText}</div>
            <div class="h2h-stats-area h2h-detail-stats">
                <div class="h2h-stat-row">
                    <span class="lbl h2h-detail-stat-label">${themedDetailIcons('highest-score')}<span>${detailLabel('h2h_highest_score', 'Najviše poena:')}</span></span>
                    <span class="val">${r.myHighScore || 0}</span>
                </div>
                <div class="h2h-stat-row">
                    <span class="lbl h2h-detail-stat-label">${themedDetailIcons('max-margin')}<span>${detailLabel('h2h_max_diff', 'Najveća razlika:')}</span></span>
                    <span class="val c-success">+${r.maxWinMargin || 0}</span>
                </div>
                <div class="h2h-stat-row">
                    <span class="lbl h2h-detail-stat-label">${themedDetailIcons('worst-loss')}<span>${detailLabel('h2h_worst_loss', 'Najteži poraz:')}</span></span>
                    <span class="val c-danger">-${r.maxLossMargin || 0}</span>
                </div>
                <div class="h2h-stat-row">
                    <span class="lbl h2h-detail-stat-label">${themedDetailIcons('win-streak')}<span>${detailLabel('h2h_win_streak', 'Vatreni niz:')}</span></span>
                    <span class="val h2h-streak-val">${r.currentWinStreak || 0} <span>(${maxShort}: ${r.maxWinStreak || 0})</span></span>
                </div>
                <div class="h2h-stat-row">
                    <span class="lbl h2h-detail-stat-label">${themedDetailIcons('draw')}<span>${detailLabel('h2h_draws', 'Nerešeno:')}</span></span>
                    <span class="val">${r.draws || 0}</span>
                </div>
                <div class="h2h-stat-row">
                    <span class="lbl h2h-detail-stat-label">${themedDetailIcons('average')}<span>${detailLabel('h2h_avg_pts', 'Tvoj prosek poena:')}</span></span>
                    <span class="val">${avg}</span>
                </div>
            </div>
            <div class="h2h-bar-wrapper h2h-detail-bar">
                <div class="h2h-bar-bg">
                    <div class="h2h-bar-win" style="width: ${winPct}%"></div>
                    <div class="h2h-bar-draw" style="width: ${drawPct}%"></div>
                </div>
                <div class="h2h-bar-text">${winPct}% ${this.escapeHtml(gt('h2h_win_pct') || 'POBEDA')}</div>
            </div>
            <button type="button" class="h2h-share-btn" aria-label="${shareAria}">
                <span aria-hidden="true">↗</span>
                <span>${shareLabel}</span>
            </button>`;

        const shareBtn = content.querySelector('.h2h-share-btn');
        if (shareBtn) shareBtn.addEventListener('click', () => this.shareH2HDetail());

        this.lastH2HTrigger = triggerEl || document.activeElement;
        modal.classList.add('active');
        modal.setAttribute('aria-hidden', 'false');
        document.body.classList.add('h2h-modal-open');

        const closeBtn = modal.querySelector('.h2h-detail-close');
        if (closeBtn) closeBtn.focus({ preventScroll: true });
    }

    closeH2HDetail() {
        const modal = document.getElementById('h2h-detail-modal');
        if (!modal) return;

        modal.classList.remove('active');
        modal.setAttribute('aria-hidden', 'true');
        document.body.classList.remove('h2h-modal-open');
        this.currentH2HShareData = null;

        if (this.lastH2HTrigger && typeof this.lastH2HTrigger.focus === 'function') {
            this.lastH2HTrigger.focus({ preventScroll: true });
        }
    }

    async shareH2HDetail() {
        const data = this.currentH2HShareData;
        if (!data) return;

        const shareBtn = document.querySelector('.h2h-share-btn');
        const originalHtml = shareBtn ? shareBtn.innerHTML : '';
        if (shareBtn) {
            shareBtn.disabled = true;
            shareBtn.innerHTML = `<span>${this.escapeHtml(gt('h2h_share_generating') || 'Priprema...')}</span>`;
        }

        try {
            const blob = await this.createH2HShareImage(data);
            const slug = String(data.oppName || 'rival')
                .toLowerCase()
                .replace(/[^a-z0-9čćžšđ]+/gi, '-')
                .replace(/^-+|-+$/g, '') || 'rival';
            const filename = `yamb-h2h-${slug}.png`;
            const title = gt('h2h_share_title') || 'Yamb H2H statistika';
            const text = (gt('h2h_share_text') || 'Moja Yamb H2H kartica protiv {0}.').replace('{0}', data.oppName || 'rival');
            const isNativeApp = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
            const nativeH2HShare = window.Capacitor?.Plugins?.H2HShare;

            if (nativeH2HShare && typeof nativeH2HShare.shareImage === 'function') {
                const dataUrl = await this.blobToDataUrl(blob);
                await nativeH2HShare.shareImage({
                    dataUrl,
                    filename,
                    title,
                    text,
                    dialogTitle: title
                });
                return;
            }

            if (isNativeApp) {
                await this.modal.alert(
                    gt('h2h_share_update_required') || 'Za deljenje slike potrebno je ažurirati aplikaciju na najnoviju verziju.',
                    gt('h2h_share_title') || 'Yamb H2H statistika'
                );
                return;
            }

            if (navigator.share && typeof File !== 'undefined') {
                const file = new File([blob], filename, { type: 'image/png' });
                const payload = { title, text, files: [file] };
                const canShareFile = !navigator.canShare || navigator.canShare(payload);

                if (canShareFile) {
                    try {
                        await navigator.share(payload);
                        return;
                    } catch (err) {
                        if (err && err.name === 'AbortError') return;
                        console.log('H2H deljenje slike nije uspelo:', err);
                    }
                }
            }

            this.downloadBlob(blob, filename);
            await this.modal.alert(
                gt('h2h_share_fallback') || 'Deljenje slike nije dostupno na ovom uređaju. PNG kartica je pripremljena za preuzimanje.',
                gt('h2h_share_title') || 'Yamb H2H statistika'
            );
        } catch (err) {
            console.warn('Nije moguće pripremiti H2H share karticu:', err);
            await this.modal.alert(
                gt('h2h_share_error') || 'Nije moguće pripremiti sliku za deljenje.',
                gt('err_title') || 'GREŠKA'
            );
        } finally {
            if (shareBtn) {
                shareBtn.disabled = false;
                shareBtn.innerHTML = originalHtml;
            }
        }
    }

    async createH2HShareImage(data) {
        const canvas = document.createElement('canvas');
        const width = 1080;
        const height = 1350;
        canvas.width = width;
        canvas.height = height;

        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Canvas nije dostupan');

        const colors = {
            bgTop: '#132727',
            bgBottom: '#080B10',
            card: 'rgba(18, 22, 28, 0.94)',
            cardLine: 'rgba(224, 201, 149, 0.38)',
            text: '#F7ECD0',
            muted: '#B7AA8B',
            gold: '#E0C995',
            success: '#4CAF50',
            danger: '#F44336',
            orange: '#FF8A50'
        };

        const textValue = (value) => String(value ?? '').replace(/<[^>]*>/g, '').trim();
        const label = (key, fallback) => textValue(gt(key) || fallback).replace(/:$/, '');
        const maxShort = textValue(gt('h2h_max_short') || 'Max');
        const winPctLabel = textValue(gt('h2h_win_pct') || 'POBEDA');

        const roundedRect = (x, y, w, h, r) => {
            const radius = Math.min(r, w / 2, h / 2);
            ctx.beginPath();
            ctx.moveTo(x + radius, y);
            ctx.lineTo(x + w - radius, y);
            ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
            ctx.lineTo(x + w, y + h - radius);
            ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
            ctx.lineTo(x + radius, y + h);
            ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
            ctx.lineTo(x, y + radius);
            ctx.quadraticCurveTo(x, y, x + radius, y);
            ctx.closePath();
        };

        const fillRound = (x, y, w, h, r, fill, stroke = null, lineWidth = 1) => {
            roundedRect(x, y, w, h, r);
            ctx.fillStyle = fill;
            ctx.fill();
            if (stroke) {
                ctx.strokeStyle = stroke;
                ctx.lineWidth = lineWidth;
                ctx.stroke();
            }
        };

        const fitText = (text, x, y, maxWidth, size, minSize, color, weight = 800, align = 'center') => {
            const cleanText = textValue(text) || ' ';
            let fontSize = size;
            ctx.textAlign = align;
            ctx.textBaseline = 'alphabetic';
            ctx.fillStyle = color;
            do {
                ctx.font = `${weight} ${fontSize}px Montserrat, Arial, sans-serif`;
                if (ctx.measureText(cleanText).width <= maxWidth || fontSize <= minSize) break;
                fontSize -= 2;
            } while (fontSize > minSize);

            let output = cleanText;
            if (ctx.measureText(output).width > maxWidth) {
                while (output.length > 3 && ctx.measureText(`${output}...`).width > maxWidth) {
                    output = output.slice(0, -1);
                }
                output = `${output}...`;
            }
            ctx.fillText(output, x, y);
        };

        const initialsFor = (name) => {
            const parts = textValue(name).split(/\s+/).filter(Boolean);
            if (parts.length >= 2) return `${parts[0][0] || ''}${parts[1][0] || ''}`.toUpperCase();
            const compact = (parts[0] || '?').slice(0, 2);
            return compact.toUpperCase();
        };

        const drawAvatar = (x, y, radius, name, borderColor) => {
            const grad = ctx.createLinearGradient(x - radius, y - radius, x + radius, y + radius);
            grad.addColorStop(0, '#2D3E3E');
            grad.addColorStop(1, '#11161D');
            ctx.save();
            ctx.beginPath();
            ctx.arc(x, y, radius, 0, Math.PI * 2);
            ctx.fillStyle = grad;
            ctx.fill();
            ctx.lineWidth = 8;
            ctx.strokeStyle = borderColor;
            ctx.stroke();
            ctx.restore();

            fitText(initialsFor(name), x, y + 21, radius * 1.35, 58, 40, colors.gold, 900);
        };

        const background = ctx.createLinearGradient(0, 0, width, height);
        background.addColorStop(0, colors.bgTop);
        background.addColorStop(0.52, '#15100A');
        background.addColorStop(1, colors.bgBottom);
        ctx.fillStyle = background;
        ctx.fillRect(0, 0, width, height);

        ctx.globalAlpha = 0.18;
        ctx.beginPath();
        ctx.arc(170, 170, 260, 0, Math.PI * 2);
        ctx.fillStyle = colors.gold;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(930, 1080, 330, 0, Math.PI * 2);
        ctx.fillStyle = colors.success;
        ctx.fill();
        ctx.globalAlpha = 1;

        fillRound(58, 58, width - 116, height - 116, 48, colors.card, colors.cardLine, 3);

        fitText('YAMB OF THE BALKAN', width / 2, 145, 760, 34, 24, colors.gold, 900);
        fitText(textValue(gt('stat_h2h_title') || 'MEĐUSOBNI DUELI'), width / 2, 205, 820, 48, 32, colors.text, 900);

        drawAvatar(280, 380, 92, data.myName, colors.gold);
        drawAvatar(800, 380, 92, data.oppName, colors.danger);

        fitText(data.myName, 280, 520, 360, 38, 25, colors.text, 900);
        fitText(data.oppName, 800, 520, 360, 38, 25, colors.text, 900);
        fitText(`${data.wins || 0} ${textValue(gt('h2h_wins_short') || 'W')}`, 280, 580, 300, 50, 32, colors.success, 900);
        fitText(`${data.losses || 0} ${textValue(gt('h2h_losses_short') || 'L')}`, 800, 580, 300, 50, 32, colors.danger, 900);

        fillRound(484, 354, 112, 72, 36, 'rgba(0,0,0,0.36)', 'rgba(224,201,149,0.54)', 3);
        fitText('VS', width / 2, 402, 90, 28, 22, colors.gold, 900);

        fillRound(350, 635, 380, 62, 31, 'rgba(224, 201, 149, 0.13)', 'rgba(224,201,149,0.24)', 2);
        fitText(data.matchText || this.h2hMatchText(data.total), width / 2, 677, 330, 28, 20, colors.gold, 900);

        const rows = [
            { label: label('h2h_highest_score', 'Najviše poena'), value: data.myHighScore || 0, color: colors.text },
            { label: label('h2h_max_diff', 'Najveća razlika'), value: `+${data.maxWinMargin || 0}`, color: colors.success },
            { label: label('h2h_worst_loss', 'Najteži poraz'), value: `-${data.maxLossMargin || 0}`, color: colors.danger },
            { label: label('h2h_win_streak', 'Vatreni niz'), value: `${data.currentWinStreak || 0} (${maxShort}: ${data.maxWinStreak || 0})`, color: colors.orange },
            { label: label('h2h_draws', 'Nerešeno'), value: data.draws || 0, color: colors.text },
            { label: label('h2h_avg_pts', 'Tvoj prosek poena'), value: data.avg || 0, color: colors.text }
        ];

        const rowX = 135;
        const rowY = 750;
        const rowW = width - 270;
        const rowH = 72;
        rows.forEach((row, index) => {
            const y = rowY + (index * 82);
            fillRound(rowX, y, rowW, rowH, 18, index % 2 === 0 ? 'rgba(255,255,255,0.055)' : 'rgba(255,255,255,0.03)', 'rgba(255,255,255,0.075)', 1);
            fitText(row.label, rowX + 28, y + 47, rowW - 260, 27, 20, colors.muted, 700, 'left');
            fitText(row.value, rowX + rowW - 28, y + 47, 220, 32, 22, row.color, 900, 'right');
        });

        const barX = 145;
        const barY = 1250;
        const barW = width - 290;
        const barH = 24;
        const safeWinPct = Math.max(0, Math.min(100, Number(data.winPct) || 0));
        const safeDrawPct = Math.max(0, Math.min(100 - safeWinPct, Number(data.drawPct) || 0));
        const winW = Math.max(0, Math.min(barW, barW * (safeWinPct / 100)));
        const drawW = Math.max(0, Math.min(barW - winW, barW * (safeDrawPct / 100)));
        ctx.save();
        roundedRect(barX, barY, barW, barH, 12);
        ctx.clip();
        ctx.fillStyle = colors.danger;
        ctx.fillRect(barX, barY, barW, barH);
        ctx.fillStyle = colors.success;
        ctx.fillRect(barX, barY, winW, barH);
        ctx.fillStyle = colors.gold;
        ctx.fillRect(barX + winW, barY, drawW, barH);
        ctx.restore();
        fitText(`${data.winPct || 0}% ${winPctLabel}`, width / 2, 1320, 560, 28, 20, colors.muted, 900);

        return new Promise((resolve, reject) => {
            canvas.toBlob((blob) => {
                if (blob) resolve(blob);
                else reject(new Error('PNG nije generisan'));
            }, 'image/png', 0.95);
        });
    }

    blobToDataUrl(blob) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(reader.error || new Error('Nije moguće pročitati sliku.'));
            reader.readAsDataURL(blob);
        });
    }

    downloadBlob(blob, filename) {
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        link.style.display = 'none';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(() => URL.revokeObjectURL(url), 1500);
    }

    // --- UNIVERZALNA KONTROLA VIBRACIJE (Capacitor + Web) ---
    vibrate(pattern) {
        if (!this.vibrationEnabled) return;
        
        if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Haptics) {
            try {
                if (Array.isArray(pattern)) {
                    window.Capacitor.Plugins.Haptics.vibrate({ duration: pattern[0] });
                } else if (pattern <= 20) {
                    window.Capacitor.Plugins.Haptics.impact({ style: 'Light' });
                } else if (pattern <= 40) {
                    window.Capacitor.Plugins.Haptics.impact({ style: 'Medium' });
                } else {
                    window.Capacitor.Plugins.Haptics.vibrate({ duration: pattern });
                }
                return; 
            } catch (e) {
                console.warn("Haptics greška:", e);
            }
        }

        if (typeof navigator !== 'undefined' && navigator.vibrate) {
            try {
                navigator.vibrate(pattern);
            } catch (e) {
                console.warn("Web vibracija nije podržana:", e);
            }
        }
    }

    requireLogin() {
        const splashLogin = document.getElementById('splash-login-container');
        const splashScreen = document.getElementById('splash-screen');
        const isOnSplash = !!(splashScreen && splashScreen.classList.contains('active'));

        if (window.yambAuthState && window.yambAuthState.restoreFailed) {
            this.navigateTo('splash-screen');
            if (splashLogin) splashLogin.style.display = 'flex';
            return false;
        }

        const uid = getPlayerId() || this.playerId;
        if (uid && uid !== 'undefined' && uid !== 'null') {
            localStorage.setItem('yamb_uid', uid);
            this.playerId = uid;
            return true;
        }

        if (window.yambAuthState && (window.yambAuthState.loginInProgress || window.yambAuthState.checkingLogin)) {
            if (splashLogin) splashLogin.style.display = 'flex';
            return false;
        }

        if (isOnSplash) {
            if (splashLogin) splashLogin.style.display = 'flex';
            return false;
        }

        const now = Date.now();
        if (!this.lastAuthRequiredAlertAt || now - this.lastAuthRequiredAlertAt > 1500) {
            this.lastAuthRequiredAlertAt = now;
            this.modal.alert(gt('auth_required') || "Morate se prijaviti preko Google-a da biste igrali ovu igru.", gt('auth_required_title') || "PRIJAVA OBAVEZNA");
        }
        this.navigateTo('splash-screen');
        if (splashLogin) splashLogin.style.display = 'flex';
        return false;
    }

    syncBalance() {
        const realBalance = parseInt(localStorage.getItem('yamb_dukati')) || 0;
        if(window.statsManager) {
            window.statsManager.stats.balance = realBalance;
            window.statsManager.saveStats();
        }
        if(this.stats) this.stats.balance = realBalance;
    }
    
    getThemeDiceDefaultMarkerKey(themeId) {
        const safeThemeId = String(themeId || 'theme')
            .trim()
            .replace(/[^a-zA-Z0-9_-]/g, '_');
        const uid = String(this.playerId || localStorage.getItem('yamb_uid') || 'guest')
            .trim()
            .replace(/[^a-zA-Z0-9_-]/g, '_');
        return `yamb_${safeThemeId || 'theme'}_default_skin_initialized_${uid || 'guest'}`;
    }

    ensureThemeDiceSkin(themeId, skinId, { activateAsDefault = false, refreshActiveSkin = false } = {}) {
        const safeSkinId = String(skinId || '').trim();
        const gift = SHOP_DATA.SKINS.find(item => item.id === safeSkinId && item.themeGift === themeId);
        if (!gift || !this.isThemeUnlocked(themeId)) return false;

        const markerKey = this.getThemeDiceDefaultMarkerKey(themeId);
        const isFirstThemeSelection = localStorage.getItem(markerKey) !== 'true';
        const addSkinToStorage = (storageKey) => {
            const storedSkins = this.readLocalJson(storageKey, []);
            const skins = Array.isArray(storedSkins) ? storedSkins : [];
            if (!skins.includes(safeSkinId)) {
                skins.push(safeSkinId);
                localStorage.setItem(storageKey, JSON.stringify(skins));
            }
        };

        // Stari opšti niz služi kompatibilnosti, a typed niz se čuva uz nalog.
        addSkinToStorage('yamb_unlocked');
        addSkinToStorage('yamb_unlocked_skins');

        const inventories = [this.stats, window.statsManager && window.statsManager.stats]
            .filter((inventory, index, list) => inventory && list.indexOf(inventory) === index);
        inventories.forEach(inventory => {
            if (!Array.isArray(inventory.unlockedSkins)) inventory.unlockedSkins = [];
            if (!inventory.unlockedSkins.includes(safeSkinId)) inventory.unlockedSkins.push(safeSkinId);
        });
        if (window.statsManager && typeof window.statsManager.saveStats === 'function') {
            window.statsManager.saveStats();
        }

        if (activateAsDefault && (isFirstThemeSelection || refreshActiveSkin)) {
            localStorage.setItem(markerKey, 'true');
            localStorage.setItem('yamb_active_skin', safeSkinId);
            localStorage.removeItem('yamb_manual_active_skin');
            localStorage.removeItem('yamb_manual_active_skin_at');
            if (typeof this.updateDiceVisuals === 'function' && this.features) this.updateDiceVisuals();
            document.querySelectorAll('.daily-glass-die.dice').forEach(element => {
                this.features?.applySkinToElement(element, element.classList.contains('held'));
            });
        }
        return true;
    }

    getThemeLoadingPack(theme) {
        const lang = (localStorage.getItem('yamb_lang') || 'sr').startsWith('en') ? 'en' : 'sr';
        const text = lang === 'en'
            ? {
                kicker: 'Preparing theme environment',
                copy: 'Aligning background, icons and interface details',
                status: 'Theme is ready',
                pills: ['background', 'icons', 'UI pack']
            }
            : {
                kicker: 'Pripremamo tematsko okruženje',
                copy: 'Usklađujemo pozadinu, ikonice i detalje interfejsa',
                status: 'Tema je spremna',
                pills: ['pozadina', 'ikonice', 'UI paket']
            };

        const packs = {
            dark: {
                title: lang === 'en' ? 'Green Soft Clay' : 'Zelena Soft Clay',
                background: 'assets/green-clay-balkan-diorama-v5.png',
                menuAssets: [
                    'assets/green-soft-clay/canonical/online-players-room-identity/online-players-room-menu-v1.png?v=1',
                    'assets/green-soft-clay/canonical/solo-room-identity/solo-room-menu-v1.png?v=1',
                    'assets/green-soft-clay/canonical/hotseat-room-identity/hotseat-room-menu-v1.png?v=1',
                    'assets/green-soft-clay/canonical/online-random-room-identity/online-random-room-menu-v1.png?v=1',
                    'assets/green-soft-clay/canonical/invite-friend-room-identity/invite-friend-room-menu-v1.png?v=1'
                ],
                icons: [
                    'assets/green-soft-clay/splash-title-soft-clay-v2.png?v=1',
                    'assets/green-soft-clay/canonical/daily-room-identity/daily-room-v1.png?v=1',
                    'assets/green-soft-clay/canonical/leaderboard-room-identity/leaderboard-room-v1.png?v=1',
                    'assets/green-soft-clay/canonical/statistics-room-identity/statistics-room-v1.png?v=1',
                    'assets/green-soft-clay/canonical/settings-room-identity/settings-room-v1.png?v=1',
                    'assets/green-soft-clay/canonical/rules-room-identity/rules-room-v1.png?v=1'
                ],
                assets: [
                    'assets/green-soft-clay/canonical/rules-page-illustrations/rules-scoring-v1.png?v=1',
                    'assets/green-soft-clay/canonical/rules-page-illustrations/stats-leaderboards-v1.png?v=1',
                    'assets/green-soft-clay/canonical/rules-page-illustrations/multiplayer-competitions-v1.png?v=2',
                    'assets/green-soft-clay/rules/pages/communication-v1.png',
                    'assets/green-soft-clay/rules/pages/economy-treasury-v3.png?v=1',
                    'assets/green-soft-clay/canonical/rules-page-illustrations/account-server-v1.png?v=1',
                    'assets/green-soft-clay/canonical/global-chat-room-identity/global-chat-room-v1.png?v=1',
                    'assets/green-soft-clay/global-chat-send-v1.png?v=opt2',
                    'assets/green-soft-clay/global-chat-empty-v1.png?v=opt2',
                    'assets/green-soft-clay/canonical/online-players-room-identity/online-players-room-v1.png?v=1',
                    'assets/green-soft-clay/ducats-undo-free-v3.png?v=1',
                    'assets/green-soft-clay/canonical/undo-token/undo-token-front-v1.png?v=1',
                    'assets/green-soft-clay/canonical/undo-token/undo-token-inline-v1.png?v=1',
                    'assets/green-soft-clay/canonical/rewarded-video/rewarded-video-active-v1.png?v=1',
                    'assets/green-soft-clay/canonical/rewarded-video/rewarded-video-active-inline-v1.png?v=1',
                    'assets/green-soft-clay/canonical/rewarded-video/rewarded-video-unavailable-v1.png?v=1',
                    'assets/green-soft-clay/canonical/rewarded-video/rewarded-video-unavailable-inline-v1.png?v=1',
                    'assets/green-soft-clay/canonical/daily-states/task-v1.png?v=1',
                    'assets/green-soft-clay/canonical/daily-states/complete-v1.png?v=1',
                    'assets/green-soft-clay/canonical/daily-states/already-played-v1.png?v=1',
                    'assets/green-soft-clay/daily/reward-video-v3.png?v=1',
                    'assets/green-soft-clay/canonical/ducat/ducat-front-v1.png?v=1',
                    'assets/green-soft-clay/canonical/ducat/ducat-inline-v1.png?v=1',
                    'assets/green-soft-clay/canonical/ducat/ducat-particle-v1.png?v=1',
                    'assets/green-soft-clay/canonical/ducat/ducat-angle-left-v1.png?v=1',
                    'assets/green-soft-clay/canonical/ducat/ducat-angle-right-v1.png?v=1',
                    'assets/green-soft-clay/canonical/leaderboard-controls/global-v1.png?v=1',
                    'assets/green-soft-clay/canonical/leaderboard-controls/local-v1.png?v=1',
                    'assets/green-soft-clay/canonical/leaderboard-controls/empty-loading-v1.png?v=1',
                    'assets/green-soft-clay/canonical/statistics-overview/power-index-v1.png?v=1',
                    'assets/green-soft-clay/canonical/statistics-overview/record-v1.png?v=1',
                    'assets/green-soft-clay/canonical/statistics-overview/games-v1.png?v=1',
                    'assets/green-soft-clay/canonical/statistics-overview/wins-v1.png?v=1',
                    'assets/green-soft-clay/canonical/statistics-overview/draws-v1.png?v=1',
                    'assets/green-soft-clay/canonical/statistics-overview/losses-v1.png?v=1',
                    'assets/green-soft-clay/canonical/statistics-overview/fire-streak-v1.png?v=1',
                    'assets/green-soft-clay/canonical/statistics-overview/average-v1.png?v=1',
                    'assets/green-soft-clay/canonical/statistics-overview/trophies-v1.png?v=1',
                    'assets/green-soft-clay/canonical/statistics-overview/all-time-points-v1.png?v=1',
                    'assets/green-soft-clay/canonical/h2h-statistics/h2h-identity-v1.png?v=1',
                    'assets/green-soft-clay/canonical/h2h-statistics/h2h-empty-v1.png?v=1',
                    'assets/green-soft-clay/canonical/h2h-statistics/highest-score-v1.png?v=1',
                    'assets/green-soft-clay/canonical/h2h-statistics/max-win-margin-v1.png?v=1',
                    'assets/green-soft-clay/canonical/h2h-statistics/worst-loss-margin-v1.png?v=1',
                    'assets/green-soft-clay/canonical/h2h-statistics/versus-v1.png?v=1',
                    'assets/green-soft-clay/canonical/statistics-room-identity/statistics-room-menu-v1.png?v=1',
                    'assets/green-soft-clay/canonical/settings-controls/profile-v1.png?v=1',
                    'assets/green-soft-clay/canonical/settings-controls/display-theme-v1.png?v=1',
                    'assets/green-soft-clay/canonical/settings-controls/language-v1.png?v=1',
                    'assets/green-soft-clay/canonical/settings-controls/terms-v1.png?v=1',
                    'assets/green-soft-clay/canonical/settings-controls/privacy-v1.png?v=1',
                    'assets/green-soft-clay/canonical/solo-room-identity/solo-room-v1.png?v=1',
                    'assets/green-soft-clay/canonical/solo-results/finish-score-mark-v1.png?v=1',
                    'assets/green-soft-clay/solo/finish-reward-video-v3.png?v=1',
                    'assets/green-soft-clay/canonical/solo-results/finish-claim-v1.png?v=1',
                    'assets/green-soft-clay/canonical/hotseat-room-identity/hotseat-room-v1.png?v=1',
                    'assets/green-soft-clay/canonical/online-random-room-identity/online-random-room-v1.png?v=1',
                    'assets/green-soft-clay/opponent/scanning-v1.png?v=opt2',
                    'assets/green-soft-clay/opponent/found-v1.png?v=opt2',
                    'assets/green-soft-clay/opponent/vs-v1.png?v=opt2',
                    'assets/green-soft-clay/opponent/disconnected-v1.png?v=opt2',
                    'assets/green-soft-clay/opponent/reconnected-v1.png?v=opt2',
                    'assets/green-soft-clay/canonical/invite-friend-room-identity/invite-friend-room-v1.png?v=1',
                    'assets/theme-packs/dark/canonical/invite-friend-internal/send-v1.png?v=1',
                    'assets/theme-packs/dark/canonical/online-players-internal/friend-v1.png?v=2',
                    'assets/green-soft-clay/treasury-free-v3.png?v=1',
                    'assets/green-soft-clay/canonical/treasury-controls/tab-trophies-v1.png?v=1',
                    'assets/green-soft-clay/canonical/treasury-controls/tab-skins-v1.png?v=1',
                    'assets/green-soft-clay/canonical/treasury-controls/tab-effects-v1.png?v=1',
                    'assets/green-soft-clay/canonical/treasury-controls/tab-themes-v1.png?v=1',
                    'assets/green-soft-clay/treasury/reward-video-v3.png?v=1',
                    'assets/green-soft-clay/canonical/treasury-controls/status-owned-v1.png?v=1',
                    'assets/green-soft-clay/canonical/treasury-controls/status-active-v1.png?v=1',
                    'assets/green-soft-clay/canonical/treasury-controls/status-locked-v1.png?v=1',
                    'assets/green-soft-clay/canonical/treasury-controls/status-insufficient-v1.png?v=1',
                    'assets/effects/stage-v1/trumpet.png?v=1',
                    'assets/green-soft-clay/canonical/treasury-effect-previews/preview-thunder-v1.png?v=1',
                    'assets/green-soft-clay/canonical/treasury-effect-previews/preview-fireworks-v1.png?v=1',
                    'assets/green-soft-clay/canonical/treasury-effect-previews/preview-bubbles-v2.png?v=1',
                    'assets/green-soft-clay/canonical/treasury-effect-previews/preview-cosmic-dust-v1.png?v=1',
                    'assets/effects/stage-v1/flame.png?v=1',
                    'assets/green-soft-clay/canonical/treasury-effect-previews/preview-fireflies-v2.png?v=1',
                    'assets/effects/stage-v1/frost-corner.png?v=1',
                    'assets/effects/black-hole/dark-core-v1.png?v=1',
                    'assets/effects/supernova/dark-plasma-v2.png?v=1',
                    'assets/green-soft-clay/canonical/treasury-effect-previews/preview-neon-pulse-v1.png?v=1',
                    'assets/green-soft-clay/canonical/treasury-effect-previews/preview-drones-v1.png?v=1',
                    'assets/effects/stage-v1/ufo-dark.png?v=1',
                    'assets/green-soft-clay/canonical/treasury-effect-previews/preview-confetti-v1.png?v=2',
                    'assets/green-soft-clay/canonical/treasury-effect-previews/preview-gold-rain-v1.png?v=2',
                    'assets/green-soft-clay/canonical/achievement-trophies/first_play-v1.png?v=1',
                    'assets/green-soft-clay/canonical/achievement-trophies/apprentice-v1.png?v=1',
                    'assets/green-soft-clay/canonical/achievement-trophies/kafana-v1.png?v=1',
                    'assets/green-soft-clay/canonical/achievement-trophies/score_1000-v1.png?v=1',
                    'assets/green-soft-clay/canonical/achievement-trophies/grandmaster-v1.png?v=1',
                    'assets/green-soft-clay/canonical/achievement-trophies/legend-v1.png?v=1',
                    'assets/green-soft-clay/canonical/achievement-trophies/mythic-v1.png?v=1',
                    'assets/green-soft-clay/canonical/achievement-trophies/godlike-v1.png?v=1',
                    'assets/green-soft-clay/canonical/achievement-trophies/surgeon-v1.png?v=1',
                    'assets/green-soft-clay/canonical/achievement-trophies/prophet-v1.png?v=1',
                    'assets/green-soft-clay/canonical/achievement-trophies/sniper-v1.png?v=2',
                    'assets/green-soft-clay/canonical/achievement-trophies/math-v1.png?v=1',
                    'assets/green-soft-clay/canonical/achievement-trophies/sveti_ilija-v1.png?v=1',
                    'assets/green-soft-clay/canonical/achievement-trophies/hazard-v1.png?v=1',
                    'assets/green-soft-clay/canonical/achievement-trophies/firecracker-v1.png?v=1',
                    'assets/green-soft-clay/canonical/achievement-trophies/concrete-v1.png?v=1',
                    'assets/green-soft-clay/canonical/achievement-trophies/perfectionist-v1.png?v=1',
                    'assets/green-soft-clay/canonical/achievement-trophies/miner-v1.png?v=1',
                    'assets/green-soft-clay/canonical/achievement-trophies/immortal-v1.png?v=1',
                    'assets/green-soft-clay/canonical/achievement-trophies/potato-v1.png?v=2',
                    'assets/green-soft-clay/canonical/achievement-trophies/minimal-v1.png?v=1',
                    'assets/green-soft-clay/canonical/achievement-trophies/achilles-v1.png?v=1',
                    'assets/green-soft-clay/canonical/achievement-trophies/close_call-v1.png?v=1',
                    'assets/green-soft-clay/canonical/achievement-trophies/night_owl-v1.png?v=1',
                    'assets/green-soft-clay/canonical/achievement-trophies/spite-v1.png?v=1',
                    'assets/green-soft-clay/canonical/achievement-trophies/veteran-v1.png?v=1',
                    'assets/green-soft-clay/canonical/tournament-awards/champion-trophy-v1.png?v=1',
                    'assets/green-soft-clay/canonical/tournament-navigation/tab-info-v1.png?v=1',
                    'assets/green-soft-clay/canonical/tournament-navigation/tab-bracket-v1.png?v=1',
                    'assets/green-soft-clay/canonical/tournament-navigation/tab-hall-of-fame-v1.png?v=1',
                    'assets/green-soft-clay/canonical/tournament-states/state-register-v1.png?v=1',
                    'assets/green-soft-clay/canonical/tournament-states/state-unregister-v1.png?v=1',
                    'assets/green-soft-clay/canonical/tournament-states/state-registration-locked-v1.png?v=1',
                    'assets/green-soft-clay/canonical/tournament-states/state-start-v1.png?v=1',
                    'assets/green-soft-clay/canonical/tournament-states/state-match-active-v1.png?v=1',
                    'assets/green-soft-clay/canonical/tournament-states/state-match-complete-v1.png?v=1',
                    'assets/green-soft-clay/canonical/tournament-awards/finalist-silver-v1.png?v=1',
                ]
            },
            light: {
                title: lang === 'en' ? 'Light Gold' : 'Svetlo zlato',
                background: 'assets/theme-backgrounds/light-v9.png',
                icons: [],
                assets: []
            },
            medium: {
                title: lang === 'en' ? 'Dark Cherry' : 'Trula višnja',
                background: 'assets/theme-backgrounds/medium-v9.png',
                icons: [],
                assets: []
            },
            neon: {
                title: 'Neon Cyber',
                background: 'assets/theme-backgrounds/neon-v4.png',
                icons: [],
                assets: []
            },
            amethyst: {
                title: lang === 'en' ? 'Royal Amethyst' : 'Kraljevski ametist',
                background: 'assets/theme-backgrounds/amethyst-v6.png',
                icons: [],
                assets: []
            },
            moon: {
                title: lang === 'en' ? 'Moonlight' : 'Mesečev sjaj',
                background: 'assets/theme-backgrounds/moon-v14.png',
                icons: [],
                assets: SHOP_DATA.TROPHIES.map(item => item.moonIcon)
            },
            winter: {
                title: lang === 'en' ? 'Blue Ocean' : 'Plavi okean',
                background: 'assets/theme-backgrounds/winter-v13.png',
                icons: [
                    'assets/theme-packs/winter/canonical/daily-room-identity/daily-room-v1.png',
                    'assets/theme-packs/winter/canonical/leaderboard-room-identity/leaderboard-room-v2.png',
                    'assets/theme-packs/winter/canonical/statistics-room-identity/statistics-room-v1.png',
                    'assets/theme-packs/winter/canonical/settings-room-identity/settings-room-v1.png',
                    'assets/theme-packs/winter/canonical/rules-room-identity/rules-room-v1.png'
                ],
                assets: [
                    'assets/theme-packs/winter/canonical/ducat/ducat-inline-v1.png',
                    'assets/theme-packs/winter/canonical/undo-token/undo-token-inline-v1.png'
                ]
            },
            easter: {
                title: lang === 'en' ? 'Easter Theme' : 'Vaskrs tema',
                background: 'assets/theme-backgrounds/easter-v6-1.png',
                icons: [],
                assets: [
                    'assets/theme-packs/easter/canonical/global-chat-room-identity/global-chat-room-v1.png?v=1',
                    'assets/theme-packs/easter/canonical/global-chat-internal/send-v1.png?v=2',
                    'assets/theme-packs/easter/canonical/global-chat-internal/empty-state-v1.png?v=2',
                    'assets/theme-packs/easter/canonical/online-players-room-identity/online-players-room-v1.png?v=1',
                    'assets/theme-packs/easter/ducats-undo-free-v3.png?v=3',
                    'assets/theme-packs/easter/canonical/ducat/ducat-inline-v2.png',
                    'assets/theme-packs/easter/canonical/undo-token/undo-token-inline-v2.png',
                    'assets/theme-packs/easter/canonical/rewarded-video/rewarded-video-active-v2.png',
                    'assets/theme-packs/easter/canonical/rewarded-video/rewarded-video-unavailable-v2.png',
                    'assets/theme-packs/easter/canonical/hotseat-room-identity/hotseat-room-v1.png',
                    'assets/theme-packs/easter/canonical/invite-friend-room-identity/invite-friend-room-v1.png?v=1',
                    'assets/theme-packs/easter/canonical/game-board/announce-megaphone-v1.png?v=1',
                    'assets/theme-packs/easter/canonical/daily-room-identity/daily-room-v1.png',
                    'assets/theme-packs/easter/canonical/rules-room-identity/rules-room-v1.png',
                    'assets/theme-packs/easter/canonical/daily-states/task-v1.png',
                    'assets/theme-packs/easter/canonical/daily-states/complete-v1.png',
                    'assets/theme-packs/easter/canonical/daily-states/already-played-v1.png',
                    'assets/theme-packs/easter/daily/reward-video-v3.png',
                    'assets/theme-packs/easter/canonical/invite-friend-internal/send-v1.png?v=1',
                ]
            },
            desert: {
                title: lang === 'en' ? 'Desert Glass' : 'Pustinjsko staklo',
                background: 'assets/theme-backgrounds/desert-v8-2.png',
                icons: [],
                assets: [
                    'assets/theme-packs/desert/canonical/global-chat-room-identity/global-chat-room-v1.png?v=1',
                    'assets/theme-packs/desert/canonical/global-chat-internal/send-v1.png?v=2',
                    'assets/theme-packs/desert/canonical/global-chat-internal/empty-state-v1.png?v=2',
                    'assets/theme-packs/desert/canonical/online-players-room-identity/online-players-room-v1.png?v=1',
                    'assets/theme-packs/desert/ducats-undo-free-v4.png?v=4',
                    'assets/theme-packs/desert/canonical/hotseat-room-identity/hotseat-room-v1.png',
                    'assets/theme-packs/desert/canonical/invite-friend-room-identity/invite-friend-room-v1.png?v=1',
                    'assets/theme-packs/desert/canonical/daily-room-identity/daily-room-v1.png',
                    'assets/theme-packs/desert/canonical/rules-room-identity/rules-room-v1.png',
                    'assets/theme-packs/desert/canonical/daily-states/task-v1.png',
                    'assets/theme-packs/desert/canonical/daily-states/complete-v1.png',
                    'assets/theme-packs/desert/canonical/daily-states/already-played-v1.png',
                    'assets/theme-packs/desert/daily/reward-video-v3.png',
                    'assets/theme-packs/desert/canonical/ducat/ducat-inline-v2.png',
                    'assets/theme-packs/desert/canonical/undo-token/undo-token-inline-v2.png',
                    'assets/theme-packs/desert/canonical/rewarded-video/rewarded-video-active-v2.png',
                    'assets/theme-packs/desert/canonical/rewarded-video/rewarded-video-unavailable-v2.png',
                    'assets/theme-packs/desert/canonical/invite-friend-internal/send-v1.png?v=1',
                    'assets/theme-packs/desert/canonical/achievement-trophies/first_play-v1.png?v=2',
                    'assets/theme-packs/desert/canonical/achievement-trophies/apprentice-v1.png?v=1',
                    'assets/theme-packs/desert/canonical/achievement-trophies/kafana-v1.png?v=1',
                    'assets/theme-packs/desert/canonical/achievement-trophies/score_1000-v1.png?v=1',
                    'assets/theme-packs/desert/canonical/achievement-trophies/grandmaster-v1.png?v=1',
                    'assets/theme-packs/desert/canonical/achievement-trophies/legend-v1.png?v=1',
                    'assets/theme-packs/desert/canonical/achievement-trophies/mythic-v1.png?v=1',
                    'assets/theme-packs/desert/canonical/achievement-trophies/godlike-v1.png?v=1',
                    'assets/theme-packs/desert/canonical/achievement-trophies/surgeon-v1.png?v=1',
                    'assets/theme-packs/desert/canonical/achievement-trophies/prophet-v1.png?v=1',
                    'assets/theme-packs/desert/canonical/achievement-trophies/sniper-v1.png?v=1',
                    'assets/theme-packs/desert/canonical/achievement-trophies/math-v1.png?v=1',
                    'assets/theme-packs/desert/canonical/achievement-trophies/sveti_ilija-v1.png?v=1',
                    'assets/theme-packs/desert/canonical/achievement-trophies/hazard-v1.png?v=1',
                    'assets/theme-packs/desert/canonical/achievement-trophies/firecracker-v1.png?v=1',
                    'assets/theme-packs/desert/canonical/achievement-trophies/concrete-v1.png?v=1',
                    'assets/theme-packs/desert/canonical/achievement-trophies/perfectionist-v1.png?v=1',
                    'assets/theme-packs/desert/canonical/achievement-trophies/miner-v1.png?v=1',
                    'assets/theme-packs/desert/canonical/achievement-trophies/immortal-v1.png?v=1',
                    'assets/theme-packs/desert/canonical/achievement-trophies/potato-v1.png?v=1',
                    'assets/theme-packs/desert/canonical/achievement-trophies/minimal-v1.png?v=1',
                    'assets/theme-packs/desert/canonical/achievement-trophies/achilles-v1.png?v=1',
                    'assets/theme-packs/desert/canonical/achievement-trophies/close_call-v1.png?v=1',
                    'assets/theme-packs/desert/canonical/achievement-trophies/night_owl-v1.png?v=1',
                    'assets/theme-packs/desert/canonical/achievement-trophies/spite-v1.png?v=1',
                    'assets/theme-packs/desert/canonical/achievement-trophies/veteran-v1.png?v=1'
                ]
            },
            severna: {
                title: lang === 'en' ? 'Northern Nebula' : 'Severna maglina',
                background: 'assets/theme-backgrounds/severna-v4.png',
                icons: [],
                assets: [
                    'assets/theme-packs/severna/canonical/global-chat-room-identity/global-chat-room-v1.png?v=1',
                    'assets/theme-packs/severna/canonical/online-players-room-identity/online-players-room-v1.png?v=1',
                    'assets/theme-packs/severna/canonical/global-chat-internal/send-v1.png?v=2',
                    'assets/theme-packs/severna/canonical/global-chat-internal/empty-state-v1.png?v=2',
                    'assets/theme-packs/severna/canonical/invite-friend-internal/send-v1.png?v=1',
                    'assets/theme-packs/severna/ducats-undo-free-v4.png?v=4',
                    'assets/theme-packs/severna/canonical/hotseat-room-identity/hotseat-room-v1.png',
                    'assets/theme-packs/severna/canonical/invite-friend-room-identity/invite-friend-room-v1.png?v=1',
                    'assets/theme-packs/severna/canonical/daily-room-identity/daily-room-v1.png',
                    'assets/theme-packs/severna/canonical/rules-room-identity/rules-room-v1.png',
                    'assets/theme-packs/severna/canonical/ducat/ducat-inline-v2.png',
                    'assets/theme-packs/severna/canonical/undo-token/undo-token-inline-v2.png',
                    'assets/theme-packs/severna/canonical/rewarded-video/rewarded-video-active-v2.png',
                    'assets/theme-packs/severna/canonical/rewarded-video/rewarded-video-unavailable-v2.png',
                    ...SHOP_DATA.TROPHIES.map(item => item.severnaIcon)
                ]
            }
        };

        const pack = packs[theme];
        if (!pack) return null;
        // The transition screen must show the same room identities as the menu.
        const featuredRoomIds = ['solo', 'online-random', 'treasury', 'tournament', 'leaderboard'];
        const greenMenuIcons = theme === 'dark' ? this.getMainMenuIconSources('dark') : [];
        const roomIcons = theme === 'dark'
            ? (greenMenuIcons.length ? greenMenuIcons.slice(0, 5) : pack.icons)
            : featuredRoomIds.map(roomId => this.getMainRoomPackSource(theme, roomId, 'menu'));
        const medalAssets = ['collection', 'leaderboard', 'tournament', 'quarterlyLeague', 'powerIndex', 'fireStreak']
            .flatMap(context => ['gold', 'silver', 'bronze'].map(tier => getThemeMedalSource(context, tier, theme)));
        const treasuryControlAssets = ['tab-trophies', 'tab-skins', 'tab-effects', 'tab-themes',
            'status-owned', 'status-active', 'status-locked', 'status-insufficient']
            .map(role => getThemeTreasuryControlSource(role, theme));
        const oldMedalPath = /(?:^|\/)(?:collection|medal|podium)-(?:gold|silver|bronze)(?:-v\d+)?\.png|\/competition-medals\/(?:gold|silver|bronze)-v1\.png/;
        const oldTreasuryControlPath = /\/treasury\/(?:tab-(?:trophies|skins|effects|themes)|status-(?:owned|active|locked|insufficient))(?:-v\d+)?\.png/;
        const oldQuarterlyPath = /\/ql\/|\/canonical\/quarterly-(?:navigation|rank-badges)\/|\/canonical\/quarterly-league-room-identity\/quarterly-league-room-v1\.png|\/quarterly-league-yotb-ql-pro-/;
        return {
            ...text,
            ...pack,
            icons: roomIcons,
            assets: [...new Set([pack.background, ...roomIcons, ...pack.assets.filter(asset => !oldMedalPath.test(asset) && !oldTreasuryControlPath.test(asset) && !oldQuarterlyPath.test(asset)), ...medalAssets, ...treasuryControlAssets])]
        };
    }

    getThemeAssetRoot(theme) {
        if (theme === 'dark') return 'assets/green-soft-clay/';
        if (theme === 'easter') return 'assets/easter-soft-clay/';
        if (theme === 'desert') return 'assets/desert-soft-clay/';
        if (theme === 'severna') return 'assets/severna-soft-clay/';
        return '';
    }

    getMainRoomPackSource(theme, roomId, variant = 'room') {
        if (roomId === 'mailbox') return window.playerMailbox?.iconSource(theme) || '';
        const themes = ['light', 'medium', 'winter', 'neon', 'amethyst', 'easter', 'desert', 'moon', 'severna'];
        if (!themes.includes(theme)) return '';
        const role = { opponent: 'online-random', invite: 'invite-friend', globalChat: 'global-chat',
            onlinePlayers: 'online-players', quarterlyLeague: 'quarterly-league',
            dailyChallenge: 'daily' }[roomId] || roomId;
        const roles = ['solo', 'hotseat', 'online-random', 'invite-friend', 'daily', 'global-chat',
            'leaderboard', 'online-players', 'quarterly-league', 'rules', 'settings', 'statistics'];
        if (role === 'treasury') return `assets/theme-packs/${theme}/${variant === 'menu' ? 'runtime/menu/' : ''}treasury-free-v3.png?v=${['easter', 'desert', 'severna'].includes(theme) ? 3 : 2}`;
        if (role === 'economy') return `assets/theme-packs/${theme}/${variant === 'menu' ? 'runtime/menu/' : ''}ducats-undo-free-v${['winter', 'desert', 'moon', 'severna'].includes(theme) ? 4 : 3}.png${theme === 'neon' ? '?v=2' : ''}`;
        if (role === 'tournament') return `assets/theme-packs/${theme}/canonical/tournament-awards/champion-trophy${variant === 'menu' ? '' : '-room'}-v${['winter', 'neon', 'amethyst', 'easter', 'desert', 'moon', 'severna'].includes(theme) ? 2 : 1}.png`;
        if (role === 'leaderboard') return `assets/theme-packs/${theme}/canonical/leaderboard-room-identity/leaderboard-room${variant === 'menu' ? '-menu' : ''}-v2.png`;
        if (role === 'quarterly-league') return `assets/theme-packs/${theme}/canonical/quarterly-league-room-identity/quarterly-league-room${variant === 'menu' ? '-menu' : ''}-v2.png?v=2`;
        if (!roles.includes(role)) return '';
        return `assets/theme-packs/${theme}/canonical/${role}-room-identity/${role}-room${variant === 'menu' ? '-menu' : ''}-v1.png`;
    }

    getOnlineRandomStateSource(theme, role) {
        const green = {
            header: 'assets/green-soft-clay/canonical/online-random-room-identity/online-random-room-v1.png?v=1',
            scanning: 'assets/green-soft-clay/opponent/scanning-v1.png?v=opt2',
            found: 'assets/green-soft-clay/opponent/found-v1.png?v=opt2',
            vs: 'assets/green-soft-clay/opponent/vs-v1.png?v=opt2',
            disconnected: 'assets/green-soft-clay/opponent/disconnected-v1.png?v=opt2',
            reconnected: 'assets/green-soft-clay/opponent/reconnected-v1.png?v=opt2'
        };
        if (!Object.prototype.hasOwnProperty.call(green, role)) return '';
        if (theme === 'dark') return green[role];
        if (!['light', 'medium', 'winter', 'neon', 'amethyst', 'easter', 'desert', 'moon', 'severna'].includes(theme)) return '';
        return role === 'header'
            ? this.getMainRoomPackSource(theme, 'opponent')
            : `assets/theme-packs/${theme}/canonical/online-random-states/${role}-v1.png?v=1`;
    }

    getOnlineRematchSource(theme, role) {
        if (!['icon', 'button'].includes(role)) return '';
        const root = theme === 'dark'
            ? 'assets/green-soft-clay/canonical/online-random-rematch/'
            : `assets/theme-packs/${theme}/canonical/online-random-rematch/`;
        return `${root}rematch-${role}-v1.png?v=1`;
    }

    syncOnlineRematchAssets(theme) {
        const icon = document.getElementById('go-rematch-icon');
        if (icon) {
            const source = this.getOnlineRematchSource(theme, 'icon');
            if (icon.getAttribute('src') !== source) icon.src = source;
        }
        const button = document.getElementById('btn-rematch');
        if (button) button.style.setProperty('--online-rematch-button-image',
            `url("${this.getOnlineRematchSource(theme, 'button')}")`);
    }

    syncOnlineRandomStateImages(theme, { hydrate = false } = {}) {
        document.querySelectorAll('#waiting-screen img[data-online-random-role]').forEach(image => {
            const source = this.getOnlineRandomStateSource(theme, image.dataset.onlineRandomRole);
            if (!source) return;
            image.dataset.themeSrc = source;
            if (image.getAttribute('src') !== source) {
                image.removeAttribute('src');
                if (hydrate) image.src = source;
            }
        });
    }

    getMainMenuIconSources(theme) {
        if (theme === 'dark') {
            const menu = document.getElementById('main-menu');
            return menu ? [...menu.querySelectorAll('img[data-theme-src]')]
                .map(image => image.dataset.themeSrc || '')
                .filter(source => source.startsWith('assets/green-soft-clay/')) : [];
        }
        const roles = ['solo', 'hotseat', 'online-random', 'invite-friend', 'daily',
            'global-chat', 'leaderboard', 'online-players', 'quarterly-league', 'rules', 'settings',
            'statistics', 'treasury', 'tournament', 'economy'];
        return roles.map(role => this.getMainRoomPackSource(theme, role, 'menu')).filter(Boolean);
    }

    getRewardedVideoPackSources(theme, roomId) {
        if (!['light', 'medium', 'winter', 'neon', 'amethyst', 'easter', 'desert', 'moon', 'severna'].includes(theme)) return [];
        const root = `assets/theme-packs/${theme}/`;
        const files = {
            economy: [
                'canonical/rewarded-video/rewarded-video-active-v1.png',
                'canonical/rewarded-video/rewarded-video-unavailable-v1.png'
            ],
            rules: [
                'canonical/rewarded-video/rewarded-video-active-inline-v1.png',
                'canonical/rewarded-video/rewarded-video-unavailable-inline-v1.png'
            ],
            dailyChallenge: ['daily/reward-video-v3.png'],
            treasury: ['treasury/reward-video-v3.png'],
            solo: ['solo/finish-reward-video-v3.png']
        };
        const role = roomId === 'daily' ? 'dailyChallenge' : roomId === 'riznica' ? 'treasury'
            : roomId === 'hotseat' ? 'solo' : roomId;
        const critical = ['easter', 'desert', 'severna'].includes(theme);
        return (files[role] || []).map(path => {
            const source = root + (critical && path.startsWith('canonical/rewarded-video/')
                ? path.replace('-v1.png', '-v2.png') : path);
            return globalThis.resolveThemeQualityAsset?.(source) || source;
        });
    }

    getThemeSplashSource(theme) {
        const sources = {
            dark: 'assets/green-soft-clay/splash-title-soft-clay-v2.png?v=1',
            light: 'assets/theme-packs/light/splash-title-soft-clay-v1.png?v=1',
            medium: 'assets/theme-packs/medium/splash-title-soft-clay-v1.png?v=1',
            winter: 'assets/theme-packs/winter/splash-title-soft-clay-v1.png?v=1',
            neon: 'assets/theme-packs/neon/splash-title-soft-clay-v1.png?v=1',
            amethyst: 'assets/theme-packs/amethyst/splash-title-soft-clay-v1.png?v=1',
            easter: 'assets/theme-packs/easter/splash-title-soft-clay-v1.png?v=1',
            desert: 'assets/theme-packs/desert/splash-title-soft-clay-v1.png?v=1',
            moon: 'assets/theme-packs/moon/splash-title-soft-clay-v1.png?v=1',
            severna: 'assets/theme-packs/severna/splash-title-soft-clay-v1.png?v=1'
        };
        return sources[theme] || '';
    }

    configureThemeSplashImage(theme) {
        const image = document.getElementById('theme-splash-clay-title');
        if (!image) return;
        const assetTheme = theme === 'dark' ? 'green' : (this.getValidThemeIds().includes(theme) ? theme : '');
        const source = this.getThemeSplashSource(theme);
        image.classList.remove(...['green', ...this.getValidThemeIds().filter(id => id !== 'dark')]
            .map(id => `${id}-splash-clay-title-png`));

        if (!assetTheme || !source) {
            image.removeAttribute('src');
            delete image.dataset.splashDecoded;
            delete image.dataset.splashDecodePending;
            return;
        }

        image.classList.add(`${assetTheme}-splash-clay-title-png`);
        // The login logo is large. Load it only when the login screen is visible.
        if (!document.getElementById('splash-screen')?.classList.contains('active')) {
            if (image.getAttribute('src') !== source) {
                image.removeAttribute('src');
                delete image.dataset.splashDecoded;
                delete image.dataset.splashDecodePending;
            }
            return;
        }
        if (image.getAttribute('src') !== source) {
            delete image.dataset.splashDecoded;
            delete image.dataset.splashDecodePending;
            image.src = source;
        }
    }

    getThemeStartupSources(theme, pack = this.getThemeLoadingPack(theme)) {
        if (!pack) return [];
        const root = this.getThemeAssetRoot(theme);
        const menuButtonRoot = theme === 'dark'
            ? 'assets/green-soft-clay/canonical/menu-resume-buttons/'
            : `assets/theme-packs/${theme}/canonical/menu-resume-buttons/`;
        const menuButtons = ['resume', 'new'].map(role => `${menuButtonRoot}${role}-v1.png?v=1`);
        const mailbox = window.playerMailbox?.iconSource(theme);
        const splash = document.getElementById('splash-screen')?.classList.contains('active')
            ? this.getThemeSplashSource(theme) : '';
        const leagueWatermark = theme === 'dark'
            ? 'assets/green-soft-clay/canonical/quarterly-league-room-identity/quarterly-league-room-menu-v2.png?v=2'
            : this.getMainRoomPackSource(theme, 'quarterly-league', 'menu');
        const menuRoomIds = ['solo', 'hotseat', 'online-random', 'invite-friend', 'daily',
            'global-chat', 'leaderboard', 'online-players', 'quarterly-league', 'rules',
            'settings', 'statistics', 'treasury', 'tournament', 'economy'];
        const menuPackSources = theme === 'dark' ? []
            : menuRoomIds.map(roomId => this.getMainRoomPackSource(theme, roomId, 'menu'));
        const mainMenuAsset = /\/(?:daily-challenge|leaderboard-(?:pro|free)|statistics-(?:pro|free)|settings-(?:pro|free)|rules-(?:pro|free)|global-chat-(?:pro|free)|online-players-(?:pro|free)|quarterly-league|ducats-undo|mode-(?:solo|hotseat|opponent|invite)|treasury-(?:pro|free)|tournament-(?:pro|free)|canonical\/tournament-awards\/champion-trophy|canonical\/statistics-room-identity\/statistics-room-menu|canonical\/leaderboard-room-identity\/leaderboard-room-menu|canonical\/daily-room-identity\/daily-room-menu|canonical\/settings-room-identity\/settings-room-menu|canonical\/rules-room-identity\/rules-room-menu|canonical\/global-chat-room-identity\/global-chat-room-menu|canonical\/online-players-room-identity\/online-players-room-menu|canonical\/solo-room-identity\/solo-room-menu|canonical\/hotseat-room-identity\/hotseat-room-menu|canonical\/online-random-room-identity\/online-random-room-menu|canonical\/invite-friend-room-identity\/invite-friend-room-menu)[^/]*\.png(?:\?|$)/i;
        const menuRoot = document.getElementById('main-menu');
        // Non-Green menus use the fifteen canonical sources above. The legacy
        // pack list still contains retired Easter/Desert/Severna art and must
        // never join the switch barrier (nor Green fallbacks when root is '').
        const menuSources = theme !== 'dark' ? [] : menuRoot
            ? this.collectThemeSourcesFromRoot(theme, menuRoot)
            : [...pack.assets, ...(pack.menuAssets || [])].filter(source => source.startsWith(root) && mainMenuAsset.test(source)
                && !source.includes('/canonical/quarterly-league-room-identity/quarterly-league-room-v2.png'));
        return [...new Set([pack.background, splash, leagueWatermark, ...menuButtons, ...menuPackSources, ...menuSources, mailbox].filter(Boolean))];
    }

    getThemeRoomSources(theme, roomId) {
        const pack = this.getThemeLoadingPack(theme);
        const root = this.getThemeAssetRoot(theme);
        if (!pack || !roomId) return [];

        const aliases = {
            daily: 'dailyChallenge',
            league: 'quarterlyLeague',
            riznica: 'treasury',
            onlineRandom: 'opponent'
        };
        const safeRoomId = aliases[roomId] || roomId;
        if (safeRoomId === 'invite') {
            return [
                this.getMainRoomPackSource(theme, 'invite')
                    || 'assets/green-soft-clay/canonical/invite-friend-room-identity/invite-friend-room-v1.png?v=1',
                ...['send', 'empty', 'friend'].map(role => window.themeInviteFriend.asset(role, theme))
            ];
        }
        const onlineFinishSources = () => {
            const canonical = theme === 'dark' ? 'assets/green-soft-clay/canonical/'
                : `assets/theme-packs/${theme}/canonical/`;
            return [
                this.getOnlineRematchSource(theme, 'icon'), this.getOnlineRematchSource(theme, 'button'),
                ...['finish-score-mark-v1.png?v=1', 'finish-claim-v1.png?v=1', 'record-panel-v2.png?v=2']
                    .map(file => `${canonical}solo-results/${file}`),
                ...['weekly', 'monthly', 'all_time', 'personal']
                    .map(role => `${canonical}solo-record-icons/${role}-v1.png?v=1`),
                `${canonical}statistics-overview/power-index-v1.png?v=1`,
                `${canonical}ducat/ducat-inline-v${['easter', 'desert', 'severna'].includes(theme) ? 2 : 1}.png`,
                ...(theme === 'dark' ? ['assets/green-soft-clay/solo/finish-reward-video-v3.png?v=1']
                    : this.getRewardedVideoPackSources(theme, 'solo'))
            ];
        };
        if (safeRoomId === 'gameOver' && this.onlineMode) {
            return [...new Set(onlineFinishSources().filter(Boolean))];
        }
        if (safeRoomId === 'opponent') {
            const stateSources = ['header', 'scanning', 'found', 'vs', 'disconnected', 'reconnected']
                .map(role => this.getOnlineRandomStateSource(theme, role));
            const podiumSources = ['gold', 'silver', 'bronze']
                .map(tier => getThemeMedalSource('leaderboard', tier, theme));
            const emptySource = window.themeLeaderboard?.asset('empty-loading', theme);
            return [...new Set([...stateSources, ...podiumSources, emptySource, ...onlineFinishSources()].filter(Boolean))];
        }
        const medalContexts = {
            leaderboard: ['leaderboard'],
            statistics: ['powerIndex', 'fireStreak'],
            quarterlyLeague: ['quarterlyLeague'],
            treasury: ['collection'],
            tournament: ['tournament']
        }[safeRoomId] || [];
        const medalSources = medalContexts.flatMap(context =>
            ['gold', 'silver', 'bronze'].map(tier => getThemeMedalSource(context, tier, theme)));
        if (safeRoomId === 'quarterlyLeague') {
            const canonicalRoot = theme === 'dark' ? 'assets/green-soft-clay/canonical'
                : `assets/theme-packs/${theme}/canonical`;
            const identity = `${canonicalRoot}/quarterly-league-room-identity/quarterly-league-room-v2.png?v=2`;
            const navigation = ['tab-hall-of-fame', 'tab-medals', 'tab-champions'].map(role =>
                `${canonicalRoot}/quarterly-navigation/${role}-v2.png?v=2`);
            const ranks = ['amater', 'profi', 'majstor', 'legenda', 'titan', 'alltime'].map(rank =>
                `${canonicalRoot}/quarterly-rank-badges/rank-${rank}-v2.png?v=2`);
            return [...new Set([identity, ...navigation, ...ranks, ...medalSources])];
        }
        const leaderboardCanonical = safeRoomId === 'leaderboard' && window.themeLeaderboard
            ? ['identity', 'global', 'local', 'empty-loading'].map(role => window.themeLeaderboard.asset(role, theme))
            : [];
        if (safeRoomId === 'leaderboard') return [...new Set([...leaderboardCanonical, ...medalSources])];
        const treasuryControls = safeRoomId === 'treasury'
            ? ['tab-trophies', 'tab-skins', 'tab-effects', 'tab-themes', 'status-owned', 'status-active', 'status-locked', 'status-insufficient']
                .map(role => getThemeTreasuryControlSource(role, theme)) : [];
        const tournamentRoomAssets = safeRoomId === 'tournament' && ['light', 'medium', 'winter', 'neon', 'amethyst', 'easter', 'desert', 'moon', 'severna'].includes(theme)
            ? [
                ['tournament-awards', 'finalist-silver'],
                ...['tab-info', 'tab-bracket', 'tab-hall-of-fame'].map(role => ['tournament-navigation', role]),
                ...['state-register', 'state-unregister', 'state-registration-locked', 'state-start',
                    'state-match-active', 'state-match-complete'].map(role => ['tournament-states', role]),
                ['statistics-overview', 'power-index']
            ].map(([group, role]) => `assets/theme-packs/${theme}/canonical/${group}/${role}-v${role === 'finalist-silver' && ['winter', 'neon', 'amethyst', 'easter', 'desert', 'moon', 'severna'].includes(theme) ? 2 : 1}.png${theme === 'neon' && role === 'tab-bracket' ? '?v=2' : ''}`)
            : [];
        const globalChatInternal = safeRoomId === 'globalChat' && ['light', 'medium', 'winter', 'neon', 'amethyst', 'easter', 'desert', 'moon', 'severna'].includes(theme)
            ? ['empty-state', 'send'].map(role => `assets/theme-packs/${theme}/canonical/global-chat-internal/${role}-v1.png?v=2`)
            : [];
        const onlinePlayersInternal = safeRoomId === 'onlinePlayers'
            ? ['state', 'search', 'friend', 'spectate', 'duel', 'avatar']
                .map(role => `assets/theme-packs/${theme}/canonical/online-players-internal/${role}-v1.png?v=2`)
            : [];
        const localFinishRoom = safeRoomId === 'solo' || safeRoomId === 'hotseat';
        const soloResults = localFinishRoom
            ? theme === 'dark'
                ? [...['finish-score-mark-v1.png?v=1', 'finish-claim-v1.png?v=1', 'record-panel-v2.png?v=2']
                    .map(file => `assets/green-soft-clay/canonical/solo-results/${file}`),
                    'assets/green-soft-clay/solo/finish-reward-video-v3.png?v=1']
                : ['finish-score-mark', 'finish-claim', 'record-panel'].map(role =>
                    `assets/theme-packs/${theme}/canonical/solo-results/${role}-${role === 'record-panel' ? 'v2.png?v=2' : 'v1.png?v=1'}`)
            : [];
        const soloPowerIndex = localFinishRoom
            ? [theme === 'dark'
                ? 'assets/green-soft-clay/canonical/statistics-overview/power-index-v1.png?v=1'
                : `assets/theme-packs/${theme}/canonical/statistics-overview/power-index-v1.png?v=1`]
            : [];
        const soloDucat = localFinishRoom
            ? [theme === 'dark'
                ? 'assets/green-soft-clay/canonical/ducat/ducat-inline-v1.png'
                : `assets/theme-packs/${theme}/canonical/ducat/ducat-inline-v${['easter', 'desert', 'severna'].includes(theme) ? 2 : 1}.png`]
            : [];
        const soloRecordIcons = localFinishRoom
            ? ['weekly', 'monthly', 'all_time', 'personal'].map(role => theme === 'dark'
                ? `assets/green-soft-clay/canonical/solo-record-icons/${role}-v1.png?v=1`
                : `assets/theme-packs/${theme}/canonical/solo-record-icons/${role}-v1.png?v=1`)
            : [];
        const hotseatAvatar = safeRoomId === 'hotseat'
            ? [`assets/theme-packs/${theme}/canonical/online-players-internal/avatar-v1.png?v=2`]
            : [];
        if (!root) return [...new Set([...soloResults, ...soloPowerIndex, ...soloDucat, ...soloRecordIcons, ...hotseatAvatar, ...medalSources, ...treasuryControls, ...tournamentRoomAssets, ...globalChatInternal, ...onlinePlayersInternal])];
        const relativePath = source => source.split('?')[0].slice(root.length).toLowerCase();
        const matchers = {
            dailyChallenge: path => path.startsWith('daily/') || path.startsWith('daily-challenge') || path.startsWith('canonical/daily-states/') || path === 'canonical/daily-room-identity/daily-room-v1.png',
            statistics: path => path.startsWith('statistics/') || path.startsWith('statistics-') || path.startsWith('canonical/statistics-overview/') || path.startsWith('canonical/h2h-statistics/') || path === 'canonical/statistics-room-identity/statistics-room-v1.png',
            settings: path => path.startsWith('settings/') || path.startsWith('settings-') || path.startsWith('canonical/settings-controls/') || path === 'canonical/settings-room-identity/settings-room-v1.png',
            rules: path => path.startsWith('rules/') || path.startsWith('rules-') || path.startsWith('canonical/rules-page-illustrations/') || path === 'canonical/rules-room-identity/rules-room-v1.png',
            globalChat: path => path.startsWith('canonical/global-chat-internal/') || path === 'canonical/global-chat-room-identity/global-chat-room-v1.png',
            onlinePlayers: path => path === 'canonical/online-players-room-identity/online-players-room-v1.png',
            economy: path => path.startsWith('economy/') || path.startsWith('ducats-undo') || path.startsWith('canonical/rewarded-video/'),
            // Trophy cards and effect previews load only when their tab is visible.
            treasury: path => path === 'treasury-free-v3.png' || path.startsWith('canonical/collection-medals/') || path.startsWith('canonical/treasury-controls/') || path.startsWith('canonical/rewarded-video/') || path.startsWith('canonical/ducat/') || path === 'canonical/room-controls/close-v1.png',
            tournament: path => path.startsWith('tournament/') || path.startsWith('tournament-') || path.startsWith('canonical/tournament-navigation/') || path.startsWith('canonical/tournament-states/') || path.startsWith('canonical/tournament-awards/') || path === 'canonical/statistics-overview/power-index-v1.png',
            solo: path => (path.startsWith('solo/') && !path.includes('personal-best'))
                || (theme === 'easter' && path.startsWith('game/'))
                || (path.startsWith('canonical/solo-results/') && !path.includes('personal-best'))
                || path.startsWith('canonical/solo-record-icons/')
                || path === 'canonical/solo-room-identity/solo-room-v1.png',
            hotseat: path => (theme === 'easter' && path.startsWith('game/')) || path === 'canonical/hotseat-room-identity/hotseat-room-v1.png',
            invite: path => path.startsWith('canonical/invite-friend-internal/') || path === 'canonical/invite-friend-room-identity/invite-friend-room-v1.png'
        };
        const matcher = matchers[safeRoomId];
        if (!matcher) return [...new Set([...soloResults, ...soloPowerIndex, ...soloDucat, ...soloRecordIcons, ...hotseatAvatar, ...medalSources, ...treasuryControls, ...tournamentRoomAssets, ...globalChatInternal, ...onlinePlayersInternal])];
        return [...new Set([
            ...pack.assets.filter(source => source.startsWith(root) && matcher(relativePath(source))),
            ...soloResults, ...soloPowerIndex, ...soloDucat, ...soloRecordIcons, ...hotseatAvatar, ...medalSources, ...treasuryControls, ...tournamentRoomAssets,
            ...globalChatInternal, ...onlinePlayersInternal
        ])];
    }

    collectThemeSourcesFromRoot(theme, rootElement) {
        const themeRoot = this.getThemeAssetRoot(theme);
        if (!themeRoot || !rootElement) return [];
        return [...rootElement.querySelectorAll('img[data-theme-src]')]
            .map(image => image.dataset.themeSrc || '')
            .filter(source => source.startsWith(themeRoot));
    }

    getThemeRoomRoot(roomId) {
        const selectors = {
            leaderboard: '#highscores-screen',
            statistics: '#stats-screen',
            settings: '#settings-screen',
            rules: '#rules-overlay-ui',
            globalChat: '#global-chat-overlay',
            onlinePlayers: '#online-players-overlay',
            economy: '#undo-menu-overlay',
            treasury: '#riznica-screen',
            tournament: '#tournament-screen',
            opponent: '#waiting-screen',
            invite: '#waiting-screen',
            solo: '#game-scene, #solo-finish-overlay',
            hotseat: '#game-scene, #solo-finish-overlay'
        };
        const selector = selectors[roomId];
        if (!selector) return null;
        const roots = [...document.querySelectorAll(selector)];
        if (roots.length === 1) return roots[0];
        if (roots.length > 1) {
            const wrapper = document.createElement('div');
            roots.forEach(root => [...root.querySelectorAll('img[data-theme-src]')].forEach(image => wrapper.appendChild(image.cloneNode(false))));
            return wrapper;
        }
        return null;
    }

    prepareThemeRoomAssets(roomId, { root = null } = {}) {
        const theme = document.documentElement.dataset.splashTheme
            || localStorage.getItem('yamb_theme')
            || 'dark';
        const themeRoot = this.getThemeAssetRoot(theme);
        const roomIcon = this.getMainRoomPackSource(theme, roomId);
        if (!themeRoot && !roomIcon) return Promise.resolve();

        if (roomId === 'opponent' || roomId === 'onlineRandom') {
            this.syncOnlineRandomStateImages(theme, { hydrate: true });
        }

        const roomRoot = root || this.getThemeRoomRoot(roomId);
        const sources = [...new Set([
            ...this.getThemeRoomSources(theme, roomId),
            ...this.collectThemeSourcesFromRoot(theme, roomRoot),
            ...this.getRewardedVideoPackSources(theme, roomId),
            roomIcon
        ].filter(Boolean))];
        this.hydrateThemeImageSources(theme, { sources });
        if (sources.length === 0) return Promise.resolve();

        const cacheKey = `${theme}:${roomId}`;
        const existing = this.themeRoomWarmups.get(cacheKey);
        if (existing) return existing;
        const warmup = this.preloadThemeSources(sources, { concurrency: 3, priority: 'auto' });
        this.themeRoomWarmups.set(cacheKey, warmup);
        return warmup;
    }

    preloadThemeImage(src, timeoutMs = 2200, priority = 'auto') {
        if (!src) return Promise.resolve(false);
        src = globalThis.resolveThemeQualityAsset?.(src) || src;
        this.themePreloadImages ||= new Map();
        let entry = this.themePreloadImages.get(src);
        if (!entry) {
            const img = new Image();
            entry = { image: img, ready: false, pixels: 0, usedAt: Date.now(),
                trace: window.themeLoadingDiagnostics?.start(src, 'theme-preloader') };
            entry.promise = new Promise(resolve => {
                let settled = false, decoding = false;
                const finish = success => {
                    if (settled) return;
                    settled = true;
                    entry.ready = success;
                    entry.pixels = success ? img.naturalWidth * img.naturalHeight : 0;
                    if (success) entry.trace?.ready(img.naturalWidth, img.naturalHeight);
                    else entry.trace?.error();
                    if (!success && this.themePreloadImages.get(src) === entry) this.themePreloadImages.delete(src);
                    resolve(success);
                };
                img.decoding = 'async';
                img.fetchPriority = priority;
                img.onload = async () => {
                    if (settled || decoding) return;
                    decoding = true;
                    entry.trace?.loaded();
                    try { if (typeof img.decode === 'function') await img.decode(); }
                    catch (_) { entry.trace?.decodeFallback(); /* A loaded image remains a usable fallback. */ }
                    finish(true);
                };
                img.onerror = () => finish(false);
                img.src = src;
                if (img.complete && img.naturalWidth > 0) void img.onload();
            });
            this.themePreloadImages.set(src, entry);
            entry.promise.then(() => this.trimThemePreloadImages());
        }
        entry.usedAt = Date.now();
        if (priority === 'high') entry.image.fetchPriority = 'high';
        if (entry.ready) return Promise.resolve(true);
        // Callers share one download/decode, but keep their own time budget.
        // A timed-out caller must not discard a download that can warm the retry.
        let timer;
        return Promise.race([
            entry.promise,
            new Promise(resolve => { timer = setTimeout(() => { entry.trace?.timeout(timeoutMs); resolve(false); }, timeoutMs); })
        ]).finally(() => clearTimeout(timer));
    }

    trimThemePreloadImages() {
        const entries = [...this.themePreloadImages.entries()].sort((a, b) => a[1].usedAt - b[1].usedAt);
        let pixels = entries.reduce((sum, [, entry]) => sum + entry.pixels, 0);
        for (const [source, entry] of entries) {
            if (this.themePreloadImages.size <= 64 && pixels <= 12_000_000) break;
            // Keep unfinished downloads shared with late callers/retries. The
            // retained cache returns to its bounds as those requests settle.
            if (!entry.ready) continue;
            this.themePreloadImages.delete(source);
            pixels -= entry.pixels;
        }
    }

    preloadThemeSources(sources, { concurrency = 4, priority = 'auto', timeoutMs = 2200 } = {}) {
        const uniqueSources = [...new Set((sources || []).filter(Boolean).map(source => globalThis.resolveThemeQualityAsset?.(source) || source))];
        if (uniqueSources.length === 0) return Promise.resolve(true);

        let nextIndex = 0;
        const worker = async () => {
            let ready = true;
            while (nextIndex < uniqueSources.length) {
                const source = uniqueSources[nextIndex++];
                if (!await this.preloadThemeImage(source, timeoutMs, priority)) ready = false;
            }
            return ready;
        };
        return Promise.all(Array.from({ length: Math.min(concurrency, uniqueSources.length) }, worker))
            .then(results => results.every(Boolean));
    }

    warmThemePack(theme, { timeoutMs = 6000 } = {}) {
        const pack = this.getThemeLoadingPack(theme);
        if (!pack) return { critical: Promise.resolve(), all: Promise.resolve() };

        // Startup paket sadrži samo pozadinu, aktivni splash i ikone glavnog
        // menija. Asseti soba se pripremaju tek kada korisnik izabere sobu.
        const criticalSources = this.getThemeStartupSources(theme, pack);
        const sources = [...new Set(criticalSources.filter(Boolean)
            .map(source => globalThis.resolveThemeQualityAsset?.(source) || source))];
        const existing = this.themeWarmups.get(theme);
        // A resolved promise is not proof that the LRU still retains its decoded
        // images. Revalidate on return; unfinished requests remain coalesced.
        if (existing && sources.every(source => existing.sources.includes(source))
            && (!existing.settled || sources.every(source => this.themePreloadImages?.get(source)?.ready))) {
            return existing;
        }
        const warmup = { sources, settled: false };
        // Fetch the visible pack in one wave; a slow icon must not block later icons.
        const critical = this.preloadThemeSources(criticalSources, {
            concurrency: 24, priority: 'high', timeoutMs
        }).then(ready => {
            warmup.settled = true;
            if (!ready && this.themeWarmups.get(theme) === warmup) this.themeWarmups.delete(theme);
            return ready;
        });
        const all = critical;

        Object.assign(warmup, { critical, all });
        this.themeWarmups.set(theme, warmup);
        return warmup;
    }

    scheduleNextMenuThemeWarmup() {
        clearTimeout(this.nextMenuThemeWarmupTimer);
        const unlocked = this.getUnlockedThemeIds();
        const current = localStorage.getItem('yamb_theme') || 'dark';
        const index = unlocked.indexOf(current);
        const next = unlocked[(Math.max(index, 0) + 1) % unlocked.length];
        if (!next || next === current) return;
        this.nextMenuThemeWarmupTimer = setTimeout(() => {
            if (!document.getElementById('main-menu')?.classList.contains('active')) return;
            // Keep idle network work small. The selected theme's visible icons
            // load together at high priority when the player actually switches.
            const background = this.getThemeLoadingPack(next)?.background;
            if (background) void this.preloadThemeImage(background, 6000, 'low');
        }, 2400);
    }

    hydrateThemeImageSources(theme, { sources = null } = {}) {
        const safeTheme = String(theme || 'dark');
        const themeRoot = this.getThemeAssetRoot(safeTheme);
        if (!themeRoot) return;
        const allowedSources = sources ? new Set(sources) : null;

        document.querySelectorAll('img[data-theme-src]').forEach(image => {
            const source = image.dataset.themeSrc || '';
            if (allowedSources && !allowedSources.has(source)) return;
            this.hydrateThemeImageElement(image, safeTheme);
        });
    }

    hydrateThemeImageElement(image, theme = document.documentElement.dataset.splashTheme || localStorage.getItem('yamb_theme') || 'dark') {
        if (!image?.matches?.('img[data-theme-src]')) return;
        const themeRoot = this.getThemeAssetRoot(theme);
        const source = image.dataset.themeSrc || '';
        if (!themeRoot || !source.startsWith(themeRoot) || image.getAttribute('src')) return;
        image.src = globalThis.resolveThemeQualityAsset?.(source) || source;
    }

    installThemeImageHydrationObserver() {
        if (this.themeImageObserver || typeof MutationObserver === 'undefined' || !document.documentElement) return;

        this.themeImageObserver = new MutationObserver(records => {
            const activeTheme = document.documentElement.dataset.splashTheme
                || localStorage.getItem('yamb_theme')
                || 'dark';
            records.forEach(record => record.addedNodes.forEach(node => {
                if (!node?.matches) return;
                this.hydrateThemeImageElement(node, activeTheme);
                node.querySelectorAll?.('img[data-theme-src]').forEach(image => {
                    this.hydrateThemeImageElement(image, activeTheme);
                });
            }));
        });
        this.themeImageObserver.observe(document.documentElement, { childList: true, subtree: true });
    }

    hideThemeLoadingGate({ immediate = false } = {}) {
        const gate = document.getElementById('theme-loading-gate');
        if (!gate) return;

        clearTimeout(this.themeLoadingHideTimer);
        clearTimeout(this.themeLoadingRevealTimer);
        if (immediate) {
            this.themeLoadingToken += 1;
            gate.className = 'theme-loading-gate';
            gate.setAttribute('aria-hidden', 'true');
            document.body.classList.remove('theme-loading-active');
            return;
        }

        gate.classList.add('is-hiding');
        setTimeout(() => {
            if (!gate.classList.contains('is-hiding')) return;
            gate.className = 'theme-loading-gate';
            gate.setAttribute('aria-hidden', 'true');
            document.body.classList.remove('theme-loading-active');
        }, 300);
    }

    prepareThemeLoadingGate(theme, { initialLoad = false, manualSwitch = false, readiness = null } = {}) {
        const gate = document.getElementById('theme-loading-gate');
        if (!gate) return Promise.resolve(false);

        const pack = this.getThemeLoadingPack(theme);
        if (!pack) {
            this.hideThemeLoadingGate({ immediate: true });
            return Promise.resolve(false);
        }

        const token = ++this.themeLoadingToken;
        clearTimeout(this.themeLoadingHideTimer);
        clearTimeout(this.themeLoadingRevealTimer);
        gate.className = 'theme-loading-gate';
        gate.setAttribute('aria-hidden', 'true');
        document.body.classList.remove('theme-loading-active');

        const titleEl = document.getElementById('theme-loading-title');
        const kickerEl = document.getElementById('theme-loading-kicker');
        const copyEl = document.getElementById('theme-loading-copy');
        const statusEl = document.getElementById('theme-loading-status');
        const progressEl = document.getElementById('theme-loading-progress');
        const iconsEl = document.getElementById('theme-loading-icons');
        const pillsEl = document.getElementById('theme-loading-pills');

        let gateShownAt = 0;
        let gateVisible = false;
        const minimumVisibleMs = manualSwitch ? 420 : 300;
        const revealGate = () => {
            if (token !== this.themeLoadingToken || gateVisible) return;
            gateVisible = true;
            gateShownAt = Date.now();
            if (titleEl) titleEl.textContent = pack.title;
            if (kickerEl) kickerEl.textContent = pack.kicker;
            if (copyEl) copyEl.textContent = pack.copy;
            if (statusEl) statusEl.textContent = '';
            if (progressEl) progressEl.style.width = '12%';

            if (iconsEl) {
                iconsEl.replaceChildren();
                pack.icons.forEach(src => {
                    const icon = document.createElement('img');
                    icon.alt = '';
                    icon.setAttribute('aria-hidden', 'true');
                    icon.decoding = 'async';
                    const revealDecoded = async () => {
                        try { if (icon.decode) await icon.decode(); } catch (_) { return; }
                        if (token === this.themeLoadingToken && icon.naturalWidth > 0) icon.dataset.decoded = 'true';
                    };
                    icon.onload = revealDecoded;
                    icon.src = src;
                    if (icon.complete && icon.naturalWidth > 0) void revealDecoded();
                    iconsEl.appendChild(icon);
                });
            }

            if (pillsEl) {
                pillsEl.replaceChildren();
                pack.pills.forEach(label => {
                    const pill = document.createElement('span');
                    pill.textContent = label;
                    pillsEl.appendChild(pill);
                });
            }

            gate.className = `theme-loading-gate theme-${theme} is-active`;
            gate.setAttribute('aria-hidden', 'false');
            document.body.classList.add('theme-loading-active');
            requestAnimationFrame(() => {
                if (token === this.themeLoadingToken && progressEl) progressEl.style.width = '78%';
            });
        };

        const warmup = this.warmThemePack(theme);
        const preloadPromise = readiness || warmup.critical;

        // Pri ulasku u aplikaciju i automatskom vraćanju teme ostaje postojeći
        // splash, bez dodatnog preloading ekrana. Ekran je rezerva samo za
        // izričitu ručnu promenu teme kada osnovni resursi zaista kasne.
        if (initialLoad || !manualSwitch) return warmup.all;

        this.themeLoadingRevealTimer = setTimeout(revealGate, manualSwitch ? 700 : 950);

        preloadPromise.then(ready => {
            if (token !== this.themeLoadingToken) return;
            if (ready === false) {
                this.hideThemeLoadingGate({ immediate: true });
                return;
            }
            clearTimeout(this.themeLoadingRevealTimer);

            // Učitan pack iz cache-a ne sme praviti nepotrebnu loading animaciju.
            if (!gateVisible) return;

            const remaining = Math.max(0, minimumVisibleMs - (Date.now() - gateShownAt));
            this.themeLoadingHideTimer = setTimeout(() => {
                if (token !== this.themeLoadingToken) return;
                if (progressEl) progressEl.style.width = '100%';
                if (statusEl) statusEl.textContent = pack.status;

                setTimeout(() => {
                    if (token === this.themeLoadingToken) this.hideThemeLoadingGate();
                }, 210);
            }, remaining);
        });

        return warmup.all;
    }

    syncGameBoardThemeImages(theme) {
        const selector = theme === 'easter' ? '.easter-announce-col-icon'
            : theme === 'neon' ? '.neon-announce-col-icon' : null;
        if (!selector) return;
        document.querySelectorAll(selector).forEach(icon => {
            const source = icon.dataset.themeSrc || icon.dataset.neonBoardSrc;
            if (source && !icon.getAttribute('src')) {
                icon.src = globalThis.resolveThemeQualityAsset?.(source) || source;
            }
        });
    }

    applyTheme(theme, { initialLoad = false, skipThemeDiceDefault = false, manualSwitch = false, loadingDelayMs = 0 } = {}) {
        const validThemes = this.getValidThemeIds();
        const safeTheme = validThemes.includes(theme) ? theme : 'dark';
        const themeClasses = validThemes
            .filter(themeId => themeId !== 'dark')
            .map(themeId => `${themeId}-theme`);

        document.body.classList.remove(...themeClasses);
        if (safeTheme !== 'dark') document.body.classList.add(`${safeTheme}-theme`);
        this.syncGameBoardThemeImages(safeTheme);
        document.querySelectorAll('img[data-treasury-control]').forEach(image => {
            image.src = getThemeTreasuryControlSource(image.dataset.treasuryControl, safeTheme);
        });
        document.documentElement.dataset.splashTheme = safeTheme;
        window.playerMailbox?.applyTheme(safeTheme);
        this.syncOnlineRandomStateImages(safeTheme, {
            hydrate: !!document.getElementById('waiting-screen')?.classList.contains('active')
        });
        if (typeof syncGreenRecordLabels === 'function') syncGreenRecordLabels();
        this.configureThemeSplashImage(safeTheme);
        const loadingPack = this.getThemeLoadingPack(safeTheme);
        const inGame = document.getElementById('game-scene')?.classList.contains('active');
        if (!inGame) this.hydrateThemeImageSources(safeTheme, {
            sources: this.getThemeStartupSources(safeTheme, loadingPack)
        });
        const splashScreen = document.getElementById('splash-screen');
        const splashIsActive = splashScreen?.classList.contains('active');
        const splashLogo = splashScreen?.querySelector(':scope > .logo-anim');
        const splashAssetTheme = safeTheme === 'dark' ? 'green' : safeTheme;
        const splashPlayingClass = `${splashAssetTheme}-splash-logo-playing`;
        if (splashAssetTheme && splashIsActive && splashLogo
            && !splashLogo.classList.contains(splashPlayingClass)) {
            this.restartThemedSplashLogoAnimation();
        }

        // Splash/login ekran pamti poslednju vizuelnu temu čak i kada se nalog odjavi.
        localStorage.setItem('yamb_last_theme', safeTheme);
        if (this.socket && this.socket.connected) {
            this.socket.emit('monitor_theme_seen', { theme: safeTheme });
        }

        const themeDefaultSkins = Object.fromEntries(
            SHOP_DATA.SKINS.filter(item => item.themeGift).map(item => [item.themeGift, item.id])
        );
        const defaultSkin = themeDefaultSkins[safeTheme];
        if (defaultSkin && !skipThemeDiceDefault && this.isThemeUnlocked(safeTheme)) {
            const themeDefaultSkinIds = [
                ...Object.values(themeDefaultSkins),
                'desert_glass', 'easter_neumorphic', 'severna_nebula'
            ];
            const activeSkin = localStorage.getItem('yamb_active_skin') || 'default';
            const retiredSkinActive = ['desert_glass', 'easter_neumorphic', 'severna_nebula'].includes(activeSkin);
            const manualSkinChoice = localStorage.getItem('yamb_manual_active_skin');
            const hasManualSkinChoice = !!manualSkinChoice && manualSkinChoice === activeSkin;
            const hasRecentManualSkinSwitch = Date.now() < this.skinManualSwitchUntil;
            const shouldRefreshThemeDefaultSkin = retiredSkinActive || (!hasManualSkinChoice
                && !hasRecentManualSkinSwitch
                && (activeSkin === 'default' || themeDefaultSkinIds.includes(activeSkin)));
            // Samo već otključana tema daje besplatan skin. Pri migraciji stari skin
            // zamenjuje novi; ručno izabran važeći skin ostaje aktivan.
            this.ensureThemeDiceSkin(safeTheme, defaultSkin, {
                activateAsDefault: shouldRefreshThemeDefaultSkin,
                refreshActiveSkin: shouldRefreshThemeDefaultSkin
            });
        }

        const showLoadingGate = () => {
            if (inGame) this.hideThemeLoadingGate({ immediate: true });
            else this.prepareThemeLoadingGate(safeTheme, { initialLoad, manualSwitch });
        };
        if (loadingDelayMs > 0) {
            setTimeout(showLoadingGate, loadingDelayMs);
        } else {
            showLoadingGate();
        }
    }

    normalizeLocalStats(stats = {}) {
        const safeNumber = (value) => {
            const num = Number(value);
            return Number.isFinite(num) ? Math.max(0, Math.floor(num)) : 0;
        };

        return {
            games: safeNumber(stats.games || stats.totalGames),
            totalGames: safeNumber(stats.games || stats.totalGames),
            wins: safeNumber(stats.wins),
            losses: safeNumber(stats.losses),
            highscore: safeNumber(stats.highscore || stats.highScore),
            totalScoreSum: safeNumber(stats.totalScoreSum),
            currentWinStreak: safeNumber(stats.currentWinStreak),
            maxWinStreak: safeNumber(stats.maxWinStreak),
            tournamentWins: safeNumber(stats.tournamentWins),
            penaltyPoints: safeNumber(stats.penaltyPoints),
            balance: safeNumber(stats.balance),
            unlockedTrophies: Array.isArray(stats.unlockedTrophies) ? stats.unlockedTrophies : [],
            unlockedSkins: Array.isArray(stats.unlockedSkins) ? stats.unlockedSkins : [],
            unlockedEffects: Array.isArray(stats.unlockedEffects) ? stats.unlockedEffects : []
        };
    }

    refreshLocalStats() {
        const storedStats = this.readLocalJson('yamb_stats', {});
        const managerStats = (window.statsManager && window.statsManager.stats) ? window.statsManager.stats : {};
        const statSources = [
            this.normalizeLocalStats(this.stats || {}),
            this.normalizeLocalStats(managerStats),
            this.normalizeLocalStats(storedStats)
        ];
        const mergedStats = { ...statSources[0], ...statSources[1], ...statSources[2] };
        [
            'games',
            'totalGames',
            'wins',
            'losses',
            'highscore',
            'totalScoreSum',
            'maxWinStreak',
            'tournamentWins',
            'penaltyPoints'
        ].forEach(field => {
            mergedStats[field] = Math.max(...statSources.map(stats => Number(stats[field]) || 0));
        });
        mergedStats.games = Math.max(mergedStats.games || 0, mergedStats.totalGames || 0);
        mergedStats.totalGames = mergedStats.games;

        this.stats = { ...(this.stats || {}), ...mergedStats };

        if (window.statsManager) {
            window.statsManager.stats = { ...window.statsManager.stats, ...this.stats };
        }

        localStorage.setItem('yamb_stats', JSON.stringify(this.stats));
        return this.stats;
    }

    recordSubmittedScoreAsHighscore(score) {
        const safeScore = Number(score);
        if (!Number.isFinite(safeScore) || safeScore <= 0) return false;

        this.refreshLocalStats();
        const finalScore = Math.floor(safeScore);
        const currentHighscore = Math.max(0, Number(this.stats.highscore) || 0);
        if (finalScore <= currentHighscore) return false;

        this.stats = { ...(this.stats || {}), highscore: finalScore };
        localStorage.setItem('yamb_stats', JSON.stringify(this.stats));

        if (window.statsManager) {
            window.statsManager.stats = {
                ...window.statsManager.stats,
                ...this.stats,
                highscore: finalScore
            };
            window.statsManager.saveStats();
        }

        return true;
    }

    async reconcileStatsHighscoreFromStoredScores() {
        const storageKey = (this.topListManager && this.topListManager.storageKey) || 'yamb_ultimate_scores';
        let scores = [];

        try {
            if (window.localforage) {
                scores = (await localforage.getItem(storageKey)) || [];
            }
        } catch (err) {
            console.warn("Nije moguće pročitati lokalnu top listu iz IndexedDB-a:", err);
        }

        if (!Array.isArray(scores) || scores.length === 0) {
            try {
                const storedScores = localStorage.getItem(storageKey);
                if (storedScores) scores = JSON.parse(storedScores);
            } catch (err) {
                console.warn("Nije moguće pročitati lokalnu top listu iz localStorage-a:", err);
            }
        }

        if (!Array.isArray(scores) || scores.length === 0) return false;

        const uid = String(localStorage.getItem('yamb_uid') || '').trim();
        if (!uid) return false;
        let bestScore = 0;

        scores.forEach(entry => {
            if (!entry || typeof entry !== 'object' || entry.synced !== true) return;
            const entryUid = String(entry.uid || entry.playerId || '').trim();
            if (entryUid !== uid) return;

            const score = Number(entry.score);
            if (Number.isFinite(score) && score > bestScore) {
                bestScore = Math.floor(score);
            }
        });

        return this.recordSubmittedScoreAsHighscore(bestScore);
    }

    getFullLocalStats() {
        this.refreshLocalStats();
        const uid = localStorage.getItem('yamb_uid');
        if (!uid) return {};

        if (typeof window.migrateLegacyLocalProgressToUid === 'function') {
            window.migrateLegacyLocalProgressToUid(uid);
        }

        let lsData = this.readLocalJson('yamb_quarter_data_' + uid, { year: 0, quarter: 0, baselineScore: 0, quarterlyScore: 0 }) || { year: 0, quarter: 0, baselineScore: 0, quarterlyScore: 0 };
        if (window.kvartalnaLiga) {
            window.kvartalnaLiga.init();
            lsData = window.kvartalnaLiga.getScores();
        }

        const h2hStats = this.normalizeH2HStats(this.readLocalJson('yamb_h2h_stats', {}));
        localStorage.setItem('yamb_h2h_stats', JSON.stringify(h2hStats));

        const soundSetting = localStorage.getItem('yamb_sound');
        const vibrationSetting = localStorage.getItem('yamb_vibration');
        const musicSetting = localStorage.getItem('yamb_music');
        const musicVolumeSetting = localStorage.getItem('yamb_music_volume');
        const languageSetting = localStorage.getItem('yamb_lang');
        const lastDaily = this.normalizeDailyChallengeDay(localStorage.getItem('yamb_last_daily_' + uid) || "");
        const dailyRewardClaimed = this.normalizeDailyChallengeDay(localStorage.getItem('yamb_daily_reward_claimed_' + uid) || "");

        return {
            games: this.stats.games || 0,
            wins: this.stats.wins || 0,
            losses: this.stats.losses || 0,
            highscore: this.stats.highscore || 0,
            totalScoreSum: this.stats.totalScoreSum || 0,
            maxWinStreak: this.stats.maxWinStreak || 0,
            balance: parseInt(localStorage.getItem('yamb_dukati')) || 0,
            undoTokens: parseInt(localStorage.getItem('yamb_undo_tokens')) || 0,
            currentWinStreak: this.stats.currentWinStreak || 0,
            tournamentWins: this.stats.tournamentWins || 0,
            unlockedTrophies: this.stats.unlockedTrophies || [],
            yamb_unlocked: this.readLocalJson('yamb_unlocked', []),
            unlockedSkins: this.readLocalJson('yamb_unlocked_skins', []),
            unlockedEffects: this.readLocalJson('yamb_unlocked_effects', []),
            unlockedThemes: this.readLocalJson('yamb_unlocked_themes', []),
            leagueData: lsData,
            legacyMigration: localStorage.getItem('yamb_legacy_migration_pending_' + uid) === 'true',
            activeSkin: localStorage.getItem('yamb_active_skin') || null,
            activeEffect: localStorage.getItem('yamb_active_effect') || null,
            activeTheme: localStorage.getItem('yamb_theme') || null,
            lastDaily,
            dailyRewardClaimed,
            dailyRewardAmount: parseInt(localStorage.getItem('yamb_daily_reward_amount_' + uid)) || 0,
            soundEnabled: soundSetting === null ? null : this.soundEnabled,
            vibrationEnabled: vibrationSetting === null ? null : this.vibrationEnabled,
            musicEnabled: musicSetting === null ? null : (this.soundMgr ? this.soundMgr.musicEnabled : musicSetting !== 'false'),
            musicVolume: musicVolumeSetting === null ? null : (this.soundMgr ? this.soundMgr.musicVolume : parseFloat(musicVolumeSetting)),
            language: languageSetting || null,
            penaltyPoints: this.stats.penaltyPoints || 0,
            h2hStats
        };
    }

    readLocalJson(key, fallback) {
        try {
            const raw = localStorage.getItem(key);
            return raw ? JSON.parse(raw) : fallback;
        } catch (err) {
            console.warn(`Neispravan lokalni JSON zapis: ${key}`, err);
            return fallback;
        }
    }

    getValidThemeIds() {
        return ['dark', 'light', 'medium', 'winter', 'neon', 'amethyst', 'easter', 'desert', 'moon', 'severna'];
    }

    getSoftClayThemeAsset(relativePath) {
        const activeTheme = localStorage.getItem('yamb_theme') || 'dark';
        const assetRoot = activeTheme === 'severna'
            ? 'assets/severna-soft-clay'
            : (activeTheme === 'desert' ? 'assets/desert-soft-clay' : 'assets/easter-soft-clay');
        return `${assetRoot}/${String(relativePath || '').replace(/^\/+/, '')}`;
    }

    getFreeThemeIds() {
        return ['dark', 'light', 'medium', 'winter'];
    }

    getUnlockedThemeIds(extraSources = []) {
        const validThemeIds = this.getValidThemeIds();
        const themeSources = [
            this.getFreeThemeIds(),
            this.readLocalJson('yamb_unlocked_themes', []),
            this.readLocalJson('yamb_unlocked', []),
            this.stats?.unlockedThemes || [],
            this.readLocalJson('yamb_stats', {})?.unlockedThemes || [],
            ...extraSources
        ];

        if (window.statsManager && window.statsManager.stats) {
            themeSources.push(window.statsManager.stats.unlockedThemes || []);
            // Legacy fallback: older builds could leak bought themes into unlockedSkins.
            themeSources.push(window.statsManager.stats.unlockedSkins || []);
        }

        return [...new Set(themeSources.flat())]
            .filter(theme => validThemeIds.includes(theme));
    }

    isThemeUnlocked(themeId, extraSources = []) {
        return this.getUnlockedThemeIds(extraSources).includes(themeId);
    }

    syncThemeSelectOptions(themeSelect) {
        if (!themeSelect) return;

        const unlockedThemes = this.getUnlockedThemeIds();
        Array.from(themeSelect.options).forEach(opt => {
            if (unlockedThemes.includes(opt.value)) {
                opt.disabled = false;
                opt.text = opt.text.replace(' 🔒', '');
            } else {
                opt.disabled = true;
                if (!opt.text.includes('🔒')) opt.text += ' 🔒';
            }
        });

        const selectedTheme = localStorage.getItem('yamb_theme') || 'dark';
        const safeSelectedTheme = unlockedThemes.includes(selectedTheme) ? selectedTheme : 'dark';
        if (safeSelectedTheme !== selectedTheme) localStorage.setItem('yamb_theme', safeSelectedTheme);
        themeSelect.value = safeSelectedTheme;
    }

    mergeCloudLeagueData(uid, leagueData, options = {}) {
        if (!uid || !leagueData) return;

        const preferIncoming = !!options.preferIncoming;
        const localLeagueKey = 'yamb_quarter_data_' + uid;
        if (window.kvartalnaLiga && typeof window.kvartalnaLiga.init === 'function') {
            window.kvartalnaLiga.init();
        }
        let currentLocalLeague = this.readLocalJson(localLeagueKey, { year: 0, quarter: 0, baselineScore: 0, quarterlyScore: 0 });
        let leagueUpdated = false;

        if (leagueData.year > currentLocalLeague.year ||
           (leagueData.year === currentLocalLeague.year && leagueData.quarter > currentLocalLeague.quarter)) {
            currentLocalLeague = leagueData;
            leagueUpdated = true;
        } else if (leagueData.year === currentLocalLeague.year && leagueData.quarter === currentLocalLeague.quarter) {
            if (preferIncoming) {
                const incomingScore = Math.max(0, Math.floor(Number(leagueData.quarterlyScore) || 0));
                currentLocalLeague = {
                    ...currentLocalLeague,
                    ...leagueData,
                    baselineScore: Math.max(0, Math.floor(Number(leagueData.baselineScore) || 0)),
                    quarterlyScore: incomingScore
                };
                leagueUpdated = true;
            } else if ((leagueData.quarterlyScore || 0) > (currentLocalLeague.quarterlyScore || 0) ||
                (leagueData.baselineScore || 0) > (currentLocalLeague.baselineScore || 0)) {
                currentLocalLeague.quarterlyScore = Math.max(
                    Number(currentLocalLeague.quarterlyScore) || 0,
                    Number(leagueData.quarterlyScore) || 0
                );
                currentLocalLeague.baselineScore = Math.max(
                    Number(currentLocalLeague.baselineScore) || 0,
                    Number(leagueData.baselineScore) || 0
                );
                leagueUpdated = true;
            }
        }

        if (leagueUpdated) {
            localStorage.setItem(localLeagueKey, JSON.stringify(currentLocalLeague));
            window.kvartalnaLiga?.refreshOpenScores?.();
            if (window.kvartalnaLiga) {
                window.kvartalnaLiga.init();
            }
        }

        if (leagueData.year === currentLocalLeague.year &&
            leagueData.quarter === currentLocalLeague.quarter &&
            (leagueData.quarterlyScore || 0) >= (currentLocalLeague.quarterlyScore || 0)) {
            localStorage.removeItem('yamb_legacy_migration_pending_' + uid);
        }
    }

    mergeCloudH2HStats(h2hStats) {
        if (!h2hStats || typeof h2hStats !== 'object') return;

        // Autentifikovani online dueli se upisuju na serveru. Cloud kopija zato
        // mora da zameni lokalnu, inače stari ili duplirani brojači ponovo ožive.
        const cloudH2H = this.normalizeH2HStats(h2hStats);
        localStorage.setItem('yamb_h2h_stats', JSON.stringify(cloudH2H));
    }

    getLocalH2HRecordSummary() {
        const h2h = this.normalizeH2HStats(this.readLocalJson('yamb_h2h_stats', {}));
        const summary = { wins: 0, losses: 0, draws: 0, games: 0 };
        if (!h2h || typeof h2h !== 'object') return summary;

        Object.values(h2h).forEach(record => {
            if (!record || typeof record !== 'object') return;
            const name = String(record.name || '').trim();
            if (!name || name === 'undefined' || name === 'null' || name === 'Nepoznat') return;

            summary.wins += Math.max(0, parseInt(record.wins) || 0);
            summary.losses += Math.max(0, parseInt(record.losses) || 0);
            summary.draws += Math.max(0, parseInt(record.draws) || 0);
        });

        summary.games = summary.wins + summary.losses + summary.draws;
        return summary;
    }

    getTopH2HRival() {
        const rawH2H = this.readLocalJson('yamb_h2h_stats', {});
        const h2h = this.normalizeH2HStats(rawH2H);
        if (JSON.stringify(rawH2H) !== JSON.stringify(h2h)) {
            localStorage.setItem('yamb_h2h_stats', JSON.stringify(h2h));
        }

        const count = (value) => Math.max(0, parseInt(value, 10) || 0);
        const rivals = Object.values(h2h)
            .filter(record => {
                if (!record || typeof record !== 'object') return false;
                const name = String(record.name || '').trim();
                return !!name && name !== 'undefined' && name !== 'null' && name !== 'Nepoznat' && !this.isGuestH2HName(name);
            })
            .map(record => {
                const wins = count(record.wins);
                const draws = count(record.draws);
                const losses = count(record.losses);
                return { ...record, wins, draws, losses, games: wins + draws + losses };
            })
            .filter(record => record.games > 0)
            .sort((a, b) => b.games - a.games || b.wins - a.wins || String(a.name).localeCompare(String(b.name)));

        return rivals[0] || null;
    }

    renderInviteOwnerRival() {
        const card = document.getElementById('easter-invite-top-rival');
        const image = document.getElementById('easter-invite-rival-img');
        const name = document.getElementById('easter-invite-rival-name');
        const record = document.getElementById('easter-invite-rival-record');
        const power = document.getElementById('easter-invite-rival-power');
        const wins = document.getElementById('easter-invite-rival-wins');
        const draws = document.getElementById('easter-invite-rival-draws');
        const losses = document.getElementById('easter-invite-rival-losses');
        if (!card || !image || !name || !record || !power || !wins || !draws || !losses) return;

        const topRival = this.getTopH2HRival();
        if (!topRival) {
            card.classList.add('is-empty');
            image.dataset.inviteRole = 'empty';
            image.src = window.themeInviteFriend.asset('empty');
            name.setAttribute('data-lang', 'stat_h2h_empty');
            name.textContent = gt('stat_h2h_empty') || 'Nema odigranih duela...';
            name.removeAttribute('title');
            power.textContent = '—';
            wins.textContent = '0';
            draws.textContent = '0';
            losses.textContent = '0';
            return;
        }

        card.classList.remove('is-empty');
        delete image.dataset.inviteRole;
        name.removeAttribute('data-lang');
        const rivalName = String(topRival.name || getFallbackPlayerName()).trim();
        const fallbackAvatar = this.friendAvatarUrl(rivalName, '');
        const rawAvatar = this.friendAvatarUrl(rivalName, topRival.photo);
        const security = window.YambSecurity;
        image.src = security && typeof security.safeUrl === 'function'
            ? security.safeUrl(rawAvatar, fallbackAvatar)
            : rawAvatar;
        name.textContent = rivalName;
        name.title = rivalName;
        wins.textContent = String(topRival.wins);
        draws.textContent = String(topRival.draws);
        losses.textContent = String(topRival.losses);

        const storedRivalUid = String(topRival.uid || '').trim();
        const rivalNameKey = this.normalizeH2HNameKey(rivalName);
        const friendProfile = (storedRivalUid ? this.friendProfilesByUid.get(storedRivalUid) : null) ||
            Array.from(this.friendProfilesByUid.values()).find(friend => (
                this.normalizeH2HNameKey(friend?.name) === rivalNameKey
            )) || null;
        const rivalUid = storedRivalUid || String(friendProfile?.uid || '').trim();
        const powerCacheKey = rivalUid ? `uid:${rivalUid}` : (rivalNameKey ? `name:${rivalNameKey}` : '');
        const cachedEntry = powerCacheKey ? this.publicPlayerPowerCache.get(powerCacheKey) : undefined;
        const cachedPower = cachedEntry && typeof cachedEntry === 'object'
            ? cachedEntry.value
            : cachedEntry;
        const leaderboardPlayer = window.powerIndexLeaderboard && Array.isArray(window.powerIndexLeaderboard.data)
            ? window.powerIndexLeaderboard.data.find(player => (
                (rivalUid && String(player.uid || '').trim() === rivalUid) ||
                (!rivalUid && this.normalizeH2HNameKey(player.name) === rivalNameKey)
            ))
            : null;
        const powerValue = friendProfile && friendProfile.pi !== undefined && friendProfile.pi !== null
            ? friendProfile.pi
            : (cachedPower !== undefined ? cachedPower : leaderboardPlayer?.powerIndex);
        const numericPower = Number(powerValue);
        power.textContent = Number.isFinite(numericPower) ? String(Math.max(0, Math.floor(numericPower))) : '—';

        if (rivalUid || rivalNameKey) {
            this.requestPublicPlayerPower(rivalUid, rivalName);
        }
    }

    requestPublicPlayerPower(uid, playerName = '') {
        const targetUid = String(uid || '').trim();
        const targetName = String(playerName || '').trim();
        const targetNameKey = this.normalizeH2HNameKey(targetName);
        const cacheKey = targetUid ? `uid:${targetUid}` : (targetNameKey ? `name:${targetNameKey}` : '');
        if (!cacheKey || this.pendingPublicPlayerPower.has(cacheKey)) return;
        if (!this.socket || !this.socket.connected) return;

        const cachedEntry = this.publicPlayerPowerCache.get(cacheKey);
        const fetchedAt = cachedEntry && typeof cachedEntry === 'object'
            ? Number(cachedEntry.fetchedAt) || 0
            : 0;
        if (fetchedAt && Date.now() - fetchedAt < 4500) return;

        this.pendingPublicPlayerPower.add(cacheKey);
        const releaseTimer = setTimeout(() => this.pendingPublicPlayerPower.delete(cacheKey), 8000);
        this.socket.emit('get_public_player_summary', { uid: targetUid, name: targetName }, (payload = {}) => {
            clearTimeout(releaseTimer);
            this.pendingPublicPlayerPower.delete(cacheKey);
            if (!payload || payload.ok !== true) return;
            const resolvedUid = String(payload.uid || '').trim();
            if (targetUid && resolvedUid !== targetUid) return;

            const numericPower = Number(payload.powerIndex);
            if (!Number.isFinite(numericPower)) return;
            const cacheEntry = {
                value: Math.max(0, Math.floor(numericPower)),
                fetchedAt: Date.now()
            };
            this.publicPlayerPowerCache.set(cacheKey, cacheEntry);
            if (resolvedUid) this.publicPlayerPowerCache.set(`uid:${resolvedUid}`, cacheEntry);
            if (targetNameKey) this.publicPlayerPowerCache.set(`name:${targetNameKey}`, cacheEntry);

            const waitingScreen = document.getElementById('waiting-screen');
            if (waitingScreen?.classList.contains('active') && waitingScreen.classList.contains('is-hosting-invite')) {
                this.renderInviteOwnerRival();
            }
        });
    }

    rememberManualThemeSelection(theme) {
        const uid = localStorage.getItem('yamb_uid') || '';
        this.manualThemeSelection = { uid, theme };
        // Keep an offline/unconfirmed choice scoped to this account on restart.
        if (uid) localStorage.setItem(`yamb_theme_pending_sync_${uid}`, theme);
    }

    applySyncedThemeSelection(cloudTheme) {
        const uid = localStorage.getItem('yamb_uid') || '';
        const pendingKey = uid ? `yamb_theme_pending_sync_${uid}` : '';
        const pendingTheme = pendingKey ? localStorage.getItem(pendingKey) : null;
        let selection = this.manualThemeSelection?.uid === uid ? this.manualThemeSelection : null;
        if (!selection && pendingTheme) selection = { uid, theme: pendingTheme };
        // Inventory has already been merged by applyCloudProfileSync. A revoked
        // entitlement must still obey the server; old account choices never leak.
        if (selection && !this.isThemeUnlocked(selection.theme)) {
            selection = null;
            this.manualThemeSelection = null;
            if (pendingKey) localStorage.removeItem(pendingKey);
        }
        if (selection) this.manualThemeSelection = selection;
        const nextTheme = selection?.theme || cloudTheme;
        if (pendingTheme && cloudTheme === nextTheme && pendingKey) localStorage.removeItem(pendingKey);
        const current = localStorage.getItem('yamb_theme');
        if (nextTheme !== current) {
            localStorage.setItem('yamb_theme', nextTheme);
            this.applyTheme(nextTheme, { initialLoad: true });
        }
        const themeSelect = document.getElementById('setting-theme');
        if (themeSelect) themeSelect.value = nextTheme;
        // Explicit local choice wins in this session, even after acknowledgement:
        // an older concurrent profile reply can arrive after the confirming one.
    }

    applyCloudProfileSync(data = {}) {
        const uid = localStorage.getItem('yamb_uid');
        if (data.recipientUid && data.recipientUid !== uid) return false;

        if (!uid) {
            console.log("🛑 Prijavljivanje obavezno: Ignorišem Cloud Sync jer korisnik nije ulogovan.");
            return false;
        }

        localStorage.removeItem('yamb_force_cloud_restore_next_login');

        const toNumber = (value, fallback = 0) => {
            const num = Number(value);
            return Number.isFinite(num) ? Math.floor(num) : fallback;
        };

        const localStats = this.readLocalJson('yamb_stats', {}) || {};
        const nextStats = { ...localStats };
        const statsAuthoritative = data.statsAuthoritative === true;
        const serverTechnicalResult = ['win', 'loss', 'draw'].includes(data.serverTechnicalResult)
            ? data.serverTechnicalResult
            : '';
        const trustServerTechnicalStats = !!serverTechnicalResult;
        const monotonicNumericFields = [
            'games',
            'wins',
            'losses',
            'highscore',
            'totalScoreSum',
            'maxWinStreak',
            'tournamentWins',
            'penaltyPoints'
        ];
        const localGames = Math.max(0, toNumber(localStats.games || localStats.totalGames, 0));
        const incomingGames = data.games !== undefined
            ? Math.max(0, toNumber(data.games, localGames))
            : null;
        const cloudStatsAreStale = !statsAuthoritative && !trustServerTechnicalStats && incomingGames !== null && incomingGames < localGames;

        monotonicNumericFields.forEach(field => {
            if (data[field] !== undefined) {
                const localValue = Math.max(0, toNumber(nextStats[field], 0));
                const cloudValue = Math.max(0, toNumber(data[field], localValue));
                nextStats[field] = statsAuthoritative ? cloudValue : Math.max(localValue, cloudValue);
            }
        });

        if (data.games !== undefined) {
            nextStats.games = statsAuthoritative ? (incomingGames || 0) : Math.max(localGames, incomingGames || 0);
            nextStats.totalGames = statsAuthoritative
                ? nextStats.games
                : Math.max(nextStats.games, Math.max(0, toNumber(nextStats.totalGames, 0)));
        }

        if (data.currentWinStreak !== undefined) {
            const localStreak = Math.max(0, toNumber(nextStats.currentWinStreak, 0));
            const cloudStreak = Math.max(0, toNumber(data.currentWinStreak, localStreak));
            nextStats.currentWinStreak = (statsAuthoritative || trustServerTechnicalStats)
                ? cloudStreak
                : (cloudStatsAreStale ? localStreak : cloudStreak);
        }

        if (data.balance !== undefined) {
            const balance = Math.max(0, toNumber(data.balance, nextStats.balance || 0));
            nextStats.balance = balance;
            localStorage.setItem('yamb_dukati', balance);
        }

        if (data.pendingDucats !== undefined) {
            const previousReserve = Math.max(0, toNumber(nextStats.pendingDucats, 0));
            nextStats.pendingDucats = Math.max(0, toNumber(data.pendingDucats, 0));
            if (nextStats.pendingDucats > previousReserve && typeof window.showNotification === 'function') {
                const locale = localStorage.getItem('yamb_lang') === 'en' ? 'en-US' : 'sr-RS';
                window.showNotification(gt('modal_title_info'), gt('economy_reserved_ducats').replace('{0}', nextStats.pendingDucats.toLocaleString(locale)));
            }
        }

        if (data.undoTokens !== undefined) {
            const undoTokens = Math.max(0, toNumber(data.undoTokens, 0));
            nextStats.undoTokens = undoTokens;
            localStorage.setItem('yamb_undo_tokens', undoTokens);
            const tokenCount = document.getElementById('undo-token-count');
            if (tokenCount) tokenCount.innerText = undoTokens;
        }

        if (Array.isArray(data.unlockedTrophies)) nextStats.unlockedTrophies = data.unlockedTrophies;
        if (Array.isArray(data.unlockedSkins)) nextStats.unlockedSkins = data.unlockedSkins;
        if (Array.isArray(data.unlockedEffects)) nextStats.unlockedEffects = data.unlockedEffects;

        this.stats = { ...this.stats, ...nextStats };
        localStorage.setItem('yamb_stats', JSON.stringify(this.stats));

        if (window.statsManager) {
            window.statsManager.stats = { ...window.statsManager.stats, ...this.stats };
            window.statsManager.saveStats();
        }
        if (window.undoManager && typeof window.undoManager.updateMenuCounts === 'function') {
            window.undoManager.updateMenuCounts();
        }

        const serverGeneralUnlocks = Array.isArray(data.yamb_unlocked) ? data.yamb_unlocked : [];
        const mergedUnlocked = [
            ...new Set([
                ...serverGeneralUnlocks,
                ...(Array.isArray(data.unlockedTrophies) ? data.unlockedTrophies : []),
                ...(Array.isArray(data.unlockedSkins) ? data.unlockedSkins : []),
                ...(Array.isArray(data.unlockedEffects) ? data.unlockedEffects : [])
            ])
        ];

        const freeDefaults = ['default', 'confetti', 'dark', 'light', 'medium', 'winter'];
        freeDefaults.forEach(item => {
            if (!mergedUnlocked.includes(item)) mergedUnlocked.push(item);
        });

        localStorage.setItem('yamb_unlocked', JSON.stringify(mergedUnlocked));
        if (Array.isArray(data.unlockedSkins)) localStorage.setItem('yamb_unlocked_skins', JSON.stringify(data.unlockedSkins));
        if (Array.isArray(data.unlockedEffects)) localStorage.setItem('yamb_unlocked_effects', JSON.stringify(data.unlockedEffects));

        const validThemeIds = this.getValidThemeIds();
        const localThemes = statsAuthoritative ? [] : this.readLocalJson('yamb_unlocked_themes', []);
        const cloudThemes = Array.isArray(data.unlockedThemes) ? data.unlockedThemes : [];
        const skinThemeLeak = (Array.isArray(data.unlockedSkins) ? data.unlockedSkins : []).filter(theme => validThemeIds.includes(theme));
        const generalThemes = serverGeneralUnlocks.filter(theme => validThemeIds.includes(theme));
        const mergedThemes = [...new Set([...localThemes, ...cloudThemes, ...skinThemeLeak, ...generalThemes])]
            .filter(theme => validThemeIds.includes(theme));
        localStorage.setItem('yamb_unlocked_themes', JSON.stringify(mergedThemes));
        this.stats.unlockedThemes = mergedThemes;
        if (window.statsManager) window.statsManager.stats.unlockedThemes = mergedThemes;
        localStorage.setItem('yamb_stats', JSON.stringify(this.stats));

        if (data.shopDiscounts && typeof data.shopDiscounts === 'object') {
            localStorage.setItem(`yamb_shop_discounts_${uid}`, JSON.stringify(data.shopDiscounts));
            if (window.riznicaManager?.shop?.isCurrentAccount()) {
                window.riznicaManager.shop.discountedItems = data.shopDiscounts;
            }
        }

        if (data.shopAdUnlocks && typeof data.shopAdUnlocks === 'object') {
            Object.entries(data.shopAdUnlocks).forEach(([id, entry]) => {
                const itemId = String(id || '').trim();
                if (!itemId) return;
                const progress = Math.max(0, toNumber(entry?.progress, 0));
                const target = Math.max(1, toNumber(entry?.target, 1));
                if (progress > 0 && progress < target && !mergedUnlocked.includes(itemId)) {
                    localStorage.setItem(`yamb_adprogress_${itemId}`, progress);
                } else {
                    localStorage.removeItem(`yamb_adprogress_${itemId}`);
                }
            });
        }

        if (data.activeSkin) {
            const localSkin = localStorage.getItem('yamb_active_skin');
            const hasRecentManualSkinSwitch = Date.now() < this.skinManualSwitchUntil;
            if (!hasRecentManualSkinSwitch || data.activeSkin === localSkin) {
                localStorage.setItem('yamb_active_skin', data.activeSkin);
            }
            if (typeof this.updateDiceVisuals === 'function' && this.features) {
                this.updateDiceVisuals();
            }
            document.querySelectorAll('.daily-glass-die.dice').forEach(element => {
                this.features?.applySkinToElement(element, element.classList.contains('held'));
            });
        }
        if (data.activeEffect) localStorage.setItem('yamb_active_effect', data.activeEffect);
        if (data.activeTheme) this.applySyncedThemeSelection(data.activeTheme);

        const audioSettings = this.resolveSyncedAudioSettings(data);
        if (audioSettings.soundEnabled !== undefined) {
            localStorage.setItem('yamb_sound', audioSettings.soundEnabled);
            if (this.soundMgr) this.soundMgr.enabled = audioSettings.soundEnabled;
            this.soundEnabled = audioSettings.soundEnabled;
        }

        if (audioSettings.vibrationEnabled !== undefined) {
            localStorage.setItem('yamb_vibration', audioSettings.vibrationEnabled);
            this.vibrationEnabled = audioSettings.vibrationEnabled;
        }

        if (audioSettings.musicEnabled !== undefined) {
            const musicEnabled = audioSettings.musicEnabled;
            localStorage.setItem('yamb_music', musicEnabled);
            if (this.soundMgr) this.soundMgr.setMusicEnabled(musicEnabled);
        }

        if (audioSettings.musicVolume !== undefined) {
            localStorage.setItem('yamb_music_volume', audioSettings.musicVolume);
            if (this.soundMgr) this.soundMgr.setMusicVolume(audioSettings.musicVolume);
        }

        if (data.language === 'sr' || data.language === 'en') {
            const currentLanguage = localStorage.getItem('yamb_lang');
            const pendingLanguageSync = localStorage.getItem('yamb_lang_pending_sync');
            const languageChangedAt = parseInt(localStorage.getItem('yamb_lang_changed_at'), 10) || 0;
            const hasRecentLocalLanguageChange = currentLanguage &&
                currentLanguage !== data.language &&
                Date.now() - languageChangedAt < 15000;
            const hasPendingLocalLanguageSync = pendingLanguageSync &&
                pendingLanguageSync === currentLanguage &&
                currentLanguage !== data.language;

            if (!hasRecentLocalLanguageChange && !hasPendingLocalLanguageSync) {
                localStorage.setItem('yamb_lang', data.language);
                if (pendingLanguageSync === data.language) localStorage.removeItem('yamb_lang_pending_sync');
                document.documentElement.lang = data.language;
                if (currentLanguage !== data.language) {
                    if (typeof applyTranslations === 'function') applyTranslations();
                    if (typeof notifyLanguageChange === 'function') notifyLanguageChange(data.language, currentLanguage || 'sr');
                }
            }
        }

        this.updateQuickMenuIcons();

        const today = this.getDailyChallengeDayKey();
        const localDailyKey = 'yamb_last_daily_' + uid;
        const localDailyRaw = localStorage.getItem(localDailyKey);
        const localDaily = this.normalizeDailyChallengeDay(localDailyRaw);
        const localDailyIsToday = this.isDailyChallengeDay(localDailyRaw);
        if (localDailyRaw && localDailyRaw !== localDaily && localDailyIsToday) {
            localStorage.setItem(localDailyKey, localDaily);
        }
        if (data.lastDaily) {
            const incomingLastDaily = this.normalizeDailyChallengeDay(data.lastDaily);
            if (!localDailyIsToday || incomingLastDaily === today) {
                localStorage.setItem(localDailyKey, incomingLastDaily);
            }
        } else if (data.lastDaily !== undefined && !localDailyIsToday) {
            localStorage.removeItem(localDailyKey);
        }

        const localClaimKey = 'yamb_daily_reward_claimed_' + uid;
        const localClaimRaw = localStorage.getItem(localClaimKey);
        const localClaim = this.normalizeDailyChallengeDay(localClaimRaw);
        const localClaimIsToday = this.isDailyChallengeDay(localClaimRaw);
        if (localClaimRaw && localClaimRaw !== localClaim && localClaimIsToday) {
            localStorage.setItem(localClaimKey, localClaim);
        }
        if (data.lastDailyRewardClaimed) {
            const incomingClaim = this.normalizeDailyChallengeDay(data.lastDailyRewardClaimed);
            if (!localClaimIsToday || incomingClaim === today) {
                localStorage.setItem(localClaimKey, incomingClaim);
            }
        } else if (data.lastDailyRewardClaimed !== undefined && !localClaimIsToday) {
            localStorage.removeItem(localClaimKey);
        }

        if (data.h2hAuthoritative === true) {
            this.mergeCloudH2HStats(data.h2hStats);
            const waitingScreen = document.getElementById('waiting-screen');
            if (waitingScreen?.classList.contains('active') && waitingScreen.classList.contains('is-hosting-invite')) {
                this.renderInviteOwnerRival();
            }
        }
        this.mergeCloudLeagueData(uid, data.leagueData, { preferIncoming: true });

        if (typeof updateMainMenuDashboard === 'function') {
            updateMainMenuDashboard();
        }

        window.riznicaManager?.shop?.refreshTreasuryView();
        return true;
    }

    calculatePowerIndex(statsObj, isLocal = false) {
        if (!statsObj || !window.powerIndexCore) return 0;
        let leaguePts;
        if (isLocal && window.kvartalnaLiga) {
            const leagueData = window.kvartalnaLiga.getScores();
            leaguePts = typeof window.powerIndexCore.calculateLeaguePowerPoints === 'function'
                ? window.powerIndexCore.calculateLeaguePowerPoints(leagueData)
                : ((parseInt(leagueData.baselineScore, 10) || 0) + (parseInt(leagueData.quarterlyScore, 10) || 0));
        }

        return window.powerIndexCore.calculatePowerIndex(statsObj, { leaguePts });
    }

    // --- SISTEM PRIJATELJA ---
    waitForSocketConnection(timeoutMs = 8000) {
        if (!this.socket) return Promise.resolve({ ok: false, reason: 'sys_no_conn' });
        if (this.socket.connected) return Promise.resolve({ ok: true });

        return new Promise(resolve => {
            let settled = false;
            const finish = (payload) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                this.socket.off('connect', onConnect);
                this.socket.off('connect_error', onError);
                resolve(payload);
            };
            const onConnect = () => finish({ ok: true });
            const onError = () => finish({ ok: false, reason: 'err_server_conn' });
            const timer = setTimeout(() => finish({ ok: false, reason: 'err_friend_timeout' }), timeoutMs);

            this.socket.once('connect', onConnect);
            this.socket.once('connect_error', onError);
            if (this.socket.disconnected) this.socket.connect();
        });
    }

    async ensureSocketReadyForOnline(timeoutMs = 8000) {
        this.initSocketConnection();

        const ready = await this.waitForSocketConnection(timeoutMs);
        if (!ready.ok) return ready;

        const profileResult = await this.emitPlayerData(false, { timeoutMs: Math.min(timeoutMs, 5000) });
        if (!profileResult || !profileResult.ok) {
            return profileResult || { ok: false, reason: 'auth_failed' };
        }

        return { ok: true, uid: profileResult.uid || this.playerId };
    }

    emitSocketAck(eventName, payload = {}, timeoutMs = 8000) {
        return new Promise(resolve => {
            if (!this.socket || !this.socket.connected) {
                resolve({ ok: false, reason: 'sys_no_conn' });
                return;
            }

            let settled = false;
            const finish = (result) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve(result || { ok: false, reason: 'err_server_conn' });
            };
            const timer = setTimeout(() => finish({ ok: false, reason: 'err_friend_timeout' }), timeoutMs);
            this.socket.emit(eventName, payload, finish);
        });
    }

    async emitFriendAck(eventName, payload = {}, timeoutMs = 8000) {
        if (!this.requireLogin()) return { ok: false, reason: 'auth_required' };
        this.initSocketConnection();

        const ready = await this.waitForSocketConnection(timeoutMs);
        if (!ready.ok) return ready;

        let result = await this.emitSocketAck(eventName, payload, timeoutMs);
        const authReasons = new Set([
            'err_friend_auth_required',
            'auth_required',
            'firebase_token_required',
            'missing_firebase_token',
            'invalid_firebase_token'
        ]);

        if (result && result.ok === false && authReasons.has(result.reason)) {
            const authResult = await this.authenticateSocketIdentity(true);
            if (authResult && authResult.ok) {
                result = await this.emitSocketAck(eventName, payload, timeoutMs);
            }
        }

        return result || { ok: false, reason: 'err_server_conn' };
    }

    escapeJsString(value) {
        return String(value ?? '')
            .replace(/\\/g, '\\\\')
            .replace(/'/g, "\\'")
            .replace(/\r/g, '\\r')
            .replace(/\n/g, '\\n')
            .replace(/\u2028/g, '\\u2028')
            .replace(/\u2029/g, '\\u2029');
    }

    friendAvatarUrl(name, photoUrl) {
        const rawPhoto = String(photoUrl || '');
        if (rawPhoto.length > 5) return rawPhoto;
        return `https://ui-avatars.com/api/?name=${encodeURIComponent(name || 'Igrac')}&background=333&color=E0C995`;
    }

    requestFriendsList() {
        if (this.socket && this.socket.connected) {
            this.socket.emit('get_friends_list');
        }
    }

    async searchAndAddFriend(name = null) {
        if (!this.requireLogin()) return;
        const searchName = name === null
            ? await this.modal.prompt(gt('prompt_search_friend') || "Unesi tačno ime igrača (Google ime) za pretragu:", gt('alert_search_title') || "PRETRAGA")
            : name;
        const query = typeof searchName === 'string' ? searchName.trim() : '';
        if (!query) return;
        const result = await this.emitFriendAck('search_player', query);
        if (!result.ok) {
            this.showServerNotice(result.reason || 'err_server_conn', 'err_title');
            return;
        }
        await this.handleFriendSearchResults(result.results || []);
    }

    async sendFriendRequest(targetId, targetName, targetUid = null, options = {}) {
        const result = await this.emitFriendAck('send_friend_req', { targetId, targetUid, challengerName: this.playerName });
        if (!result.ok) {
            this.showServerNotice(result.reason || 'err_server_conn', 'err_title', options);
            if (result.reason === 'err_friend_request_waiting_on_you') this.requestFriendsList();
            return false;
        }

        const safeTargetName = this.escapeHtml(targetName || getFallbackPlayerName());
        const msgKey = result.status === 'already_pending'
            ? 'friend_req_already_pending'
            : (result.targetOnline ? 'alert_friend_req_sent' : 'friend_req_success');
        const fallbackMsg = result.status === 'already_pending'
            ? "Zahtev za prijateljstvo je već poslat igraču {0}."
            : (result.targetOnline
                ? "Zahtev za prijateljstvo poslat igraču {0}."
                : "Zahtev je poslat! Igrač {0} će ga dobiti sledeći put kada bude na mreži.");
        const msg = (gt(msgKey) || fallbackMsg).replace('{0}', safeTargetName);
        await this.modal.alert(msg, gt('alert_sent_title') || "POSLATO", options);
        this.requestFriendsList();
        return true;
    }

    renderFriendsList(friends, requests = []) {
        const list = document.getElementById('friends-list');
        if (!list) return;
        const previousSearch = list.querySelector('.invite-friend-search-input');
        const previousQuery = previousSearch?.value || '';
        const restoreSearchFocus = document.activeElement === previousSearch;
        const previousSelection = restoreSearchFocus
            ? [previousSearch.selectionStart, previousSearch.selectionEnd]
            : null;

        const safeFriends = Array.isArray(friends) ? friends : [];
        this.friendRequestsSnapshot = Array.isArray(requests) ? requests : [];
        this.friendProfilesByUid = new Map(
            safeFriends
                .filter(friend => friend && friend.uid)
                .map(friend => [String(friend.uid).trim(), friend])
        );
        
        list.className = 'ws-friends-list';

        let html = `
            <div class="friend-card add-new">
                <button type="button" class="invite-friend-add-action" onclick="app.searchAndAddFriend()">
                    <img class="theme-invite-add-icon green-invite-add-icon" data-invite-role="friend" src="${window.themeInviteFriend.asset('friend')}" alt="" aria-hidden="true" decoding="async">
                    <span>${gt('btn_add_friend') || 'DODAJ<br>PRIJATELJA'}</span>
                </button>
                <form class="invite-friend-search-form" role="search" onsubmit="app.searchAndAddFriend(this.querySelector('input').value); return false;">
                    <input class="invite-friend-search-input" type="search" maxlength="60" autocomplete="off" autocapitalize="words" spellcheck="false" placeholder="Ime igrača..." data-lang-placeholder="invite_search_placeholder" aria-label="Pretraži igrača po imenu" data-lang-aria="invite_search_aria">
                    <button class="invite-friend-search-submit" type="submit" aria-label="Pretraži" data-lang-aria="invite_search_submit">
                        <img class="invite-friend-search-icon" data-invite-role="search" src="${window.themeInviteFriend.asset('search')}" alt="" aria-hidden="true" decoding="async">
                    </button>
                </form>
            </div>
        `;

        if (requests && requests.length > 0) {
            requests.forEach(r => {
                const requestName = String(r.name || getFallbackPlayerName());
                const safeName = this.escapeHtml(requestName);
                const safeAvatar = this.escapeHtml(this.friendAvatarUrl(requestName, r.photoUrl));
                const safeUid = this.escapeHtml(this.escapeJsString(r.uid || ''));
                const safeRequestNameJs = this.escapeHtml(this.escapeJsString(requestName));
                const acceptTitle = this.escapeHtml(gt('btn_accept') || 'Prihvati');
                const declineTitle = this.escapeHtml(gt('btn_decline') || 'Odbij');
                html += `
                    <div class="friend-card friend-request-card">
                        <img src="${safeAvatar}" class="friend-card-img">
                        <span class="friend-card-name" title="${safeName}">${safeName}</span>
                        <span class="friend-request-label">${gt('friend_req_new') || 'Novi zahtev'}</span>
                        <div class="friend-request-actions">
                            <button type="button" class="friend-request-accept" onclick="app.resolveFriendRequest('${safeUid}', true, '${safeRequestNameJs}')">${acceptTitle}</button>
                            <button type="button" class="friend-request-decline" onclick="app.resolveFriendRequest('${safeUid}', false, '${safeRequestNameJs}')">${declineTitle}</button>
                        </div>
                    </div>
                `;
            });
        }

        if (friends && friends.length > 0) {
            friends.forEach(f => {
                const pi = (f.pi !== undefined && f.pi !== null && f.pi !== '')
                    ? f.pi
                    : this.calculatePowerIndex(f.stats, false);
                const h2hRecord = f.h2hRecord || {};
                const h2hParts = this.getH2HRecordParts(h2hRecord, f.stats);
                const isOnline = f.isOnline;

                const statusColor = isOnline ? 'var(--success)' : 'var(--danger)';
                const btnDisabled = (!isOnline || !f.socketId) ? 'disabled' : '';
                const btnText = gt('btn_invite_friend') || 'POZOVI';
                const statusText = isOnline ? (gt('ui_online_short') || 'Online') : (gt('btn_offline') || 'OFFLINE');
                const friendName = String(f.name || getFallbackPlayerName());
                const safeName = this.escapeHtml(friendName);
                const safeAvatar = this.escapeHtml(this.friendAvatarUrl(friendName, f.photoUrl));
                const safeSocketId = this.escapeHtml(this.escapeJsString(f.socketId || ''));
                const safeUid = this.escapeHtml(this.escapeJsString(f.uid || ''));
                const safeFriendNameJs = this.escapeHtml(this.escapeJsString(friendName));
                const safePi = this.escapeHtml(pi);
                const safeWlLabel = this.escapeHtml(gt('ws_wl') || 'W/D/L');
                const safePowerLabel = this.escapeHtml(gt('ws_power_plain') || 'Moć');
                const safeWins = this.escapeHtml(h2hParts.wins);
                const safeDraws = this.escapeHtml(h2hParts.draws);
                const safeLosses = this.escapeHtml(h2hParts.losses);
                const recordLabel = (key, fallback) => this.escapeHtml(gt(key) || fallback);

                html += `
                    <div class="friend-card friend-player-card${isOnline ? ' is-online' : ' is-offline'}">
                        <button type="button" class="friend-remove-btn" onclick="app.removeFriend('${safeUid}', '${safeFriendNameJs}')" aria-label="${this.escapeHtml((gt('friend_remove_aria') || 'Ukloni prijatelja {0}').replace('{0}', () => friendName))}" title="${this.escapeHtml(gt('friend_remove') || 'Ukloni prijatelja')}"></button>
                        <img src="${safeAvatar}" class="friend-card-img" style="border: 2px solid ${statusColor};">
                        <span class="friend-card-name" title="${safeName}">${safeName}</span>
                        <div class="friend-card-stats">
                            <div class="easter-friend-records" aria-label="${safeWlLabel}">
                                <div class="easter-friend-record-row easter-friend-power"><span class="invite-power-label"><img class="invite-power-icon" data-invite-role="power" src="${window.themeInviteFriend.asset('power')}" alt="" aria-hidden="true" decoding="async"><span data-lang="ws_power_plain">${safePowerLabel}</span></span><strong>${safePi}</strong></div>
                                <div class="easter-friend-record-row easter-friend-win"><span>${recordLabel('ws_record_win_short', 'POB')}</span><strong>${safeWins}</strong></div>
                                <div class="easter-friend-record-row easter-friend-draw"><span>${recordLabel('ws_record_draw_short', 'NER')}</span><strong>${safeDraws}</strong></div>
                                <div class="easter-friend-record-row easter-friend-loss"><span>${recordLabel('ws_record_loss_short', 'POR')}</span><strong>${safeLosses}</strong></div>
                            </div>
                        </div>
                        <div class="friend-card-actions">
                            <button class="friend-card-btn" ${btnDisabled} onclick="app.inviteFriendToRoom('${safeSocketId}', '${safeUid}', '${safeFriendNameJs}')"><img class="theme-invite-send-icon green-invite-send-icon" data-invite-role="send" src="${window.themeInviteFriend.asset('send')}" alt="" aria-hidden="true" decoding="async"><span>${this.escapeHtml(btnText)}</span></button>
                        </div>
                        <span class="green-friend-presence" aria-label="${this.escapeHtml(statusText)}">${this.escapeHtml(statusText)}</span>
                    </div>
                `;
            });
        }
        if ((!friends || friends.length === 0) && (!requests || requests.length === 0)) {
            html += `
                <div class="easter-invite-empty-state" role="status">
                    <img class="theme-invite-empty-icon green-invite-empty-icon" data-invite-role="empty" src="${window.themeInviteFriend.asset('empty')}" loading="lazy" alt="" aria-hidden="true" decoding="async">
                    <span>${gt('friends_empty') || 'Još nema prijatelja.'}</span>
                </div>
            `;
        }
        list.innerHTML = html;
        window.themeInviteFriend.apply(list);
        const nextSearch = list.querySelector('.invite-friend-search-input');
        if (nextSearch) {
            nextSearch.value = previousQuery;
            if (restoreSearchFocus) {
                nextSearch.focus({ preventScroll: true });
                if (previousSelection[0] !== null && previousSelection[1] !== null) {
                    nextSearch.setSelectionRange(...previousSelection);
                }
            }
        }

        const waitingScreen = document.getElementById('waiting-screen');
        if (waitingScreen?.classList.contains('active') && waitingScreen.classList.contains('is-hosting-invite')) {
            this.renderInviteOwnerRival();
        }
    }

    async removeFriend(targetUid, friendName = '') {
        if (this.friendRemovalPending || !this.requireLogin()) return false;
        const account = localStorage.getItem('yamb_uid') || this.playerId || '';
        const sameAccount = () => account === (localStorage.getItem('yamb_uid') || this.playerId || '');
        const pending = { targetUid };
        this.friendRemovalPending = pending;
        try {
            const name = this.escapeHtml(friendName || getFallbackPlayerName());
            const confirmed = await this.modal.confirm((gt('friend_remove_confirm') || 'Ukloniti {0} iz prijatelja?').replace('{0}', () => name), {
                title: gt('friend_remove') || 'Ukloni prijatelja', okText: gt('friend_remove_action') || 'Ukloni',
                cancelText: gt('modal_btn_cancel') || 'OTKAŽI', contextClass: 'invite-friend'
            });
            if (!confirmed || !sameAccount()) return false;
            const result = await this.emitFriendAck('remove_friend', { targetUid });
            if (!sameAccount()) return false;
            if (!result?.ok || result.recipientUid !== account) {
                this.showServerNotice(result?.reason || 'err_server_conn', 'err_title', { contextClass: 'invite-friend' });
                return false;
            }
            this.friendsListUids = this.friendsListUids.filter(uid => uid !== targetUid);
            this.friendProfilesByUid.delete(targetUid);
            this.renderFriendsList([...this.friendProfilesByUid.values()], this.friendRequestsSnapshot || []);
            this.requestFriendsList();
            if (typeof isOnlinePlayersModalOpen === 'function' && isOnlinePlayersModalOpen()) this.socket.emit('get_online_players_list');
            return true;
        } catch (_) {
            if (sameAccount()) this.showServerNotice('err_server_conn', 'err_title', { contextClass: 'invite-friend' });
            return false;
        } finally { if (this.friendRemovalPending === pending) this.friendRemovalPending = null; }
    }

    async resolveFriendRequest(uid, accepted, friendName = '') {
        const result = await this.emitFriendAck('resolve_friend_req', { challengerUid: uid, accepted: accepted });
        if (!result.ok) {
            this.showServerNotice(result.reason || 'err_server_conn', 'err_title');
            this.requestFriendsList();
            return false;
        }

        const resolvedFriendName = (result.friend && result.friend.name) || friendName || getFallbackPlayerName();
        const safeFriendName = this.escapeHtml(resolvedFriendName);
        const msgKey = accepted ? 'friend_req_accept_success' : 'friend_req_decline_success';
        const fallbackMsg = accepted
            ? "Igrač {0} je sada vaš prijatelj."
            : "Zahtev igrača {0} je odbijen.";
        const msg = (gt(msgKey) || fallbackMsg).replace('{0}', safeFriendName);
        await this.modal.alert(msg, accepted ? (gt('alert_new_friend') || "NOVI PRIJATELJ") : (gt('alert_info') || "OBAVEŠTENJE"));

        this.requestFriendsList();
        return true;
    }

    async handleFriendSearchResults(payload) {
        const results = Array.isArray(payload) ? payload : (payload && Array.isArray(payload.results) ? payload.results : []);
        if (payload && payload.ok === false) {
            this.showServerNotice(payload.reason || 'err_server_conn', 'err_title');
            return;
        }

        if (results.length === 0) {
            this.modal.alert(gt('alert_search_not_found') || "Nije pronađen nijedan igrač sa tim imenom. Pokušajte ponovo.", gt('alert_search_title') || "PRETRAGA");
            return;
        }

        const p = results[0];
        if (this.friendsListUids.includes(p.uid)) {
            this.modal.alert(gt('friend_already_added'), gt('modal_title_info') || "INFO");
            return;
        }

        const safeSearchName = this.escapeHtml(p.name || getFallbackPlayerName());
        const msg = (gt('alert_search_found') || "Pronađen je igrač: {0}. Da li želiš da mu pošalješ zahtev za prijateljstvo?").replace('{0}', safeSearchName);
        const send = await this.modal.confirm(msg);
        if (send) {
            await this.sendFriendRequest(p.socketId, p.name, p.uid);
        }
    }

    async showFriendResolutionNotice(type, name) {
        const safeName = this.escapeHtml(name || getFallbackPlayerName());
        const accepted = type === 'accepted';
        const msg = (gt(accepted ? 'alert_friend_added' : 'alert_friend_declined') || (accepted
            ? "Igrač {0} je sada vaš prijatelj! Možete ga pozvati na partiju iz menija 'Prijatelj'."
            : "Igrač {0} je nažalost odbio vaš zahtev za prijateljstvo.")).replace('{0}', safeName);
        await this.modal.alert(msg, accepted ? (gt('alert_new_friend') || "NOVI PRIJATELJ") : (gt('alert_info') || "OBAVEŠTENJE"));
    }

    async showQueuedFriendNotifications(notifications = []) {
        if (!Array.isArray(notifications) || notifications.length === 0) return;

        for (const note of notifications) {
            await this.showFriendResolutionNotice(note.type, note.fromName || note.name || getFallbackPlayerName());
        }
    }

    async inviteFriendToRoom(friendSocketId, friendUid = '', friendName = '') {
        if (!this.currentHostingRoomId) return;
        if (!this.socket?.connected) {
            this.showServerNotice('sys_no_conn', 'err_title');
            return;
        }
        const payloadHostName = this.playerName + "|||" + this.socket.id;
        const result = await this.emitSocketAck('send_room_invite', {
            targetSocketId: friendSocketId,
            targetUid: friendUid,
            targetName: friendName,
            roomId: this.currentHostingRoomId,
            hostName: payloadHostName
        });
        if (!result.ok) {
            this.showServerNotice(result.reason || 'err_server_conn', 'err_title');
            return;
        }

        const sentText = gt('alert_invite_sent') || "Pozivnica za partiju je poslata prijatelju!";
        const titleText = gt('alert_invite_title') || "POZIVNICA";

        if (typeof window.showNotification === 'function') {
            window.showNotification(titleText, sentText, {
                icon: window.themeInviteFriend.asset('send'),
                className: 'invite-room-toast'
            });
        } else {
            this.modal.alert(sentText, titleText);
        }
    }

    loadHallOfFame() {
        const listEl = document.getElementById('ws-hof-list');
        if (listEl) {
            listEl.innerHTML = `
                <div class="waiting-hof-loading-state">
                    <img class="waiting-hof-state-canonical-icon" data-leaderboard-control="empty-loading" src="${window.themeLeaderboard.asset('empty-loading')}" loading="lazy" alt="" aria-hidden="true" decoding="async">
                    <div class="loader" style="width: 25px; height: 25px; margin: 10px auto;"></div>
                </div>
            `;
        }
        this.waitingHofPeriod = 'weekly';
        this.updateWaitingHofTitle();
        this.stopWaitingHofRotation();
        this.startWaitingHofRotation();
        this.requestWaitingTop3(this.waitingHofPeriod);
    }

    startWaitingHofRotation() {
        this.stopWaitingHofRotation();
        this.waitingHofInterval = setInterval(() => {
            const waitingScreen = document.getElementById('waiting-screen');
            const hofContainer = document.getElementById('ws-hall-of-fame');
            if (!waitingScreen || !waitingScreen.classList.contains('active') || !hofContainer || hofContainer.classList.contains('hidden')) {
                this.stopWaitingHofRotation();
                return;
            }

            const periods = ['weekly', 'monthly', 'all_time'];
            const currentIndex = periods.indexOf(this.waitingHofPeriod);
            this.waitingHofPeriod = periods[(currentIndex + 1) % periods.length];
            this.requestWaitingTop3(this.waitingHofPeriod, true);
        }, 6500);
    }

    stopWaitingHofRotation() {
        if (this.waitingHofInterval) {
            clearInterval(this.waitingHofInterval);
            this.waitingHofInterval = null;
        }
    }

    updateWaitingHofTitle(period = this.waitingHofPeriod) {
        const titleEl = document.getElementById('ws-hof-title');
        if (!titleEl) return;

        const titles = {
            weekly: gt('ws_hof_top3_weekly') || '🏆 Top 3 This Week',
            monthly: gt('ws_hof_top3_monthly') || '🏆 Top 3 This Month',
            all_time: gt('ws_hof_top3_all_time') || '🏆 Top 3 All Time'
        };
        titleEl.innerText = String(titles[period] || titles.weekly).replace(/^[^\p{L}\p{N}]+/u, '').trim();
    }

    refreshWaitingOpponentSearchText() {
        const searchingTextEl = document.querySelector('.waiting-opp-searching-text');
        if (searchingTextEl) searchingTextEl.innerHTML = gt('ws_searching_opp') || 'Finding<br>opponent...';
    }

    requestWaitingTop3(period = 'weekly', animate = false) {
        const listEl = document.getElementById('ws-hof-list');
        const titleEl = document.querySelector('.waiting-hof-title');
        if (animate) {
            if (listEl) listEl.classList.add('is-switching');
            if (titleEl) titleEl.classList.add('is-switching');
        } else {
            this.updateWaitingHofTitle(period);
        }

        this.initSocketConnection();
        const emitRequest = () => {
            this.updateWaitingHofTitle(period);
            if (this.socket && this.socket.connected) {
                this.socket.emit('get_waiting_top3', period);
            }
        };

        if (animate) setTimeout(emitRequest, 320);
        else if (this.socket && this.socket.connected) emitRequest();
        else setTimeout(emitRequest, 500);
    }

    renderHallOfFame(data) {
        const listEl = document.getElementById('ws-hof-list');
        if (!listEl) return;
        const titleEl = document.querySelector('.waiting-hof-title');

        const revealHallOfFame = () => {
            requestAnimationFrame(() => {
                listEl.classList.remove('is-switching');
                if (titleEl) titleEl.classList.remove('is-switching');
            });
        };

        if (!data || data.length === 0) {
            listEl.innerHTML = `
                <div class="waiting-hof-empty-state">
                    <img class="waiting-hof-state-canonical-icon" data-leaderboard-control="empty-loading" src="${window.themeLeaderboard.asset('empty-loading')}" loading="lazy" alt="" aria-hidden="true" decoding="async">
                    <span>${gt('ws_hof_no_results') || 'Još uvek nema rezultata za ovaj period.'}</span>
                </div>
            `;
            revealHallOfFame();
            return;
        }

        let html = '';
        const sec = window.YambSecurity;

        data.sort((a, b) => b.score - a.score).slice(0, 3).forEach((p, index) => {
            const medalAsset = ['gold', 'silver', 'bronze'][index] || '';
            const displayName = String(p.name || p.playerName || getFallbackPlayerName());
            const avatar = p.photoUrl && p.photoUrl.length > 5 
                ? p.photoUrl 
                : `https://ui-avatars.com/api/?name=${encodeURIComponent(displayName)}&background=333&color=E0C995`;
            const fallbackAvatar = `https://ui-avatars.com/api/?name=${encodeURIComponent(displayName)}&background=333&color=E0C995`;
            const safeAvatar = sec ? sec.escapeAttr(sec.safeUrl(avatar, fallbackAvatar)) : avatar;
            const safeName = sec ? sec.escapeHtml(displayName) : displayName;
            const safeScore = Number(p.score || 0).toLocaleString(localStorage.getItem('yamb_lang') === 'en' ? 'en-US' : 'sr-RS');
            const activeTheme = localStorage.getItem('yamb_theme') || 'dark';
            const podiumSrc = getThemeMedalSource('leaderboard', medalAsset, activeTheme);

            html += `
                <div class="waiting-hof-entry waiting-hof-entry--${medalAsset}">
                    <div class="waiting-hof-person">
                        <span class="waiting-podium-mark">
                            <img class="waiting-podium-medal" src="${podiumSrc}" alt="" aria-hidden="true" decoding="async">
                            <span class="waiting-podium-rank-number">${index + 1}</span>
                        </span>
                        <img class="waiting-hof-avatar" src="${safeAvatar}" alt="" aria-hidden="true" decoding="async">
                        <span class="waiting-hof-name">${safeName}</span>
                    </div>
                    <strong class="waiting-hof-score">${safeScore}</strong>
                </div>
            `;
        });

        listEl.innerHTML = html;
        revealHallOfFame();
    }

    // --- SPECTATE FUNKCIJA ---
    isCurrentRoomPayload(data) {
        const payloadRoomId = data && data.roomId !== undefined ? String(data.roomId || '') : '';
        return !payloadRoomId || !this.roomId || payloadRoomId === String(this.roomId);
    }

    hasSpectateScoreboard() {
        const tableCount = document.querySelectorAll('#tables-container .player-table').length;
        return Array.isArray(this.players) &&
            this.players.length > 0 &&
            Array.isArray(this.allScores) &&
            this.allScores.length >= this.players.length &&
            tableCount >= this.players.length;
    }

    requestSpectateStateSync(options = {}) {
        if (!this.socket || !this.roomId || !this.isSpectator) return;

        const attempts = Math.max(1, Number(options.attempts) || 1);
        const delayMs = Math.max(250, Number(options.delayMs) || 800);

        if (this.spectateSyncRetryTimer) {
            clearTimeout(this.spectateSyncRetryTimer);
            this.spectateSyncRetryTimer = null;
        }

        this.spectateSyncRetryAttempts = 0;

        const sendRequest = () => {
            if (!this.socket || !this.roomId || !this.isSpectator || this.hasSpectateScoreboard()) {
                this.spectateSyncRetryTimer = null;
                return;
            }

            this.socket.emit('request_state_sync', {
                roomId: this.roomId,
                spectator: true
            });

            this.spectateSyncRetryAttempts++;
            if (this.spectateSyncRetryAttempts < attempts) {
                this.spectateSyncRetryTimer = setTimeout(sendRequest, delayMs);
            } else {
                this.spectateSyncRetryTimer = null;
            }
        };

        sendRequest();
    }

    async spectateGame(target, options = {}) {
        if (!this.requireLogin()) return;

        if (this.gameActive && this.onlineMode && !this.isSpectator) {
            this.showServerNotice('err_spectate_already_in_game', 'modal_title_info', options);
            return;
        }

        const ready = await this.ensureSocketReadyForOnline(8000);
        if (!ready.ok) {
            const reason = ready.reason === 'err_friend_timeout' ? 'err_spectate_open_failed' : ready.reason;
            this.showServerNotice(reason || 'sys_no_conn', 'err_title', options);
            return;
        }
        if (this.gameActive && this.onlineMode && !this.isSpectator) {
            this.showServerNotice('err_spectate_already_in_game', 'modal_title_info', options);
            return;
        }

        if (typeof window.closeOnlinePlayersModal === 'function') {
            window.closeOnlinePlayersModal();
        } else {
            const overlay = document.getElementById('online-players-overlay');
            if (overlay) overlay.style.display = 'none';
        }

        let reopenOnlinePlayersListScheduled = false;
        const reopenOnlinePlayersList = () => {
            if (reopenOnlinePlayersListScheduled) return;
            reopenOnlinePlayersListScheduled = true;
            if (typeof window.openOnlinePlayersModal === 'function') {
                setTimeout(() => window.openOnlinePlayersModal(), 250);
            }
        };

        this.setupSocketListeners(this.playerName);
        const socket = this.socket;

        const doSpectate = () => {
            let settled = false;
            let spectateErrorHandled = false;
            const finish = () => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                socket.off('spectate_started', finish);
                socket.off('online_room_resume_available', finish);
                socket.off('error_msg', finishOnSpectateError);
            };
            const finishOnSpectateError = (msgKey) => {
                if (String(msgKey || '').includes('spectate')) {
                    spectateErrorHandled = true;
                    finish();
                    reopenOnlinePlayersList();
                }
            };
            const timer = setTimeout(() => {
                if (settled) return;
                finish();
                this.showServerNotice('err_spectate_open_failed', 'modal_title_info', options);
                reopenOnlinePlayersList();
            }, 8000);

            socket.once('spectate_started', finish);
            socket.once('online_room_resume_available', finish);
            socket.on('error_msg', finishOnSpectateError);
            socket.emit('request_spectate', target, (result = {}) => {
                if (result && result.ok === false) {
                    finish();
                    if (!spectateErrorHandled) {
                        this.showServerNotice(result.reason || 'err_spectate_not_in_game', 'err_title', options);
                    }
                    reopenOnlinePlayersList();
                    console.warn(`Gledanje partije odbijeno: ${result.reason || 'unknown_error'}`);
                } else if (result && result.ok) {
                    finish();
                }
            });
        };

        if (socket && socket.connected) {
            doSpectate();
        } else {
            this.showServerNotice('sys_no_conn', 'err_title', options);
            reopenOnlinePlayersList();
        }
    }

    // --- PROXY ZA GLOBAL CHAT ---
    async openGlobalChat(options = {}) {
        if (!this.requireLogin()) return;
        this.reportMonitorRoomVisit('globalChat');
        const assetsReady = this.prepareThemeRoomAssets('globalChat');

        if (!options.skipRoomIntro && this.shouldPlayThemedRoomIntro('globalChat')) {
            this.playEasterRoomIntro('globalChat', () => this.openGlobalChat({ skipRoomIntro: true }));
            return;
        }

        await assetsReady;
        if (this.globalChat) await this.globalChat.open();
    }

    openOnlinePlayers(options = {}) {
        if (!this.requireLogin()) return;
        this.reportMonitorRoomVisit('onlinePlayers');

        if (!options.skipRoomIntro && this.shouldPlayThemedRoomIntro('onlinePlayers')) {
            this.playEasterRoomIntro('onlinePlayers', () => this.openOnlinePlayers({ skipRoomIntro: true }));
            return;
        }

        if (typeof window.openOnlinePlayersModal === 'function') {
            window.openOnlinePlayersModal();
        }
    }

    async closeGlobalChat(skipAd = false) {
        if (this.globalChat) await this.globalChat.close(skipAd);
    }

    getConnectionDiagnosticSnapshot() {
        const connection = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
        return {
            onlineAtDisconnect: navigator.onLine,
            connectionType: String(connection?.effectiveType || connection?.type || '').substring(0, 32)
        };
    }

    reportCurrentConnectionDiagnosticSnapshot() {
        if (!this.socket || !this.socket.connected) return;
        this.socket.emit('connection_diagnostic_snapshot', this.getConnectionDiagnosticSnapshot());
    }

    bindConnectionDiagnosticListeners() {
        if (this.connectionDiagnosticListenersBound) return;
        this.connectionDiagnosticListenersBound = true;

        const report = () => this.reportCurrentConnectionDiagnosticSnapshot();
        window.addEventListener('online', report);
        window.addEventListener('offline', report);
        const connection = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
        if (connection && typeof connection.addEventListener === 'function') {
            connection.addEventListener('change', report);
        }
    }

    reportRecoveredConnectionDiagnostic() {
        const diagnostic = this.pendingConnectionDiagnostic;
        if (!diagnostic || !this.socket || !this.socket.connected) return;

        const connection = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
        this.socket.emit('connection_diagnostic', {
            disconnectReason: String(diagnostic.reason || '').substring(0, 120),
            onlineAtDisconnect: diagnostic.onlineAtDisconnect === true,
            connectionType: diagnostic.connectionType || '',
            reconnectTransport: String(this.socket.io?.engine?.transport?.name || connection?.effectiveType || connection?.type || '').substring(0, 32)
        });
        this.pendingConnectionDiagnostic = null;
    }

    initSocketConnection() {
        if (this.socket) {
            if (this.socket.disconnected) { 
                console.log("♻️ Osvežavam prekinutu socket konekciju...");
                this.socket.connect();
            }
            return; 
        }

        try {
            if (typeof io !== 'undefined') {
                const connectionUrl = (typeof SERVER_URL !== 'undefined') ? SERVER_URL : window.location.origin;
                
                console.log("🔌 Povezujem se prvi put na:", connectionUrl);

                this.socket = io(connectionUrl, {
                    auth: { boardReady: 1 },
                    // WebSocket ostaje prvi izbor zbog odziva u duelima. Ako ga
                    // mreža korisnika blokira, Socket.IO 4.8 prelazi na polling
                    // i kasnije se automatski nadograđuje kada WebSocket postane dostupan.
                    transports: ['websocket', 'polling'],
                    tryAllTransports: true,
                    upgrade: true,
                    reconnection: true,
                    // Kratki prekidi na 4G/5G mrezi treba da se oporave pre nego sto
                    // korisnik primeti zastoj. Ogranicen maksimum drzi sve pokusaje
                    // unutar serverskog reconnect grace perioda od 30 sekundi.
                    reconnectionAttempts: 30,
                    reconnectionDelay: 250,
                    reconnectionDelayMax: 1500,
                    randomizationFactor: 0.25,
                    timeout: 20000,
                    autoConnect: true
                });
                // Friend invitations must also arrive in a freshly opened main menu.
                this.socket.on('account_deletion_started', data => window.yambAccountPrivacy?.handleStarted(data));
                this.socket.on('previous_quarter_winner_data', data => this.receiveQuarterWinner(data));
                this.socket.on('admob_reward_verified', () => window.adMobGlobal?.scheduleEconomyRecovery?.({ discover: true }));
                window.playerMailbox?.bindSocket(this.socket);
                this.setupRoomInviteListeners();
                this.bindConnectionDiagnosticListeners();

                this.socket.on('connect', async () => {
                    console.log("✅ Socket povezan! ID:", this.socket.id);
                    this.socketVerifiedUid = null;
                    if (this.clientInviteBusy) {
                        this.setInviteBusyState(true, this.clientInviteBusyReason || 'client_busy');
                    }
                    this.reportCurrentConnectionDiagnosticSnapshot();
                    
                    if (!this.playerId) return;

                    this.checkQuarterWinner();
                    const identityResult = await this.authenticateSocketIdentity();
                    if (identityResult?.ok && this.soloFinishMatchId
                        && document.getElementById('game-over-screen')?.classList.contains('active')) {
                        void this.refreshSoloFinishPowerIndex(this.soloFinishMatchId);
                    }
                    this.reportRecoveredConnectionDiagnostic();
                    const pendingMatchSync = await this.syncPendingMatchResults();
                    
                    const now = new Date();
                    const leaguePeriod = window.kvartalnaLiga && typeof window.kvartalnaLiga.getCurrentQuarterInfo === 'function'
                        ? window.kvartalnaLiga.getCurrentQuarterInfo()
                        : { currentYear: now.getFullYear(), currentQuarter: Math.floor(now.getMonth() / 3) + 1 };
                    let currentQuarter = leaguePeriod.currentQuarter;
                    let prevQuarter = currentQuarter - 1;
                    let prevYear = leaguePeriod.currentYear;
                    
                    if (prevQuarter === 0) {
                        prevQuarter = 4;
                        prevYear -= 1;
                    }

                    const pendingReward = localStorage.getItem('yamb_pending_quarter_check');
                    if (pendingReward) {
                        try {
                            const parsedReward = JSON.parse(pendingReward);
                            this.socket.emit('check_quarter_reward', {
                                year: parsedReward.year,
                                quarter: parsedReward.quarter,
                                playerId: this.playerId
                            }, (result = {}) => {
                                if (result.ok) {
                                    localStorage.removeItem('yamb_pending_quarter_check');
                                } else if (result.permanent) {
                                    console.warn("Kvartalna nagrada trajno odbijena:", result.reason || 'unknown');
                                    localStorage.removeItem('yamb_pending_quarter_check');
                                } else {
                                    console.warn("Kvartalna nagrada nije potvrđena, pokušaću ponovo pri sledećoj konekciji:", result.reason || 'unknown');
                                    if (result.reason === 'quarter_settling' && Number(result.retryAfterMs) > 0) {
                                        clearTimeout(this.quarterRewardRetryTimer);
                                        this.quarterRewardRetryTimer = setTimeout(() => {
                                            if (this.socket && this.socket.connected) {
                                                this.socket.emit('check_quarter_reward', {
                                                    year: parsedReward.year,
                                                    quarter: parsedReward.quarter,
                                                    playerId: this.playerId
                                                });
                                            }
                                        }, Math.min(Number(result.retryAfterMs) + 1000, 24 * 60 * 60 * 1000));
                                    }
                                }
                            });
                        } catch(e) { console.error("Greška pri čitanju pending nagrade:", e); }
                    }

                    const automaticRewardKey = `yamb_quarter_reward_checked_${this.playerId}_${prevYear}_Q${prevQuarter}`;
                    if (!localStorage.getItem(automaticRewardKey)) {
                        const checkPreviousQuarterReward = () => {
                            if (!this.socket || !this.socket.connected) return;
                            this.socket.emit('check_quarter_reward', {
                                year: prevYear,
                                quarter: prevQuarter,
                                playerId: this.playerId
                            }, (result = {}) => {
                                if (result.ok || result.permanent) {
                                    localStorage.setItem(automaticRewardKey, 'true');
                                    return;
                                }
                                if (result.reason === 'quarter_settling' && Number(result.retryAfterMs) > 0) {
                                    clearTimeout(this.automaticQuarterRewardRetryTimer);
                                    this.automaticQuarterRewardRetryTimer = setTimeout(
                                        checkPreviousQuarterReward,
                                        Math.min(Number(result.retryAfterMs) + 1000, 24 * 60 * 60 * 1000)
                                    );
                                }
                            });
                        };
                        checkPreviousQuarterReward();
                    }

                    if (this.gameActive && this.onlineMode && !this.isSpectator) {
                        console.log("🔄 Rekonekcija detektovana, tražim stanje table od protivnika...");
                        this.socket.emit('request_state_sync', { roomId: this.roomId });
                    } else if (this.gameActive && !this.onlineMode) {
                        await this.emitLocalGameSessionStart();
                    }
                    
                    const authResult = await this.emitPlayerData();

                    if (authResult && authResult.ok && pendingMatchSync && pendingMatchSync.remaining > 0) {
                        await this.syncPendingMatchResults({
                            profileMayIncludeResult: pendingMatchSync.profileNotFound === true
                        });
                    }

                    if(document.getElementById('wait-msg')) document.getElementById('wait-msg').innerText = gt('hs_loading');
                    if (authResult && authResult.ok && this.topListManager) {
                        await this.topListManager.syncOfflineScores();
                    }
                    if (authResult && authResult.ok) {
                        await window.adMobGlobal?.recoverPendingEconomyClaims?.();
                        await this.recoverPendingGameRewards();
                    }
                    
                    const params = new URLSearchParams(window.location.search);
                    if (params.get('room') && !this.gameActive) { this.checkForInvite(); }
                });

                this.socket.on('users_count', (count) => {
                    this.onlineUsersCount = count;
                    this.updateOnlineCounterUI();
                });

                this.socket.on('disconnect', (reason = '') => {
                    if (this.quarterWinnerCheck?.awaitingResponse) {
                        this.quarterWinnerCheck.awaitingResponse = false;
                        this.quarterWinnerCheck.nextCheckAt = 0;
                    }
                    this.pendingConnectionDiagnostic = {
                        reason: String(reason || '').substring(0, 120),
                        ...this.getConnectionDiagnosticSnapshot(),
                        disconnectedAt: Date.now()
                    };
                    this.socketVerifiedUid = null;
                    this.authRetryInProgress = false;
                    this.onlineRollPending = false;
                });

                this.socket.on('auth_required', (result = {}) => {
                    this.handleAuthRequired(result);
                });

                this.socket.on('sync_unavailable', (result = {}) => {
                    console.warn(`Cloud sync nije dostupan: ${result.reason || 'unknown_error'}`);
                });

                if (this.globalChat) {
                    this.globalChat.bindSocket(this.socket);
                }

                this.socket.on('incoming_challenge', async (data) => {
                    const { challengerId, challengerName, challengeId, expiresAt } = data;
                    const socketAtPrompt = this.socket;
                    const socketIdAtPrompt = socketAtPrompt ? socketAtPrompt.id : '';

                    if (this.isDoNotDisturbActive()) {
                        this.socket.emit('challenge_response', {
                            challengerId: challengerId,
                            challengeId: challengeId,
                            accepted: false,
                            busy: true
                        });
                        return;
                    }

                    const safeChallengerName = this.escapeHtml(challengerName || getFallbackPlayerName());
                    let text = gt('duel_incoming');
                    if(text === 'duel_incoming') text = `Igrač {0} vas izaziva na duel! Prihvatate?`;

                    const accepted = await this.modal.confirm(text.replace('{0}', safeChallengerName), {
                        title: gt('duel_title') || "IZAZOV",
                        okText: gt('btn_accept') || "Prihvati",
                        cancelText: gt('btn_decline') || "Odbij"
                    });
                    if (!socketAtPrompt || socketAtPrompt !== this.socket || !socketAtPrompt.connected || socketAtPrompt.id !== socketIdAtPrompt) {
                        if (accepted) {
                            this.modal.alert(gt('duel_expired') || 'Istekao je rok za odgovor na duel izazov. Nema pobede ni kazne.', gt('modal_title_info') || "INFO");
                        }
                        return;
                    }

                    if (this.isDoNotDisturbActive()) {
                        socketAtPrompt.emit('challenge_response', {
                            challengerId, challengeId, accepted: false, busy: true
                        });
                        return;
                    }

                    if (accepted && expiresAt && Date.now() > expiresAt) {
                        this.setInviteBusyState(false);
                        this.modal.alert(gt('duel_expired') || 'Istekao je rok za odgovor na duel izazov. Nema pobede ni kazne.', gt('modal_title_info') || "INFO");
                        return;
                    }

                    if (accepted) {
                        this.setupSocketListeners(this.playerName || getFallbackPlayerName());
                    }

                    this.socket.emit('challenge_response', {
                        challengerId: challengerId,
                        challengeId: challengeId,
                        accepted: accepted
                    });
                    if (!accepted) {
                        this.setInviteBusyState(false);
                    }
                });

                this.socket.on('challenge_declined', (data) => {
                    const customModal = document.getElementById('custom-modal-overlay');
                    if (customModal) customModal.style.display = 'none';

                    setTimeout(() => {
                        let text = data.message || gt('duel_declined');
                        if (text === 'duel_declined') text = "Igrač je nažalost odbio vaš izazov.";
                        this.modal.alert(text, gt('modal_title_info') || "INFO");
                    }, 50);
                });

                this.socket.on('challenge_expired', (data = {}) => {
                    const customModal = document.getElementById('custom-modal-overlay');
                    if (customModal) customModal.style.display = 'none';

                    setTimeout(() => {
                        const text = data.message || gt('duel_expired') || 'Istekao je rok za odgovor na duel izazov. Nema pobede ni kazne.';
                        this.modal.alert(text, gt('modal_title_info') || "INFO");
                    }, 50);
                });

                this.socket.on('online_room_resume_available', async (data = {}) => {
                    const roomId = data.roomId;
                    if (!roomId) return;

                    if (!this.isOnlineRecoveryEventRelevant(roomId)) {
                        console.log("ℹ️ Ignorišem recovery stare sobe ili recovery tokom druge aktivne igre:", roomId);
                        return;
                    }

                    if (this.gameActive) {
                        localStorage.setItem('yamb_active_online_room', roomId);
                        this.requestOnlineStateSync(roomId);
                        return;
                    }

                    const rewardReady = await this.claimPendingRewardBeforeExternalNavigation();
                    if (!rewardReady) return;

                    localStorage.setItem('yamb_active_online_room', roomId);

                    if (typeof window.closeOnlinePlayersModal === 'function') {
                        window.closeOnlinePlayersModal();
                    }

                    const customModal = document.getElementById('custom-modal-overlay');
                    if (customModal) customModal.style.display = 'none';

                    this.resumeOnlineGame(roomId, { directDuel: !!data.directDuel });
                });

                this.socket.on('global_highscores_data', (data) => {
                    if (this.topListManager) this.topListManager.handleGlobalPage(data);
                });
                
                this.socket.on('error_msg', (msgKey) => {
                    if (this.globalChat && this.globalChat.handleError && this.globalChat.handleError(msgKey)) {
                        return;
                    }

                    let finalMsg = msgKey;
                    if (typeof t === 'function' && t(msgKey) !== msgKey) {
                        finalMsg = gt(msgKey);
                    }
                    const waitingScreen = document.getElementById('waiting-screen');
                    const shouldExitRandomWaiting = waitingScreen
                        && waitingScreen.classList.contains('active')
                        && waitingScreen.classList.contains('is-random-online')
                        && ['err_matchmaking_busy', 'err_player_busy'].includes(String(msgKey || ''));
                    const finishErrorNotice = () => {
                        if (finalMsg.includes('Već ste preuzeli') || finalMsg.includes('dnevnu nagradu')) {
                            const uid = localStorage.getItem('yamb_uid');
                            localStorage.setItem('yamb_last_daily_' + uid, this.getDailyChallengeDayKey());
                            this.showMainMenu();
                            return;
                        }
                        if (shouldExitRandomWaiting) this.cancelOnline();
                    };
                    if (this.modal) {
                        this.modal.alert(finalMsg, gt('err_title') || gt('modal_title_info') || "INFO").then(finishErrorNotice);
                    } else {
                        finishErrorNotice();
                    }
                });

                this.socket.on('sync_local_stats', (data) => {
                    if (data?.recipientUid && data.recipientUid !== localStorage.getItem('yamb_uid')) return;
                    window.yambReferrals?.acknowledge(data);
                    this.applyCloudProfileSync(data);
                });

                this.socket.on('tourney_prize_awarded', data => {
                    this.queueTournamentPrizeNotice(data);
                    if (typeof updateMainMenuDashboard === 'function') {
                        updateMainMenuDashboard();
                    }
                });
                this.socket.on('tourney_pending_prizes', ({ recipientUid, prizes } = {}) => {
                    if (Array.isArray(prizes)) {
                        prizes.forEach(prize => this.queueTournamentPrizeNotice({ ...prize, recipientUid }));
                    }
                });

                this.socket.on('connect_error', (err) => {
                    console.warn("Socket connection error:", err);
                    if (window.yambMaintenance?.handleSocketError?.(err)) return;
                });
            }
        } catch (e) { console.error("Greška pri inicijalizaciji socketa:", e); }
    }

    async authenticateSocketIdentity(forceRefresh = false) {
        if (!this.socket || !this.socket.connected) return { ok: false, reason: 'socket_disconnected' };
        const uid = getPlayerId() || this.playerId;
        if (!uid) return { ok: false, reason: 'not_logged_in' };
        const socket = this.socket;
        const connectionId = socket.id;
        const sessionVersion = Number(window.yambAuthSessionVersion) || 0;
        const isCurrent = () => this.socket === socket && socket.connected && socket.id === connectionId &&
            getPlayerId() === uid && (Number(window.yambAuthSessionVersion) || 0) === sessionVersion &&
            !window.yambAccountDeletionInProgress;
        localStorage.setItem('yamb_uid', uid);
        this.playerId = uid;
        if (this.socketVerifiedUid === uid && !forceRefresh) {
            return { ok: true, uid: this.socketVerifiedUid };
        }

        const tokenProvider = window.getYambFirebaseIdToken;
        if (typeof tokenProvider !== 'function') return { ok: false, reason: 'token_provider_missing' };

        const token = await tokenProvider(forceRefresh, {
            attempts: forceRefresh ? 8 : 4,
            delayMs: 400
        });
        if (!isCurrent()) return { ok: false, reason: 'account_changed' };
        if (!token) return { ok: false, reason: 'missing_firebase_token' };

        const appCheckToken = window.yambAppCheck?.getToken
            ? await window.yambAppCheck.getToken(forceRefresh)
            : '';
        if (!isCurrent()) return { ok: false, reason: 'account_changed' };

        return new Promise((resolve) => {
            let settled = false;
            const timer = setTimeout(() => {
                if (settled) return;
                settled = true;
                resolve({ ok: false, reason: 'auth_timeout' });
            }, 8000);

            this.socket.emit('auth_firebase_token', { token, appCheckToken }, (result) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                if (!isCurrent() || (result?.ok && result.uid !== uid)) {
                    resolve({ ok: false, reason: 'account_changed' });
                    return;
                }
                if (result && result.ok) {
                    this.socketVerifiedUid = result.uid;
                    this.playerId = result.uid;
                    localStorage.setItem('yamb_uid', result.uid);
                    queueMicrotask(() => window.playerMailbox?.refresh());
                } else {
                    console.warn(`Server nije verifikovao Firebase identitet: ${result?.reason || 'unknown_error'}`);
                }
                resolve(result || { ok: false, reason: 'empty_auth_response' });
            });
        });
    }

    async requestOnlineStateSync(roomId = this.roomId) {
        const targetRoomId = roomId || this.roomId;
        if (!targetRoomId || !this.socket) return { ok: false, reason: 'missing_room' };

        const sendSync = async () => {
            if (!this.socket || !this.socket.connected) return { ok: false, reason: 'socket_disconnected' };

            const authResult = await this.authenticateSocketIdentity();
            if (!authResult || !authResult.ok) {
                console.warn(`Ne tražim sync online sobe dok identitet nije potvrđen: ${authResult?.reason || 'unknown_error'}`);
                return authResult || { ok: false, reason: 'auth_failed' };
            }

            this.socket.emit('request_state_sync', { roomId: targetRoomId });
            return { ok: true };
        };

        if (this.socket.connected) return sendSync();

        return new Promise(resolve => {
            let settled = false;
            const finish = (result) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                this.socket.off('connect', onConnect);
                this.socket.off('connect_error', onError);
                resolve(result || { ok: false, reason: 'err_server_conn' });
            };
            const onConnect = () => {
                sendSync()
                    .then(finish)
                    .catch(err => {
                        console.warn("Greška pri sync-u online sobe posle rekonekcije:", err);
                        finish({ ok: false, reason: 'err_server_conn' });
                    });
            };
            const onError = () => finish({ ok: false, reason: 'err_server_conn' });
            const timer = setTimeout(() => finish({ ok: false, reason: 'sync_timeout' }), 8000);

            this.socket.once('connect', onConnect);
            this.socket.once('connect_error', onError);
            if (this.socket.disconnected) this.socket.connect();
        });
    }

    async handleAuthRequired(result = {}) {
        if (!this.socket || !this.socket.connected) return;
        if (!getPlayerId()) return;
        if (this.authRetryInProgress) return;

        const retryableReasons = new Set([
            'auth_required',
            'firebase_token_required',
            'missing_firebase_token',
            'invalid_firebase_token'
        ]);
        const reason = result.reason || 'auth_required';
        if (!retryableReasons.has(reason)) return;

        this.authRetryInProgress = true;
        this.socketVerifiedUid = null;

        try {
            const authResult = await this.authenticateSocketIdentity(true);
            if (authResult && authResult.ok) {
                await this.emitPlayerData(false);
            } else {
                console.warn(`Ponovna Firebase verifikacija nije uspela: ${authResult?.reason || 'unknown_error'}`);
            }
        } finally {
            this.authRetryInProgress = false;
        }
    }

    requestProfileSync(event, data = {}, timeoutMs = 4000) {
        return new Promise(resolve => {
            if (!this.socket || !this.socket.connected) {
                resolve({ ok: false, reason: 'socket_disconnected' });
                return;
            }
            const socket = this.socket;
            const uid = getPlayerId();
            const connectionId = socket.id;
            const sessionVersion = Number(window.yambAuthSessionVersion) || 0;
            if (!uid) {
                resolve({ ok: false, reason: 'not_logged_in' });
                return;
            }

            let settled = false;
            const finish = (result) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                socket.off('disconnect', onDisconnect);
                resolve(result);
            };
            const onDisconnect = () => finish({ ok: false, reason: 'socket_disconnected' });
            const timer = setTimeout(() => finish({ ok: false, reason: 'profile_sync_timeout' }), timeoutMs);

            socket.once('disconnect', onDisconnect);
            socket.emit(event, data, (result = {}) => {
                if (settled) return;
                if (this.socket !== socket || !socket.connected || socket.id !== connectionId ||
                    getPlayerId() !== uid || (Number(window.yambAuthSessionVersion) || 0) !== sessionVersion ||
                    window.yambAccountDeletionInProgress) {
                    finish({ ok: false, reason: 'account_changed' });
                } else if (!result || typeof result !== 'object') {
                    finish({ ok: false, reason: 'invalid_profile_response' });
                } else if (!result.ok) {
                    finish({ ok: false, reason: result.reason || 'profile_sync_failed' });
                } else if (result.uid !== uid || result.cloudStats?.recipientUid !== uid ||
                    result.cloudStats.statsAuthoritative !== true) {
                    finish({ ok: false, reason: 'invalid_profile_response' });
                } else {
                    finish(result);
                }
            });
        });
    }

    hasMeaningfulLocalProfile() {
        const stats = this.readLocalJson('yamb_stats', {}) || {};
        const numericFields = [
            'games',
            'totalGames',
            'wins',
            'losses',
            'highscore',
            'totalScoreSum',
            'maxWinStreak',
            'tournamentWins',
            'penaltyPoints',
            'balance'
        ];
        const hasStats = numericFields.some(field => Math.max(0, Number(stats[field]) || 0) > 0);
        const hasBalance = (parseInt(localStorage.getItem('yamb_dukati'), 10) || 0) > 0;
        const hasUndoTokens = (parseInt(localStorage.getItem('yamb_undo_tokens'), 10) || 0) > 0;
        const h2hStats = this.readLocalJson('yamb_h2h_stats', {}) || {};
        const hasH2H = Object.keys(h2hStats).length > 0;

        const uid = localStorage.getItem('yamb_uid') || this.playerId || '';
        const leagueData = uid ? (this.readLocalJson('yamb_quarter_data_' + uid, {}) || {}) : {};
        const hasLeague = Math.max(0, Number(leagueData.baselineScore) || 0) > 0 ||
            Math.max(0, Number(leagueData.quarterlyScore) || 0) > 0;

        const freeUnlocks = new Set(['default', 'confetti', 'dark', 'light', 'medium', 'winter']);
        const unlockSources = [
            this.readLocalJson('yamb_unlocked', []) || [],
            this.readLocalJson('yamb_unlocked_skins', []) || [],
            this.readLocalJson('yamb_unlocked_effects', []) || [],
            this.readLocalJson('yamb_unlocked_themes', []) || [],
            Array.isArray(stats.unlockedTrophies) ? stats.unlockedTrophies : [],
            Array.isArray(stats.unlockedSkins) ? stats.unlockedSkins : [],
            Array.isArray(stats.unlockedEffects) ? stats.unlockedEffects : []
        ];
        const hasEarnedUnlock = unlockSources.some(items =>
            Array.isArray(items) && items.some(item => item && !freeUnlocks.has(item))
        );

        return hasStats || hasBalance || hasUndoTokens || hasH2H || hasLeague || hasEarnedUnlock;
    }

    shouldRestoreCloudBeforeProfilePush() {
        if (!getPlayerId() && !this.playerId) return false;
        if (this.gameActive) return false;
        return localStorage.getItem('yamb_force_cloud_restore_next_login') === 'true' ||
            !this.hasMeaningfulLocalProfile();
    }

    async pullCloudProfile(options = {}) {
        if (!this.socket || !this.socket.connected) return { ok: false, reason: 'socket_disconnected' };
        const uid = getPlayerId();
        const sessionVersion = Number(window.yambAuthSessionVersion) || 0;
        const isCurrent = () => getPlayerId() === uid &&
            (Number(window.yambAuthSessionVersion) || 0) === sessionVersion;

        const authResult = await this.authenticateSocketIdentity(!!options.forceRefresh);
        if (!isCurrent() || (authResult?.ok && authResult.uid !== uid)) return { ok: false, reason: 'account_changed' };
        if (!authResult || !authResult.ok) {
            return { ok: false, reason: authResult?.reason || 'auth_failed' };
        }

        const result = await this.requestProfileSync('request_profile_sync', {}, options.timeoutMs || 4000);
        if (!isCurrent()) return { ok: false, reason: 'account_changed' };
        if (result.ok) this.applyCloudProfileSync(result.cloudStats);
        return result;
    }

    async emitPlayerData(forceRefreshAuth = false, options = {}) {
        if (!this.socket || !this.socket.connected) return { ok: false, reason: 'socket_disconnected' };
        const requestUid = getPlayerId();
        const sessionVersion = Number(window.yambAuthSessionVersion) || 0;
        const isCurrent = () => getPlayerId() === requestUid &&
            (Number(window.yambAuthSessionVersion) || 0) === sessionVersion;

        const shouldRestore = options.preferCloudRestore || this.shouldRestoreCloudBeforeProfilePush();
        let restoreResult = null;
        if (shouldRestore) {
            restoreResult = await this.pullCloudProfile({
                forceRefresh: forceRefreshAuth,
                timeoutMs: options.timeoutMs || 4000
            });
            if (!isCurrent()) return { ok: false, reason: 'account_changed' };

            if ((!restoreResult || !restoreResult.ok) &&
                restoreResult?.reason !== 'profile_not_found' &&
                !this.hasMeaningfulLocalProfile()) {
                console.warn(`Cloud restore nije potvrđen (${restoreResult?.reason || 'no_restore_result'}). Blokiram slanje praznog lokalnog profila.`);
                return {
                    ok: false,
                    reason: restoreResult?.reason || 'cloud_restore_required',
                    blockedEmptyProfilePush: true
                };
            }
        }

        const authResult = await this.authenticateSocketIdentity(forceRefreshAuth);
        if (!isCurrent()) return { ok: false, reason: 'account_changed' };
        if (!authResult || !authResult.ok) {
            console.warn(`Ne šaljem profil serveru dok Firebase identitet nije potvrđen: ${authResult?.reason || 'unknown_error'}`);
            return authResult || { ok: false, reason: 'auth_failed' };
        }

        if (window.trophyManager && typeof window.trophyManager.retryPendingClaims === 'function') {
            try {
                const pendingResult = await window.trophyManager.retryPendingClaims();
                if (pendingResult?.reason === 'account_changed') return pendingResult;
                if (pendingResult && pendingResult.remaining > 0) {
                    console.warn(`Odlažem profile sync dok se ne potvrdi ${pendingResult.remaining} pending trofej(a).`);
                    return {
                        ok: false,
                        reason: 'pending_trophy_claims',
                        pendingTrophies: pendingResult.remaining
                    };
                }
            } catch (err) {
                console.warn('Pending trofeji nisu potvrđeni pre profile sync-a:', err);
                return { ok: false, reason: 'pending_trophy_claim_error' };
            }
        }

        const uid = authResult.uid;
        if (!isCurrent() || getPlayerId() !== uid) return { ok: false, reason: 'account_changed' };
        const profileData = {
            uid: uid,
            referralCode: window.yambReferrals?.codeForSync(uid) || undefined,
            name: this.playerName,
            photoUrl: localStorage.getItem('yamb_player_photo') || '',
            stats: this.getFullLocalStats(),
            playerId: this.playerId
        };
        const syncRequest = options.waitForSync
            ? this.requestProfileSync('set_player_data', profileData, options.timeoutMs || 4000)
            : null;
        if (!syncRequest) this.socket.emit('set_player_data', profileData);

        if (authResult && authResult.ok && window.yambPushNotifications && typeof window.yambPushNotifications.ensureRegistered === 'function') {
            window.yambPushNotifications.ensureRegistered(this)
                .catch(err => console.warn("Push registracija nije uspela:", err));
        }

        if (syncRequest) {
            const syncResult = await syncRequest;
            if (!isCurrent()) return { ok: false, synced: false, reason: 'account_changed' };
            const cloudStats = syncResult.ok ? syncResult.cloudStats : null;
            if (cloudStats) this.applyCloudProfileSync(cloudStats);
            return {
                ...(authResult || {}),
                ok: !!syncResult.ok,
                reason: syncResult.reason,
                synced: !!cloudStats,
                cloudStats
            };
        }

        return authResult;
    }

    async refreshProfileAfterOnlineRoomClosed() {
        if (!getPlayerId()) return null;
        if (!this.socket || !this.socket.connected) return null;

        try {
            return await this.emitPlayerData(false, { waitForSync: true, timeoutMs: 5000 });
        } catch (err) {
            console.warn("Nije uspelo osvežavanje profila posle zatvorene online sobe:", err);
            return null;
        }
    }

    getPendingMatchResultsKey() {
        const uid = getPlayerId() || this.playerId;
        return uid ? `yamb_pending_match_results_${uid}` : '';
    }

    createClientMatchResultId() {
        if (window.crypto && typeof window.crypto.randomUUID === 'function') {
            return window.crypto.randomUUID().replace(/-/g, '_');
        }
        return `${Date.now()}_${Math.random().toString(36).slice(2)}_${Math.random().toString(36).slice(2)}`;
    }

    readPendingMatchResults() {
        const key = this.getPendingMatchResultsKey();
        if (!key) return [];
        const pending = this.readLocalJson(key, []);
        return Array.isArray(pending) ? pending : [];
    }

    writePendingMatchResults(results) {
        const key = this.getPendingMatchResultsKey();
        if (!key) return;
        localStorage.setItem(key, JSON.stringify(Array.isArray(results) ? results : []));
    }

    submitPendingMatchResult(result, options = {}) {
        return new Promise(resolve => {
            if (!this.socket || !this.socket.connected) {
                resolve({ ok: false, reason: 'socket_disconnected', permanent: false });
                return;
            }

            let settled = false;
            const finish = (response) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve(response || { ok: false, reason: 'no_response', permanent: false });
            };
            const timer = setTimeout(() => {
                finish({ ok: false, reason: 'match_result_timeout', permanent: false });
            }, 8000);

            this.socket.emit('submit_match_result', {
                ...result,
                profileMayIncludeResult: options.profileMayIncludeResult === true
            }, finish);
        });
    }

    async syncPendingMatchResults(options = {}) {
        if (this.matchResultSyncPromise) return this.matchResultSyncPromise;

        this.matchResultSyncPromise = (async () => {
            if (!this.socket || !this.socket.connected || !(getPlayerId() || this.playerId)) {
                return { ok: false, remaining: this.readPendingMatchResults().length };
            }

            const authResult = await this.authenticateSocketIdentity();
            if (!authResult || !authResult.ok) {
                return { ok: false, reason: authResult?.reason || 'auth_failed', remaining: this.readPendingMatchResults().length };
            }

            let pending = this.readPendingMatchResults();
            let profileNotFound = false;
            const acceptedClientResultIds = [];
            const acceptedResponses = {};

            for (const item of [...pending]) {
                if (!item || item.syncRejected) continue;
                const response = await this.submitPendingMatchResult(item, options);

                if (response && response.ok) {
                    pending = pending.filter(candidate => candidate.clientResultId !== item.clientResultId);
                    acceptedClientResultIds.push(item.clientResultId);
                    acceptedResponses[item.clientResultId] = response;
                    this.writePendingMatchResults(pending);
                    continue;
                }

                if (response?.reason === 'profile_not_found') profileNotFound = true;
                if (response && response.permanent) {
                    pending = pending.map(candidate => candidate.clientResultId === item.clientResultId
                        ? { ...candidate, syncRejected: response.reason || 'server_rejected' }
                        : candidate);
                    this.writePendingMatchResults(pending);
                } else {
                    break;
                }
            }

            return {
                ok: pending.length === 0,
                remaining: pending.filter(item => item && !item.syncRejected).length,
                profileNotFound,
                acceptedClientResultIds,
                acceptedResponses
            };
        })();

        try {
            return await this.matchResultSyncPromise;
        } finally {
            this.matchResultSyncPromise = null;
        }
    }

    async queueCompletedLocalMatchResult({ mode, participants, playerIndex }) {
        const uid = getPlayerId() || this.playerId;
        if (!uid || !Array.isArray(participants) || participants.length === 0) return null;

        const entry = {
            clientResultId: this.createClientMatchResultId(),
            gameSessionToken: this.localGameSessionToken || '',
            mode: String(mode || 'Solo').toLowerCase(),
            participants: participants.map(participant => ({
                name: String(participant?.name || getFallbackPlayerName()).substring(0, 24),
                score: Math.max(0, Math.floor(Number(participant?.score) || 0))
            })),
            scoreSheets: Array.isArray(this.allScores) ? this.allScores : [],
            playerIndex: Math.max(0, Math.min(participants.length - 1, Number(playerIndex) || 0)),
            profileGamesAfter: Math.max(0, Math.floor(Number(this.stats?.games) || 0)),
            profileTotalScoreAfter: Math.max(0, Math.floor(Number(this.stats?.totalScoreSum) || 0)),
            profileHighscoreAfter: Math.max(0, Math.floor(Number(this.stats?.highscore) || 0)),
            finishedAt: Date.now()
        };

        const pending = this.readPendingMatchResults();
        pending.push(entry);
        this.writePendingMatchResults(pending);
        const playerScore = entry.participants[entry.playerIndex]?.score || 0;
        if (playerScore > 0) this.rememberPendingGameReward(entry.clientResultId, playerScore);
        const syncResult = await this.syncPendingMatchResults();
        const rejectedResult = this.readPendingMatchResults()
            .find(item => item.clientResultId === entry.clientResultId && item.syncRejected);
        return {
            clientResultId: entry.clientResultId,
            finishedAt: entry.finishedAt,
            accepted: Array.isArray(syncResult?.acceptedClientResultIds) &&
                syncResult.acceptedClientResultIds.includes(entry.clientResultId),
            powerIndexGain: syncResult?.acceptedResponses?.[entry.clientResultId]?.powerIndexGain,
            rejectedReason: rejectedResult?.syncRejected || '',
            pending: Math.max(0, Number(syncResult?.remaining) || 0)
        };
    }

    async refreshSoloFinishPowerIndex(matchId, attempt = 0) {
        if (!matchId || !this.socket?.connected) return;
        const result = await new Promise(resolve => {
            let settled = false;
            const finish = (response) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve(response || { ok: false, pending: true });
            };
            const timer = setTimeout(() => finish({ ok: false, pending: true }), 5000);
            this.socket.emit('get_match_power_index_gain', { matchId }, finish);
        });
        const screen = document.getElementById('game-over-screen');
        if (this.soloFinishMatchId !== matchId || !screen?.classList.contains('active')) return;
        if (result.ok && Number.isFinite(result.powerIndexGain)) {
            const gain = result.powerIndexGain;
            const label = document.getElementById('solo-power-index-gain');
            if (label) label.textContent = `${gain > 0 ? '+' : ''}${gain}`;
            return;
        }
        if (result.pending && attempt < 4) {
            setTimeout(() => this.refreshSoloFinishPowerIndex(matchId, attempt + 1), 2000);
        }
    }

    updateOnlineCounterUI() {
        const el = document.getElementById('live-online-count');
        if (el) {
            el.style.opacity = 0;
            setTimeout(() => { el.innerText = this.onlineUsersCount; el.style.opacity = 1; }, 200);
        }
        
        const chatEl = document.getElementById('global-chat-online-count');
        if (chatEl) {
            chatEl.innerText = this.onlineUsersCount;
        }

        const waitCount = document.getElementById('waiting-online-count');
        if (waitCount) waitCount.innerText = this.onlineUsersCount;
    }

    isDoNotDisturbActive() {
        const dailyActive = window.dnevniIzazov && (window.dnevniIzazov.isActive || window.dnevniIzazov.isIntroPlaying);
        return !!((this.gameActive && !this.isSpectator) || dailyActive);
    }

    setInviteBusyState(isBusy, reason = 'client_busy') {
        this.clientInviteBusy = !!isBusy;
        this.clientInviteBusyReason = this.clientInviteBusy ? reason : '';

        const emitBusy = () => {
            if (this.socket && this.socket.connected) {
                this.socket.emit('set_player_busy', {
                    busy: this.clientInviteBusy,
                    reason: this.clientInviteBusyReason
                });
            }
        };

        if (this.socket && this.socket.connected) {
            emitBusy();
        } else if (this.socket && this.clientInviteBusy) {
            this.socket.once('connect', emitBusy);
            if (this.socket.disconnected) this.socket.connect();
        }
    }

    showServerNotice(msgKey, titleKey = 'modal_title_info', options = {}) {
        let finalMsg = msgKey;
        if (typeof t === 'function' && t(msgKey) !== msgKey) {
            finalMsg = gt(msgKey);
        }

        const title = gt(titleKey) || gt('modal_title_info') || "INFO";
        if (this.modal) {
            this.modal.alert(finalMsg, title, options);
        } else if (typeof window.showNotification === 'function') {
            window.showNotification(title, finalMsg, options.contextClass === 'online-players'
                ? { className: 'online-players-notice' } : {});
        } else {
            alert(finalMsg);
        }
    }

    handleRotationLock() {
        const overlay = document.getElementById('rotate-lock-overlay');
        if (!overlay) return;
        const physicalOrientation = window.screen?.orientation?.type || '';
        const isLandscape = physicalOrientation
            ? physicalOrientation.startsWith('landscape')
            : window.matchMedia('(orientation: landscape)').matches;
        document.documentElement.classList.toggle('landscape-orientation-active', isLandscape);
        document.documentElement.classList.toggle('portrait-orientation-active', !isLandscape);
        overlay.setAttribute('aria-hidden', isLandscape ? 'false' : 'true');
    }

    checkForInvite() { 
        const params = new URLSearchParams(window.location.search); 
        const roomId = params.get('room'); 
        if (roomId) { 
            if (this.isDoNotDisturbActive()) return;
            console.log("Invite detected: " + roomId);
            this.inviteDetected = true;

            if (!this.requireLogin()) return; // ZABRANA ZA GOSTE

            if (this.splashTimeout) { clearTimeout(this.splashTimeout); this.splashTimeout = null; }
            this.navigateTo('splash-screen'); 
            setTimeout(() => { this.joinPrivateGame(this.playerName, roomId); }, 500); 
        }
    }

    clampLocalGameElapsed(value) {
        const elapsed = parseInt(value, 10);
        if (!Number.isFinite(elapsed) || elapsed < 0) return 0;
        return Math.min(elapsed, 6 * 60 * 60 * 1000);
    }

    startLocalGameClock(carriedElapsedMs = 0) {
        this.localGameElapsedMs = this.clampLocalGameElapsed(carriedElapsedMs);
        this.localGameActiveStartedAt = Date.now();
    }

    getLocalGameElapsedMs() {
        let elapsed = this.clampLocalGameElapsed(this.localGameElapsedMs);
        if (this.gameActive && !this.onlineMode && this.localGameActiveStartedAt) {
            elapsed += Date.now() - this.localGameActiveStartedAt;
        }
        return this.clampLocalGameElapsed(elapsed);
    }

    pauseLocalGameClock() {
        this.localGameElapsedMs = this.getLocalGameElapsedMs();
        this.localGameActiveStartedAt = 0;
    }

    resumeLocalGameClock() {
        if (!this.gameActive || this.onlineMode || this.localGameActiveStartedAt) return;
        this.localGameActiveStartedAt = Date.now();
    }

    buildLocalGameSessionPayload(roomId = this.roomId) {
        return {
            roomId,
            gameSessionToken: this.localGameSessionToken || '',
            carriedDurationMs: this.getLocalGameElapsedMs()
        };
    }

    async emitLocalGameSessionStart(options = {}) {
        if (!this.roomId || this.onlineMode || this.isSpectator) {
            return { ok: false, reason: 'invalid_local_game' };
        }
        if (this.localGameSessionStartPromise) return this.localGameSessionStartPromise;

        const roomId = this.roomId;
        const timeoutMs = Math.max(1000, Math.min(20000, Number(options.timeoutMs) || 8000));
        this.localGameSessionStartPromise = (async () => {
            this.initSocketConnection();
            const connection = await this.waitForSocketConnection(timeoutMs);
            if (!connection || !connection.ok) {
                return { ok: false, reason: connection?.reason || 'socket_disconnected' };
            }

            const authResult = await this.authenticateSocketIdentity();
            if (!authResult || !authResult.ok) {
                return { ok: false, reason: authResult?.reason || 'auth_failed' };
            }

            return new Promise(resolve => {
                let settled = false;
                const finish = (result = {}) => {
                    if (settled) return;
                    settled = true;
                    clearTimeout(timer);
                    if (
                        result.ok &&
                        result.gameSessionToken &&
                        this.roomId === roomId &&
                        !this.onlineMode
                    ) {
                        this.localGameSessionToken = result.gameSessionToken;
                    }
                    resolve(result);
                };
                const timer = setTimeout(
                    () => finish({ ok: false, reason: 'local_game_session_timeout' }),
                    timeoutMs
                );

                this.socket.emit('start_local_game', this.buildLocalGameSessionPayload(roomId), finish);
            });
        })();

        try {
            return await this.localGameSessionStartPromise;
        } finally {
            this.localGameSessionStartPromise = null;
        }
    }

    async requireLocalGameSession() {
        const result = await this.emitLocalGameSessionStart();
        if (
            result &&
            result.ok &&
            result.gameSessionToken &&
            this.localGameSessionToken === result.gameSessionToken
        ) return true;

        console.warn(`Lokalna partija nije pokrenuta jer server nije potvrdio sesiju: ${result?.reason || 'unknown_error'}`);
        if (this.modal && typeof this.modal.alert === 'function') {
            await this.modal.alert(
                gt('local_game_sync_required'),
                gt('modal_title_info') || 'OBAVEŠTENJE'
            );
        }
        return false;
    }

    scheduleAppResume(delayMs = 500, options = {}) {
        if (this.appLifecyclePaused) this.appLifecycleForegroundSignalAfterPause = true;
        this.appLifecycleRevision = (this.appLifecycleRevision || 0) + 1;
        if (this.appResumeTimer) clearTimeout(this.appResumeTimer);
        this.appResumeTimer = setTimeout(() => {
            this.appResumeTimer = null;
            this.handleAppResume(options);
        }, Math.max(0, Number(delayMs) || 0));
    }

    async checkOnlineForegroundRecovery() {
        if (!this.gameActive || !this.onlineMode || this.isSpectator || !this.roomId) return;
        if (this.onlineForegroundCheckPending) return;
        const roomId = this.roomId;
        const revision = this.appLifecycleRevision || 0;
        this.onlineForegroundCheckPending = true;
        try {
            const appPlugin = window.Capacitor?.Plugins?.App;
            if (appPlugin && typeof appPlugin.getState === 'function') {
                const state = await appPlugin.getState();
                if (revision !== (this.appLifecycleRevision || 0)) return;
                this.nativeAppActive = state?.isActive;
                if (this.nativeAppActive === false) {
                    if (this.appLifecyclePaused && !this.appLifecycleNativeConfirmed) {
                        this.handleAppPause('foreground_check', { nativeConfirmed: true });
                    }
                    return;
                }
                if (this.nativeAppActive !== true) return;
                // A poll started during a provisional pause may still see the old
                // native active state. Wait for confirmed inactivity and a visible
                // WebView before using polling to repair a missed resume callback.
                if (this.appLifecyclePaused && (!this.appLifecycleNativeConfirmed ||
                    !this.appLifecycleForegroundSignalAfterPause || document.visibilityState === 'hidden')) return;
            } else if (this.nativeAppActive === false) {
                return;
            }
            if (this.roomId !== roomId || !this.gameActive || !this.onlineMode || this.isSpectator) return;
            const nativeVerified = !!(appPlugin && typeof appPlugin.getState === 'function');
            if (document.visibilityState === 'hidden' && !nativeVerified) return;
            if (this.appLifecyclePaused) this.handleAppResume({ nativeVerified });
            this.emitOnlinePresencePing(false, { nativeVerified });
        } catch (_) {
            // An unavailable native state is not proof that the player returned.
        } finally {
            this.onlineForegroundCheckPending = false;
        }
    }

    handlePotentialAppPause(lifecycleSource = 'app_pause') {
        this.handleAppPause(lifecycleSource, { nativeConfirmed: false });

        const appPlugin = window.Capacitor?.Plugins?.App;
        if (!appPlugin || typeof appPlugin.getState !== 'function') return;
        Promise.resolve(appPlugin.getState()).then((state) => {
            const isActive = state?.isActive;
            this.nativeAppActive = isActive;
            // getState() pokrenut tokom pause može vratiti staro "active" pre
            // nego što stigne nativni appStateChange(false). To nije dokaz
            // povratka i ne sme prerano da zatvori reconnect grace.
            if (isActive === false) {
                this.handleAppPause(lifecycleSource, { nativeConfirmed: true });
            }
        }).catch(() => {});
    }

    handleAppPause(lifecycleSource = 'app_pause', options = {}) {
        this.appLifecycleRevision = (this.appLifecycleRevision || 0) + 1;
        if (this.appResumeTimer) {
            clearTimeout(this.appResumeTimer);
            this.appResumeTimer = null;
        }
        const nativeConfirmed = options.nativeConfirmed === true;
        if (this.appLifecyclePaused) {
            if (!nativeConfirmed || this.appLifecycleNativeConfirmed) return;
            this.appLifecycleNativeConfirmed = true;
            this.appLifecycleForegroundSignalAfterPause = false;
            if (this.gameActive && this.onlineMode && !this.isSpectator && this.socket?.connected && this.roomId) {
                this.socket.emit('online_app_backgrounded', {
                    roomId: this.roomId,
                    lifecycleSource,
                    lifecycleEpisodeId: this.appLifecycleEpisodeId,
                    lifecycleSeq: ++this.appLifecycleSequence,
                    nativeConfirmed: true,
                    nativeActive: false,
                    visibilityState: document.visibilityState || '',
                    ...this.getConnectionDiagnosticSnapshot()
                });
            }
            return;
        }

        const now = Date.now();
        const reuseRecentEpisode = this.appLifecycleEpisodeId &&
            this.appLifecycleLastResumeAt &&
            now - this.appLifecycleLastResumeAt <= 5000;
        if (!reuseRecentEpisode) {
            this.appLifecycleEpisodeCounter++;
            this.appLifecycleEpisodeId = `${this.appLifecycleSessionId}-${this.appLifecycleEpisodeCounter}`;
        }
        this.appLifecyclePaused = true;
        this.appLifecycleNativeConfirmed = nativeConfirmed;
        this.appLifecycleForegroundSignalAfterPause = false;
        this.appLifecyclePauseGeneration = (this.appLifecyclePauseGeneration || 0) + 1;

        if (this.gameActive && this.onlineMode && !this.isSpectator && this.socket && this.roomId) {
            localStorage.setItem('yamb_active_online_room', this.roomId);
            if (this.socket.connected) {
                this.socket.emit('online_app_backgrounded', {
                    roomId: this.roomId,
                    lifecycleSource,
                    lifecycleEpisodeId: this.appLifecycleEpisodeId,
                    lifecycleSeq: ++this.appLifecycleSequence,
                    nativeConfirmed,
                    nativeActive: typeof this.nativeAppActive === 'boolean' ? this.nativeAppActive : null,
                    visibilityState: document.visibilityState || '',
                    ...this.getConnectionDiagnosticSnapshot()
                });
            }
        }

        if (this.gameActive && !this.onlineMode) {
            this.pauseLocalGameClock();
            localStorage.setItem('yamb_local_recovery_pending', 'true');
            this.autoSaveGame(true);
        }
    }

    handleAppResume(options = {}) {
        const nativeVerified = options.nativeVerified === true;
        if (document.visibilityState === 'hidden' && !nativeVerified) return;
        if (this.gameActive && this.onlineMode && this.nativeAppActive === false) return;
        if (this.gameActive && this.onlineMode && this.appLifecyclePaused && nativeVerified &&
            window.Capacitor?.Plugins?.App && !this.appLifecycleNativeConfirmed) return;
        if (this.gameActive && this.onlineMode && !this.appLifecyclePaused &&
            this.appLifecycleLastResumeSyncGeneration === this.appLifecyclePauseGeneration &&
            this.appLifecycleLastResumeSyncRoomId === this.roomId) return;
        this.appLifecyclePaused = false;
        this.appLifecycleNativeConfirmed = false;
        this.appLifecycleForegroundSignalAfterPause = false;
        this.appLifecycleLastResumeAt = Date.now();
        const lifecycleSeq = ++this.appLifecycleSequence;
        this.checkForInvite();
        if (!this.gameActive) this.checkQuarterWinner();
        if (this.pendingTournamentPrizes?.size) this.scheduleTournamentPrizeNotice();

        if (this.gameActive && !this.onlineMode) {
            this.resumeLocalGameClock();
            this.initSocketConnection();
            this.emitLocalGameSessionStart();
            this.autoSaveGame(true);
            return;
        }

        if (this.tournamentManager && this.socket) {
            const requestTournamentState = () => {
                this.socket.emit('tourney_get_state');
            };

            if (this.socket.connected) {
                requestTournamentState();
            } else {
                this.socket.once('connect', requestTournamentState);
                if (this.socket.disconnected) this.socket.connect();
            }
        }

        if (this.gameActive && this.onlineMode && !this.isSpectator && this.socket) {
            const resumeRoomId = this.roomId;
            const resumeSocket = this.socket;
            const resumeRevision = this.appLifecycleRevision || 0;
            const requestSync = () => {
                const roomId = this.roomId;
                if (!roomId || roomId !== resumeRoomId || this.socket !== resumeSocket ||
                    resumeRevision !== (this.appLifecycleRevision || 0) ||
                    !this.gameActive || !this.onlineMode || this.isSpectator || this.appLifecyclePaused ||
                    (document.visibilityState === 'hidden' && !nativeVerified) ||
                    this.nativeAppActive === false) return;

                this.socket.emit('online_app_resumed', {
                    roomId,
                    lifecycleEpisodeId: this.appLifecycleEpisodeId,
                    lifecycleSeq,
                    nativeVerified,
                    nativeActive: typeof this.nativeAppActive === 'boolean' ? this.nativeAppActive : null,
                    visibilityState: document.visibilityState || '',
                    ...this.getConnectionDiagnosticSnapshot()
                });
                this.appLifecycleLastResumeSyncGeneration = this.appLifecyclePauseGeneration;
                this.appLifecycleLastResumeSyncRoomId = roomId;
                if (this.isTournamentOnlineDuel(roomId, { duelType: this.onlineDuelType })) {
                    this.emitOnlinePresencePing(true, { nativeVerified });
                }

                this.requestOnlineStateSync(roomId);
            };

            if (this.socket.connected) {
                requestSync();
            } else {
                this.socket.once('connect', requestSync);
                if (this.socket.disconnected) this.socket.connect();
            }
            return;
        }

        this.checkSavedGame();
    }
    
    restartThemedSplashLogoAnimation() {
        const activeTheme = document.documentElement.dataset.splashTheme;
        const splashTheme = activeTheme === 'dark' ? 'green' : activeTheme;
        if (!splashTheme) return;
        const logo = document.querySelector('#splash-screen > .logo-anim');
        if (!logo) return;
        const titleImage = logo.querySelector(`.${splashTheme}-splash-clay-title-png`);
        const playingClass = `${splashTheme}-splash-logo-playing`;
        const playAnimation = () => {
            window.yambSplashHoldUntil = Date.now() + 4500;
            window.yambThemedSplashAssetPending = false;
            window.yambEasterSplashAssetPending = false;
            const splashThemeIds = ['green', ...this.getValidThemeIds().filter(id => id !== 'dark')];
            document.documentElement.classList.remove(...splashThemeIds.map(id => `${id}-splash-boot`));
            logo.classList.remove(...splashThemeIds.map(id => `${id}-splash-logo-playing`));
            void logo.offsetWidth;
            requestAnimationFrame(() => {
                logo.classList.add(playingClass);
            });
        };

        if (titleImage && titleImage.dataset.splashDecoded !== '1' && typeof titleImage.decode === 'function') {
            window.yambThemedSplashAssetPending = true;
            window.yambEasterSplashAssetPending = true;
            if (titleImage.dataset.splashDecodePending === '1') return;
            titleImage.dataset.splashDecodePending = '1';
            const continueAfterDecode = () => {
                delete titleImage.dataset.splashDecodePending;
                titleImage.dataset.splashDecoded = '1';
                playAnimation();
            };
            titleImage.decode().then(continueAfterDecode).catch(continueAfterDecode);
            return;
        }

        if (titleImage && (!titleImage.complete || !titleImage.naturalWidth)) {
            window.yambThemedSplashAssetPending = true;
            window.yambEasterSplashAssetPending = true;
            if (titleImage.dataset.splashDecodePending === '1') return;
            titleImage.dataset.splashDecodePending = '1';
            const continueAfterLoad = () => {
                delete titleImage.dataset.splashDecodePending;
                playAnimation();
            };
            titleImage.addEventListener('load', continueAfterLoad, { once: true });
            titleImage.addEventListener('error', continueAfterLoad, { once: true });
            return;
        }

        playAnimation();
    }

    navigateTo(screenId) {
        const previousScreenId = document.querySelector('.screen.active')?.id;
        if (screenId !== previousScreenId && ['highscores-screen', 'tournament-screen'].includes(screenId)) {
            this.roomExitAdEntry = { screenId, enteredAt: Date.now() };
        }
        if (screenId !== 'game-scene') this.closeQuickSkinPicker(false);
        if (screenId !== 'game-scene') this.clearOnlineGameOverDelay();
        if (screenId === 'game-scene' || screenId === 'game-over-screen') {
            this.prepareThemeRoomAssets('gameOver', { root: document.getElementById('game-over-screen') });
        }
        document.querySelectorAll('.screen').forEach(el => el.classList.remove('active'));
        const target = document.getElementById(screenId);
        if (target) target.classList.add('active');
        if (screenId === 'main-menu') this.checkQuarterWinner();
        window.playerMailbox?.navigate(screenId);
        this.duelChat?.navigate(screenId);
        if (['quote-screen', 'waiting-screen', 'game-scene'].includes(screenId)) this.warmGameSwitchAssets();
        if (screenId === 'splash-screen') {
            this.configureThemeSplashImage(document.documentElement.dataset.splashTheme
                || localStorage.getItem('yamb_theme') || 'dark');
            this.restartThemedSplashLogoAnimation();
        }
        if (this.soundMgr) {
            if (screenId === 'splash-screen' && this.soundMgr.playIntro) {
                this.soundMgr.playIntro();
            } else if (this.soundMgr.stopIntro) {
                this.soundMgr.stopIntro();
            }
        }
        if(screenId === 'main-menu' && !this.inviteDetected) this.checkSavedGame();
        if (screenId === 'main-menu') {
            this.scheduleNextMenuThemeWarmup();
            if (this.pendingTournamentPrizes?.size) this.scheduleTournamentPrizeNotice();
        }
        if (screenId === 'highscores-screen') { this.switchHsTab('global'); }
    }

    switchHsTab(tab) { this.topListManager.switchTab(tab); }

    uiInit() { 
        const diceCont = document.getElementById('dice-container'); 
        if(diceCont) { 
            diceCont.innerHTML = ""; 
            for (let i = 0; i < 6; i++) { 
                let btn = document.createElement('div'); 
                btn.className = 'dice'; 
                btn.onclick = () => this.toggleHold(i); 
                diceCont.appendChild(btn); 
                this.diceBtns.push(btn); 
            } 
        }
    }

    async challengePlayer(targetId, targetName, targetUid = null, options = {}) {
        if (!this.requireLogin()) return;

        const ready = await this.ensureSocketReadyForOnline(8000);
        if (!ready.ok) {
            const reason = ready.reason === 'err_friend_timeout' ? 'err_duel_timeout' : ready.reason;
            this.showServerNotice(reason || 'sys_no_conn', 'err_title', options);
            return;
        }
        const socketAtPrompt = this.socket;
        this.setupSocketListeners(this.playerName || getFallbackPlayerName());
        if (!this.isDoNotDisturbActive() && this.clientInviteBusy) {
            this.setInviteBusyState(false);
        }

        let askText = gt('duel_ask');
        if (askText === 'duel_ask') askText = `Želite li da izazovete igrača {0} na duel?`;

        const safeTargetName = this.escapeHtml(targetName || getFallbackPlayerName());
        const isConfirmed = await this.modal.confirm(askText.replace('{0}', safeTargetName), {
            title: gt('duel_title') || "IZAZOV",
            okText: gt('online_challenge_btn') || "IZAZOVI",
            cancelText: gt('modal_btn_cancel') || "OTKAŽI",
            contextClass: options.contextClass
        });
        if(isConfirmed) {
            if (!socketAtPrompt || socketAtPrompt !== this.socket || !socketAtPrompt.connected) {
                this.modal.alert(gt('sys_no_conn') || "Niste povezani na server.", gt('err_title') || "GREŠKA", options);
                return;
            }

            const result = await this.emitSocketAck('send_challenge', { targetId, targetUid, challengerName: this.playerName }, 8000);
            if (!result.ok) {
                const reason = result.reason === 'err_friend_timeout' ? 'err_duel_timeout' : result.reason;
                this.showServerNotice(reason || 'err_server_conn', 'err_title', options);
                return;
            }

            const waitingScreen = document.getElementById('waiting-screen');
            if (result.leftMatchmaking && !this.gameActive && !this.isSpectator
                && waitingScreen?.classList.contains('active') && waitingScreen.classList.contains('is-random-online')) {
                this.stopWaitingHofRotation();
                waitingScreen.classList.remove('is-random-online');
                this.navigateTo('main-menu');
            }

            let sentText = gt('duel_sent');
            if (sentText === 'duel_sent') sentText = `Izazov poslat igraču {0}. Čekamo odgovor...`;

            if (typeof window.showNotification === 'function') {
                window.showNotification(gt('duel_title') || "IZAZOV", sentText.replace('{0}', targetName || getFallbackPlayerName()),
                    options.contextClass === 'online-players' ? { className: 'online-players-notice' } : {});
            } else {
                this.modal.alert(sentText.replace('{0}', safeTargetName), gt('duel_title') || "IZAZOV", options);
            }
        }
    }
    
    async requestRematch() {
        if (!this.socket?.connected || this.isSpectator || !this.onlineMode) return;

        const tournamentMatch = this.isTournamentOnlineDuel(this.roomId, { duelType: this.onlineDuelType });
        if (tournamentMatch && this.lastOnlineGameResult?.isDraw !== true) return;
        const readyLabel = tournamentMatch ? 'go_tourney_replay' : 'go_rematch';
        const waitingLabel = tournamentMatch ? 'go_tourney_replay_waiting' : 'go_rematch_waiting';
        const unavailableLabel = tournamentMatch ? 'go_tourney_replay_unavailable' : 'go_rematch_unavailable';

        const btnRematch = document.getElementById('btn-rematch');
        const rematchLabel = document.getElementById('go-rematch-label');
        if (btnRematch) {
            btnRematch.disabled = true;
            btnRematch.dataset.state = 'waiting';
        }
        if (rematchLabel) rematchLabel.textContent = gt(waitingLabel) || 'ČEKA SE PROTIVNIK';

        this.soundMgr.click();
        const rewardReady = await this.claimPendingBaseRewardBeforeRematch();
        if (!rewardReady) {
            if (btnRematch) {
                btnRematch.disabled = false;
                btnRematch.dataset.state = 'ready';
            }
            if (rematchLabel) rematchLabel.textContent = gt(readyLabel);
            this.modal.alert(gt('reward_claim_retry') || "Nagrada još nije potvrđena. Pokušajte ponovo za par sekundi.", gt('modal_title_info') || "INFO");
            return;
        }
        const result = await this.emitSocketAck('request_rematch', {}, 8000);
        if (!result?.ok) {
            if (btnRematch) { btnRematch.disabled = false; btnRematch.dataset.state = 'ready'; }
            if (rematchLabel) rematchLabel.textContent = gt(readyLabel);
            this.modal.alert(gt(unavailableLabel) || 'Ponavljanje meča trenutno nije dostupno.', gt('modal_title_info') || 'INFO');
            return;
        }
        const requestToken = this.rematchRequestToken = (this.rematchRequestToken || 0) + 1;
        setTimeout(() => {
            if (this.rematchRequestToken !== requestToken || btnRematch?.dataset.state !== 'waiting') return;
            btnRematch.disabled = false;
            btnRematch.dataset.state = 'ready';
            if (rematchLabel) rematchLabel.textContent = gt(readyLabel);
        }, 120000);
    }

    showSettings(options = {}) {
        this.reportMonitorRoomVisit('settings');
        if (!options.skipRoomIntro && this.shouldPlayThemedRoomIntro('settings')) {
            this.playEasterRoomIntro('settings', () => this.showSettings({ skipRoomIntro: true }));
            return;
        }

        this.navigateTo('settings-screen');
        const nameEl = document.getElementById('setting-name');
        if (nameEl) nameEl.value = this.playerName; 
        
        const soundEl = document.getElementById('setting-sound');
        if (soundEl) soundEl.checked = this.soundEnabled; 

        // DODATO UČITAVANJE MUZIKE
        const musicEl = document.getElementById('setting-music');
        if (musicEl) musicEl.checked = this.soundMgr ? this.soundMgr.musicEnabled : (localStorage.getItem('yamb_music') !== 'false');
        
        const vibEl = document.getElementById('setting-vibration');
        if (vibEl) vibEl.checked = this.vibrationEnabled;
        
        const themeSelect = document.getElementById('setting-theme');
        if (themeSelect) {
            this.syncThemeSelectOptions(themeSelect);
        }
        window.themeSettingsPicker?.refresh?.();
    }
    
    saveSettingAuto(type, value) {
        if (type === 'name') {
            if (value.trim() === '') return;
            this.playerName = value.trim();
            localStorage.setItem('yamb_player_name', this.playerName);
            
            if (this.gameActive && !this.onlineMode && this.players.length > 0 && this.modeTag === 'Solo') {
                this.players[0] = this.playerName;
                const nameEl = document.querySelector('#ptable-0 .player-name');
                if(nameEl) nameEl.innerText = this.playerName;
            }
        } 
        else if (type === 'sound') {
            this.soundEnabled = value;
            if (this.soundMgr) this.soundMgr.enabled = value;
            localStorage.setItem('yamb_sound', value);
            this.rememberManualAudioSettings({ soundEnabled: this.soundEnabled });
            if (value && this.soundMgr) this.soundMgr.click(); 
        } 
        // DODATA LOGIKA ZA MUZIKU
        else if (type === 'music') {
            if (this.soundMgr) this.soundMgr.setMusicEnabled(value, { restoreVolume: true });
            localStorage.setItem('yamb_music', value);
            this.rememberManualAudioSettings({ musicEnabled: value, musicVolume: this.soundMgr?.musicVolume });
        }
        else if (type === 'vibration') {
            this.vibrationEnabled = value;
            localStorage.setItem('yamb_vibration', value);
            this.rememberManualAudioSettings({ vibrationEnabled: this.vibrationEnabled });
            if (value) this.vibrate(50);
        }
        else if (type === 'theme') {
            const nextTheme = this.isThemeUnlocked(value) ? value : 'dark';
            const themeSelect = document.getElementById('setting-theme');
            if (themeSelect) themeSelect.blur();
            const token = (this.themeSwitchRequestToken || 0) + 1;
            this.themeSwitchRequestToken = token;
            const selectionUid = localStorage.getItem('yamb_uid') || '';
            const isCurrentSelection = () => token === this.themeSwitchRequestToken
                && (localStorage.getItem('yamb_uid') || '') === selectionUid;
            // Reuse the menu pack already warmed while the previous theme was visible.
            // Settings icons join the barrier only when the Settings screen is visible.
            const settingsSources = document.getElementById('settings-screen')?.classList.contains('active')
                ? (window.themeSettingsRoom?.sources?.(nextTheme) || []) : [];
            // The Settings controller owns its decoded images. Do not create a
            // second set of Image objects for the same visible pack in parallel.
            const preparePacks = (timeoutMs = 6000) => {
                const warmup = this.warmThemePack(nextTheme, { timeoutMs });
                const settingsPackReady = settingsSources.length && window.themeSettingsRoom?.prepare
                    ? window.themeSettingsRoom.prepare(nextTheme, { timeoutMs }).then(() => true, () => false)
                    : this.preloadThemeSources(settingsSources, { concurrency: 4, priority: 'high', timeoutMs });
                return Promise.all([warmup.critical, settingsPackReady]);
            };
            const readiness = preparePacks().then(result => {
                // A timeout leaves the existing download/decode in progress.
                // Native QA showed valid PNGs finishing at ~18s, after both 6s
                // windows had expired. Give the shared work one longer retry;
                // readiness still commits immediately when both packs finish.
                if (result.some(ready => ready === false) && isCurrentSelection()
                    && globalThis.navigator?.onLine !== false) return preparePacks(24000);
                return result;
            }).then(result => isCurrentSelection() && result.every(ready => ready !== false));
            // The gate covers both visible packs and the bounded retry.
            this.prepareThemeLoadingGate(nextTheme, { manualSwitch: true, readiness });
            return readiness.then(ready => {
                if (!isCurrentSelection()) return false;
                if (!ready) {
                    this.hideThemeLoadingGate({ immediate: true });
                    const english = (localStorage.getItem('yamb_lang') || 'sr').startsWith('en');
                    window.showNotification?.(
                        english ? 'Theme unavailable' : 'Tema nije učitana',
                        english ? 'Check the connection and try again.' : 'Proveri vezu i pokušaj ponovo.',
                        { className: 'settings-theme-load-toast' }
                    );
                    return false;
                }
                this.rememberManualThemeSelection(nextTheme);
                localStorage.setItem('yamb_theme', nextTheme);
                this.applyTheme(nextTheme);
                if (themeSelect) themeSelect.value = nextTheme;
                if (this.socket && this.socket.connected) this.emitPlayerData();
                if (document.getElementById('main-menu')?.classList.contains('active')) this.scheduleNextMenuThemeWarmup();
                return true;
            });
        }
        else if (type === 'language') {
            const nextLanguage = value === 'en' ? 'en' : (value === 'sr' ? 'sr' : null);
            if (!nextLanguage) return;
            localStorage.setItem('yamb_lang', nextLanguage);
            localStorage.setItem('yamb_lang_changed_at', String(Date.now()));
            localStorage.setItem('yamb_lang_pending_sync', nextLanguage);
            document.documentElement.lang = nextLanguage;
            if (typeof applyTranslations === 'function') applyTranslations();
            this.renderQuickSkinChoices();
            this.updateQuickMenuIcons();
        }

        if (type === 'sound' || type === 'music' || type === 'vibration') this.updateQuickMenuIcons();

        if (this.socket && this.socket.connected) {
            this.emitPlayerData();
        }
    }

    updateStats(score, resultType, oppScore = 0, isTechnical = false, options = {}) {
        let freshStats = this.readLocalJson('yamb_stats', null);
        this.stats = freshStats || this.stats || { games: 0, wins: 0, losses: 0, highscore: 0, totalScoreSum: 0, penaltyPoints: 0, currentWinStreak: 0, maxWinStreak: 0 };
        const serverAppliedResult = !!options.serverApplied;
        const safeStatNumber = (value) => {
            const num = Number(value);
            return Number.isFinite(num) ? Math.max(0, Math.floor(num)) : 0;
        };
        const safeScore = safeStatNumber(score);
        const safeOppScore = safeStatNumber(oppScore);
        this.stats.games = Math.max(safeStatNumber(this.stats.games), safeStatNumber(this.stats.totalGames));
        this.stats.totalGames = this.stats.games;
        this.stats.totalScoreSum = safeStatNumber(this.stats.totalScoreSum);
        this.stats.highscore = safeStatNumber(this.stats.highscore || this.stats.highScore);
        this.stats.wins = safeStatNumber(this.stats.wins);
        this.stats.losses = safeStatNumber(this.stats.losses);
        this.stats.currentWinStreak = safeStatNumber(this.stats.currentWinStreak);
        this.stats.maxWinStreak = safeStatNumber(this.stats.maxWinStreak);

        if (!serverAppliedResult && !isTechnical) {
            this.stats.games++;
            this.stats.totalGames = this.stats.games;
            this.stats.totalScoreSum += safeScore;
            if (safeScore > this.stats.highscore) this.stats.highscore = safeScore;
        } else if (!serverAppliedResult && isTechnical) {
            this.stats.games++;
            this.stats.totalGames = this.stats.games;
            this.stats.totalScoreSum += safeScore;
        }

        if (this.onlineMode && !this.isSpectator && !serverAppliedResult) {
            if (resultType === 'win') {
                this.stats.wins++; 
                this.stats.currentWinStreak = (this.stats.currentWinStreak || 0) + 1;
                if (this.stats.currentWinStreak > (this.stats.maxWinStreak || 0)) {
                    this.stats.maxWinStreak = this.stats.currentWinStreak;
                }
            } else if (resultType === 'loss') {
                this.stats.losses++; 
                this.stats.currentWinStreak = 0; 
            } else if (resultType === 'draw') {
                this.stats.currentWinStreak = 0; 
            }

            if (this.players.length === 2 && !options.skipH2H) {
                const oppIndex = Number.isInteger(this.myOnlineIndex) && this.myOnlineIndex >= 0
                    ? (this.myOnlineIndex === 0 ? 1 : 0)
                    : this.players.findIndex(p => p !== this.playerName);
                const oppName = this.players[oppIndex];
                if (oppIndex >= 0 && oppName) {
                    let passMyScore = isTechnical ? 0 : safeScore;
                    let passOppScore = isTechnical ? 0 : safeOppScore;
                    this.updateH2HStats(oppName, this.currentOpponentPhoto || '', resultType, passMyScore, passOppScore, this.currentOpponentUid);
                }
            }
        }
        
        localStorage.setItem('yamb_stats', JSON.stringify(this.stats)); 

        if (window.statsManager) {
            window.statsManager.stats = this.stats;
        }

        if (!serverAppliedResult && !options.deferServerSync && this.socket && this.socket.connected) {
            this.emitPlayerData();
        }
    }

    showStats(options = {}) {
        this.reportMonitorRoomVisit('statistics');
        window.themeStatisticsRoom?.preload().catch(() => {});
        if (!options.skipRoomIntro && this.shouldPlayThemedRoomIntro('statistics')) {
            this.playEasterRoomIntro('statistics', () => this.showStats({ skipRoomIntro: true }));
            return;
        }

        this.refreshLocalStats();
        this.navigateTo('stats-screen'); 
        window.themeStatisticsRoom?.apply(document.getElementById('stats-screen'));
        if (document.documentElement.dataset.splashTheme === 'dark') {
            const carousel = document.getElementById('stats-carousel');
            if (carousel) carousel.scrollLeft = 0;
            if (typeof updateStatsPagination === 'function') updateStatsPagination();
        }
        const h2hRecord = this.getLocalH2HRecordSummary();
        document.getElementById('stat-games').innerText = this.stats.games; 
        document.getElementById('stat-high').innerText = this.stats.highscore; 
        this.reconcileStatsHighscoreFromStoredScores().then(updated => {
            if (!updated) return;
            const highEl = document.getElementById('stat-high');
            if (highEl) highEl.innerText = this.stats.highscore;
        }).catch(err => console.warn("Nije moguće uskladiti rekord iz top liste:", err));
        document.getElementById('stat-wins').innerText = h2hRecord.wins; 
        const drawsEl = document.getElementById('stat-draws');
        if (drawsEl) drawsEl.innerText = h2hRecord.draws;
        document.getElementById('stat-losses').innerText = h2hRecord.losses; 
        const avg = this.stats.games > 0 ? Math.round(this.stats.totalScoreSum / this.stats.games) : 0;
        document.getElementById('stat-avg').innerText = avg;

        const totalCompetitive = h2hRecord.wins + h2hRecord.losses + h2hRecord.draws; 
        let rate = 0; let winWidth = 0; let drawWidth = 0; let lossWidth = 0;
        if (totalCompetitive > 0) {
            rate = Math.round((h2hRecord.wins / totalCompetitive) * 100);
            winWidth = rate;
            drawWidth = Math.round((h2hRecord.draws / totalCompetitive) * 100);
            lossWidth = Math.max(0, 100 - winWidth - drawWidth);
        }

        document.getElementById('stat-rate').innerText = rate + "%";
        const winBar = document.getElementById('stat-bar-win'); const drawBar = document.getElementById('stat-bar-draw'); const lossBar = document.getElementById('stat-bar-loss');
        if(winBar) winBar.style.width = winWidth + "%"; if(drawBar) drawBar.style.width = drawWidth + "%"; if(lossBar) lossBar.style.width = lossWidth + "%";

        let powerIndex = this.calculatePowerIndex(this.getFullLocalStats(), true);
        
        const powerEl = document.getElementById('stat-power-index');
        if (powerEl) {
            let startVal = 0;
            const duration = 1000; 
            const steps = 30;
            const increment = powerIndex / steps;
            let currentStep = 0;
            const timer = setInterval(() => {
                currentStep++;
                startVal += increment;
                powerEl.innerText = Math.round(startVal);
                if(currentStep >= steps) {
                    powerEl.innerText = powerIndex;
                    clearInterval(timer);
                }
            }, Math.floor(duration/steps));
        }

        const realBalance = localStorage.getItem('yamb_dukati') || 0;
        document.getElementById('stat-balance').innerText = realBalance;

        const sm = window.statsManager;
        let trophyList = [];
        if (sm && sm.stats) { trophyList = sm.stats.unlockedTrophies || []; }
        const trophyIds = window.powerIndexCore ? window.powerIndexCore.TROPHY_IDS : [];
        const realTrophyCount = window.powerIndexCore ? window.powerIndexCore.countPowerIndexTrophies(trophyList) : 0;
        document.getElementById('stat-trophies').innerText = `${realTrophyCount} / ${trophyIds.length}`;
        
        let currentStreak = this.stats.currentWinStreak || 0;
        if (sm) { const stats = sm.getStats(); currentStreak = stats.currentWinStreak > 0 ? stats.currentWinStreak : currentStreak; }
        document.getElementById('stat-streak').innerText = currentStreak;

        const allTimePts = this.stats.totalScoreSum || 0;
        const allTimeEl = document.getElementById('stat-alltime');
        if (allTimeEl) allTimeEl.innerText = allTimePts;

        let h2h = this.normalizeH2HStats(this.readLocalJson('yamb_h2h_stats', {}));
        localStorage.setItem('yamb_h2h_stats', JSON.stringify(h2h));
        // Filtriramo samo ispravne rivale
        let rivals = Object.values(h2h).filter(r => r.name && String(r.name) !== 'undefined' && String(r.name) !== 'null');
        
        const favNameEl = document.getElementById('stat-fav-opp-name');
        const favGamesEl = document.getElementById('stat-fav-opp-games');
        const favImgEl = document.getElementById('stat-fav-opp-img');

        if (rivals.length > 0) {
            rivals.sort((a, b) => ((b.wins || 0) + (b.losses || 0) + (b.draws || 0)) - ((a.wins || 0) + (a.losses || 0) + (a.draws || 0)));
            let topRival = rivals[0];
            let totalGames = (topRival.wins || 0) + (topRival.losses || 0) + (topRival.draws || 0);

            if (favNameEl) favNameEl.innerText = topRival.name;
            if (favGamesEl) favGamesEl.innerText = this.h2hMatchText(totalGames);
            
            if (favImgEl) {
                if (topRival.photo && topRival.photo.length > 5) {
                    favImgEl.src = topRival.photo;
                } else {
                    favImgEl.src = `https://ui-avatars.com/api/?name=${encodeURIComponent(topRival.name)}&background=333&color=E0C995`;
                }
                favImgEl.style.display = 'block';
            }
        } else {
            if (favNameEl) favNameEl.innerText = gt('stat_none') || "Nema";
            if (favGamesEl) favGamesEl.innerText = this.h2hMatchText(0);
            if (favImgEl) favImgEl.style.display = 'none';
        }

        this.renderH2HStats();
        
        this.updateOnlineCounterUI();
    }

    async showHighscoresScreen() {
        const rewardReady = await this.claimPendingRewardBeforeExternalNavigation();
        if (!rewardReady) return;
        this.reportMonitorRoomVisit('leaderboard');

        if (this.shouldPlayThemedRoomIntro('leaderboard')) {
            this.playEasterRoomIntro('leaderboard', () => {
                this.navigateTo('highscores-screen');
                this.switchHsTab('global');
            });
            return;
        }

        this.navigateTo('highscores-screen');
        this.switchHsTab('global');
    }

    shouldPlayEasterRoomIntro() {
        return (localStorage.getItem('yamb_theme') || 'dark') === 'easter';
    }

    reportMonitorRoomVisit(roomId) {
        if (this.socket && this.socket.connected) {
            this.socket.emit('monitor_room_visit', { room: roomId });
        }
    }

    shouldPlayDesertRoomIntro(roomId) {
        return (localStorage.getItem('yamb_theme') || 'dark') === 'desert'
            && ['leaderboard', 'statistics', 'settings', 'rules', 'globalChat', 'onlinePlayers', 'economy', 'hotseat', 'opponent', 'invite', 'solo'].includes(roomId);
    }

    shouldPlayGreenRoomIntro(roomId) {
        return (localStorage.getItem('yamb_theme') || 'dark') === 'dark'
            && ['leaderboard', 'statistics', 'settings', 'rules', 'globalChat', 'onlinePlayers', 'economy', 'solo', 'hotseat', 'opponent', 'invite'].includes(roomId);
    }

    shouldPlaySevernaRoomIntro(roomId) {
        return (localStorage.getItem('yamb_theme') || 'dark') === 'severna'
            && ['leaderboard', 'statistics', 'settings', 'rules', 'globalChat', 'onlinePlayers', 'economy', 'hotseat', 'opponent', 'invite', 'solo'].includes(roomId);
    }

    shouldPlayThemedRoomIntro(roomId) {
        const activeTheme = localStorage.getItem('yamb_theme') || 'dark';
        if (roomId === 'mailbox') return Boolean(this.getMainRoomPackSource(activeTheme, roomId));
        return (['light', 'medium', 'winter', 'neon', 'amethyst', 'moon'].includes(activeTheme)
            && ['leaderboard', 'statistics', 'settings', 'rules', 'globalChat', 'onlinePlayers',
                'economy', 'solo', 'hotseat', 'opponent', 'invite'].includes(roomId))
            || this.shouldPlayGreenRoomIntro(roomId)
            || this.shouldPlayEasterRoomIntro()
            || this.shouldPlayDesertRoomIntro(roomId)
            || this.shouldPlaySevernaRoomIntro(roomId);
    }

    playEasterRoomIntro(roomId, onComplete, { afterIntro = false } = {}) {
        if (this.easterRoomIntroPlaying) return;
        this.reportMonitorRoomVisit(roomId);
        // Intro daje dovoljno vremena da se PNG paket izabrane sobe preuzme i
        // dekodira, bez produžavanja postojećeg trajanja animacije.
        this.prepareThemeRoomAssets(roomId);

        const rooms = {
            mailbox: { scale: 1 },
            leaderboard: {
                icon: 'assets/theme-packs/easter/canonical/leaderboard-room-identity/leaderboard-room-v2.png?v=2',
                greenIcon: 'assets/green-soft-clay/canonical/leaderboard-room-identity/leaderboard-room-v1.png?v=1',
                desertIcon: 'assets/theme-packs/desert/canonical/leaderboard-room-identity/leaderboard-room-v2.png?v=2',
                severnaIcon: 'assets/theme-packs/severna/canonical/leaderboard-room-identity/leaderboard-room-v2.png?v=2',
                scale: 1.16,
                label: () => gt('hs_title') || 'TOP LISTA'
            },
            statistics: {
                icon: 'assets/theme-packs/easter/canonical/statistics-room-identity/statistics-room-v1.png',
                greenIcon: 'assets/green-soft-clay/canonical/statistics-room-identity/statistics-room-v1.png?v=1',
                desertIcon: 'assets/theme-packs/desert/canonical/statistics-room-identity/statistics-room-v1.png',
                severnaIcon: 'assets/theme-packs/severna/canonical/statistics-room-identity/statistics-room-v1.png',
                scale: 1.06,
                label: () => gt('menu_stats') || 'STATISTIKA'
            },
            settings: {
                icon: 'assets/theme-packs/easter/canonical/settings-room-identity/settings-room-v1.png',
                greenIcon: 'assets/green-soft-clay/canonical/settings-room-identity/settings-room-v1.png?v=1',
                desertIcon: 'assets/theme-packs/desert/canonical/settings-room-identity/settings-room-v1.png',
                severnaIcon: 'assets/theme-packs/severna/canonical/settings-room-identity/settings-room-v1.png',
                scale: 1,
                label: () => gt('menu_settings') || 'PODEŠAVANJA'
            },
            rules: {
                icon: 'assets/theme-packs/easter/canonical/rules-room-identity/rules-room-v1.png',
                greenIcon: 'assets/green-soft-clay/canonical/rules-room-identity/rules-room-v1.png?v=1',
                desertIcon: 'assets/theme-packs/desert/canonical/rules-room-identity/rules-room-v1.png',
                severnaIcon: 'assets/theme-packs/severna/canonical/rules-room-identity/rules-room-v1.png',
                scale: 1.16,
                label: () => gt('menu_rules') || 'PRAVILA'
            },
            solo: {
                icon: 'assets/theme-packs/easter/canonical/solo-room-identity/solo-room-v1.png?v=1',
                greenIcon: 'assets/green-soft-clay/canonical/solo-room-identity/solo-room-v1.png?v=1',
                desertIcon: 'assets/theme-packs/desert/canonical/solo-room-identity/solo-room-v1.png?v=1',
                severnaIcon: 'assets/theme-packs/severna/canonical/solo-room-identity/solo-room-v1.png?v=1',
                scale: 1,
                label: () => gt('menu_solo') || ((localStorage.getItem('yamb_lang') || 'sr').startsWith('en') ? 'SOLO GAME' : 'SOLO IGRA')
            },
            hotseat: {
                icon: 'assets/theme-packs/easter/canonical/hotseat-room-identity/hotseat-room-v1.png',
                greenIcon: 'assets/green-soft-clay/canonical/hotseat-room-identity/hotseat-room-v1.png?v=1',
                desertIcon: 'assets/theme-packs/desert/canonical/hotseat-room-identity/hotseat-room-v1.png',
                severnaIcon: 'assets/theme-packs/severna/canonical/hotseat-room-identity/hotseat-room-v1.png',
                scale: 1,
                label: () => (localStorage.getItem('yamb_lang') || 'sr').startsWith('en')
                    ? 'TWO PLAYERS HOTSEAT'
                    : 'DVA IGRAČA HOTSEAT'
            },
            opponent: {
                icon: 'assets/theme-packs/easter/canonical/online-random-room-identity/online-random-room-v1.png',
                greenIcon: 'assets/green-soft-clay/canonical/online-random-room-identity/online-random-room-v1.png?v=1',
                desertIcon: 'assets/theme-packs/desert/canonical/online-random-room-identity/online-random-room-v1.png',
                severnaIcon: 'assets/theme-packs/severna/canonical/online-random-room-identity/online-random-room-v1.png',
                scale: 1.2,
                label: () => (localStorage.getItem('yamb_lang') || 'sr').startsWith('en')
                    ? 'FIND OPPONENT'
                    : 'NAĐI PROTIVNIKA'
            },
            invite: {
                icon: 'assets/theme-packs/easter/canonical/invite-friend-room-identity/invite-friend-room-v1.png?v=1',
                greenIcon: 'assets/green-soft-clay/canonical/invite-friend-room-identity/invite-friend-room-v1.png?v=1',
                desertIcon: 'assets/theme-packs/desert/canonical/invite-friend-room-identity/invite-friend-room-v1.png?v=1',
                severnaIcon: 'assets/theme-packs/severna/canonical/invite-friend-room-identity/invite-friend-room-v1.png?v=1',
                scale: 1.05,
                label: () => (localStorage.getItem('yamb_lang') || 'sr').startsWith('en')
                    ? 'INVITE FRIEND'
                    : 'POZOVI PRIJATELJA'
            },
            globalChat: {
                icon: 'assets/theme-packs/easter/canonical/global-chat-room-identity/global-chat-room-v1.png?v=1',
                greenIcon: 'assets/green-soft-clay/canonical/global-chat-room-identity/global-chat-room-v1.png?v=1',
                desertIcon: 'assets/theme-packs/desert/canonical/global-chat-room-identity/global-chat-room-v1.png?v=1',
                severnaIcon: 'assets/theme-packs/severna/canonical/global-chat-room-identity/global-chat-room-v1.png?v=1',
                scale: 1,
                label: () => 'GLOBAL CHAT'
            },
            onlinePlayers: {
                icon: 'assets/theme-packs/easter/canonical/online-players-room-identity/online-players-room-v1.png?v=1',
                greenIcon: 'assets/green-soft-clay/canonical/online-players-room-identity/online-players-room-v1.png?v=1',
                desertIcon: 'assets/theme-packs/desert/canonical/online-players-room-identity/online-players-room-v1.png?v=1',
                severnaIcon: 'assets/theme-packs/severna/canonical/online-players-room-identity/online-players-room-v1.png?v=1',
                scale: 1,
                label: () => (localStorage.getItem('yamb_lang') || 'sr').startsWith('en')
                    ? 'ONLINE PLAYERS'
                    : 'ONLINE IGRAČI'
            },
            economy: {
                icon: 'assets/theme-packs/easter/ducats-undo-free-v3.png?v=3',
                greenIcon: 'assets/green-soft-clay/ducats-undo-free-v3.png?v=1',
                desertIcon: 'assets/theme-packs/desert/ducats-undo-free-v4.png?v=4',
                severnaIcon: 'assets/theme-packs/severna/ducats-undo-free-v4.png?v=4',
                scale: 1,
                lines: () => [
                    gt('menu_ducats') || 'DUKATI',
                    gt('undo_title') || 'ISPRAVI ZADNJI UPIS'
                ]
            }
        };
        const room = rooms[roomId];
        const overlay = document.getElementById('easter-room-intro');
        const iconElement = overlay?.querySelector('.easter-room-intro-mark');
        const titleElement = overlay?.querySelector('.easter-room-intro-title');
        if (!overlay || !titleElement) {
            onComplete();
            return;
        }

        if (!room) {
            onComplete();
            return;
        }

        const activeTheme = localStorage.getItem('yamb_theme') || 'dark';
        const roomPackIcon = this.getMainRoomPackSource(activeTheme, roomId);
        const introTheme = roomPackIcon
            ? activeTheme
            : activeTheme === 'dark' && room.greenIcon
            ? 'dark'
            : activeTheme === 'severna' && room.severnaIcon
            ? 'severna'
            : (activeTheme === 'desert' && room.desertIcon ? 'desert' : 'easter');
        const isEasterIconOnly = introTheme === 'easter'
            && ['leaderboard', 'statistics', 'settings', 'rules', 'hotseat', 'opponent', 'invite', 'globalChat', 'onlinePlayers', 'economy', 'solo'].includes(roomId);
        const isDesertIconOnly = introTheme === 'desert'
            && ['leaderboard', 'statistics', 'settings', 'globalChat', 'onlinePlayers', 'economy', 'solo'].includes(roomId);
        const isGreenIconOnly = introTheme === 'dark' && ['leaderboard', 'statistics', 'settings', 'rules', 'globalChat', 'onlinePlayers', 'economy', 'solo', 'hotseat', 'opponent', 'invite'].includes(roomId);
        const isIconOnly = !!roomPackIcon || isGreenIconOnly || isEasterIconOnly || isDesertIconOnly;

        if (iconElement) {
            iconElement.src = roomPackIcon || (introTheme === 'dark'
                ? room.greenIcon
                : introTheme === 'severna'
                ? room.severnaIcon
                : (introTheme === 'desert' ? room.desertIcon : room.icon));
            const roomIconScale = room.scale || 1;
            iconElement.style.setProperty('--easter-room-icon-scale', roomIconScale);
            iconElement.style.setProperty('--easter-room-icon-pulse-scale', roomIconScale * 1.035);
        }
        const titleLines = (isIconOnly ? [] : room.lines ? room.lines() : [room.label()])
            .map(line => String(line).replace(/^[^\p{L}\p{N}]+/u, '').trim().toUpperCase())
            .filter(Boolean);
        let waveIndex = 0;
        const createWaveLetters = (line) => Array.from(line).map(character => {
            const letter = document.createElement('span');
            letter.className = character === ' '
                ? 'easter-room-intro-wave-space'
                : 'easter-room-intro-wave-letter';
            letter.textContent = character === ' ' ? '\u00A0' : character;
            letter.style.setProperty('--wave-index', waveIndex++);
            return letter;
        });

        titleElement.classList.toggle('easter-room-intro-title--stacked', !isIconOnly && titleLines.length > 1);
        titleElement.classList.toggle('easter-room-intro-title--hidden', isIconOnly);
        titleElement.setAttribute('aria-hidden', isIconOnly ? 'true' : 'false');
        if (isIconOnly) {
            titleElement.replaceChildren();
            titleElement.removeAttribute('aria-label');
        } else if (titleLines.length > 1) {
            titleElement.replaceChildren(...titleLines.map((line, lineIndex) => {
                const lineElement = document.createElement('span');
                lineElement.className = `easter-room-intro-title-line easter-room-intro-title-line--${lineIndex + 1}`;
                lineElement.append(...createWaveLetters(line));
                return lineElement;
            }));
        } else {
            const title = titleLines[0] || '';
            titleElement.replaceChildren(...createWaveLetters(title));
        }
        if (!isIconOnly) titleElement.setAttribute('aria-label', titleLines.join(' – '));

        this.easterRoomIntroPlaying = true;
        overlay.classList.remove('theme-dark', 'theme-light', 'theme-medium', 'theme-winter',
            'theme-neon', 'theme-amethyst', 'theme-easter', 'theme-desert', 'theme-moon',
            'theme-severna', 'easter-room-intro--icon-only');
        overlay.classList.add(`theme-${introTheme}`);
        overlay.classList.toggle('easter-room-intro--icon-only', isIconOnly);
        overlay.classList.add('hidden');
        void overlay.offsetWidth;
        overlay.classList.remove('hidden');
        overlay.setAttribute('aria-hidden', 'false');

        if (!afterIntro) {
            setTimeout(() => {
                onComplete();
            }, window.ROOM_INTRO_TIMING?.openAtMs ?? 2400);
        }

        setTimeout(() => {
            overlay.classList.add('hidden');
            overlay.setAttribute('aria-hidden', 'true');
            this.easterRoomIntroPlaying = false;
            if (afterIntro) onComplete();
        }, window.ROOM_INTRO_TIMING?.durationMs ?? 3200);
    }

    async showMainMenu(options = {}) {
        // A server-closed online room must leave the game immediately. Reward
        // claiming and saving may wait on network/ads and must not keep a dead
        // duel on screen; pending rewards remain available for a later claim.
        if (!options.closedOnlineRoom && !options.deferPendingReward) {
            const rewardReady = await this.claimPendingRewardBeforeExternalNavigation();
            if (!rewardReady) return;
        }

        const leavingScreenId = document.querySelector('.screen.active')?.id;
        if (this.roomExitAdPending && ['highscores-screen', 'tournament-screen'].includes(leavingScreenId)) return;
        const showRoomExitAd = !options.closedOnlineRoom
            && !this.gameActive && !this.onlineMode && !this.isSpectator
            && ['highscores-screen', 'tournament-screen'].includes(leavingScreenId)
            && this.roomExitAdEntry?.screenId === leavingScreenId
            && Date.now() - this.roomExitAdEntry.enteredAt >= 8000;

        this.clearOnlineGameOverDelay();
        this.onlineGameOverFinishInProgress = false;
        const wasSpectator = this.isSpectator;
        this.clearOpponentReconnectGraceCountdown();
        if (this.turnTimerInterval) clearInterval(this.turnTimerInterval);
        this.turnTimerInterval = null;
        this.turnTimerDeadline = 0;
        const hadLiveGameContext = !wasSpectator && (this.gameActive || this.onlineMode || !!this.roomId);
        this.boardPending = false;
        this.boardMatchId = '';
        const wasLocalLiveGame = hadLiveGameContext && this.gameActive && !this.onlineMode;

        if (!options.closedOnlineRoom) await this.autoSaveGame(true);
        if (wasLocalLiveGame) this.pauseLocalGameClock();
        localStorage.removeItem('yamb_local_recovery_pending');
        this.setInviteBusyState(false);
        this.onlineRollPending = false;
        this.onlineTurnTimerPaused = false;
        this.coldStartRecoveryRoomId = '';

        if (wasSpectator) {
            if (this.spectateSyncRetryTimer) {
                clearTimeout(this.spectateSyncRetryTimer);
                this.spectateSyncRetryTimer = null;
            }
            this.spectateSyncRetryAttempts = 0;
            this.isSpectator = false;
            if (this.socket) this.socket.emit('stop_spectating');
            this.onlineMode = false;
            this.gameActive = false;
            this.roomId = null;
            this.onlineDuelType = null;
            this.lastOnlineGameResult = null;

            const btnBacaj = document.getElementById('btn-bacaj');
            const btnNajava = document.getElementById('btn-najava');
            if(btnBacaj) btnBacaj.style.display = 'flex';
            if(btnNajava) btnNajava.style.display = 'flex';

            const timerDisplay = document.getElementById('turn-timer-display');
            if (timerDisplay) {
                timerDisplay.style.display = 'none';
                timerDisplay.style.animation = 'none';
            }

            if (this.adMob && this.adMob.showInterstitial) {
                await this.adMob.showInterstitial();
            }
        }

        const menu = document.getElementById('game-dropdown-menu');
        if(menu) menu.classList.remove('active');
        document.getElementById('btn-game-menu-toggle')?.setAttribute?.('aria-expanded', 'false');

        // ---> DODATO OVDJE: Zaustavljanje muzike kada se pređe u glavni meni <---
        if(this.soundMgr) this.soundMgr.stopMusic();

        if (!wasSpectator && !options.skipBackToMenu && this.socket && this.socket.connected) {
            this.socket.emit('back_to_menu');
        }

        if (hadLiveGameContext) {
            if (this.onlineMode) localStorage.removeItem('yamb_active_online_room');
            this.gameActive = false;
            this.onlineMode = false;
            this.isSpectator = false;
            this.roomId = null;
            this.myOnlineIndex = 0;
            this.onlineDuelType = null;
            this.lastOnlineGameResult = null;
            this.currentOpponentPhoto = '';
            this.currentOpponentUid = null;
            this.timeLeft = 90;
        }

        // Animations can still be running after a Yamb or result celebration.
        // They must not remain over the menu (or restart there from a delayed timer).
        if (this.effectMgr) this.effectMgr.stop();
        if (showRoomExitAd && this.adMob?.showInterstitial) {
            this.roomExitAdPending = true;
            try {
                await this.adMob.showInterstitial();
            } catch (err) {
                console.warn('Interstitial pri izlasku iz sobe nije prikazan.', err);
            } finally {
                this.roomExitAdPending = false;
            }
        }
        this.roomExitAdEntry = null;
        this.navigateTo('main-menu');
        const waitingScreen = document.getElementById('waiting-screen');
        if (waitingScreen) waitingScreen.classList.remove('is-hosting-invite', 'is-friend-invite', 'is-random-online');

        if (this.turnTimerInterval) clearInterval(this.turnTimerInterval);

        const timerDisplay = document.getElementById('turn-timer-display');
        if (timerDisplay && !this.isSpectator) timerDisplay.style.display = 'none';

        if (this.friendsInterval) {
            clearInterval(this.friendsInterval);
            this.friendsInterval = null;
        }

        [1, 2].forEach(num => {
            const content = document.getElementById(`mode-content-${num}`);
            const resume = document.getElementById(`mode-resume-${num}`);
            if (content && resume) {
                content.style.display = 'flex';
                resume.style.display = 'none';
            }
        });
    }
    
    showRules(options = {}) {
        this.reportMonitorRoomVisit('rules');
        if (!options.skipRoomIntro && this.shouldPlayThemedRoomIntro('rules')) {
            this.playEasterRoomIntro('rules', () => this.showRules({ skipRoomIntro: true }));
            return;
        }

        if (typeof window.showGameRules === 'function') window.showGameRules();
    }
    
    async quitToMenu() { 
        if (this.onlineGameOverDelayActive) {
            return;
        }

        const confirmKey = this.isSpectator ? 'alert_spectate_quit_confirm' : 'alert_quit_confirm';
        const confirmOptions = !this.onlineMode && !this.isSpectator && [1, 2].includes(this.players.length)
            ? { contextClass: this.players.length === 1 ? 'solo' : 'hotseat' } : {};
        if (await this.modal.confirm(gt(confirmKey), confirmOptions)) {
            let backToMenuSent = false;
            if (this.gameActive && this.players.length > 1 && !this.isSpectator && this.onlineMode) {
                // Server jedini obračunava tehnički poraz, H2H, kaznene poene,
                // ligu i dukate. Šaljemo odmah, pre eventualnog interstitial oglasa.
                if (this.socket && this.socket.connected) {
                    this.socket.emit('back_to_menu');
                    backToMenuSent = true;
                }
            }

            if (!this.isSpectator && this.adMob && this.adMob.showInterstitial) {
                await this.adMob.showInterstitial();
            }

            this.showMainMenu({ skipBackToMenu: backToMenuSent });
        }
    }

    normalizeWaitingPlayerName(name) {
        const normalizedName = String(name || '').replace(/\s+/g, ' ').trim();
        return normalizedName || getFallbackPlayerName();
    }

    getCurrentOnlinePlayerName(candidateName = '') {
        const authUser = window.yambAuthState?.user || null;
        const normalizeName = (value) => String(value || '').replace(/\s+/g, ' ').trim();
        const fallbackName = normalizeName(getFallbackPlayerName());
        const fallbackKey = fallbackName.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
        const isPlaceholderName = (value) => {
            const key = normalizeName(value).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
            return !key || key === fallbackKey || key === 'igrac' || key === 'player';
        };

        const names = [
            authUser?.displayName,
            authUser?.name,
            candidateName,
            this.playerName,
            localStorage.getItem('yamb_player_name')
        ].map(normalizeName).filter(Boolean);

        const displayName = names.find(name => !isPlaceholderName(name)) || names[0] || fallbackName;

        this.playerName = displayName;
        localStorage.setItem('yamb_player_name', displayName);
        return displayName;
    }

    renderWaitingPlayerName(elementId, name) {
        const element = document.getElementById(elementId);
        if (!element) return;

        const displayName = this.normalizeWaitingPlayerName(name);
        // Nakon prijave ovo je stvarno ime, a ne prevodiva generička oznaka.
        // Uklanjanje data-lang sprečava da promena jezika vrati tekst "Igrač".
        element.removeAttribute('data-lang');
        element.textContent = displayName;
        element.title = displayName;
        element.style.removeProperty('font-size');

        const fitNameToCard = () => {
            if (!element.isConnected) return;

            const maxHeight = element.clientHeight;
            const maxWidth = element.clientWidth;
            if (!maxHeight || !maxWidth) return;

            let fontSize = parseFloat(window.getComputedStyle(element).fontSize) || 14;
            const minimumFontSize = 9.5;

            while (
                fontSize > minimumFontSize &&
                (element.scrollHeight > maxHeight + 1 || element.scrollWidth > maxWidth + 1)
            ) {
                fontSize -= 0.5;
                element.style.fontSize = `${fontSize}px`;
            }
        };

        window.requestAnimationFrame(fitNameToCard);
        if (document.fonts && document.fonts.ready) {
            document.fonts.ready.then(fitNameToCard).catch(() => {});
        }
    }

    async startPrivateHosting(options = {}) {
        if (!this.requireLogin()) return;
        this.reportMonitorRoomVisit('invite');

        const nickname = this.getCurrentOnlinePlayerName();
        if (!nickname) return;

        if (!options.skipRoomIntro && this.shouldPlayThemedRoomIntro('invite')) {
            this.playEasterRoomIntro('invite', () => this.startPrivateHosting({ skipRoomIntro: true }));
            return;
        }

        const roomId = "yamb-" + Math.random().toString(36).substring(2, 8);
        this.currentHostingRoomId = roomId; 
        
        let baseUrl = window.location.origin;
        if (typeof SERVER_URL !== 'undefined' && SERVER_URL.startsWith('http')) baseUrl = SERVER_URL;
        if (baseUrl.endsWith('/')) baseUrl = baseUrl.slice(0, -1);
        const shareUrl = baseUrl + "/?room=" + roomId;

        this.navigateTo('waiting-screen');
        const waitingScreen = document.getElementById('waiting-screen');
        if (waitingScreen) {
            waitingScreen.classList.add('is-hosting-invite');
            waitingScreen.classList.add('is-friend-invite');
            waitingScreen.classList.remove('is-random-online');
        }

        const titleEl = document.getElementById('waiting-title');
        if (titleEl) {
            titleEl.setAttribute('data-lang', 'ws_title_invite');
            titleEl.innerText = gt('ws_title_invite') || "POZOVI PRIJATELJA";
        }

        const msgEl = document.getElementById('wait-msg');
        if (msgEl) {
            msgEl.style.display = '';
            msgEl.setAttribute('data-lang', 'ws_msg_invite');
            msgEl.innerText = gt('ws_msg_invite') || "Odaberite prijatelja iz liste ili dodajte novog!";
        }
        
        const myImg = document.getElementById('waiting-my-img');
        const authImg = document.getElementById('auth-user-photo');
        if (myImg && authImg && authImg.src && authImg.src.includes('http')) myImg.src = authImg.src;
        else if (myImg) myImg.src = `https://ui-avatars.com/api/?name=${encodeURIComponent(nickname)}&background=333&color=E0C995`;
        
        this.renderWaitingPlayerName('waiting-my-name', nickname);
        
        const myStats = this.getFullLocalStats();
        const myH2HRecord = this.getLocalH2HRecordSummary();
        const myPowerEl = document.getElementById('waiting-my-power');
        if (myPowerEl) myPowerEl.innerText = this.calculatePowerIndex(myStats, true);
        
        this.renderWaitingH2HRecord('my', myH2HRecord);
        this.renderInviteOwnerRival();

        const oppBox = document.getElementById('waiting-opp-box');
        const vsBadge = document.getElementById('waiting-vs-badge');
        if (oppBox) oppBox.style.display = 'none'; 
        if (vsBadge) vsBadge.style.display = 'none';

        const shareArea = document.getElementById('share-area');
        if (shareArea) shareArea.classList.add('hidden');
        
        const linkInput = document.getElementById('invite-link');
        if (linkInput) linkInput.value = shareUrl; 
        
        const friendsContainer = document.getElementById('friends-list-container');
        if (friendsContainer) {
            friendsContainer.classList.remove('hidden');
            document.getElementById('friends-list').innerHTML = `<div class="loader" style="width: 25px; height: 25px; margin: 20px auto;"></div>`;
            this.initSocketConnection();
            setTimeout(() => { if(this.socket && this.socket.connected) this.socket.emit('get_friends_list'); }, 500);
            
            if (this.friendsInterval) clearInterval(this.friendsInterval);
            this.friendsInterval = setInterval(() => {
                const ws = document.getElementById('waiting-screen');
                if (ws && ws.classList.contains('active') && this.currentHostingRoomId) {
                    if (this.socket && this.socket.connected) this.socket.emit('get_friends_list');
                } else {
                    clearInterval(this.friendsInterval); 
                }
            }, 5000);
        }

        const hofContainer = document.getElementById('ws-hall-of-fame');
        if (hofContainer) hofContainer.classList.add('hidden');
        this.stopWaitingHofRotation();

        this.joinPrivateGame(nickname, roomId, true); 
    }

    async shareInvite() {
        const linkInput = document.getElementById('invite-link');
        if (!linkInput) return;
        
        const url = linkInput.value;
        const shareTitle = gt('invite_text') || 'Yamb of the Balkan';
        const shareText = gt('invite_share_msg') || 'Pridruži mi se u partiji Yamba! 🎲';

        if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Share) {
            try {
                await window.Capacitor.Plugins.Share.share({
                    title: shareTitle,
                    text: shareText,
                    url: url,
                    dialogTitle: gt('share_dialog_title') || 'Podeli link sa prijateljem'
                });
                return; 
            } catch (e) {
                console.log("Capacitor dijeljenje nije uspjelo:", e);
            }
        }

        if (navigator.share) {
            try {
                await navigator.share({
                    title: shareTitle,
                    text: shareText,
                    url: url
                });
                return; 
            } catch (err) {
                console.log("Web dijeljenje prekinuto ili nije uspjelo:", err);
            }
        } 
        
        try {
            await navigator.clipboard.writeText(shareText + " " + url);
            this.soundMgr.click();
            this.modal.alert(gt('alert_copied') || 'Link je kopiran! Pošaljite ga prijatelju.', gt('alert_copied_title') || 'KOPIRANO');
        } catch (err) {
            const tempInput = document.createElement("input");
            tempInput.value = shareText + " " + url;
            document.body.appendChild(tempInput);
            tempInput.select();
            document.execCommand("copy");
            document.body.removeChild(tempInput);
            
            this.soundMgr.click();
            this.modal.alert(gt('alert_copied') || 'Link je kopiran! Pošaljite ga prijatelju.', gt('alert_copied_title') || 'KOPIRANO');
        }
    }
    
    async joinPrivateGame(nickname, roomId, isHost = false) {
        if (!this.requireLogin()) return;

        const resolvedNickname = this.getCurrentOnlinePlayerName(nickname);

        this.navigateTo('waiting-screen');
        const waitingScreen = document.getElementById('waiting-screen');
        if (waitingScreen) {
            waitingScreen.classList.toggle('is-hosting-invite', Boolean(isHost));
            waitingScreen.classList.add('is-friend-invite');
            waitingScreen.classList.remove('is-random-online');
        }
        if (!isHost) {
            const titleEl = document.getElementById('waiting-title');
            if (titleEl) {
                titleEl.setAttribute('data-lang', 'ws_title_invite');
                titleEl.textContent = gt('ws_title_invite') || 'POZOVI PRIJATELJA';
            }
            const msgEl = document.getElementById('wait-msg');
            if (msgEl) {
                msgEl.style.display = '';
                msgEl.setAttribute('data-lang', 'ws_msg_join_invite');
                msgEl.textContent = gt('ws_msg_join_invite') || 'Povezivanje sa prijateljem...';
            }
            document.getElementById('share-area')?.classList.add('hidden');
        }

        const myImg = document.getElementById('waiting-my-img');
        const authImg = document.getElementById('auth-user-photo');
        if (myImg && authImg && authImg.src && authImg.src.includes('http')) {
            myImg.src = authImg.src;
        } else if (myImg) {
            myImg.src = `https://ui-avatars.com/api/?name=${encodeURIComponent(resolvedNickname)}&background=333&color=E0C995`;
        }

        this.renderWaitingPlayerName('waiting-my-name', resolvedNickname);
        
        const myStats = this.getFullLocalStats();
        const myH2HRecord = this.getLocalH2HRecordSummary();
        const myPowerEl = document.getElementById('waiting-my-power');
        if (myPowerEl) myPowerEl.innerText = this.calculatePowerIndex(myStats, true);
        
        this.renderWaitingH2HRecord('my', myH2HRecord);
        if (isHost) this.renderInviteOwnerRival();

        const oppBox = document.getElementById('waiting-opp-box');
        const vsBadge = document.getElementById('waiting-vs-badge');
        if (oppBox) {
            if (isHost) {
                oppBox.style.display = 'none'; 
            } else {
                oppBox.style.display = 'flex'; 
                const searchingUI = document.getElementById('waiting-opp-searching');
                const foundUI = document.getElementById('waiting-opp-found');
                if (searchingUI) searchingUI.style.display = 'flex';
                if (foundUI) foundUI.style.display = 'none';
                oppBox.classList.add('is-searching');
                oppBox.style.borderColor = 'rgba(255, 255, 255, 0.1)';
                oppBox.style.boxShadow = 'var(--glass-shadow)';
            }
        }
        if (vsBadge) vsBadge.style.display = isHost ? 'none' : 'grid';

        const friendsContainer = document.getElementById('friends-list-container');
        if (friendsContainer && !isHost) friendsContainer.classList.add('hidden');

        const hofContainer = document.getElementById('ws-hall-of-fame');
        if (hofContainer) hofContainer.classList.add('hidden');
        this.stopWaitingHofRotation();

        this.initSocketConnection();
        this.setupSocketListeners(resolvedNickname);

        const photoUrl = (authImg && authImg.src && authImg.src.includes('http')) ? authImg.src : '';

        const ready = await this.ensureSocketReadyForOnline(8000);
        if (!ready.ok) {
            this.showServerNotice(ready.reason || 'sys_no_conn', 'err_title');
            this.cancelOnline();
            return;
        }

        this.socket.emit('join_private_game', { nickname: resolvedNickname, roomId, photoUrl });
    }
    
    async setupOnline(mode = 'random', options = {}) {
        if (mode === 'random') this.reportMonitorRoomVisit('opponent');
        if (!this.requireLogin()) return;

        const nickname = this.getCurrentOnlinePlayerName();
        if (!nickname) return;
        if (mode === 'random') this.prepareThemeRoomAssets('opponent');

        if (mode === 'random' && !options.skipRoomIntro && this.shouldPlayThemedRoomIntro('opponent')) {
            this.playEasterRoomIntro('opponent', () => this.setupOnline('random', { skipRoomIntro: true }));
            return;
        }

        this.navigateTo('waiting-screen');
        const waitingScreen = document.getElementById('waiting-screen');
        if (waitingScreen) {
            waitingScreen.classList.remove('is-hosting-invite', 'is-friend-invite');
            waitingScreen.classList.add('is-random-online');
        }

        const titleEl = document.getElementById('waiting-title');
        if (titleEl) {
            titleEl.setAttribute('data-lang', 'ws_searching');
            titleEl.innerText = gt('ws_searching') || "TRAŽENJE PROTIVNIKA...";
        }

        const msgEl = document.getElementById('wait-msg');
        if (msgEl) {
            msgEl.style.display = '';
            msgEl.setAttribute('data-lang', 'ws_wait_msg');
            msgEl.innerText = gt('ws_wait_msg') || "Molimo sačekajte, spajamo vas sa prvim slobodnim igračem.";
        }

        const myImg = document.getElementById('waiting-my-img');
        const authImg = document.getElementById('auth-user-photo');
        if (myImg && authImg && authImg.src && authImg.src.includes('http')) myImg.src = authImg.src;
        else if (myImg) myImg.src = `https://ui-avatars.com/api/?name=${encodeURIComponent(nickname)}&background=333&color=E0C995`;
        
        this.renderWaitingPlayerName('waiting-my-name', nickname);
        
        const myStats = this.getFullLocalStats();
        const myH2HRecord = this.getLocalH2HRecordSummary();
        const myPowerEl = document.getElementById('waiting-my-power');
        if (myPowerEl) myPowerEl.innerText = this.calculatePowerIndex(myStats, true);
        
        this.renderWaitingH2HRecord('my', myH2HRecord);

        const oppBox = document.getElementById('waiting-opp-box');
        const vsBadge = document.getElementById('waiting-vs-badge');
        
        if (oppBox) {
            oppBox.style.display = 'flex';
            const searchingUI = document.getElementById('waiting-opp-searching');
            const foundUI = document.getElementById('waiting-opp-found');
            if (searchingUI) searchingUI.style.display = 'flex';
            if (foundUI) foundUI.style.display = 'none';
            oppBox.classList.add('is-searching');
            this.refreshWaitingOpponentSearchText();
        }
        if (vsBadge) vsBadge.style.display = 'grid';

        const friendsContainer = document.getElementById('friends-list-container');
        if (friendsContainer) friendsContainer.classList.add('hidden');
        
        const shareArea = document.getElementById('share-area');
        if (shareArea) shareArea.classList.add('hidden'); 

        const hofContainer = document.getElementById('ws-hall-of-fame');
        if (hofContainer) {
            hofContainer.classList.remove('hidden');
            this.loadHallOfFame();
        }
        
        this.initSocketConnection();
        this.setupSocketListeners(nickname);

        const ready = await this.ensureSocketReadyForOnline(8000);
        if (!ready.ok) {
            this.showServerNotice(ready.reason || 'sys_no_conn', 'err_title');
            this.cancelOnline();
            return;
        }

        // Random soba nije poziv prijatelju: stari status zauzetosti za
        // pozivnice ne sme da blokira ulazak u red za prvog slobodnog igrača.
        if (this.clientInviteBusy) this.setInviteBusyState(false);
        const photoUrl = (authImg && authImg.src && authImg.src.includes('http')) ? authImg.src : '';
        this.socket.emit('find_game', { nickname: nickname, photoUrl: photoUrl });
    }

    inferOnlineDuelType(roomId = this.roomId, payload = {}) {
        if (payload && payload.duelType) return payload.duelType;
        const id = String(roomId || '');
        if (id.startsWith('tourney_')) return 'tournament';
        if (id.startsWith('duel_')) return 'challenge';
        if (id.startsWith('yamb-')) return 'friend_invite';
        if (id.startsWith('room_')) return 'random';
        return this.onlineDuelType || 'online';
    }

    isTournamentOnlineDuel(roomId = this.roomId, payload = {}) {
        return this.inferOnlineDuelType(roomId, payload) === 'tournament';
    }

    emitOnlinePresencePing(force = false, options = {}) {
        const nativeVerified = options.nativeVerified === true;
        if (!this.gameActive || !this.onlineMode || this.isSpectator) return;
        if (!this.socket || !this.socket.connected || !this.roomId) return;
        if (this.appLifecyclePaused || this.nativeAppActive === false) return;
        if (document.visibilityState === 'hidden' && !nativeVerified) return;

        const now = Date.now();
        if (!force && this.lastOnlinePresencePingAt && now - this.lastOnlinePresencePingAt < 2000) return;

        this.lastOnlinePresencePingAt = now;
        this.socket.emit('online_presence_ping', {
            roomId: this.roomId,
            foreground: true,
            lifecycleEpisodeId: this.appLifecycleEpisodeId,
            lifecycleSeq: this.appLifecycleSequence,
            nativeVerified,
            nativeActive: typeof this.nativeAppActive === 'boolean' ? this.nativeAppActive : null,
            visibilityState: document.visibilityState || '',
            ...this.getConnectionDiagnosticSnapshot()
        });
    }

    formatReconnectGraceTime(ms) {
        const totalSeconds = Math.max(0, Math.ceil((Number(ms) || 0) / 1000));
        const minutes = Math.floor(totalSeconds / 60);
        const seconds = totalSeconds % 60;
        return `${minutes}:${String(seconds).padStart(2, '0')}`;
    }

    clearOpponentReconnectGraceCountdown() {
        this.opponentReconnectNoticeVersion = (this.opponentReconnectNoticeVersion || 0) + 1;
        if (this.opponentReconnectGraceTimer) {
            clearInterval(this.opponentReconnectGraceTimer);
            this.opponentReconnectGraceTimer = null;
        }
        if (this.opponentReconnectNoticeTimer) {
            clearTimeout(this.opponentReconnectNoticeTimer);
            this.opponentReconnectNoticeTimer = null;
        }
        this.opponentReconnectNoticeVisible = false;
        this.opponentReconnectGraceDeadline = 0;
        const timerDisplay = document.getElementById('turn-timer-display');
        const notice = document.getElementById('game-connection-notice');
        if (notice) {
            notice.hidden = true;
            notice.textContent = '';
        }
        if (timerDisplay?.classList.contains('timer-turn--disconnected')) {
            timerDisplay.classList.remove('timer-turn--disconnected');
            timerDisplay.replaceChildren();
            timerDisplay.style.display = 'none';
        }
        const gameScene = document.getElementById('game-scene');
        if (gameScene) gameScene.classList.remove('opponent-reconnecting');
    }

    showOpponentReconnectGraceCountdown(data = {}) {
        const remainingMs = Number(data.remainingMs ?? data.disconnectGraceRemainingMs ?? data.graceMs);
        const hasDeadline = Number.isFinite(remainingMs) && remainingMs >= 0;
        const safeRemainingMs = hasDeadline ? remainingMs : 0;

        this.clearOpponentReconnectGraceCountdown();
        this.onlineTurnTimerPaused = true;
        const noticeVersion = this.opponentReconnectNoticeVersion;
        const roomId = this.roomId;
        if (this.turnTimerInterval) clearInterval(this.turnTimerInterval);
        this.turnTimerInterval = null;
        this.turnTimerDeadline = 0;
        if (hasDeadline) {
            this.opponentReconnectGraceDeadline = Date.now() + safeRemainingMs;
        }

        const render = () => {
            if (this.opponentReconnectNoticeVersion !== noticeVersion || this.roomId !== roomId) return;
            const timerDisplay = document.getElementById('turn-timer-display');
            if (!timerDisplay) return;

            const msLeft = this.opponentReconnectGraceDeadline
                ? Math.max(0, this.opponentReconnectGraceDeadline - Date.now())
                : 0;
            const waiting = gt('connection_wait_short');
            const text = hasDeadline ? this.formatReconnectGraceTime(msLeft)
                : (waiting && waiting !== 'connection_wait_short' ? waiting : 'Pauza');

            timerDisplay.style.display = 'flex';
            timerDisplay.classList.remove('timer-turn--opponent', 'timer-turn--urgent', 'timer-turn--expired', 'timer-turn--spectator');
            timerDisplay.classList.add('timer-turn--disconnected');
            timerDisplay.replaceChildren();
            const label = document.createElement('span');
            label.textContent = text;
            timerDisplay.appendChild(label);
            timerDisplay.style.animation = 'none';

            // Only the server can confirm recovery or the final result. Keep 0:00
            // visible instead of returning to a stale turn timer at grace expiry.
            if (hasDeadline && msLeft <= 0 && this.opponentReconnectGraceTimer) {
                clearInterval(this.opponentReconnectGraceTimer);
                this.opponentReconnectGraceTimer = null;
            }
        };

        const showNotice = () => {
            if (this.opponentReconnectNoticeVersion !== noticeVersion || this.roomId !== roomId) return;
            this.opponentReconnectNoticeTimer = null;
            this.opponentReconnectNoticeVisible = true;
            const gameScene = document.getElementById('game-scene');
            const isRandomOpponentRoom = this.inferOnlineDuelType(this.roomId, { duelType: this.onlineDuelType }) === 'random';
            if (gameScene) gameScene.classList.toggle('opponent-reconnecting', isRandomOpponentRoom);
            const notice = document.getElementById('game-connection-notice');
            if (notice) {
                // The server broadcasts this signal to both players.
                const translated = gt('connection_paused_notice');
                notice.textContent = translated && translated !== 'connection_paused_notice' ? translated
                    : 'Partija je pauzirana zbog prekida veze. Čekamo ponovno povezivanje.';
                notice.hidden = false;
            }

            render();
            if (hasDeadline && this.opponentReconnectGraceDeadline > Date.now()) {
                this.opponentReconnectGraceTimer = setInterval(render, 1000);
            }
        };

        // Server odmah pauzira autoritativni tajmer i blokira poteze, ali kratki
        // mobilni prekid ne treba da bljesne kao greska. Sync odgovori bez ovog
        // parametra i dalje odmah prikazuju stvarni, duzi prekid.
        const requestedDelayMs = Math.max(0, Number(data.noticeDelayMs) || 0);
        const noticeDelayMs = safeRemainingMs > 0
            ? Math.min(requestedDelayMs, Math.max(0, safeRemainingMs - 1000))
            : requestedDelayMs;
        if (noticeDelayMs > 0) {
            this.opponentReconnectNoticeTimer = setTimeout(showNotice, noticeDelayMs);
        } else {
            showNotice();
        }
    }

    confirmOnlineBoard(data) {
        if (!this.socket?.connected || !this.boardPending || this.openingBoard || !this.gameActive || !this.onlineMode || this.isSpectator ||
            data?.roomId !== this.roomId || data.matchId !== this.boardMatchId || document.hidden ||
            this.appLifecyclePaused || this.nativeAppActive === false || this.onlineTurnTimerPaused) return;
        if (!document.getElementById('game-scene')?.classList.contains('active') ||
            !document.querySelector(`#ptable-${this.myOnlineIndex} .score-btn`)) return;
        const roll = document.getElementById('btn-bacaj');
        if (!roll || (this.currentPlayerIdx === this.myOnlineIndex && roll.disabled)) return;
        const rect = roll.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const target = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        if (!roll.contains(target) && !(roll.disabled && target === roll.parentElement)) return;
        this.socket.emit('online_board_ready', { roomId: this.roomId, matchId: this.boardMatchId });
    }

    startClientTimer(initialTimeLeft = 90) {
        if (this.turnTimerInterval) clearInterval(this.turnTimerInterval);
        this.turnTimerInterval = null;
        this.turnTimerDeadline = 0;
        this.clearOpponentReconnectGraceCountdown();
        if (!this.onlineMode || this.isSpectator || !this.gameActive || this.boardPending) {
            this.updateStatusLabel();
            return;
        }
        this.onlineTurnTimerPaused = false;

        const parsedInitialTimeLeft = Number(initialTimeLeft);
        const secondsLeft = Number.isFinite(parsedInitialTimeLeft)
            ? Math.max(-3, Math.min(90, parsedInitialTimeLeft))
            : 90;
        this.timeLeft = Math.ceil(secondsLeft);
        this.turnTimerDeadline = Date.now() + secondsLeft * 1000;
        this.lastTimeoutCheckAt = 0;
        this.updateStatusLabel();
        this.emitOnlinePresencePing(true);

        const roomId = this.roomId;
        let nextStateSyncAt = Date.now() + 10000;
        const interval = setInterval(() => {
            // A queued callback from an old room/turn must not change the new one.
            if (this.turnTimerInterval !== interval || this.roomId !== roomId
                || !this.onlineMode || !this.gameActive || this.isSpectator || this.onlineTurnTimerPaused) return;
            const now = Date.now();
            this.timeLeft = Math.max(-3, Math.ceil((this.turnTimerDeadline - now) / 1000));
            this.updateStatusLabel();
            this.emitOnlinePresencePing();

            const isMyTurn = (this.currentPlayerIdx === this.myOnlineIndex) && !this.isSpectator;
            
            // ---> FIX: ANTI-DESYNC POLLING (Popravlja Deadlock pri gubitku paketa) <---
            if (!isMyTurn && this.socket?.connected && this.roomId) {
                // Ako čekamo protivnika, tiho pitamo server za pravo stanje svakih 10 sekundi
                if (now >= nextStateSyncAt) {
                    nextStateSyncAt = now + 10000;
                    console.log("🔄 ANTI-DESYNC: Tiha provera stanja sa serverom da sprečimo zaglavljivanje...");
                    this.socket.emit('request_state_sync', { roomId: this.roomId });
                }
            }

            if (this.timeLeft <= -3) {
                if (!isMyTurn && this.socket?.connected && this.roomId) {
                    if (this.lastTimeoutCheckAt && now - this.lastTimeoutCheckAt < 3000) return;
                    this.lastTimeoutCheckAt = now;
                    console.log("🛡️ SAFETY NET: Tajmer na nuli! Tražim tehničku pobedu od servera...");
                    this.socket.emit('check_timeout', { roomId: this.roomId });
                }
            }
        }, 1000);
        this.turnTimerInterval = interval;
    }
    
    announcedRowButtonLabel(row) {
        const raw = String(row ?? '');
        const key = raw === 'Ful' ? 'row_full' : `row_${raw.toLowerCase()}`;
        const localized = gt(key);
        return localized && localized !== key ? localized : raw;
    }

    updateStatusLabel() {
        const statusLbl = document.getElementById('lbl-status');
        if (statusLbl) {
            if (window.skinRollCounter) window.skinRollCounter.render(this.brojBacanja);
            else statusLbl.innerHTML = `${gt('status_roll') || "BACANJE"}: ${this.brojBacanja} / 3`;
        }

        const timerDisplay = document.getElementById('turn-timer-display');
        if (timerDisplay) {
            if (this.opponentReconnectNoticeVisible) return;
            timerDisplay.classList.remove('timer-turn--disconnected');
            if (this.boardPending && this.onlineMode && this.gameActive && !this.isSpectator) {
                timerDisplay.textContent = gt('online_board_wait');
                timerDisplay.style.display = 'flex';
                timerDisplay.style.animation = 'none';
                timerDisplay.classList.remove('timer-turn--urgent', 'timer-turn--expired', 'timer-turn--opponent', 'timer-turn--spectator');
                return;
            }
            if (this.isSpectator) {
                timerDisplay.classList.remove('timer-turn--opponent', 'timer-turn--urgent', 'timer-turn--expired');
                timerDisplay.classList.add('timer-turn--spectator');
                timerDisplay.style.display = 'flex';
                timerDisplay.innerHTML = `<span class="spectator-live-pill" style="color:#fff; background:var(--danger); padding:4px 10px; border-radius:12px; font-weight:900; font-size:0.8rem; letter-spacing:1px; box-shadow:0 0 10px rgba(244,67,54,0.6);"><img class="theme-online-spectator-icon" data-online-role="spectate" src="${window.themeOnlinePlayers.asset('spectate')}" alt="" aria-hidden="true" decoding="async"> ${gt('live_badge') || 'UŽIVO'}</span>`;
                timerDisplay.style.animation = 'pulse 2s infinite';
            } else if (this.onlineMode && this.gameActive) {
                timerDisplay.classList.remove('timer-turn--spectator');
                timerDisplay.style.display = 'flex';
                const isMyTurn = (this.currentPlayerIdx === this.myOnlineIndex) && !this.isSpectator;

                const isUrgent = this.timeLeft <= 10;
                timerDisplay.classList.toggle('timer-turn--opponent', !isMyTurn && !isUrgent);
                timerDisplay.classList.toggle('timer-turn--urgent', isUrgent);
                timerDisplay.classList.toggle('timer-turn--expired', this.timeLeft <= 0);

                // Opponent's timer needs a universal high-contrast color: some themes use a light background.
                const color = isUrgent ? 'var(--gh-urgent-ink)' : 'var(--gh-ink)';
                
                if (this.timeLeft <= 0) {
                    timerDisplay.innerHTML = `<span style="color:var(--gh-urgent-ink); font-size: 0.8rem;">${gt('timeout_grace') || 'Ističe...'}</span>`;
                    timerDisplay.style.animation = 'none';
                } else {
                    timerDisplay.innerHTML = `<span style="color:${color};">${this.timeLeft}s</span>`;
                    timerDisplay.style.animation = 'none';
                }
                
            } else {
                timerDisplay.classList.remove('timer-turn--opponent', 'timer-turn--urgent', 'timer-turn--expired', 'timer-turn--spectator');
                timerDisplay.style.display = 'none';
                timerDisplay.style.animation = 'none';
            }
        }
    }

    setupRoomInviteListeners() {
        if (!this.socket) return;
        this.socket.off('incoming_room_invite');
        this.socket.off('room_invite_accepted');
        this.socket.off('room_invite_declined');
        this.socket.off('room_invite_busy');
        this.socket.off('room_invite_expired');

        const showRoomInviteStatus = (key, fallback, data = {}, options = {}) => {
            const safeName = this.escapeHtml(data.targetName || data.name || getFallbackPlayerName());
            const text = (gt(key) || fallback).replace('{0}', safeName);
            const title = gt('alert_invite_title') || "POZIVNICA";
            if (typeof window.showNotification === 'function') {
                const theme = localStorage.getItem('yamb_theme') || 'dark';
                window.showNotification(title, text, {
                    icon: this.getMainRoomPackSource(theme, 'invite')
                        || 'assets/green-soft-clay/canonical/invite-friend-room-identity/invite-friend-room-v1.png?v=1',
                    className: 'invite-room-toast',
                    ...options
                });
            } else {
                this.modal.alert(text, title);
            }
        };

        this.socket.on('room_invite_accepted', (data = {}) => {
            showRoomInviteStatus('room_invite_accepted', 'Igrač {0} je prihvatio pozivnicu.', data);
        });

        this.socket.on('room_invite_declined', (data = {}) => {
            showRoomInviteStatus('room_invite_declined', 'Igrač {0} je odbio pozivnicu.', data);
        });

        this.socket.on('room_invite_busy', (data = {}) => {
            showRoomInviteStatus('room_invite_busy', 'Igrač {0} je trenutno zauzet.', data);
        });

        this.socket.on('room_invite_expired', (data = {}) => {
            showRoomInviteStatus('room_invite_expired', 'Igrač {0} nije odgovorio na pozivnicu.', data);
        });

        this.socket.on('incoming_room_invite', async (data) => {
            let realHostName = data.hostName;
            let hostSocketId = data.hostSocketId || null;
            const inviteId = data.inviteId || '';
            const expiresAt = data.expiresAt || 0;
            const sendRoomInviteResponse = (payload = {}) => {
                if (!this.socket || !this.socket.connected) return Promise.resolve({ ok: false, reason: 'sys_no_conn' });
                return this.emitSocketAck('room_invite_response', {
                    hostSocketId,
                    roomId: data.roomId,
                    inviteId,
                    ...payload
                }, 2500);
            };

            if (data.hostName && data.hostName.includes('|||')) {
                const parts = data.hostName.split('|||');
                realHostName = parts[0];
                hostSocketId = hostSocketId || parts[1];
            }

            if (this.isDoNotDisturbActive()) {
                sendRoomInviteResponse({ accepted: false, busy: true });
                return;
            }

            const msg = (gt('alert_room_invite') || "Vaš prijatelj {0} vas poziva u privatnu sobu. Želite li da igrate?").replace('{0}', this.escapeHtml(realHostName || getFallbackPlayerName()));
            const accepted = await this.modal.confirm(msg);

            if (accepted && expiresAt && Date.now() > expiresAt) {
                this.modal.alert(gt('room_invite_expired_self') || 'Istekao je rok za odgovor na pozivnicu.', gt('modal_title_info') || "INFO");
                return;
            }

            if (accepted) {
                const response = await sendRoomInviteResponse({ accepted: true });
                if (!response.ok && response.reason !== 'err_friend_timeout') {
                    this.showServerNotice(response.reason || 'err_server_conn', 'err_title');
                    return;
                }
                this.inviteDetected = true;
                this.currentHostingRoomId = null;
                this.navigateTo('splash-screen');
                setTimeout(() => { this.joinPrivateGame(this.playerName, data.roomId); }, 800);
            } else {
                sendRoomInviteResponse({ accepted: false });
                this.setInviteBusyState(false);
            }
        });
    }

    setupSocketListeners(nickname) { 
        if(!this.socket) return;
        
        this.socket.off('room_full');
        this.socket.off('private_waiting');
        this.socket.off('game_start');
        this.socket.off('board_ready_check');
        this.socket.on('board_ready_check', data => {
            requestAnimationFrame(() => this.confirmOnlineBoard(data));
        });
        this.socket.off('remote_move');
        this.socket.off('remote_roll');
        this.socket.off('remote_hold');
        this.socket.off('remote_announce');
        this.duelChat?.bind(this.socket);
        this.socket.off('opponent_left');
        this.socket.off('rematch_requested');
        this.socket.off('rematch_started');
        this.socket.off('incoming_friend_req');
        this.socket.off('friend_req_accepted');
        this.socket.off('friend_req_declined'); 
        this.socket.off('friends_list_data');
        this.socket.off('friendships_changed');
        this.socket.off('search_results');
        
        this.socket.off('request_state_sync');
        this.socket.off('sync_state_response');
        this.socket.off('spectate_started');

        this.socket.off('global_highscores_data');
        this.socket.on('global_highscores_data', (data) => {
            if (this.topListManager) this.topListManager.handleGlobalPage(data);
        });

        this.socket.off('weekly_top3_data');
        this.socket.on('weekly_top3_data', (data) => {
            this.renderHallOfFame(data);
        });
        this.socket.off('waiting_top3_data');
        this.socket.on('waiting_top3_data', (payload) => {
            if (payload && payload.period && payload.period !== this.waitingHofPeriod) return;
            this.renderHallOfFame(payload && Array.isArray(payload.data) ? payload.data : payload);
        });

        this.socket.off('opponent_connection_lost');
        this.socket.on('opponent_connection_lost', (data = {}) => {
            if (!this.gameActive || this.isSpectator || !this.isOnlineRecoveryEventRelevant(data.roomId)) return;

            this.onlineTurnTimerPaused = true;
            if (this.turnTimerInterval) clearInterval(this.turnTimerInterval);
            this.showOpponentReconnectGraceCountdown({ ...data, noticeDelayMs: 1500 });

            const btnBacaj = document.getElementById('btn-bacaj');
            if (btnBacaj) btnBacaj.disabled = true;

            const btnNajava = document.getElementById('btn-najava');
            if (btnNajava) btnNajava.disabled = true;

            this.updateTableVisuals();
        });

        this.socket.off('opponent_connection_restored');
        this.socket.on('opponent_connection_restored', (data = {}) => {
            if (!this.gameActive || this.isSpectator || !this.isOnlineRecoveryEventRelevant(data.roomId)) return;
            const reconnectNoticeWasVisible = this.opponentReconnectNoticeVisible;
            this.clearOpponentReconnectGraceCountdown();

            const restoredUid = String(data.restoredUid || '');
            const myUid = String(this.playerId || localStorage.getItem('yamb_uid') || '');
            const restoredOpponent = !restoredUid || !myUid || restoredUid !== myUid;
            const isRandomOpponentRoom = this.inferOnlineDuelType(this.roomId, { duelType: this.onlineDuelType }) === 'random';
            const gameScene = document.getElementById('game-scene');
            if (gameScene) gameScene.classList.remove('opponent-reconnecting');

            if (restoredOpponent && reconnectNoticeWasVisible && typeof window.showNotification === 'function') {
                window.showNotification(
                    gt('info_title') || "INFO",
                    gt('opp_reconnected') || "Protivnik se vratio u igru!",
                    isRandomOpponentRoom
                        ? {
                            icon: this.getOnlineRandomStateSource(localStorage.getItem('yamb_theme') || 'dark', 'reconnected'),
                            className: 'opponent-reconnected-toast'
                        }
                        : {}
                );
            }

            this.requestOnlineStateSync(this.roomId);
        });

        this.socket.off('room_spectators_count');
        this.socket.on('room_spectators_count', (count) => {
            this.updateSpectatorIcon(count);
        });

        this.socket.off('quarter_reward_check_result');
        this.socket.on('quarter_reward_check_result', (result = {}) => {
            if (result.ok || result.permanent) {
                localStorage.removeItem('yamb_pending_quarter_check');
            }
        });

        this.socket.off('quarter_reward');
        this.socket.on('quarter_reward', (data) => {
            const { rank, reward } = data;

            if (typeof updateMainMenuDashboard === 'function') {
                updateMainMenuDashboard();
            }
            
            this.soundMgr.win();
            this.effectMgr.celebrateWin('gold_rain');
            
            const medalType = rank === 1 ? 'gold' : rank === 2 ? 'silver' : 'bronze';
            const activeQlRewardTheme = localStorage.getItem('yamb_theme') || 'dark';
            const qlMedalSource = getThemeMedalSource('quarterlyLeague', medalType, activeQlRewardTheme);
            let medalja = `<span class="ql-quarter-reward-medal"><img class="ql-placement-medal ql-placement-medal--reward" src="${qlMedalSource}" alt="" aria-hidden="true" decoding="async"></span>`;
            let msg = (gt('quarter_reward_msg') || `Čestitamo! Osvojili ste {0}. mesto {1} u Kvartalnoj ligi i nagradu od {2} ${dukatIconHtml()}!`)
                        .replace('{0}', rank).replace('{1}', medalja).replace('{2}', reward);
            
            const quarterRewardTitle = gt('quarter_reward_title') || "KRAJ KVARTALA 🏆";
            this.modal.alert(msg, activeQlRewardTheme === 'dark'
                ? quarterRewardTitle.replace(/\s*🏆/gu, '') : quarterRewardTitle);
        });

        this.socket.off('game_over_timeout');
        this.socket.on('game_over_timeout', async (data) => {
            if (!data?.roomId || !this.gameActive || !this.onlineMode || this.roomId !== data.roomId) {
                console.log("ℹ️ Ignorišem zakašnjeli timeout druge sobe:", data?.roomId);
                return;
            }
            this.onlineDuelType = this.inferOnlineDuelType(this.roomId, data);
            if (this.turnTimerInterval) clearInterval(this.turnTimerInterval);
            this.clearOpponentReconnectGraceCountdown();
            this.onlineTurnTimerPaused = false;
            this.gameActive = false;
            
            if (this.isSpectator) {
                this.modal.alert(gt('timeout_spectator') || "Igraču je isteklo vreme.", gt('timeout_title') || "KRAJ PARTIJE");
                this.cancelOnline();
                return;
            }

            const iAmWinner = (this.socket.id === data.winnerId);

            let myAvg = this.stats && this.stats.games > 0 ? Math.round(this.stats.totalScoreSum / this.stats.games) : 500;
            if (isNaN(myAvg) || myAvg < 0) myAvg = 500;
            if (myAvg > 2000) myAvg = 2000;
            const winnerReward = Number.isFinite(Number(data.winnerReward)) ? Math.max(0, Math.floor(Number(data.winnerReward))) : myAvg;
            const coinPenalty = Number.isFinite(Number(data.coinPenalty)) ? Math.max(0, Math.floor(Number(data.coinPenalty))) : myAvg;

            if (iAmWinner) {
                this.soundMgr.win();

                if (window.kvartalnaLiga && !data.serverApplied && !data.leagueStatus) {
                    window.kvartalnaLiga.addPoints(winnerReward);
                }

                this.updateStats(winnerReward, 'win', 0, true, { skipH2H: !!data.serverApplied, serverApplied: !!data.serverApplied });

                await this.showTechnicalGameOver({
                    resultType: 'win',
                    winnerName: data.winnerName || this.playerName,
                    loserName: data.loserName || data.opponent || 'Protivnik',
                    rewardAmount: winnerReward,
                    penaltyAmount: coinPenalty,
                    message: gt('timeout_technical_win_msg') || 'Protivniku je isteklo vreme. Tehnička pobeda.'
                });
            } else {
                this.soundMgr.loss();

                let penalty = data.penalty !== undefined ? data.penalty : 50;
                
                if (penalty > 0 && !data.serverApplied) {
                    this.stats = this.stats || {};
                    this.stats.penaltyPoints = (this.stats.penaltyPoints || 0) + penalty;
                    localStorage.setItem('yamb_stats', JSON.stringify(this.stats));
                }

                let penStr = (gt('penalty_msg') || "Kazna zbog odugovlačenja: -{0} Power Index poena.").replace('{0}', penalty);
                let msgDodatak = penalty > 0 ? `<br><br><span style="color:var(--danger); font-weight:bold;">${penStr}</span>` : '';

                if (window.kvartalnaLiga && !data.serverApplied && !data.leagueStatus) {
                    window.kvartalnaLiga.addPoints(-coinPenalty);
                }

                if (window.kvartalnaLiga && data.leagueStatus !== 'quarter_closed') {
                    let ptsLostStr = (gt('league_pts_lost') || `-{0} poena u Ligi<br>-{0} ${dukatIconHtml()} Dukata`).replace(/\{0\}/g, coinPenalty);
                    msgDodatak += `<br><span style="color:var(--danger); font-weight:bold;">${ptsLostStr}</span>`;
                }

                this.updateStats(0, 'loss', 0, true, { skipH2H: !!data.serverApplied, serverApplied: !!data.serverApplied });

                await this.showTechnicalGameOver({
                    resultType: 'loss',
                    winnerName: data.winnerName || 'Protivnik',
                    loserName: data.loserName || this.playerName,
                    rewardAmount: winnerReward,
                    // Zero ducats is a valid server penalty; Power Index points
                    // are a separate unit and must never replace that amount.
                    penaltyAmount: coinPenalty,
                    // The room-wide server message describes the winner's perspective.
                    // Render the losing player's own localized timeout explanation.
                    message: (gt('timeout_loss_msg') || "Isteklo vam je vreme!") + msgDodatak
                });
            }
        });

        this.socket.on('spectate_started', (data) => {
            this.onlineMode = true;
            this.isSpectator = true;
            // Tematski spectator prikaz prati aktivnog igrača samo pri promeni poteza,
            // kako ručno pomeranje između dve pune table ne bi bilo vraćano unazad.
            this.dualBoardLastFollowedPlayerIdx = null;
            this.gameActive = true;
            this.roomId = data.roomId;
            this.modeTag = "Spectator";
            this.players = [];
            this.allScores = [];
            this.currentPlayerIdx = 0;
            this.myOnlineIndex = -1;
            this.brojBacanja = 0;
            this.kockiceVals = [0,0,0,0,0,0];
            this.zadrzane = [false,false,false,false,false,false];
            this.najavaAktivna = false;
            this.najavljenoPolje = null;

            this.navigateTo('game-scene');

            const tablesContainer = document.getElementById('tables-container');
            if (tablesContainer) tablesContainer.innerHTML = '';

            const btnBacaj = document.getElementById('btn-bacaj');
            const btnNajava = document.getElementById('btn-najava');
            if(btnBacaj) btnBacaj.style.display = 'none';
            if(btnNajava) btnNajava.style.display = 'none';

            this.updateDiceVisuals();
            this.updateStatusLabel();
            this.requestSpectateStateSync({ attempts: 5, delayMs: 900 });
        });

        this.socket.on('request_state_sync', (request = {}) => {
            if (this.gameActive && !this.isSpectator) {
                console.log("📤 Šaljem osveženo stanje table (uključujući igrače)...");
                this.socket.emit('sync_state_response', {
                    roomId: this.roomId,
                    targetSocketId: request.senderSocketId || request.targetSocketId || '',
                    players: this.players,
                    allScores: this.allScores,
                    currentPlayerIdx: this.currentPlayerIdx,
                    brojBacanja: this.brojBacanja,
                    kockiceVals: this.kockiceVals,
                    zadrzane: this.zadrzane,
                    najavaAktivna: this.najavaAktivna,
                    najavljenoPolje: this.najavljenoPolje
                });
            }
        });

        this.socket.on('sync_state_response', (data) => {
            if (!this.isCurrentRoomPayload(data)) return;
            if (!this.isSpectator && data.matchId && this.boardMatchId && data.matchId !== this.boardMatchId) return;
            if (this.isSpectator && !this.gameActive) return;

            if (this.duelChat?.preferencePending) void this.duelChat.sync();
            this.onlineRollPending = false;

            if ((this.gameActive || this.isSpectator) && this.onlineMode) {
                if (data.matchId && data.roomId === this.roomId && !this.isSpectator) {
                    this.boardMatchId = data.matchId;
                    this.boardPending = data.boardPending === true;
                }
                console.log("📥 Stiglo osveženo stanje. Primenjujem...");
                const previousTurnIdx = this.currentPlayerIdx;
                const previousTimeLeft = this.timeLeft;
                
                if (data.players || (this.isSpectator && Array.isArray(data.allScores) && data.allScores.length > 0)) {
                    const incomingPlayers = data.players || data.allScores.map((_, index) => `${getFallbackPlayerName()} ${index + 1}`);
                    this.players = incomingPlayers.map(p => {
                        if (typeof p === 'object' && p !== null) {
                            return p.name ? decodeURIComponent(p.name) : getFallbackPlayerName();
                        }
                        try {
                            let decoded = decodeURIComponent(p);
                            if (decoded.includes('%')) decoded = decodeURIComponent(decoded);
                            return decoded;
                        } catch(e) {
                            return p; 
                        }
                    });

                    // FIX: Oslanjamo se striktno na autoritativni serverski indeks igrača
                    if (data.myIndex !== undefined) {
                        this.myOnlineIndex = data.myIndex;
                    } else {
                        // Fallback ako server iz nekog razloga ne pošalje indeks
                        this.myOnlineIndex = this.players.indexOf(this.playerName);
                        if (this.myOnlineIndex === -1) this.myOnlineIndex = 0; 
                    }

                    this.createScoreTables();
                }

                if (Array.isArray(data.allScores)) this.allScores = data.allScores;
                if (data.currentPlayerIdx !== undefined) this.currentPlayerIdx = data.currentPlayerIdx;
                if (data.brojBacanja !== undefined) this.brojBacanja = data.brojBacanja;
                if (Array.isArray(data.kockiceVals)) this.kockiceVals = data.kockiceVals;
                if (Array.isArray(data.zadrzane)) this.zadrzane = data.zadrzane;
                this.najavaAktivna = data.najavaAktivna;
                this.najavljenoPolje = data.najavljenoPolje;

                const turnTimerPaused = data.turnTimerPaused === true;
                this.onlineTurnTimerPaused = turnTimerPaused;
                this.updateTableVisuals();
                this.updateDiceVisuals();
                this.highlightCurrentPlayer();
                this.updateStatusLabel();

                if (this.isSpectator && this.hasSpectateScoreboard() && this.spectateSyncRetryTimer) {
                    clearTimeout(this.spectateSyncRetryTimer);
                    this.spectateSyncRetryTimer = null;
                }

                const turnStartTime = Number(data.turnStartTime);
                const serverNow = Number(data.serverNow);
                const turnTimeLimitMs = Number(data.turnTimeLimitMs) || 90000;
                const syncedTimeLeft = Number.isFinite(turnStartTime) && Number.isFinite(serverNow)
                    ? (turnTimeLimitMs - Math.max(0, serverNow - turnStartTime)) / 1000
                    : undefined;
                const fallbackTimeLeft = this.currentPlayerIdx === previousTurnIdx ? previousTimeLeft : 90;
                if (turnTimerPaused) {
                    if (this.turnTimerInterval) clearInterval(this.turnTimerInterval);
                    this.showOpponentReconnectGraceCountdown(data);
                } else {
                    this.clearOpponentReconnectGraceCountdown();
                    this.startClientTimer(syncedTimeLeft !== undefined ? syncedTimeLeft : fallbackTimeLeft);
                }

                if (!this.isSpectator) {
                    const btnBacaj = document.getElementById('btn-bacaj');
                    const isMyTurn = (this.currentPlayerIdx === this.myOnlineIndex);
                    if (btnBacaj) {
                        if (turnTimerPaused) {
                            btnBacaj.disabled = true; setOpponentActionLock(btnBacaj, 'game_opponent_turn');
                        } else if (isMyTurn && this.brojBacanja < 3) {
                            btnBacaj.disabled = false; btnBacaj.innerText = gt('game_roll') || "BACAJ";
                        } else if (isMyTurn) {
                            btnBacaj.disabled = true; btnBacaj.innerText = gt('game_write') || "UPIŠI";
                        } else {
                            btnBacaj.disabled = true; setOpponentActionLock(btnBacaj, 'game_opponent_turn');
                        }
                    }

                    const btnNajava = document.getElementById('btn-najava');
                    if (btnNajava) {
                        if (turnTimerPaused) {
                            btnNajava.disabled = true;
                        } else if (this.najavaAktivna) {
                            if (isMyTurn) btnNajava.innerText = gt('game_announce_cancel') || "OTKAŽI";
                            else setOpponentActionLock(btnNajava, 'game_opponent_choosing');
                            btnNajava.classList.add('btn-active-toggle');
                            btnNajava.disabled = !isMyTurn; // <-- EKSPLICITNO OTKLJUČAVANJE/ZAKLJUČAVANJE
                        } else if (this.najavljenoPolje) {
                            btnNajava.innerText = this.announcedRowButtonLabel(this.najavljenoPolje.row);
                            btnNajava.classList.remove('btn-active-toggle');
                            btnNajava.disabled = true; // <-- Nema najave ponovo na isto polje
                        } else {
                            btnNajava.innerText = gt('game_announce') || "NAJAVA";
                            btnNajava.classList.remove('btn-active-toggle');
                            btnNajava.disabled = !(isMyTurn && this.brojBacanja === 1); // <-- Samo ako je moj red i prvo bacanje
                        }
                    }
                }
            }
        });

        this.socket.on('room_full', async () => { await this.modal.alert(gt('msg_room_full')); this.cancelOnline(); }); 
        this.socket.on('private_waiting', (data) => { this.roomId = data.roomId; }); 
        
        this.socket.on('game_start', (data) => {
            this.openingBoard = true;
            this.boardMatchId = data.matchId || '';
            this.boardPending = data.boardPending === true;
            console.log("GAME START:", data);

            if (typeof window.closeOnlinePlayersModal === 'function') {
                window.closeOnlinePlayersModal();
            }

            // NOVO: Zapamti da je korisnik u online meču
            localStorage.setItem('yamb_active_online_room', data.roomId);
            
            this.currentOpponentPhoto = data.oppPhoto || '';
            this.currentOpponentUid = data.oppUid || null; 
            
            const customModal = document.getElementById('custom-modal-overlay');
            if (customModal) customModal.style.display = 'none';

            if (data.myIndex !== undefined) {
                this.myOnlineIndex = Number(data.myIndex);
            } else if (data.uids) {
                const savedUid = localStorage.getItem('yamb_uid');
                this.myOnlineIndex = data.uids.indexOf(savedUid);
            } else {
                this.myOnlineIndex = 0; 
            }

            console.log(`[SYNC] Moj igrački indeks je striktno: ${this.myOnlineIndex}`);

            this.onlineMode = true;
            this.gameActive = true;
            this.modeTag = "Online";
            this.isSpectator = false;
            this.roomId = data.roomId;
            this.onlineDuelType = this.inferOnlineDuelType(data.roomId, data);
            this.lastOnlineGameResult = null;
            this.dualBoardLastFollowedPlayerIdx = null;
            const opponentName = this.normalizeWaitingPlayerName(data.opponent);
            this.players = this.myOnlineIndex === 0 ? [nickname, opponentName] : [opponentName, nickname];
            this.initScores();
            this.currentPlayerIdx = 0;
            const btnBacajActive = document.getElementById('btn-bacaj');
            const btnNajavaActive = document.getElementById('btn-najava');
            if (btnBacajActive) btnBacajActive.style.display = '';
            if (btnNajavaActive) btnNajavaActive.style.display = '';
            
            const searchingUI = document.getElementById('waiting-opp-searching');
            const foundUI = document.getElementById('waiting-opp-found');
            const oppBox = document.getElementById('waiting-opp-box');
            const waitingScreen = document.getElementById('waiting-screen');
            const canShowWaitingTransition = !data.directDuel && waitingScreen && waitingScreen.classList.contains('active') && searchingUI && foundUI && oppBox;

            if (canShowWaitingTransition) {
                if (waitingScreen.classList.contains('is-random-online')) {
                    const titleEl = document.getElementById('waiting-title');
                    if (titleEl) {
                        titleEl.setAttribute('data-lang', 'ws_found_title');
                        titleEl.innerText = gt('ws_found_title') || 'PROTIVNIK PRONAĐEN';
                    }
                    const msgEl = document.getElementById('wait-msg');
                    if (msgEl) msgEl.style.display = 'none';
                }
                oppBox.style.display = 'flex'; 
                searchingUI.style.display = 'none';
                foundUI.style.display = 'flex';
                oppBox.classList.remove('is-searching');

                oppBox.style.borderColor = 'var(--danger)';
                oppBox.style.boxShadow = '0 5px 15px rgba(244, 67, 54, 0.2)';
                
                const oppImg = document.getElementById('waiting-opp-img');
                if (data.oppPhoto && data.oppPhoto.length > 5) {
                    oppImg.src = data.oppPhoto;
                } else {
                    oppImg.src = `https://ui-avatars.com/api/?name=${encodeURIComponent(data.opponent)}&background=333&color=E0C995`;
                }
                
                const oppNameEl = document.getElementById('waiting-opp-name');
                if (oppNameEl) this.renderWaitingPlayerName('waiting-opp-name', opponentName);
                
                let oppPI = 0;
                let oppH2HRecord = {};
                if (data.oppStats) {
                    oppPI = this.calculatePowerIndex(data.oppStats, false);
                    oppH2HRecord = data.oppStats.h2hRecord || {};
                }

                document.getElementById('waiting-opp-power').innerText = oppPI;
                this.renderWaitingH2HRecord('opp', oppH2HRecord, data.oppStats || null);

                this.soundMgr.win();

                setTimeout(() => {
                    if (!this.gameActive || this.roomId !== data.roomId || this.boardMatchId !== (data.matchId || '')) return;
                    // ---> DODATO: Puštanje muzike na početku partije <---
                    if(this.soundMgr) this.soundMgr.playMusic();
                    this.startGame();
                }, 2500);
            } else {
                // ---> DODATO: Puštanje muzike na početku partije <---
                if(this.soundMgr) this.soundMgr.playMusic();
                this.startGame();
            }
        });

        this.socket.off('online_game_finished');
        this.socket.on('online_game_finished', async (data = {}) => {
            if (!this.isCurrentRoomPayload(data)) return;
            this.clearOpponentReconnectGraceCountdown();
            this.onlineTurnTimerPaused = false;

            if (this.isSpectator) {
                if (!this.onlineMode || !this.gameActive) return;

                if (Array.isArray(data.players) && data.players.length > 0) {
                    this.players = data.players.map(p => {
                        if (typeof p === 'object' && p !== null) return p.name || getFallbackPlayerName();
                        return p || getFallbackPlayerName();
                    });
                    this.createScoreTables();
                }
                this.onlineDuelType = this.inferOnlineDuelType(data.roomId || this.roomId, data);
                this.lastOnlineGameResult = data;
                if (Array.isArray(data.allScores)) this.allScores = data.allScores;
                if (data.currentPlayerIdx !== undefined) this.currentPlayerIdx = data.currentPlayerIdx;

                this.updateTableVisuals();
                this.updateDiceVisuals();
                this.highlightCurrentPlayer();
                this.updateStatusLabel();
                await this.handleGameOver({ force: true });
                return;
            }

            if (!this.onlineMode || (!this.gameActive && !this.onlineGameOverDelayActive)) return;
            if (data.roomId && this.roomId && data.roomId !== this.roomId) return;

            if (Array.isArray(data.players) && data.players.length > 0) {
                this.players = data.players.map(p => {
                    if (typeof p === 'object' && p !== null) return p.name || getFallbackPlayerName();
                    return p || getFallbackPlayerName();
                });
            }
            this.onlineDuelType = this.inferOnlineDuelType(data.roomId || this.roomId, data);
            this.lastOnlineGameResult = data;
            if (Array.isArray(data.allScores)) this.allScores = data.allScores;
            if (data.currentPlayerIdx !== undefined) this.currentPlayerIdx = data.currentPlayerIdx;

            this.beginOnlineFinalBoardDelay(data);
        });

        this.socket.on('remote_move', (data) => { 
            if (!this.isCurrentRoomPayload(data)) return;
            if (this.isSpectator && !this.gameActive) return;

            try {
                const playerIdx = data.pIdx !== undefined ? data.pIdx : (this.myOnlineIndex === 0 ? 1 : 0);
                this.currentPlayerIdx = playerIdx;

                if (!this.allScores[playerIdx] || !this.allScores[playerIdx][data.col]) {
                    if (this.isSpectator) {
                        this.requestSpectateStateSync({ attempts: 3, delayMs: 800 });
                    }
                    return;
                }

                if (this.allScores[playerIdx] && this.allScores[playerIdx][data.col]) {
                    this.allScores[playerIdx][data.col][data.row] = data.points;
                    this.updateTableVisuals();
                    this.najavaAktivna = false;
                    
                    if (!this.isSpectator) {
                        const btnNajava = document.getElementById('btn-najava');
                        if(btnNajava) {
                            btnNajava.classList.remove('btn-active-toggle');
                            btnNajava.innerText = gt('game_announce') || "NAJAVA";
                        }
                    }
                    this.switchPlayer(); 

                    // --- DODATAK: GRACE PERIOD ZA PROTIVNIKA (BLOKADA BACANJA) ---
                    if (!this.isSpectator && this.currentPlayerIdx === this.myOnlineIndex) {
                        const btnBacaj = document.getElementById('btn-bacaj');
                        if (btnBacaj) {
                            btnBacaj.disabled = true;
                            btnBacaj.innerText = gt('game_wait') || "SAČEKAJ..."; // ⏳ Grace period
                            
                            setTimeout(() => {
                                // Provera da li je i dalje moj potez (da se u međuvremenu nije desio Undo)
                                if (this.gameActive && !this.onlineTurnTimerPaused && this.currentPlayerIdx === this.myOnlineIndex && this.brojBacanja < 3) {
                                    btnBacaj.disabled = false;
                                    btnBacaj.innerText = gt('game_roll') || "BACAJ";
                                }
                            }, 2500); // 2.5 sekundi hlađenja
                        }
                    }
                    // -------------------------------------------------------------
                } 
            } catch(e) { console.error("CRITICAL ERROR in remote_move:", e); }
        }); 

        this.socket.on('remote_roll', async (data) => {
            if (!this.isCurrentRoomPayload(data)) return;
            if (this.isSpectator && !this.gameActive) return;

            // Čim protivnik baci kockicu, više ne možemo da vratimo naš potez!
            this.lastMoveSnapshot = null; 
            const btnUndo = document.getElementById('btn-undo-move');
            if (btnUndo) {
                btnUndo.classList.add('gh-btn-inactive');
                btnUndo.classList.remove('gh-btn-active');
            }

            if (data.held && Array.isArray(data.held)) { this.zadrzane = data.held; }
            this.brojBacanja = data.bacanje;
            this.updateStatusLabel();
            this.onlineRollPending = false;
            await this.visualRoll(data.values);
            this.updateTableVisuals();

            if (!this.isSpectator) {
                const btnBacaj = document.getElementById('btn-bacaj');
                const btnNajava = document.getElementById('btn-najava');
                const isMyTurn = this.onlineMode && this.currentPlayerIdx === this.myOnlineIndex;
                const isOnlineTurnPaused = this.onlineMode && this.onlineTurnTimerPaused;

                if (btnBacaj) {
                    if (isOnlineTurnPaused) {
                        btnBacaj.disabled = true;
                        setOpponentActionLock(btnBacaj, 'game_opponent_turn');
                    } else if (isMyTurn && this.brojBacanja < 3) {
                        btnBacaj.disabled = false;
                        btnBacaj.innerText = gt('game_roll') || "BACAJ";
                    } else if (isMyTurn) {
                        btnBacaj.disabled = true;
                        btnBacaj.innerText = gt('game_write') || "UPIŠI";
                    } else {
                        btnBacaj.disabled = true;
                        setOpponentActionLock(btnBacaj, 'game_opponent_turn');
                    }
                }

                if (btnNajava) {
                    if (!isOnlineTurnPaused && isMyTurn && this.brojBacanja === 1 && !this.najavljenoPolje && !this.najavaAktivna) {
                        btnNajava.disabled = false;
                        btnNajava.classList.add('btn-highlight');
                    } else {
                        btnNajava.disabled = true;
                        btnNajava.classList.remove('btn-highlight');
                    }
                }
            }
        }); 

        this.socket.on('remote_hold', (data) => { 
            if (!this.isCurrentRoomPayload(data)) return;
            if (this.isSpectator && !this.gameActive) return;

            this.zadrzane[data.index] = data.status; 
            this.updateDiceVisuals(); 
        }); 

        this.socket.on('remote_announce', (data) => { 
            if (!this.isCurrentRoomPayload(data)) return;
            if (this.isSpectator && !this.gameActive) return;

            const btn = document.getElementById('btn-najava');
            const type = data.type || 'start'; 
            if (type === 'start') {
                this.najavaAktivna = true; 
                this.najavljenoPolje = null;
                if(!this.isSpectator && btn) { btn.classList.add('btn-active-toggle'); setOpponentActionLock(btn, 'game_opponent_choosing'); }
            } else if (type === 'cancel') {
                this.najavaAktivna = false;
                this.najavljenoPolje = null;
                if(!this.isSpectator && btn) { btn.classList.remove('btn-active-toggle'); btn.innerText = gt('game_announce'); }
            } else if (type === 'selected') {
                this.najavaAktivna = false;
                this.najavljenoPolje = { row: data.row, col: 'Najava' };
                if(!this.isSpectator && btn) { btn.classList.remove('btn-active-toggle'); btn.innerText = this.announcedRowButtonLabel(data.row); }
            }

            this.updateTableVisuals();
            this.updateStatusLabel();
        }); 

        
        this.socket.on('rematch_requested', async (data = {}) => {
            if(this.isSpectator || !this.onlineMode || (data.roomId && data.roomId !== this.roomId)) return;
            const tournamentDraw = this.isTournamentOnlineDuel(this.roomId, { duelType: this.onlineDuelType });
            const accepted = await this.modal.confirm(gt(tournamentDraw ? 'go_tourney_replay_ask' : 'rematch_ask'));
            if (accepted) {
                const rewardReady = await this.claimPendingBaseRewardBeforeRematch();
                if (rewardReady) {
                    const response = await this.emitSocketAck('accept_rematch', {}, 8000);
                    if (!response?.ok) this.modal.alert(gt(tournamentDraw ? 'go_tourney_replay_unavailable' : 'go_rematch_unavailable')
                        || 'Ponavljanje meča trenutno nije dostupno.', gt('modal_title_info') || 'INFO');
                } else {
                    this.modal.alert(gt('reward_claim_retry') || "Nagrada još nije potvrđena. Pokušajte ponovo za par sekundi.", gt('modal_title_info') || "INFO");
                    this.socket.emit('decline_rematch');
                }
            } else {
                this.socket.emit('decline_rematch');
            }
        });

        this.socket.off('rematch_declined');
        this.socket.on('rematch_declined', () => {
            this.rematchRequestToken = (this.rematchRequestToken || 0) + 1;
            const button = document.getElementById('btn-rematch');
            const label = document.getElementById('go-rematch-label');
            if (button) { button.disabled = false; button.dataset.state = 'ready'; }
            if (label) label.textContent = gt(this.isTournamentOnlineDuel(this.roomId, { duelType: this.onlineDuelType })
                ? 'go_tourney_replay' : 'go_rematch');
            this.modal.alert(gt(this.isTournamentOnlineDuel(this.roomId, { duelType: this.onlineDuelType })
                ? 'go_tourney_replay_declined' : 'rematch_declined'), gt('modal_title_info') || 'INFO');
        });

        this.socket.on('rematch_started', async (data = {}) => {
            if (data.roomId && data.roomId !== this.roomId) return;
            this.openingBoard = true;
            this.boardMatchId = data.matchId || '';
            this.boardPending = !this.isSpectator && data.boardPending === true;
            this.duelChat?.reset(this.roomId);
            this.rematchRequestToken = (this.rematchRequestToken || 0) + 1;
            if(this.isSpectator) {
                this.lastOnlineGameResult = null;
                this.initScores();
                this.currentPlayerIdx = 0;
                this.updateTableVisuals();
                this.updateDiceVisuals();
                return;
            }
            const rewardReady = await this.claimPendingBaseRewardBeforeRematch();
            if (data.matchId && data.matchId !== this.boardMatchId) return;
            if (!rewardReady) {
                this.modal.alert(gt('reward_claim_retry') || "Nagrada još nije potvrđena. Pokušajte ponovo za par sekundi.", gt('modal_title_info') || "INFO");
                return;
            }
            this.lastOnlineGameResult = null;
            this.soloFinishMatchId = '';
            this.soloRewardPreview = null;
            const tournamentReplay = this.isTournamentOnlineDuel(this.roomId, { duelType: this.onlineDuelType });
            this.modal.alert(gt(tournamentReplay ? 'go_tourney_replay_started' : 'rematch_accepted'),
                gt(tournamentReplay ? 'tourney_match_title' : 'rematch_title')).then(() => {
                if (data.matchId && data.matchId !== this.boardMatchId) return;
                this.initScores();
                this.currentPlayerIdx = 0;
                if (this.roomId) localStorage.setItem('yamb_active_online_room', this.roomId);
                this.startGame();
            });
        });

        this.socket.off('opponent_left');
        this.socket.on('opponent_left', async (data = {}) => {
            if (!data.roomId || !this.onlineMode || this.roomId !== data.roomId) {
                console.log("ℹ️ Ignorišem opponent_left iz stare/nepoznate sobe:", data.roomId);
                return;
            }
            this.onlineDuelType = this.inferOnlineDuelType(this.roomId, data);
            this.clearOpponentReconnectGraceCountdown();
            localStorage.removeItem('yamb_active_online_room');
            if(this.isSpectator) {
                this.modal.alert(gt('spectator_opp_left') || "Igrač je napustio sobu.", gt('modal_title_info') || "INFO").then(() => {
                    this.showMainMenu();
                });
                return;
            }

            // ---> DODATO: Zaštita od duplih bodova ako je igra već gotova (Fiks 2) <---
            if (!this.gameActive) {
                console.log("ℹ️ Protivnik je napustio sobu nakon završene partije.");
                const btnRematch = document.getElementById('btn-rematch');
                if (btnRematch) {
                    this.rematchRequestToken = (this.rematchRequestToken || 0) + 1;
                    btnRematch.disabled = true;
                    btnRematch.dataset.state = 'unavailable';
                }
                const rematchLabel = document.getElementById('go-rematch-label');
                if (rematchLabel) rematchLabel.textContent = gt('msg_opponent_left') || 'Protivnik je otišao';
                return;
            }

            // Ako je igra ZAPRAVO u toku, dodeljujemo tehničku pobedu
            this.soundMgr.win();

            let myAvg = this.stats && this.stats.games > 0 ? Math.round(this.stats.totalScoreSum / this.stats.games) : 500;
            if (isNaN(myAvg) || myAvg < 0) myAvg = 500;
            if (myAvg > 2000) myAvg = 2000;
            const rewardAmount = Number.isFinite(Number(data.reward)) ? Math.max(0, Math.floor(Number(data.reward))) : myAvg;

            if (window.kvartalnaLiga && !data.serverApplied && !data.leagueStatus) {
                window.kvartalnaLiga.addPoints(rewardAmount);
            }

            this.updateStats(rewardAmount, 'win', 0, true, { skipH2H: !!data.serverApplied, serverApplied: !!data.serverApplied });

            await this.showTechnicalGameOver({
                resultType: 'win',
                winnerName: data.winnerName || this.playerName,
                loserName: data.loserName || 'Protivnik',
                rewardAmount,
                penaltyAmount: Number.isFinite(Number(data.coinPenalty)) ? Math.max(0, Math.floor(Number(data.coinPenalty))) : rewardAmount,
                message: gt('msg_opponent_left') || "Protivnik je izašao!"
            });
        });

        this.socket.on('incoming_friend_req', async (data = {}) => {
            this.requestFriendsList();

            const challengerUid = data.challengerUid || data.uid || '';
            const challengerName = data.challengerName || getFallbackPlayerName();
            const safeName = this.escapeHtml(challengerName);

            if (!challengerUid) {
                const msg = (gt('alert_friend_req_pending') || "Novi zahtev za prijateljstvo od igrača {0}! Možete ga videti u sekciji 'Prijatelj'.").replace('{0}', safeName);
                await this.modal.alert(msg, gt('alert_info') || "NOVI ZAHTEV");
                return;
            }

            const msg = (gt('alert_friend_req') || "Igrač {0} želi da vas doda u prijatelje. Prihvatate?").replace('{0}', safeName);
            const accepted = await this.modal.confirm(msg, {
                title: gt('alert_info') || "NOVI ZAHTEV",
                okText: gt('btn_accept') || "Prihvati",
                cancelText: gt('btn_decline') || "Odbij"
            });

            await this.resolveFriendRequest(challengerUid, accepted, challengerName);
        });

        this.socket.on('friend_req_accepted', async (data = {}) => {
            await this.showFriendResolutionNotice('accepted', data.name || getFallbackPlayerName());
            this.requestFriendsList();
        });

        this.socket.on('friend_req_declined', async (data = {}) => {
            await this.showFriendResolutionNotice('declined', data.name || getFallbackPlayerName());
            this.requestFriendsList();
        });

        this.socket.on('friends_list_data', async (data = {}) => {
            const account = localStorage.getItem('yamb_uid') || this.playerId || '';
            if (data.recipientUid && data.recipientUid !== account) return;
            if (data && data.ok === false) {
                this.renderFriendsList([], []);
                this.friendsListUids = [];
                const now = Date.now();
                if (this.lastFriendsListErrorReason !== data.reason || !this.lastFriendsListErrorAt || now - this.lastFriendsListErrorAt > 15000) {
                    this.lastFriendsListErrorReason = data.reason;
                    this.lastFriendsListErrorAt = now;
                    this.showServerNotice(data.reason || 'err_server_conn', 'err_title');
                }
                return;
            }

            let friends = Array.isArray(data) ? data : (data.friends || []);
            let requests = data.requests || [];

            this.lastFriendsListErrorReason = '';
            this.lastFriendsListErrorAt = 0;
            this.friendsListUids = friends.map(f => f.uid);
            this.renderFriendsList(friends, requests);
            await this.showQueuedFriendNotifications(data.notifications || []);
        });

        this.socket.on('friendships_changed', (data = {}) => {
            const account = localStorage.getItem('yamb_uid') || this.playerId || '';
            if (!account || data.recipientUid !== account) return;
            this.requestFriendsList();
            if (typeof isOnlinePlayersModalOpen === 'function' && isOnlinePlayersModalOpen()) this.socket.emit('get_online_players_list');
        });

        this.socket.on('search_results', async (results) => {
            await this.handleFriendSearchResults(results);
        });

        this.setupRoomInviteListeners();

        this.setupOnlineRecoveryListeners();
    }

    isOnlineRecoveryEventRelevant(roomId, options = {}) {
        const targetRoomId = String(roomId || '');
        if (!targetRoomId) return false;
        if (this.gameActive) {
            return this.onlineMode === true && !this.isSpectator && this.roomId === targetRoomId;
        }
        if (options.requireSavedWhenInactive === true) {
            return localStorage.getItem('yamb_active_online_room') === targetRoomId;
        }
        return true;
    }

    claimOnlineRoomTerminalNotice(roomId) {
        const targetRoomId = String(roomId || '');
        if (!this.isOnlineRecoveryEventRelevant(targetRoomId, { requireSavedWhenInactive: true })) return false;
        if (this.onlineRoomTerminalNoticeId === targetRoomId) return false;

        // Mark the room synchronously, before any profile refresh can yield to another event.
        this.onlineRoomTerminalNoticeId = targetRoomId;
        if (this.coldStartRecoveryRoomId === targetRoomId) this.coldStartRecoveryRoomId = '';
        if (localStorage.getItem('yamb_active_online_room') === targetRoomId) {
            localStorage.removeItem('yamb_active_online_room');
        }
        return true;
    }

    canShowOnlineRoomTerminalNotice(roomId) {
        const targetRoomId = String(roomId || '');
        if (!targetRoomId || this.onlineRoomTerminalNoticeId !== targetRoomId) return false;
        if (this.roomId && this.roomId !== targetRoomId) return false;
        if (this.gameActive && (!this.onlineMode || this.isSpectator)) return false;
        const savedRoomId = localStorage.getItem('yamb_active_online_room');
        return !savedRoomId || savedRoomId === targetRoomId;
    }

    setupOnlineRecoveryListeners() {
        if (!this.socket) return;

        this.socket.off('match_ended_without_penalty');
        this.socket.on('match_ended_without_penalty', async (data = {}) => {
            if (!['mutual_disconnect', 'board_ready_timeout'].includes(data.reason)) return;
            if (data.matchId && this.boardMatchId && this.boardMatchId !== data.matchId) return;
            if (!this.claimOnlineRoomTerminalNotice(data.roomId)) return;
            if (!this.canShowOnlineRoomTerminalNotice(data.roomId)) return;
            this.cancelOnline({ closedRoom: true });
            const tournamentReplay = data.tournamentReplay === true;
            if (data.reason === 'board_ready_timeout') {
                this.showBoardStartTimeout(tournamentReplay);
                await this.refreshProfileAfterOnlineRoomClosed();
                return;
            }
            this.modal.alert(
                tournamentReplay
                    ? (gt('tourney_network_replay_msg') || 'Veza oba igrača je prekinuta. Turnirski meč ostaje u kosturu i može se ponovo pokrenuti bez dodeljenog pobednika.')
                    : (gt('mutual_disconnect_msg') || 'Veza oba igrača je prekinuta. Partija je završena bez pobednika i bez kazne.'),
                tournamentReplay
                    ? (gt('tourney_network_replay_title') || 'TURNIRSKI MEČ SE PONAVLJA')
                    : (gt('mutual_disconnect_title') || 'OBOSTRANI PREKID')
            );
            await this.refreshProfileAfterOnlineRoomClosed();
        });

        // DODATO: Osluškivač odgovora servera o stanju prekinute partije
        this.socket.off('room_status_result');
        this.socket.on('room_status_result', async (data) => {
            const responseRoomId = data && data.roomId;
            const savedRoomId = localStorage.getItem('yamb_active_online_room');

            if (!responseRoomId) return;
            if (this.onlineRoomTerminalNoticeId === String(responseRoomId)) return;
            if (!this.isOnlineRecoveryEventRelevant(responseRoomId, { requireSavedWhenInactive: true })) {
                console.log("ℹ️ Ignorišem room_status iz stare sobe ili tokom druge aktivne igre:", responseRoomId);
                return;
            }

            if (this.gameActive && this.onlineMode) {
                if (this.roomId !== responseRoomId) {
                    console.log("ℹ️ Ignorišem zakašneli status stare online sobe:", responseRoomId);
                    return;
                }

                if (!data.active && data.tournamentReplay !== true && this.coldStartRecoveryRoomId !== responseRoomId) {
                    console.log("ℹ️ Ignorišem neaktivan room_status za duel koji je već aktivan na klijentu:", responseRoomId);
                    return;
                }
            }

            if (savedRoomId && savedRoomId !== responseRoomId) {
                console.log("ℹ️ Ignorišem room_status za sobu koja više nije zapamćena:", responseRoomId);
                return;
            }

            if (data.active) {
                if (this.gameActive && this.onlineMode) return;
                if (this.onlineRecoveryPromptOpen) return;

                const isTournamentRecovery = data.tournament === true || this.isTournamentOnlineDuel(responseRoomId, data);
                if (isTournamentRecovery) {
                    localStorage.setItem('yamb_active_online_room', responseRoomId);
                    this.resumeOnlineGame(responseRoomId, {
                        autoTournamentRecovery: true,
                        coldStartRecovery: true,
                        recoveryGraceRemainingMs: data.disconnectGraceRemainingMs
                    });
                    return;
                }

                this.onlineRecoveryPromptOpen = true;
                try {
                    const zeliNastavak = await this.modal.confirm(gt('online_recovery_prompt') || "Imate prekinut online duel! Da li želite da se vratite u igru?");
                    if (localStorage.getItem('yamb_active_online_room') !== responseRoomId) return;
                    if (zeliNastavak) {
                        this.resumeOnlineGame(data.roomId, {
                            coldStartRecovery: true,
                            recoveryGraceRemainingMs: data.disconnectGraceRemainingMs
                        });
                    } else {
                        localStorage.removeItem('yamb_active_online_room');
                        if (this.socket && this.socket.connected) {
                            this.socket.emit('back_to_menu');
                        }
                    }
                } finally {
                    this.onlineRecoveryPromptOpen = false;
                }
            } else {
                // Soba više ne postoji (istekao grace period), obavesti ga direktno
                if (!this.claimOnlineRoomTerminalNotice(responseRoomId)) return;
                if (!this.canShowOnlineRoomTerminalNotice(responseRoomId)) return;
                const tournamentReplay = data.tournamentReplay === true;
                if (this.gameActive && this.onlineMode && this.roomId === responseRoomId) {
                    this.cancelOnline({ closedRoom: true });
                }
                if (data.reason === 'board_ready_timeout') {
                    this.showBoardStartTimeout(data.tournament === true);
                    await this.refreshProfileAfterOnlineRoomClosed();
                    return;
                }
                this.modal.alert(
                    tournamentReplay
                        ? (gt('tourney_network_replay_msg') || 'Veza oba igrača je prekinuta. Turnirski meč ostaje u kosturu i može se ponovo pokrenuti bez dodeljenog pobednika.')
                        : (gt('online_recovery_expired_msg') || "Kraj partije zato što ste napustili igru i niste se vratili na vreme."),
                    tournamentReplay
                        ? (gt('tourney_network_replay_title') || 'TURNIRSKI MEČ SE PONAVLJA')
                        : (gt('online_recovery_expired_title') || "KRAJ PARTIJE")
                );
                await this.refreshProfileAfterOnlineRoomClosed();
            }
        });

        // DODATO: Zaštita u slučaju da je igrač prekasno ušao (istekao Grace Period)
        this.socket.off('force_cancel_online');
        this.socket.on('force_cancel_online', async (data = {}) => {
            const responseRoomId = data && data.roomId;

            if (!this.claimOnlineRoomTerminalNotice(responseRoomId)) {
                console.log("ℹ️ Ignorišem force_cancel_online za staru/nepoznatu sobu ili tokom druge aktivne igre:", responseRoomId);
                return;
            }

            console.log("Server je odbio rekonekciju: Soba je zatvorena.");
            if (!this.canShowOnlineRoomTerminalNotice(responseRoomId)) return;
            this.cancelOnline({ closedRoom: true });
            const wasMutualDisconnect = data.reason === 'mutual_disconnect';
            if (data.reason === 'tournament_server_interruption') {
                this.modal?.alert(gt('tourney_server_result_pending'), gt('tourney_match_title'));
                await this.refreshProfileAfterOnlineRoomClosed();
                return;
            }
            if (data.reason === 'board_ready_timeout') {
                this.showBoardStartTimeout(this.isTournamentOnlineDuel(responseRoomId, data));
                await this.refreshProfileAfterOnlineRoomClosed();
                return;
            }
            const tournamentReplay = data.tournamentReplay === true;
            if (this.modal) {
                this.modal.alert(
                    tournamentReplay
                        ? (gt('tourney_network_replay_msg') || 'Veza oba igrača je prekinuta. Turnirski meč ostaje u kosturu i može se ponovo pokrenuti bez dodeljenog pobednika.')
                        : wasMutualDisconnect
                        ? (gt('mutual_disconnect_msg') || 'Veza oba igrača je prekinuta. Partija je završena bez pobednika i bez kazne.')
                        : (gt('online_recovery_expired_msg') || "Kraj partije zato što ste napustili igru i niste se vratili na vreme."),
                    tournamentReplay
                        ? (gt('tourney_network_replay_title') || 'TURNIRSKI MEČ SE PONAVLJA')
                        : wasMutualDisconnect
                        ? (gt('mutual_disconnect_title') || 'OBOSTRANI PREKID')
                        : (gt('online_recovery_expired_title') || "KRAJ PARTIJE")
                );
            } else {
                alert(tournamentReplay
                    ? (gt('tourney_network_replay_msg') || 'Veza oba igrača je prekinuta. Turnirski meč ostaje u kosturu i može se ponovo pokrenuti bez dodeljenog pobednika.')
                    : wasMutualDisconnect
                    ? (gt('mutual_disconnect_msg') || 'Veza oba igrača je prekinuta. Partija je završena bez pobednika i bez kazne.')
                    : (gt('online_recovery_expired_msg') || "Kraj partije zato što ste napustili igru i niste se vratili na vreme."));
            }
            await this.refreshProfileAfterOnlineRoomClosed();
        });
    }
    
    showBoardStartTimeout(tournament) {
        const message = gt(tournament ? 'tourney_board_start_timeout' : 'online_board_start_timeout');
        if (this.modal) this.modal.alert(message, gt('modal_title_info'));
        else alert(message);
    }

    cancelOnline(options = {}) {
        localStorage.removeItem('yamb_active_online_room'); 
        this.stopWaitingHofRotation();
        this.showMainMenu(options.closedRoom
            ? { closedOnlineRoom: true, skipBackToMenu: true }
            : {});
        window.history.pushState({}, document.title, window.location.pathname); 
    }

    async handleModeClick(numPlayers, options = {}) {
        if (!this.requireLogin()) return;

        if(this.soundMgr) this.soundMgr.click();
        const requestedRoomId = numPlayers === 1 ? 'solo' : 'hotseat';
        this.prepareThemeRoomAssets(requestedRoomId);

        const openMode = () => {
            const roomIntroId = requestedRoomId;
            const shouldPlayModeIntro = this.shouldPlayThemedRoomIntro(roomIntroId);
            if (!options.skipRoomIntro && shouldPlayModeIntro) {
                this.playEasterRoomIntro(roomIntroId, () => this.setupGame(numPlayers));
                return;
            }
            this.setupGame(numPlayers);
        };

        if (!window.localforage) {
            openMode();
            return;
        }
        
        try {
            const uid = localStorage.getItem('yamb_uid') || 'guest';
            const saveKey = `yamb_saved_game_${uid}_${numPlayers}`;
            
            const saved = await localforage.getItem(saveKey);
            
            if (saved && saved.players && saved.players.length === numPlayers) {
                this.pendingNewGamePlayers = numPlayers;
                
                const content = document.getElementById(`mode-content-${numPlayers}`);
                const resume = document.getElementById(`mode-resume-${numPlayers}`);
                if (content && resume) {
                    content.style.display = 'none';
                    resume.style.display = 'flex';
                }

                const otherBtn = numPlayers === 1 ? 2 : 1;
                const otherContent = document.getElementById(`mode-content-${otherBtn}`);
                const otherResume = document.getElementById(`mode-resume-${otherBtn}`);
                if (otherContent && otherResume) {
                    otherContent.style.display = 'flex';
                    otherResume.style.display = 'none';
                }
            } else {
                openMode();
            }
        } catch (e) {
            console.error("Greška pri učitavanju state-a igre:", e);
            openMode();
        }
    }

    async confirmResumeInline(wantResume, numPlayers) {
        if(this.soundMgr) this.soundMgr.click();
        
        const content = document.getElementById(`mode-content-${numPlayers}`);
        const resume = document.getElementById(`mode-resume-${numPlayers}`);
        if (content && resume) {
            content.style.display = 'flex';
            resume.style.display = 'none';
        }

        if (wantResume) {
            const roomIntroId = numPlayers === 1 ? 'solo' : 'hotseat';
            const shouldPlayModeIntro = this.shouldPlayThemedRoomIntro(roomIntroId);
            if (shouldPlayModeIntro) {
                this.playEasterRoomIntro(roomIntroId, () => this.loadSavedGame(numPlayers));
            } else {
                this.loadSavedGame(numPlayers);
            }
        } else {
            const uid = localStorage.getItem('yamb_uid') || 'guest';
            if (window.localforage) await localforage.removeItem(`yamb_saved_game_${uid}_${numPlayers}`);
            const roomIntroId = numPlayers === 1 ? 'solo' : 'hotseat';
            const shouldPlayModeIntro = this.shouldPlayThemedRoomIntro(roomIntroId);
            if (shouldPlayModeIntro) {
                this.playEasterRoomIntro(roomIntroId, () => this.setupGame(numPlayers));
            } else {
                this.setupGame(numPlayers);
            }
        }
    }
    
    async setupGame(numPlayers, isAi = false, diff = 'medium') {
        this.reportMonitorRoomVisit(numPlayers === 1 ? 'solo' : 'hotseat');
        if (isAi) { console.log("AI is disabled."); return; }
        localStorage.removeItem('yamb_active_online_room');
        localStorage.removeItem('yamb_local_recovery_pending');
        const wasSpectator = this.isSpectator;
        if (wasSpectator && this.socket) this.socket.emit('stop_spectating');

        this.onlineMode = false;
        this.isSpectator = false;
        this.myOnlineIndex = 0;
        this.onlineTurnTimerPaused = false;
        this.players = [];
        this.allScores = [];
        this.dualBoardLastFollowedPlayerIdx = null;
        const gameScene = document.getElementById('game-scene');
        if (gameScene) gameScene.classList.remove('theme-dual-board-view', 'hotseat-dual-board-view', 'theme-spectator-view', 'easter-spectator-view', 'online-duel-room', 'random-online-duel-room', 'opponent-reconnecting');
        const p1Name = this.playerName; 
        
        if (numPlayers === 1) { this.modeTag = "Solo"; this.players.push(p1Name); } 
        else {
            this.modeTag = "Hotseat"; this.players.push(p1Name);
            for(let i=1; i<numPlayers; i++) {
                let guestName = await this.modal.prompt(`${gt('prompt_player_name')} ${i+1}:`, { cancellable: true, contextClass: 'hotseat' });
                if (guestName === null) {
                    this.players = [];
                    this.modeTag = "Solo";
                    return;
                }
                this.players.push(guestName || `${gt('player_guest')} ${i}`);
            }
        }
        
        this.initScores(); this.currentPlayerIdx = 0; 
        
        this.roomId = "local_" + Math.random().toString(36).substring(2, 10);
        this.localGameSessionToken = '';
        this.startLocalGameClock(0);

        this.initSocketConnection();
        this.setupSocketListeners(p1Name);

        const localSessionReady = await this.requireLocalGameSession();
        if (!localSessionReady) {
            this.pauseLocalGameClock();
            this.showMainMenu();
            return;
        }
        
        // ---> DODATO: Puštanje muzike kada partija krene <---
        if(this.soundMgr) this.soundMgr.playMusic();

        this.startGame(); 
    }
    
    initScores() { 
        this.allScores = []; 
        this.players.forEach(() => { 
            let sheet = {}; 
            KOLONE.forEach(c => { sheet[c] = {}; REDOVI_IGRA.forEach(r => sheet[c][r] = null); }); 
            this.allScores.push(sheet); 
        }); 
        this.consecutiveNajava = 0; this.hasSvetiIlija = false; this.hasProphet = false;
    }
    
    startGame(options = {}) {
        this.clearOnlineGameOverDelay();
        this.onlineGameOverFinishInProgress = false;
        this.onlineRollPending = false;
        this.dualBoardLastFollowedPlayerIdx = null;

        if (this.onlineMode && this.socket && this.socket.connected && !this.isSpectator && this.playerId) {
            this.socket.emit('game_session_start', {
                roomId: this.roomId,
                onlineMode: this.onlineMode
            });
        }

        this.updateQuickMenuIcons();
        this.updateSpectatorIcon(0);
        this.gameActive = true;

        this.lastMoveSnapshot = null;
        const btnUndo = document.getElementById('btn-undo-move');
        if (btnUndo) {
            btnUndo.classList.add('gh-btn-inactive');
            btnUndo.classList.remove('gh-btn-active');
        }

        const skipQuote = !!(options && options.skipQuote);

        if (skipQuote) {
            this.navigateTo('game-scene');
        } else {
            this.showQuoteAndProceed();
        }
        this.createScoreTables();
        this.resetTurnLogic();
        this.openingBoard = false;
        this.lastGameType = 'normal';
        this.effectMgr.stop(); this.loadEquippedEffect(); 
        
        this.startClientTimer();

        // Matchmaking/replay dialogs may outlast the start of the server's turn.
        // Immediately replace the provisional 90s with the authoritative remainder.
        if (this.onlineMode && !this.isSpectator && this.roomId && this.socket?.connected) {
            this.socket.emit('request_state_sync', { roomId: this.roomId });
        }

        // ---> DODATO: Puštanje muzike na startu za sve modove (fallback) <---
        if(this.soundMgr) this.soundMgr.playMusic();
    }

    showQuoteAndProceed() {
        const lang = localStorage.getItem('yamb_lang') || 'sr';
        let quoteData = { text: gt('fallback_quote_text') || "Sreća prati hrabre.", author: gt('fallback_quote_author') || "Aleksandar Veliki" }; 
        
        if (typeof quotesDb !== 'undefined' && quotesDb.length > 0) {
            const randomQuote = quotesDb[Math.floor(Math.random() * quotesDb.length)];
            quoteData = randomQuote[lang] || randomQuote['sr'];
        }

        const quoteTextEl = document.getElementById('quote-text');
        const quoteAuthorEl = document.getElementById('quote-author');
        
        if (quoteTextEl) quoteTextEl.innerText = `"${quoteData.text}"`;
        if (quoteAuthorEl) quoteAuthorEl.innerText = `– ${quoteData.author}`;

        const container = document.getElementById('quote-anim-container');
        if (container) {
            container.style.animation = 'none';
            void container.offsetWidth; 
            container.style.animation = 'quoteFadeInOut 6s forwards'; 
        }

        this.navigateTo('quote-screen');

        setTimeout(() => {
            if (document.getElementById('quote-screen').classList.contains('active')) {
                this.navigateTo('game-scene');
                
            }
        }, 6000); 
    }

    loadEquippedEffect() {
        const activeEffect = localStorage.getItem('yamb_active_effect') || 'none';
        if (activeEffect !== 'none') this.effectMgr.applyPermanent(activeEffect);
    }

    createScoreTables() { 
        const container = document.getElementById('tables-container'); 
        container.innerHTML = ''; 
        this.players.forEach((player, pIdx) => { 
            const tableDiv = document.createElement('div'); 
            tableDiv.className = 'player-table'; 
            tableDiv.id = `ptable-${pIdx}`; 
            
            const nameDiv = document.createElement('div'); 
            nameDiv.className = 'player-name'; 
            nameDiv.innerText = player; 
            nameDiv.title = player;
            tableDiv.appendChild(nameDiv); 
            
            const grid = document.createElement('div'); 
            grid.className = 'grid-container'; 
            
            const colLabels = {
                "Nadole": gt('col_down'),
                "Slobodna": gt('col_free'),
                "Sredina": gt('col_middle'),
                "Nagore": gt('col_up'),
                "Ručno": gt('col_manual'),
                "Najava": gt('col_announce')
            };
            const classes = ["c-nadole", "c-slobodna", "c-sredina", "c-nagore", "c-rucno", "c-najava"];

            let d0 = document.createElement('div');
            d0.className = 'grid-cell col-header';
            grid.appendChild(d0);

            KOLONE.forEach((colName, i) => { 
                let d = document.createElement('div'); 
                d.className = 'grid-cell col-header ' + (classes[i] || ""); 
                if (colName === 'Najava') {
                    const label = document.createElement('span');
                    label.className = 'easter-announce-col-fallback';
                    label.textContent = colLabels[colName] || colName;
                    d.appendChild(label);
                    const icon = document.createElement('img');
                    icon.className = 'easter-announce-col-icon';
                    icon.dataset.themeSrc = 'assets/theme-packs/easter/canonical/game-board/announce-megaphone-v1.png?v=1';
                    icon.loading = 'lazy';
                    icon.alt = '';
                    icon.setAttribute('aria-hidden', 'true');
                    icon.decoding = 'async';
                    d.appendChild(icon);
                    const neonIcon = document.createElement('img');
                    neonIcon.className = 'neon-announce-col-icon';
                    neonIcon.dataset.neonBoardSrc = 'assets/theme-packs/neon/canonical/game-board/announce-megaphone-v1.png?v=1';
                    neonIcon.loading = 'lazy';
                    neonIcon.alt = '';
                    neonIcon.setAttribute('aria-hidden', 'true');
                    neonIcon.decoding = 'async';
                    if (document.body.classList.contains('neon-theme')) {
                        neonIcon.src = neonIcon.dataset.neonBoardSrc;
                    }
                    d.appendChild(neonIcon);
                    d.setAttribute('aria-label', gt('game_announce') || 'Najava');
                } else {
                    d.innerText = colLabels[colName] || colName;
                }
                grid.appendChild(d); 
            }); 
            
            REDOVI_PRIKAZ.forEach(row => { 
                let lbl = document.createElement('div'); 
                lbl.className = 'grid-cell row-header' + (row.includes("ZBIR") ? " sum" : ""); 
                lbl.dataset.scoreRow = row;
                
                let displayRow = row;
                if(row.includes("ZBIR")) { displayRow = row.replace("ZBIR", gt('row_sum') || "SUM"); } 
                else if(isNaN(parseInt(row))) {
                    let key = "row_" + row.toLowerCase();
                    if (row === "Ful") key = "row_full"; 
                    displayRow = gt(key) !== key ? gt(key) : row;
                }

                lbl.innerHTML = displayRow; 
                grid.appendChild(lbl); 
                
                KOLONE.forEach(col => { 
                    let cell = document.createElement('div'); 
                    cell.className = 'grid-cell'; 
                    if (row.includes("ZBIR")) { 
                        cell.innerText = "0"; cell.id = `sum-${pIdx}-${col}-${row}`; cell.classList.add('cell-sum'); 
                    } else { 
                        let btn = document.createElement('button'); 
                        btn.className = 'score-btn'; btn.id = `btn-${pIdx}-${col}-${row}`; 
                        btn.onclick = () => this.writeScore(row, col, pIdx); 
                        btn.disabled = true; cell.appendChild(btn); 
                    } 
                    grid.appendChild(cell); 
                }); 
            }); 
            tableDiv.appendChild(grid); 
            
            let totalDiv = document.createElement('div'); 
            totalDiv.className = 'total-score'; 
            totalDiv.id = `total-${pIdx}`; 
            totalDiv.innerText = "0"; 
            tableDiv.appendChild(totalDiv); 
            container.appendChild(tableDiv); 
        }); 
        this.syncGameBoardThemeImages(localStorage.getItem('yamb_theme') || 'dark');
    }
    
    resetTurnLogic() { 
        this.kockiceVals = [0,0,0,0,0,0]; 
        this.zadrzane = [false,false,false,false,false,false]; 
        this.brojBacanja = 0; 
        this.najavaAktivna = false; 
        this.najavljenoPolje = null; 
        
        this.updateStatusLabel();
        
        const btnBacaj = document.getElementById('btn-bacaj'); 
        const isMyTurnOnline = (this.onlineMode && this.currentPlayerIdx == this.myOnlineIndex);
        const isLocalGame = !this.onlineMode;
        const isOnlineTurnPaused = this.onlineMode && this.onlineTurnTimerPaused;

        if(btnBacaj && !this.isSpectator) {
            if ((isMyTurnOnline && !isOnlineTurnPaused) || isLocalGame) { btnBacaj.disabled = false; btnBacaj.innerText = gt('game_roll'); }
            else { btnBacaj.disabled = true; setOpponentActionLock(btnBacaj, 'game_opponent_turn'); }
        }
        
        const btnNajava = document.getElementById('btn-najava'); 
        if(btnNajava && !this.isSpectator) { 
            btnNajava.disabled = true; 
            btnNajava.innerText = gt('game_announce'); 
            btnNajava.classList.remove('btn-active-toggle'); 
        }
        
        this.diceBtns.forEach(b => { b.innerHTML = ""; this.features.applySkinToElement(b); }); 
        this.highlightCurrentPlayer(); 
        this.updateTableVisuals(); 
    }

    highlightCurrentPlayer() {
        const isHotseatTwoPlayerGame = this.modeTag === 'Hotseat' && !this.onlineMode && this.players.length === 2;
        const playerTables = document.querySelectorAll('.player-table');
        playerTables.forEach(el => {
            el.classList.remove('hotseat-table-active');
            if (isHotseatTwoPlayerGame) {
                el.style.removeProperty('border');
                el.style.removeProperty('box-shadow');
                el.style.opacity = '1';
            } else {
                el.style.border = "var(--glass-border)";
                el.style.boxShadow = "none";
                el.style.opacity = "0.7";
            }
        });
        const activeTbl = document.getElementById(`ptable-${this.currentPlayerIdx}`);
        const gameScene = document.getElementById('game-scene');
        const isEasterTwoPlayerGame = document.body.classList.contains('easter-theme') && this.players.length === 2;
        const isSevernaTwoPlayerGame = document.body.classList.contains('severna-theme') && this.players.length === 2;
        const activeTwoPlayerTheme = localStorage.getItem('yamb_theme') || 'dark';
        const isGreenTwoPlayerGame = activeTwoPlayerTheme === 'dark'
            && !document.body.classList.contains('easter-theme')
            && !document.body.classList.contains('desert-theme')
            && !document.body.classList.contains('severna-theme')
            && this.players.length === 2;
        const usesTwoPlayerThemePager = isEasterTwoPlayerGame || isSevernaTwoPlayerGame || isGreenTwoPlayerGame || isHotseatTwoPlayerGame
            || (this.onlineMode && this.players.length === 2);
        const isThemeOnlineDuel = usesTwoPlayerThemePager && this.onlineMode;
        const isThemeRandomDuel = isThemeOnlineDuel
            && this.inferOnlineDuelType(this.roomId, { duelType: this.onlineDuelType }) === 'random';
        const isDesertSpectatorDuel = document.body.classList.contains('desert-theme') && this.isSpectator && this.players.length === 2;
        // Neuphorism teme koriste isti slobodan vertikalni pager za svaki režim sa dva igrača.
        if (gameScene) {
            gameScene.classList.toggle('theme-dual-board-view', usesTwoPlayerThemePager);
            gameScene.classList.toggle('hotseat-dual-board-view', isHotseatTwoPlayerGame);
            gameScene.classList.toggle('online-duel-room', isThemeOnlineDuel);
            gameScene.classList.toggle('random-online-duel-room', isThemeRandomDuel);
            gameScene.classList.toggle('theme-spectator-view', isDesertSpectatorDuel);
        }
        playerTables.forEach(el => el.classList.remove('theme-spectator-active'));

        if(activeTbl) {
            if (isHotseatTwoPlayerGame) {
                activeTbl.classList.add('hotseat-table-active');
            } else {
                activeTbl.style.border = "2px solid var(--gold-main)";
                activeTbl.style.boxShadow = "var(--theme-active-table-shadow, 0 0 15px rgba(224, 201, 149, 0.2))";
                activeTbl.style.opacity = "1";
            }
            const usesThemedDualPager = usesTwoPlayerThemePager || isDesertSpectatorDuel;
            const shouldFollowActiveTable = this.players.length > 1 &&
                (!usesThemedDualPager || this.dualBoardLastFollowedPlayerIdx !== this.currentPlayerIdx);
            if (shouldFollowActiveTable) {
                if (usesThemedDualPager) this.dualBoardLastFollowedPlayerIdx = this.currentPlayerIdx;
                setTimeout(() => {
                    // Ne vraćaj ručno pomeren prikaz ako je u međuvremenu počeo novi potez.
                    if (document.getElementById(`ptable-${this.currentPlayerIdx}`) !== activeTbl) return;
                    const tablesWrapper = document.getElementById('tables-container');
                    if (usesThemedDualPager && tablesWrapper) {
                        const wrapperRect = tablesWrapper.getBoundingClientRect();
                        const tableRect = activeTbl.getBoundingClientRect();
                        const targetTop = Math.max(0, tablesWrapper.scrollTop + tableRect.top - wrapperRect.top - 4);
                        tablesWrapper.scrollTo({ top: targetTop, behavior: 'smooth' });
                    } else {
                        activeTbl.scrollIntoView({ behavior: 'smooth', block: 'start', inline: 'center' });
                    }
                }, 100);
            }
        }
        const lblTurn = document.getElementById('lbl-turn');
        if(lblTurn) {
            const isMyTurnOnline = (this.onlineMode && this.currentPlayerIdx === this.myOnlineIndex) && !this.isSpectator;
            if(this.onlineMode) {
                if(isMyTurnOnline) {
                    lblTurn.innerText = gt('turn_yours') || "Vaš potez!";
                } else {
                    lblTurn.innerText = this.players[this.currentPlayerIdx] + " " + (gt('turn_opp') || "igra");
                }
            } else {
                lblTurn.innerText = this.players[this.currentPlayerIdx] + " " + gt('game_turn_msg'); 
            }
            lblTurn.title = lblTurn.innerText;
        }
        this.updateHeaderAvatar();
    }
    
    toggleHold(i) {
        if (this.onlineMode && this.currentPlayerIdx !== this.myOnlineIndex) return;
        if (this.isSpectator) return;
        if (this.onlineMode && this.onlineTurnTimerPaused) return;
        if (this.brojBacanja === 0) return;
        if (this.onlineRollPending) return;
        if (this.isAnimating) return;

        this.zadrzane[i] = !this.zadrzane[i]; 
        this.updateDiceVisuals(); 
        this.soundMgr.click(); 
        
        this.vibrate(15);
        
        if(this.onlineMode || this.roomId) { 
            this.socket.emit('dice_hold', { roomId: this.roomId, index: i, status: this.zadrzane[i] }); 
        } 

        this.autoSaveGame();
    }
    
    updateDiceVisuals() { 
        window.skinActionButtons?.sync();
        this.diceBtns.forEach((b, i) => { 
            if (this.brojBacanja > 0) { 
                b.innerHTML = this.getDiceDotsHTML(this.kockiceVals[i]); 
                this.features.applySkinToElement(b, this.zadrzane[i]);
            } else { 
                b.innerHTML = ""; 
                this.features.applySkinToElement(b);
            } 
        }); 
    }

    async visualRoll(finalValues) { 
        if (this.isAnimating) return;
        this.isAnimating = true;

        this.diceBtns.forEach((b, i) => { if(!this.zadrzane[i]) b.classList.add('rolling'); }); 
        this.soundMgr.roll(); 
        
        for(let k=0; k<8; k++) { 
            this.diceBtns.forEach((b, i) => { if (!this.zadrzane[i]) b.innerHTML = this.getDiceDotsHTML(Math.floor(Math.random()*6)+1); }); 
            await sleep(40); 
        } 
        
        this.diceBtns.forEach(b => b.classList.remove('rolling')); 
        this.kockiceVals = finalValues; 
        this.updateDiceVisuals(); 
        
        this.isAnimating = false; 
    }
    
    async throwDice() {
        if (this.isSpectator) return;
        if (this.onlineMode && this.boardPending) return;
        if (this.onlineMode && this.onlineTurnTimerPaused) return;
        this.lastMoveSnapshot = null;
        const btnUndo = document.getElementById('btn-undo-move');
        if (btnUndo) {
            btnUndo.classList.add('gh-btn-inactive');
            btnUndo.classList.remove('gh-btn-active');
        }

        const btnBacaj = document.getElementById('btn-bacaj'); 
        const isOnlineOpponent = (this.onlineMode && this.currentPlayerIdx !== this.myOnlineIndex); 

        if (this.brojBacanja >= 3 || isOnlineOpponent) return;
        if (this.najavaAktivna) { await this.modal.alert(gt('alert_announce_select'), gt('warning_title') || "UPOZORENJE"); return; }
        if (this.onlineRollPending) return;
        if (this.isAnimating) return;

        if (this.onlineMode) {
            if (!this.socket || !this.socket.connected || !this.roomId) {
                this.showServerNotice('sys_no_conn', 'err_title');
                return;
            }
            if (btnBacaj) {
                const waitText = gt('game_wait');
                btnBacaj.disabled = true;
                btnBacaj.innerText = waitText === 'game_wait' ? "SAČEKAJ..." : (waitText || "SAČEKAJ...");
            }
            try {
                this.onlineRollPending = true;
                this.socket.emit('dice_roll', {
                    roomId: this.roomId,
                    held: this.zadrzane
                });
            } catch (e) {
                this.onlineRollPending = false;
                console.error("Greška pri slanju online bacanja:", e);
                if (btnBacaj) {
                    btnBacaj.disabled = false;
                    btnBacaj.innerText = gt('game_roll') || "BACAJ";
                }
            }
            return;
        }

        if(btnBacaj) btnBacaj.disabled = true;
        try {
            this.soundMgr.roll();
            
            this.vibrate(30);

            this.isAnimating = true;

            let newValues = [...this.kockiceVals]; 
            for(let i=0; i<6; i++) { if (!this.zadrzane[i]) newValues[i] = Math.floor(Math.random()*6)+1; } 
            
            if (this.roomId) {
                this.socket.emit('dice_roll', {
                    roomId: this.roomId,
                    values: newValues,
                    bacanje: this.brojBacanja + 1,
                    held: this.zadrzane 
                }); 
            } 
            
            this.diceBtns.forEach((b, i) => { if(!this.zadrzane[i]) b.classList.add('rolling'); }); 
            for(let k=0; k<6; k++) { this.diceBtns.forEach((b, i) => { if (!this.zadrzane[i]) b.innerHTML = this.getDiceDotsHTML(Math.floor(Math.random()*6)+1); }); await sleep(50); } 
            
            this.diceBtns.forEach(b => b.classList.remove('rolling')); 
            this.kockiceVals = newValues; 
            this.brojBacanja++; 
            this.isAnimating = false;

            this.updateStatusLabel();
            this.updateDiceVisuals(); 

        } catch(e) { console.error("Greška pri bacanju:", e); this.isAnimating = false; } finally {
            try { this.updateTableVisuals(); } catch(err) { console.error("Greška pri osvežavanju tabele:", err); }
            
            if (this.brojBacanja < 3 && !isOnlineOpponent) { 
                if(btnBacaj) {btnBacaj.disabled = false; btnBacaj.innerText = gt('game_roll'); }
            } else { 
                if(btnBacaj) {btnBacaj.disabled = true; btnBacaj.innerText = gt('game_write'); }
            } 
            
            const btnN = document.getElementById('btn-najava');
            if (this.brojBacanja === 1 && btnN && !isOnlineOpponent) { 
                btnN.disabled = false; btnN.classList.add('btn-highlight'); 
            } else { 
                if(btnN) {btnN.disabled = true; btnN.classList.remove('btn-highlight'); }
            }

            this.autoSaveGame();
        }
    }

    clickNajava() {
        if (this.isSpectator) return;
        if (this.onlineMode && this.onlineTurnTimerPaused) return;
        if (this.brojBacanja !== 1) return;
        
        const btn = document.getElementById('btn-najava'); 
        const btnBacaj = document.getElementById('btn-bacaj'); 

        // --- NOVO: LOGIKA ZA OTKAZIVANJE NAJAVE ---
        if (this.najavljenoPolje) {
            const oldRow = this.najavljenoPolje.row;
            const oldCol = this.najavljenoPolje.col;
            const btnField = document.getElementById(`btn-${this.currentPlayerIdx}-${oldCol}-${oldRow}`);
            if (btnField) btnField.classList.remove('highlight-najava');

            this.najavljenoPolje = null;
            this.najavaAktivna = false;

            btn.innerText = gt('game_announce');
            btn.classList.add('btn-highlight');
            btn.classList.remove('btn-active-toggle');

            if(this.onlineMode || this.roomId) {
                try { this.socket.emit('announce', { roomId: this.roomId, type: 'cancel' }); } catch(e) {}
            }
            
            try { this.soundMgr.click(); } catch(e) {}
            this.vibrate(15);
            this.autoSaveGame();
            return;
        }
        // ------------------------------------------
        
        if (!this.najavaAktivna) { 
            this.najavaAktivna = true; 
            
            try {
                if(this.soundMgr && this.soundMgr.announce) {
                     this.soundMgr.announce(); 
                } else if (this.soundMgr) {
                     this.soundMgr.click();
                }
            } catch(e) {}

            this.vibrate(30);

            btn.innerText = gt('game_announce_cancel'); 
            btn.classList.add('btn-active-toggle'); 
            btn.classList.remove('btn-highlight'); 
            btnBacaj.disabled = true; 
            
            if(this.onlineMode || this.roomId) {
                try { this.socket.emit('announce', { roomId: this.roomId, type: 'start' }); } catch(e){}
            }
        } else { 
            this.najavaAktivna = false; 
            
            try { this.soundMgr.click(); } catch(e) {} 
            
            this.vibrate(15);

            btn.innerText = gt('game_announce'); 
            btn.classList.remove('btn-active-toggle'); 
            btn.classList.add('btn-highlight'); 
            btnBacaj.disabled = false; 
            
            if(this.onlineMode || this.roomId) {
                try { this.socket.emit('announce', { roomId: this.roomId, type: 'cancel' }); } catch(e) {}
            } 
        } 

        this.autoSaveGame();
    }
    
    isValidColumnOrder(row, col, sheet) { 
        if (col === "Nadole") { const idx = REDOVI_IGRA.indexOf(row); if (idx > 0 && sheet["Nadole"][REDOVI_IGRA[idx-1]] === null) return false; } 
        if (col === "Nagore") { const idx = REDOVI_IGRA.indexOf(row); if (idx < REDOVI_IGRA.length-1 && sheet["Nagore"][REDOVI_IGRA[idx+1]] === null) return false; } 
        if (col === "Sredina") { 
            const up = ["Max", "6", "5", "4", "3", "2", "1"]; const down = ["Min", "Triling", "Kenta", "Ful", "Poker", "Yamb"]; 
            if (up.includes(row)) { const idx = up.indexOf(row); if (idx === 0) return true; return sheet[col][up[idx-1]] !== null; } 
            else if (down.includes(row)) { const idx = down.indexOf(row); if (idx === 0) return true; return sheet[col][down[idx-1]] !== null; } 
            return false; 
        } 
        return true; 
    }
    
    async writeScore(row, col, pIdx) {
        if (this.isSpectator) return false;
        if (this.onlineMode && this.onlineTurnTimerPaused) return false;
        if (this.onlineRollPending) return false;
        if (pIdx !== this.currentPlayerIdx) return false;
        
        if (this.brojBacanja === 0) { 
            this.soundMgr.error(); await this.modal.alert(gt('alert_roll_first'), gt('warning_title') || "UPOZORENJE");
            return false; 
        } 
        
        const sheet = this.allScores[pIdx]; 
        if (sheet[col][row] !== null) { await this.modal.alert(gt('alert_filled'), gt('warning_title') || "UPOZORENJE"); return false; } 

        if (col === "Najava" && !this.najavljenoPolje && !this.najavaAktivna && this.brojBacanja > 1) {
            this.soundMgr.error(); await this.modal.alert(gt('alert_announce_col'), gt('warning_title') || "UPOZORENJE"); return false;
        }

        if (this.najavaAktivna) { 
            if (col !== "Najava") { this.soundMgr.error(); return await this.modal.alert(gt('alert_announce_select'), gt('warning_title') || "UPOZORENJE"); } 
            this.najavljenoPolje = {row, col}; this.najavaAktivna = false; 
            document.getElementById(`btn-${pIdx}-${col}-${row}`).classList.add('highlight-najava'); 
            const btnN = document.getElementById('btn-najava'); 
            btnN.innerText = this.announcedRowButtonLabel(row);
            btnN.disabled = false; btnN.classList.remove('btn-active-toggle'); // FIX: false
            const btnBacaj = document.getElementById('btn-bacaj'); btnBacaj.disabled = false; btnBacaj.innerText = gt('game_roll');
            
            if(this.onlineMode || this.roomId) this.socket.emit('announce', { roomId: this.roomId, type: 'selected', row: row }); 
            return true;
        } 
        
        if (this.najavljenoPolje) { 
            if (col !== "Najava" || row !== this.najavljenoPolje.row) { this.soundMgr.error(); await this.modal.alert(gt('alert_wrong_field'), gt('warning_title') || "UPOZORENJE"); return false; } 
        } 
        
        if (!this.isValidColumnOrder(row, col, sheet)) { this.soundMgr.error(); await this.modal.alert(gt('alert_wrong_order'), gt('warning_title') || "UPOZORENJE"); return false; } 
        
        const best5 = this.getBest5(row, this.kockiceVals); let pts = this.calcPoints(row, best5); 
        
        if (col === "Ručno" && this.brojBacanja > 1) { 
            const confirmZero = await this.modal.confirm(gt('alert_manual_lock')); 
            if (!confirmZero) return false; 
            pts = 0; 
        } 
        
        const profilePlayerIndex = this.onlineMode && Number.isInteger(this.myOnlineIndex) && this.myOnlineIndex >= 0
            ? this.myOnlineIndex
            : this.players.findIndex(player => player === this.playerName);
        const isProfileMove = pIdx === (profilePlayerIndex >= 0 ? profilePlayerIndex : 0);
        const previousConsecutiveNajava = this.consecutiveNajava;
        const previousHasProphet = this.hasProphet;

        if (isProfileMove && col === 'Najava') {
            if (pts > 0) {
                this.consecutiveNajava++;
                if (this.consecutiveNajava >= 3) this.hasProphet = true;
            } else {
                this.consecutiveNajava = 0;
            }
        }
        
        // Uklonjen uslov !this.onlineMode kako bi radilo i za online tokene
        this.lastMoveSnapshot = {
            pIdx: pIdx,
            row: row,
            col: col,
            diceVals: [...this.kockiceVals],
            held: [...this.zadrzane],
            rollCount: this.brojBacanja,
            najavljenoPolje: this.najavljenoPolje ? { ...this.najavljenoPolje } : null,
            najavaAktivna: this.najavaAktivna,
            hasSvetiIlija: this.hasSvetiIlija,
            hasProphet: previousHasProphet,
            consecutiveNajava: previousConsecutiveNajava
        };
        const btnUndo = document.getElementById('btn-undo-move');
        if (btnUndo) {
            btnUndo.classList.remove('gh-btn-inactive');
            btnUndo.classList.add('gh-btn-active');
        }

        sheet[col][row] = pts; 
        
        try { this.soundMgr.score(); } catch(e) {}

        if (row === "Yamb" && pts > 0) {
            try {
                const isFirstRollYamb = this.brojBacanja === 1;
                if (isFirstRollYamb) {
                    if (isProfileMove) this.hasSvetiIlija = true;
                    this.effectMgr.trigger('thunder');
                } else {
                    this.effectMgr.celebrateYamb(best5[0]);
                }

                this.vibrate([50, 100, 50, 100, 50]);
            } catch(e) {}
        }
        
        try {
            if (this.features && typeof this.features.checkMoveEffects === 'function') {
                this.features.checkMoveEffects(row, pts, true);
            }
        } catch(e) { console.error("Efekti poteza su preskočeni:", e); }

        if (this.onlineMode || this.roomId) { 
            try { this.socket.emit('player_move', { roomId: this.roomId, row, col, points: pts, pIdx: pIdx }); } catch(e) {} 
        } 
        
        this.updateTableVisuals(); 
        this.switchPlayer(); 
        return true; 
    }
    
    switchPlayer() {
        let gameOver = true;
        this.allScores.forEach(s => { KOLONE.forEach(c => { REDOVI_IGRA.forEach(r => { if (s[c][r] === null) gameOver = false; }); }); });
        if (gameOver) {
            if (!this.isSpectator) {
                this.beginOnlineFinalBoardDelay();
                return;
            }
            this.handleGameOver();
            return;
        }

        this.currentPlayerIdx = (this.currentPlayerIdx + 1) % this.players.length;
        this.resetTurnLogic();
        this.autoSaveGame();
        this.startClientTimer();
    }
    
    calculateMiddleSectionScore(data, col) {
        const vMax = data[col]["Max"];
        const vMin = data[col]["Min"];
        const v1 = data[col]["1"];
        if (vMax === null || vMin === null || v1 === null) return 0;
        if (vMin <= 0) return 0;

        let score = (vMax - vMin) * v1;
        if (score < 0) score = 0;
        if (score >= 60) score += 40;
        return score;
    }

    getSoloFinishSummary(pIdx) {
        const sheet = this.allScores && this.allScores[pIdx];
        if (!sheet) return { bestColumn: 0, bestColumnKey: null, hasNoZero: false };

        let bestColumn = 0;
        let bestColumnKey = null;
        let hasNoZero = true;
        KOLONE.forEach(col => {
            const valueAt = row => Math.max(0, Number(sheet[col] && sheet[col][row]) || 0);
            let upper = 0;
            ["1", "2", "3", "4", "5", "6"].forEach(row => { upper += valueAt(row); });
            if (upper >= 60) upper += 30;
            const middle = this.calculateMiddleSectionScore(sheet, col);
            let lower = 0;
            ["Triling", "Kenta", "Ful", "Poker", "Yamb"].forEach(row => { lower += valueAt(row); });
            const columnTotal = upper + middle + lower;
            if (columnTotal > bestColumn) {
                bestColumn = columnTotal;
                bestColumnKey = col;
            }

            REDOVI_IGRA.forEach(row => {
                if (valueAt(row) === 0) hasNoZero = false;
            });
        });

        return { bestColumn, bestColumnKey, hasNoZero };
    }

    getSoloFinishMessageKey(tier) {
        const storageKey = `yamb_solo_finish_last_${tier}`;
        const variants = [`go_msg_${tier}`, `go_msg_${tier}_v2`, `go_msg_${tier}_v3`];
        let lastIndex = this.soloFinishLastMessage?.[tier];
        if (!Number.isInteger(lastIndex)) {
            try { lastIndex = parseInt(localStorage.getItem(storageKey), 10); } catch (_) { lastIndex = -1; }
        }
        const choices = [0, 1, 2].filter(index => index !== lastIndex);
        const nextIndex = choices[Math.floor(Math.random() * choices.length)];
        if (!this.soloFinishLastMessage) this.soloFinishLastMessage = {};
        this.soloFinishLastMessage[tier] = nextIndex;
        try { localStorage.setItem(storageKey, String(nextIndex)); } catch (_) {}
        return variants[nextIndex];
    }

    getHotseatFinishMarginBand(difference) {
        if (difference === 0) return 'draw';
        if (difference <= 50) return 'close';
        if (difference <= 100) return 'narrow';
        if (difference <= 200) return 'clear';
        if (difference <= 300) return 'strong';
        return 'decisive';
    }

    getHotseatFinishCommentKey(band) {
        const storageKey = `yamb_hotseat_comment_last_${band}`;
        let lastIndex = this.hotseatFinishLastComment?.[band];
        if (!Number.isInteger(lastIndex)) {
            try { lastIndex = Number.parseInt(localStorage.getItem(storageKey), 10); } catch (_) { lastIndex = -1; }
        }
        const choices = [0, 1, 2].filter(index => index !== lastIndex);
        const nextIndex = choices[Math.floor(Math.random() * choices.length)];
        if (!this.hotseatFinishLastComment) this.hotseatFinishLastComment = {};
        this.hotseatFinishLastComment[band] = nextIndex;
        try { localStorage.setItem(storageKey, String(nextIndex)); } catch (_) {}
        return `go_hotseat_comment_${band}${nextIndex ? `_v${nextIndex + 1}` : ''}`;
    }

    calculateTotalScore(pIdx) {
        const data = this.allScores[pIdx]; if (!data) return 0; 
        let grandTotal = 0;
        KOLONE.forEach(col => {
            const val = (r) => (data[col][r] === null) ? 0 : data[col][r];
            let sum1 = 0; ["1", "2", "3", "4", "5", "6"].forEach(r => sum1 += val(r)); if (sum1 >= 60) sum1 += 30;
            let sum2 = this.calculateMiddleSectionScore(data, col);
            let sum3 = 0; ["Triling", "Kenta", "Ful", "Poker", "Yamb"].forEach(r => sum3 += val(r));
            grandTotal += sum1 + sum2 + sum3;
        });
        return grandTotal;
    }

    showTrophyUnlockShowcase(trophies = []) {
        const earnedTrophies = Array.isArray(trophies)
            ? trophies.filter(trophy => trophy && trophy.id)
            : [];

        if (earnedTrophies.length === 0) return Promise.resolve(false);

        return new Promise(resolve => {
            const lang = localStorage.getItem('yamb_lang') || 'sr';
            const textFor = (value) => {
                if (value && typeof value === 'object') {
                    return value[lang] || value.sr || value.en || '';
                }
                return value || '';
            };
            const coinIcon = (typeof dukatIconHtml === 'function') ? dukatIconHtml() : 'dukata';
            const activeTheme = localStorage.getItem('yamb_theme') || 'dark';
            const isEasterTheme = document.body.classList.contains('easter-theme')
                || activeTheme === 'easter';
            const isDesertTheme = document.body.classList.contains('desert-theme')
                || activeTheme === 'desert';
            const isMoonTheme = document.body.classList.contains('moon-theme')
                || activeTheme === 'moon';
            const isLightTheme = document.body.classList.contains('light-theme')
                || activeTheme === 'light';
            const isMediumTheme = document.body.classList.contains('medium-theme')
                || activeTheme === 'medium';
            const isWinterTheme = document.body.classList.contains('winter-theme')
                || activeTheme === 'winter';
            const isNeonTheme = document.body.classList.contains('neon-theme')
                || activeTheme === 'neon';
            const isAmethystTheme = document.body.classList.contains('amethyst-theme')
                || activeTheme === 'amethyst';
            const isSevernaTheme = document.body.classList.contains('severna-theme')
                || activeTheme === 'severna';
            const isGreenTheme = activeTheme === 'dark'
                && !document.body.classList.contains('easter-theme')
                && !document.body.classList.contains('desert-theme')
                && !document.body.classList.contains('severna-theme');
            const totalReward = earnedTrophies.reduce((sum, trophy) => sum + Math.max(0, Number(trophy.reward) || 0), 0);
            const title = lang === 'en'
                ? (earnedTrophies.length === 1 ? 'TROPHY UNLOCKED' : 'TROPHIES UNLOCKED')
                : (earnedTrophies.length === 1 ? 'OSVOJEN TROFEJ' : 'OSVOJENI TROFEJI');
            const subtitle = lang === 'en'
                ? `${earnedTrophies.length} new ${earnedTrophies.length === 1 ? 'honor' : 'honors'}`
                : `${earnedTrophies.length} ${earnedTrophies.length === 1 ? 'novo priznanje' : 'novih priznanja'}`;
            const totalLabel = lang === 'en' ? 'Total reward' : 'Ukupna nagrada';

            document.querySelectorAll('.trophy-showcase').forEach(el => el.remove());

            const overlay = document.createElement('div');
            overlay.className = 'trophy-showcase';
            overlay.setAttribute('role', 'status');
            overlay.setAttribute('aria-live', 'polite');

            const cardsHtml = earnedTrophies.map((trophy, index) => {
                const trophyTitle = this.escapeHtml(textFor(trophy.title) || trophy.id);
                const reward = Math.max(0, Number(trophy.reward) || 0);
                const icon = isSevernaTheme && trophy.severnaIcon
                    ? `<img class="severna-trophy-showcase-icon" src="${trophy.severnaIcon}" alt="" aria-hidden="true" decoding="async">`
                    : isLightTheme && trophy.lightIcon
                    ? `<img class="light-trophy-showcase-icon" src="${trophy.lightIcon}" alt="" aria-hidden="true" decoding="async">`
                    : isMediumTheme && trophy.mediumIcon
                    ? `<img class="medium-trophy-showcase-icon" src="${trophy.mediumIcon}" alt="" aria-hidden="true" decoding="async">`
                    : isWinterTheme && trophy.winterIcon
                    ? `<img class="winter-trophy-showcase-icon" src="${trophy.winterIcon}" alt="" aria-hidden="true" decoding="async">`
                    : isNeonTheme && trophy.neonIcon
                    ? `<img class="neon-trophy-showcase-icon" src="${trophy.neonIcon}" alt="" aria-hidden="true" decoding="async">`
                    : isAmethystTheme && trophy.amethystIcon
                    ? `<img class="amethyst-trophy-showcase-icon" src="${trophy.amethystIcon}" alt="" aria-hidden="true" decoding="async">`
                    : isEasterTheme && trophy.easterIcon
                    ? `<img class="easter-trophy-showcase-icon" src="${trophy.easterIcon}" alt="" aria-hidden="true" decoding="async">`
                    : (isDesertTheme && trophy.desertIcon
                        ? `<img class="desert-trophy-showcase-icon" src="${trophy.desertIcon}" alt="" aria-hidden="true" decoding="async">`
                        : (isMoonTheme && trophy.moonIcon
                            ? `<img class="moon-trophy-showcase-icon" src="${trophy.moonIcon}" alt="" aria-hidden="true" decoding="async">`
                            : (isGreenTheme && trophy.greenIcon
                            ? `<img class="green-trophy-showcase-icon" src="${trophy.greenIcon}" alt="" aria-hidden="true" decoding="async">`
                            : (trophy.icon || '🏆'))));

                return `
                    <div class="trophy-showcase-card" style="--i:${index};">
                        <div class="trophy-showcase-icon">${icon}</div>
                        <div class="trophy-showcase-name">${trophyTitle}</div>
                        <div class="trophy-showcase-reward">+${reward} ${coinIcon}</div>
                    </div>
                `;
            }).join('');

            overlay.innerHTML = `
                <div class="trophy-showcase-panel">
                    <div class="trophy-showcase-kicker">${this.escapeHtml(title)}</div>
                    <div class="trophy-showcase-subtitle">${this.escapeHtml(subtitle)}</div>
                    <div class="trophy-showcase-grid">${cardsHtml}</div>
                    <div class="trophy-showcase-total">
                        <span>${this.escapeHtml(totalLabel)}</span>
                        <strong>+${totalReward} ${coinIcon}</strong>
                    </div>
                </div>
            `;

            document.body.appendChild(overlay);
            if (this.soundMgr && typeof this.soundMgr.trophy === 'function') {
                this.soundMgr.trophy();
            }

            requestAnimationFrame(() => overlay.classList.add('active'));

            setTimeout(() => overlay.classList.add('closing'), 7300);
            setTimeout(() => {
                overlay.remove();
                resolve(true);
            }, 8000);
        });
    }

    async confirmTrophyShowcaseEntries(trophies = [], timeoutMs = 9000) {
        const entries = Array.isArray(trophies)
            ? trophies.filter(trophy => trophy && trophy.id)
            : [];
        if (entries.length === 0) return [];

        const permanentReasons = new Set(['invalid_trophy', 'trophy_not_earned']);
        const timeoutResult = { pending: true };
        const settled = await Promise.all(entries.map(async trophy => {
            if (!trophy.claimPromise || typeof trophy.claimPromise.then !== 'function') return trophy;

            const result = await Promise.race([
                trophy.claimPromise.catch(err => ({ ok: false, reason: err?.message || 'claim_error' })),
                new Promise(resolve => setTimeout(() => resolve(timeoutResult), timeoutMs))
            ]);

            if (result === timeoutResult) return null;
            if (result && result.ok && !result.alreadyClaimed) return trophy;
            if (result && permanentReasons.has(result.reason)) return null;
            return null;
        }));

        return settled.filter(Boolean).map(trophy => {
            const { claimPromise, ...displayTrophy } = trophy;
            return displayTrophy;
        });
    }

    formatTourneyDukatAmount(amount) {
        const safeAmount = Math.max(0, Math.floor(Number(amount) || 0));
        return String(safeAmount).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    }

    getTournamentRoomInfo(roomId = this.roomId) {
        const match = String(roomId || '').match(/^tourney_(qf|sf|f)_(\d+)_/);
        if (!match) return null;
        return {
            round: match[1],
            index: Math.max(0, parseInt(match[2], 10) || 0)
        };
    }

    getOnlineFinalResultSnapshot(onlineResult = null) {
        const players = Array.isArray(onlineResult?.players) && onlineResult.players.length > 0
            ? onlineResult.players.map(p => {
                if (typeof p === 'object' && p !== null) return p.name || getFallbackPlayerName();
                return p || getFallbackPlayerName();
            })
            : this.players;

        const serverFinalResults = onlineResult && Array.isArray(onlineResult.finalResults) && onlineResult.finalResults.length > 0
            ? onlineResult.finalResults.map((entry, index) => ({
                name: entry && entry.name ? entry.name : (players[index] || getFallbackPlayerName()),
                score: Math.max(0, parseInt(entry && entry.score, 10) || 0)
            }))
            : null;

        const finalResults = serverFinalResults || players.map((name, index) => ({
            name,
            score: this.allScores && this.allScores[index] ? this.calculateTotalScore(index) : 0
        }));

        if (!finalResults.length) return null;

        const winnerScore = finalResults.reduce((max, result) => result.score > max ? result.score : max, 0);
        const winnerIndexes = finalResults
            .map((result, index) => ({ score: result.score, index }))
            .filter(result => result.score === winnerScore)
            .map(result => result.index);
        const hasServerWinnerIndex = onlineResult
            && onlineResult.winnerIndex !== undefined
            && onlineResult.winnerIndex !== null
            && Number.isInteger(Number(onlineResult.winnerIndex));
        const serverWinnerIndex = hasServerWinnerIndex ? Number(onlineResult.winnerIndex) : -1;
        const isDraw = players.length > 1
            ? (onlineResult && typeof onlineResult.isDraw === 'boolean'
                ? onlineResult.isDraw
                : winnerIndexes.length !== 1)
            : false;
        const winnerIndex = isDraw ? -1 : (serverWinnerIndex >= 0 ? serverWinnerIndex : winnerIndexes[0]);
        const myIndex = this.onlineMode && Number.isInteger(this.myOnlineIndex) && this.myOnlineIndex >= 0
            ? this.myOnlineIndex
            : finalResults.findIndex(result => result.name === this.playerName);

        return {
            finalResults,
            winnerIndex,
            winner: winnerIndex >= 0 ? finalResults[winnerIndex] : null,
            isDraw,
            myIndex,
            myScoreEntry: myIndex >= 0 ? finalResults[myIndex] : finalResults[0]
        };
    }

    getTournamentFinalCeremonyData(onlineResult = null) {
        const roomId = String(onlineResult?.roomId || this.roomId || '');
        const roomInfo = this.getTournamentRoomInfo(roomId);
        if (!roomInfo || roomInfo.round !== 'f') return null;
        if (!this.isTournamentOnlineDuel(roomId, { duelType: onlineResult?.duelType || this.onlineDuelType })) return null;

        const result = this.getOnlineFinalResultSnapshot(onlineResult);
        if (!result || result.isDraw || result.winnerIndex < 0 || result.myIndex < 0) return null;

        const amIWinner = result.winnerIndex === result.myIndex;
        const role = amIWinner ? 'winner' : 'runnerup';
        const reward = amIWinner ? TOURNEY_FINAL_WINNER_REWARD : TOURNEY_FINAL_RUNNER_UP_REWARD;

        return {
            roomId,
            matchId: String(onlineResult?.matchId || ''),
            round: roomInfo.round,
            index: roomInfo.index,
            role,
            reward,
            amIWinner,
            winnerName: result.winner?.name || getFallbackPlayerName(),
            myScore: result.myScoreEntry?.score || 0
        };
    }

    queueTournamentPrizeNotice(data) {
        const uid = getPlayerId();
        if (!uid || !data || (data.recipientUid && data.recipientUid !== uid)
            || !['winner', 'runnerup'].includes(data.role)) return;
        const id = /^[a-f0-9]{64}$/.test(data.id) ? data.id : '';
        const key = `${uid}:${id || data.role}`;
        this.pendingTournamentPrizes.set(key, { id, uid, matchId: data.matchId || '', role: data.role });
        this.scheduleTournamentPrizeNotice();
    }

    scheduleTournamentPrizeNotice() {
        if (this.tournamentPrizeNoticeTimer || this.tournamentPrizeNoticeOpen
            || document.hidden || this.nativeAppActive === false
            || !document.getElementById('main-menu')?.classList.contains('active')) return;
        this.tournamentPrizeNoticeTimer = setTimeout(() => {
            this.tournamentPrizeNoticeTimer = null;
            void this.showPendingTournamentPrizeNotice();
        }, 500);
    }

    tournamentPrizeReadKey(prize) {
        return prize.matchId
            ? `yamb_tourney_ceremony_read_${prize.uid}_${prize.matchId}`
            : `yamb_tourney_prize_read_${prize.uid}_${prize.id}`;
    }

    acknowledgeTournamentPrizeNotice(prize) {
        if (!prize.id) return;
        localStorage.setItem(this.tournamentPrizeReadKey(prize), '1');
        if (this.socket?.connected && this.socketVerifiedUid === prize.uid) {
            this.socket.emit('tourney_prize_notice_read', { id: prize.id });
        }
    }

    async showPendingTournamentPrizeNotice() {
        const uid = getPlayerId();
        if (!uid || !this.modal || this.gameActive || this.tournamentFinalCeremonyActive || this.tournamentPrizeNoticeOpen
            || document.hidden || this.nativeAppActive === false
            || !document.getElementById('main-menu')?.classList.contains('active')) return;
        const popupIds = ['custom-modal-overlay', 'global-chat-overlay', 'online-players-overlay',
            'league-modal-overlay', 'undo-menu-overlay'];
        const anotherPopupOpen = popupIds.some(id => {
            const popup = document.getElementById(id);
            return popup?.style.display === 'flex' || popup?.classList.contains('active');
        });
        if (anotherPopupOpen || document.getElementById('winner-modal-overlay')) {
            this.scheduleTournamentPrizeNotice();
            return;
        }
        for (const [key, prize] of this.pendingTournamentPrizes) {
            this.pendingTournamentPrizes.delete(key);
            if (prize.uid !== uid) continue;
            const acknowledged = prize.id && localStorage.getItem(this.tournamentPrizeReadKey(prize));
            const legacyAcknowledged = !prize.id && this.legacyTournamentCeremonyReceipt?.uid === uid
                && this.legacyTournamentCeremonyReceipt?.role === prize.role
                && Date.now() - this.legacyTournamentCeremonyReceipt.at < 10 * 60 * 1000;
            if (acknowledged || legacyAcknowledged) {
                this.acknowledgeTournamentPrizeNotice(prize);
                continue;
            }
            this.tournamentPrizeNoticeOpen = true;
            try {
                if (await this.showTournamentPrizeNotice(prize.role)) this.acknowledgeTournamentPrizeNotice(prize);
            } finally {
                this.tournamentPrizeNoticeOpen = false;
                if (this.pendingTournamentPrizes.size) this.scheduleTournamentPrizeNotice();
            }
            break;
        }
    }

    showTournamentPrizeNotice(role) {
        if (role === 'winner') {
            this.soundMgr?.win?.();
            this.effectMgr?.celebrateWin('gold_rain');
            const title = gt('tourney_champion_title') || 'ŠAMPION TURNIRA';
            return this.modal.alert(
                `<img class="tourney-prize-result-icon-green" data-theme-src="assets/green-soft-clay/canonical/tournament-awards/champion-trophy-v1.png?v=1" loading="lazy" alt="" aria-hidden="true" decoding="async">${gt('tourney_prize_winner') || `ČESTITAMO! Osvojili ste turnir i glavnu nagradu od 44.000 ${dukatIconHtml()}!`}`,
                title.replace(/\s*🏆/gu, ''),
                { contextClass: 'tourney-winner' }
            );
        }
        return this.modal.alert(
            `<img class="tourney-prize-result-icon-canonical" src="${getTournamentFinalistSource()}" loading="lazy" alt="" aria-hidden="true" decoding="async">${gt('tourney_prize_runnerup') || `Kao finalisti, vraćen Vam je ulog od 5500 ${dukatIconHtml()}. Više sreće sledeći put!`}`,
            (gt('tourney_finalist_title') || 'FINALISTA').replace(/\s*🥈/gu, ''),
            { contextClass: 'tourney-finalist' }
        );
    }

    submitTournamentFinalWinnerIfNeeded(ceremonyData) {
        if (!ceremonyData || !ceremonyData.amIWinner || !this.socket || !this.playerId) return;
        if (ceremonyData.round !== 'f') return;

        const roomKey = ceremonyData.roomId || `f_${ceremonyData.index}`;
        if (this.tournamentFinalWinnerSubmittedRooms.has(roomKey)) return;
        this.tournamentFinalWinnerSubmittedRooms.add(roomKey);

        this.socket.emit('tourney_submit_winner', {
            round: ceremonyData.round,
            index: ceremonyData.index,
            winnerId: this.playerId
        });
    }

    clearTournamentFinalCeremony() {
        if (this.tournamentFinalCeremonyTimer) {
            clearTimeout(this.tournamentFinalCeremonyTimer);
            this.tournamentFinalCeremonyTimer = null;
        }
        if (this.tournamentFinalCeremonyCountdownTimer) {
            clearInterval(this.tournamentFinalCeremonyCountdownTimer);
            this.tournamentFinalCeremonyCountdownTimer = null;
        }

        const overlay = document.getElementById('tournament-final-ceremony');
        if (overlay) overlay.remove();
        this.tournamentFinalCeremonyActive = false;
    }

    showTournamentFinalCeremony(ceremonyData) {
        if (!ceremonyData) return Promise.resolve(false);

        return new Promise(resolve => {
            this.clearTournamentFinalCeremony();
            this.tournamentFinalCeremonyActive = true;
            const uid = getPlayerId();

            const isWinner = ceremonyData.role === 'winner';
            const activeTheme = localStorage.getItem('yamb_theme') || 'dark';
            const trophySrc = isWinner
                ? (this.getMainRoomPackSource(activeTheme, 'tournament') || 'assets/green-soft-clay/canonical/tournament-awards/champion-trophy-v1.png?v=1')
                : getThemeMedalSource('tournament', 'silver', activeTheme);
            const rewardLabel = this.formatTourneyDukatAmount(ceremonyData.reward);
            const coinIcon = (typeof dukatIconHtml === 'function') ? dukatIconHtml() : 'dukata';
            const title = isWinner
                ? (gt('tourney_final_ceremony_winner_title') || 'ŠAMPION TURNIRA')
                : (gt('tourney_final_ceremony_runnerup_title') || 'FINALISTA TURNIRA');
            const message = isWinner
                ? (gt('tourney_final_ceremony_winner_msg') || 'Čestitamo! Osvojili ste turnir.')
                : (gt('tourney_final_ceremony_runnerup_msg') || 'Čestitamo na učešću u finalu.');
            const kicker = isWinner
                ? (gt('tourney_final_ceremony_winner_kicker') || 'Velika nagrada')
                : (gt('tourney_final_ceremony_runnerup_kicker') || 'Utešna nagrada');
            const scoreLabel = (gt('tourney_final_ceremony_score') || 'Tvoj rezultat');

            const overlay = document.createElement('div');
            overlay.id = 'tournament-final-ceremony';
            overlay.className = `tournament-final-ceremony ${isWinner ? 'is-winner' : 'is-runnerup'}`;
            overlay.setAttribute('role', 'dialog');
            overlay.setAttribute('aria-modal', 'true');
            overlay.innerHTML = `
                <div class="tournament-final-ceremony-panel">
                    ${isWinner ? '' : '<div class="tournament-final-ceremony-rays" aria-hidden="true"></div>'}
                    <div class="tournament-final-ceremony-trophy-wrap">
                        <img class="tournament-final-ceremony-trophy" src="${trophySrc}" alt="" aria-hidden="true" decoding="async">
                    </div>
                    <div class="tournament-final-ceremony-kicker">${this.escapeHtml(kicker)}</div>
                    <h2 class="tournament-final-ceremony-title">${this.escapeHtml(title)}</h2>
                    <p class="tournament-final-ceremony-message">${this.escapeHtml(message)}</p>
                    <div class="tournament-final-ceremony-reward" aria-label="${this.escapeHtml(kicker)} ${this.escapeHtml(rewardLabel)}">
                        <span>+${this.escapeHtml(rewardLabel)}</span>
                        ${coinIcon}
                    </div>
                    <div class="tournament-final-ceremony-meta">
                        <span>${this.escapeHtml(scoreLabel)}</span>
                        <strong>${this.escapeHtml(ceremonyData.myScore)}</strong>
                    </div>
                    <button type="button" class="tournament-final-ceremony-next" disabled>
                        ${this.escapeHtml(gt('online_final_hold_next') || 'Dalje')}
                    </button>
                </div>
            `;

            const nextBtn = overlay.querySelector('.tournament-final-ceremony-next');
            let resolved = false;
            const durationMs = 6000;
            const startedAt = Date.now();

            const finish = () => {
                if (resolved || !nextBtn || nextBtn.disabled) return;
                resolved = true;
                if (uid && uid === getPlayerId()) {
                    this.legacyTournamentCeremonyReceipt = { uid, role: ceremonyData.role, at: Date.now() };
                    if (ceremonyData.matchId) {
                        localStorage.setItem(this.tournamentPrizeReadKey({ uid, matchId: ceremonyData.matchId }), '1');
                        for (const [key, prize] of this.pendingTournamentPrizes) {
                            if (prize.uid !== uid || prize.matchId !== ceremonyData.matchId) continue;
                            this.acknowledgeTournamentPrizeNotice(prize);
                            this.pendingTournamentPrizes.delete(key);
                        }
                    }
                }
                this.clearTournamentFinalCeremonyTimersOnly();
                overlay.classList.add('closing');
                setTimeout(() => {
                    overlay.remove();
                    this.tournamentFinalCeremonyActive = false;
                    resolve(true);
                }, 260);
            };

            if (nextBtn) {
                nextBtn.addEventListener('click', finish);
            }

            const updateButton = () => {
                if (!nextBtn) return;
                const remainingMs = Math.max(0, durationMs - (Date.now() - startedAt));
                const secondsLeft = Math.ceil(remainingMs / 1000);
                if (secondsLeft > 0) {
                    const template = gt('online_final_hold_countdown') || 'Dalje za {0}...';
                    nextBtn.disabled = true;
                    nextBtn.textContent = template.replace('{0}', String(secondsLeft));
                } else {
                    nextBtn.disabled = false;
                    nextBtn.textContent = gt('online_final_hold_next') || 'Dalje';
                    nextBtn.classList.add('is-ready');
                    this.clearTournamentFinalCeremonyTimersOnly();
                }
            };

            document.body.appendChild(overlay);
            if (isWinner) this.effectMgr?.celebrateWin();
            if (this.soundMgr) {
                if (isWinner && typeof this.soundMgr.win === 'function') this.soundMgr.win();
                else if (typeof this.soundMgr.trophy === 'function') this.soundMgr.trophy();
            }

            requestAnimationFrame(() => overlay.classList.add('active'));
            updateButton();
            this.tournamentFinalCeremonyCountdownTimer = setInterval(updateButton, 250);
            this.tournamentFinalCeremonyTimer = setTimeout(updateButton, durationMs);
        });
    }

    clearTournamentFinalCeremonyTimersOnly() {
        if (this.tournamentFinalCeremonyTimer) {
            clearTimeout(this.tournamentFinalCeremonyTimer);
            this.tournamentFinalCeremonyTimer = null;
        }
        if (this.tournamentFinalCeremonyCountdownTimer) {
            clearInterval(this.tournamentFinalCeremonyCountdownTimer);
            this.tournamentFinalCeremonyCountdownTimer = null;
        }
    }

    clearOnlineGameOverDelay() {
        if (this.onlineGameOverDelayTimer) {
            clearTimeout(this.onlineGameOverDelayTimer);
            this.onlineGameOverDelayTimer = null;
        }
        if (this.onlineGameOverCountdownTimer) {
            clearInterval(this.onlineGameOverCountdownTimer);
            this.onlineGameOverCountdownTimer = null;
        }

        const overlay = document.getElementById('online-final-hold-overlay');
        if (overlay) overlay.remove();

        this.onlineGameOverDelayActive = false;
        this.onlineGameOverDelayDeadline = 0;
    }

    updateOnlineGameOverDelayOverlay(secondsLeft) {
        const overlay = document.getElementById('online-final-hold-overlay');
        if (!overlay) return;

        const remaining = Math.max(0, secondsLeft);
        const countdownEl = overlay.querySelector('[data-role="online-final-countdown"]');
        const nextBtn = overlay.querySelector('.online-final-hold-next');

        if (countdownEl) {
            if (remaining > 0) {
                const template = gt('online_final_hold_countdown') || 'Dalje za {0}...';
                countdownEl.innerText = template.replace('{0}', String(remaining));
            } else {
                countdownEl.innerText = gt('online_final_hold_ready') || 'Pritisni Dalje kada završiš pregled.';
            }
        }

        if (nextBtn) {
            nextBtn.disabled = remaining > 0;
            nextBtn.classList.toggle('is-ready', remaining <= 0);
        }
    }

    beginOnlineFinalBoardDelay(onlineResult = null) {
        if (this.isSpectator || this.onlineGameOverFinishInProgress) return;

        if (onlineResult && typeof onlineResult === 'object') {
            this.onlineDuelType = this.inferOnlineDuelType(onlineResult.roomId || this.roomId, onlineResult);
            this.lastOnlineGameResult = onlineResult;
            if (Array.isArray(onlineResult.players) && onlineResult.players.length > 0) {
                this.players = onlineResult.players.map(p => {
                    if (typeof p === 'object' && p !== null) return p.name || getFallbackPlayerName();
                    return p || getFallbackPlayerName();
                });
            }
            if (Array.isArray(onlineResult.allScores)) this.allScores = onlineResult.allScores;
            if (onlineResult.currentPlayerIdx !== undefined) this.currentPlayerIdx = onlineResult.currentPlayerIdx;
        }

        this.updateTableVisuals();
        localStorage.removeItem('yamb_active_online_room');

        if (this.turnTimerInterval) {
            clearInterval(this.turnTimerInterval);
            this.turnTimerInterval = null;
        }

        const timerDisplay = document.getElementById('turn-timer-display');
        if (timerDisplay) {
            timerDisplay.style.display = 'none';
            timerDisplay.style.animation = 'none';
        }

        const btnBacaj = document.getElementById('btn-bacaj');
        const btnNajava = document.getElementById('btn-najava');
        if (btnBacaj) {
            btnBacaj.disabled = true;
            btnBacaj.innerText = gt('game_over') || 'KRAJ IGRE';
        }
        if (btnNajava) btnNajava.disabled = true;

        const btnUndo = document.getElementById('btn-undo-move');
        if (btnUndo) {
            btnUndo.classList.add('gh-btn-inactive');
            btnUndo.classList.remove('gh-btn-active');
        }

        const turnLabel = document.getElementById('lbl-turn');
        if (turnLabel) turnLabel.innerText = gt('online_final_hold_title') || 'Kraj partije';

        this.lastMoveSnapshot = null;
        this.gameActive = false;

        if (this.onlineGameOverDelayActive) {
            const secondsLeft = Math.ceil(Math.max(0, this.onlineGameOverDelayDeadline - Date.now()) / 1000);
            this.updateOnlineGameOverDelayOverlay(secondsLeft);
            return;
        }

        const delayMs = Math.max(2000, parseInt(this.onlineGameOverDelayMs, 10) || 3000);
        this.onlineGameOverDelayActive = true;
        this.onlineGameOverDelayDeadline = Date.now() + delayMs;

        const overlay = document.createElement('div');
        overlay.id = 'online-final-hold-overlay';
        overlay.className = 'online-final-hold-overlay';
        overlay.setAttribute('role', 'status');
        overlay.setAttribute('aria-live', 'polite');
        overlay.innerHTML = `
            <div class="online-final-hold-text">
                <strong>${this.escapeHtml(gt('online_final_hold_title') || 'Kraj partije')}</strong>
                <span data-role="online-final-countdown"></span>
            </div>
            <button type="button" class="online-final-hold-next" disabled>${this.escapeHtml(gt('online_final_hold_next') || 'Dalje')}</button>
        `;

        const nextBtn = overlay.querySelector('.online-final-hold-next');
        if (nextBtn) {
            nextBtn.addEventListener('click', () => {
                if (nextBtn.disabled) return;
                this.finishOnlineFinalBoardDelay();
            });
        }

        document.body.appendChild(overlay);

        const tick = () => {
            const secondsLeft = Math.ceil(Math.max(0, this.onlineGameOverDelayDeadline - Date.now()) / 1000);
            this.updateOnlineGameOverDelayOverlay(secondsLeft);
            if (secondsLeft <= 0 && this.onlineGameOverCountdownTimer) {
                clearInterval(this.onlineGameOverCountdownTimer);
                this.onlineGameOverCountdownTimer = null;
            }
        };
        tick();

        this.onlineGameOverCountdownTimer = setInterval(tick, 250);
        this.onlineGameOverDelayTimer = setTimeout(() => {
            this.onlineGameOverDelayDeadline = Date.now();
            tick();
        }, delayMs);
    }

    async finishOnlineFinalBoardDelay() {
        if (this.onlineGameOverFinishInProgress) return;

        this.onlineGameOverFinishInProgress = true;
        const onlineResult = this.onlineMode ? this.lastOnlineGameResult : null;
        this.clearOnlineGameOverDelay();

        try {
            const tournamentFinalCeremony = this.getTournamentFinalCeremonyData(onlineResult);
            if (tournamentFinalCeremony) {
                this.submitTournamentFinalWinnerIfNeeded(tournamentFinalCeremony);
                await this.showTournamentFinalCeremony(tournamentFinalCeremony);
            }

            await this.handleGameOver({ onlineResult, force: true });
        } finally {
            this.onlineGameOverFinishInProgress = false;
        }
    }

    async showTechnicalGameOver(data = {}) {
        localStorage.removeItem('yamb_active_online_room');
        if (this.turnTimerInterval) {
            clearInterval(this.turnTimerInterval);
            this.turnTimerInterval = null;
        }
        if(this.soundMgr) this.soundMgr.stopMusic();

        const resultType = data.resultType === 'loss' ? 'loss' : 'win';
        const iAmWinner = resultType === 'win';
        const rewardAmount = Math.max(0, Math.floor(Number(data.rewardAmount) || 0));
        const penaltyAmount = Math.max(0, Math.floor(Number(data.penaltyAmount) || 0));
        const winnerName = data.winnerName || (iAmWinner ? this.playerName : 'Protivnik');
        const loserName = data.loserName || (iAmWinner ? 'Protivnik' : this.playerName);

        this.gameActive = false;
        this.pendingScore = 0;
        this.pendingRewardMatchId = '';
        this.rewardClaimed = false;
        this.rewardClaimInProgress = false;
        this.lastGameType = 'technical';
        this.rewardClaimMode = '';
        this.rewardBaseClaimRequested = false;
        ++this.rewardAdAttemptId;

        const title = iAmWinner ? (gt('go_win') || 'POBEDA!') : (gt('go_loss') || 'PORAZ');
        const fallbackMsg = iAmWinner
            ? (gt('technical_win_fled') || `Tehnička pobeda. {0} je napustio partiju.`).replace('{0}', loserName)
            : (gt('technical_loss_winner') || `Tehnički poraz. Pobednik je {0}.`).replace('{0}', winnerName);
        const message = data.message || fallbackMsg;

        const gameOverScreen = document.getElementById('game-over-screen');
        if (gameOverScreen) {
            gameOverScreen.classList.remove('is-solo-result', 'is-hotseat-result', 'is-online-random-result', 'is-online-duel-result', 'has-result-winner', 'result-win', 'result-loss', 'result-draw');
            gameOverScreen.classList.add('is-technical-result', `result-${resultType}`);
        }
        const soloRecordPanel = document.getElementById('solo-record-panel');
        if (soloRecordPanel) soloRecordPanel.hidden = true;
        const hotseatScores = document.getElementById('hotseat-result-scores');
        if (hotseatScores) hotseatScores.hidden = true;
        const hotseatComment = document.getElementById('hotseat-result-comment');
        if (hotseatComment) { hotseatComment.hidden = true; hotseatComment.textContent = ''; }
        const tierTitle = document.getElementById('go-tier-title');
        if (tierTitle) tierTitle.hidden = true;

        const titleEl = document.getElementById('go-title');
        const msgEl = document.getElementById('go-msg');
        const scoreEl = document.getElementById('go-score');
        const labelEl = document.querySelector('#game-over-screen [data-lang="go_msg_solo"]');
        if (titleEl) titleEl.innerText = title;
        if (msgEl) msgEl.innerHTML = message;
        if (scoreEl) scoreEl.innerText = iAmWinner ? rewardAmount : penaltyAmount;
        if (labelEl) labelEl.innerText = iAmWinner ? 'NAGRADA' : 'KAZNA';

        const btnAd = document.getElementById('btn-ad-double');
        if (btnAd) btnAd.style.display = 'none';

        const btnRematch = document.getElementById('btn-rematch');
        if (btnRematch) { btnRematch.hidden = true; btnRematch.style.display = 'none'; }

        const claimLabel = document.getElementById('go-claim-label');
        if (claimLabel) claimLabel.innerText = gt('go_claim') || 'Preuzmi i Izađi';

        if (iAmWinner && this.effectMgr) this.effectMgr.celebrateWin();
        this.navigateTo('game-over-screen');
    }

    async handleGameOver(options = {}) {
        localStorage.removeItem('yamb_active_online_room'); // Obrisano jer je igra gotova
        // ---> DODATO: Blokada duplog Game Over-a (Fiks 1) <---
        if (!this.gameActive && !this.isSpectator && !options.force) {
            console.log("⚠️ Blokirano duplo pokretanje Game Over-a!");
            return;
        }

        console.log("--- GAME OVER ---");

        // ---> DODATO OVDJE: Zaustavljanje muzike na kraju partije <---
        if(this.soundMgr) this.soundMgr.stopMusic();

        if (this.isSpectator) {
            this.gameActive = false;
            if (this.turnTimerInterval) clearInterval(this.turnTimerInterval);
            
            this.modal.alert(gt('spectate_ended_msg') || "Partija koju ste gledali je završena.", gt('spectate_ended_title') || "KRAJ PARTIJE").then(() => {
                this.showMainMenu();
            });
            return;
        }

        if (this._saveTimeout) {
            clearTimeout(this._saveTimeout);
            this._saveTimeout = null;
        }
        if (this.turnTimerInterval) {
            clearInterval(this.turnTimerInterval);
            this.turnTimerInterval = null;
        }
        if (!this.onlineMode) this.pauseLocalGameClock();
        this.gameActive = false;

        const onlineResult = this.onlineMode ? (options.onlineResult || this.lastOnlineGameResult || null) : null;
        if (onlineResult) {
            this.onlineDuelType = this.inferOnlineDuelType(onlineResult.roomId || this.roomId, onlineResult);
            if (Array.isArray(onlineResult.players) && onlineResult.players.length > 0) {
                this.players = onlineResult.players.map(p => {
                    if (typeof p === 'object' && p !== null) return p.name || getFallbackPlayerName();
                    return p || getFallbackPlayerName();
                });
            }
            if (Array.isArray(onlineResult.allScores)) this.allScores = onlineResult.allScores;
            if (onlineResult.currentPlayerIdx !== undefined) this.currentPlayerIdx = onlineResult.currentPlayerIdx;
        }

        this.lastMoveSnapshot = null;
        const btnUndo = document.getElementById('btn-undo-move');
        if (btnUndo) {
            btnUndo.classList.add('gh-btn-inactive');
            btnUndo.classList.remove('gh-btn-active');
        }
        const serverFinalResults = onlineResult && Array.isArray(onlineResult.finalResults) && onlineResult.finalResults.length > 0
            ? onlineResult.finalResults.map((entry, index) => ({
                name: entry && entry.name ? entry.name : (this.players[index] || getFallbackPlayerName()),
                score: Math.max(0, parseInt(entry && entry.score) || 0)
            }))
            : null;
        const finalResults = serverFinalResults || this.players.map((name, i) => { return { name: name, score: this.calculateTotalScore(i) }; });
        const winnerScore = finalResults.reduce((max, r) => r.score > max ? r.score : max, 0);
        const fallbackWinner = [...finalResults].sort((a,b) => b.score - a.score)[0] || { name: getFallbackPlayerName(), score: 0 };
        const hasServerWinnerIndex = onlineResult
            && onlineResult.winnerIndex !== undefined
            && onlineResult.winnerIndex !== null
            && Number.isInteger(Number(onlineResult.winnerIndex));
        const serverWinnerIndex = hasServerWinnerIndex ? Number(onlineResult.winnerIndex) : -1;
        const winner = serverWinnerIndex >= 0 && finalResults[serverWinnerIndex] ? finalResults[serverWinnerIndex] : fallbackWinner;
        const isDraw = this.players.length > 1
            ? (onlineResult && typeof onlineResult.isDraw === 'boolean'
                ? onlineResult.isDraw
                : finalResults.every(r => r.score === finalResults[0].score))
            : false;

        let detectedMode = this.aiMode ? "AI" : "Solo";
        if (this.onlineMode) detectedMode = "Online"; else if (!this.aiMode && this.players.length > 1) detectedMode = "Hotseat";

        // A Hotseat guest can have the same visible name as the signed-in player.
        // Player zero is the account owner; names must never decide ownership.
        const accountPlayerIndex = this.onlineMode && Number.isInteger(this.myOnlineIndex) && this.myOnlineIndex >= 0
            ? this.myOnlineIndex : 0;
        let myScoreEntry = finalResults[accountPlayerIndex] || finalResults[0];
        let unlockedTrophiesNow = [];
        let saveMode = detectedMode;
        let matchResultRef = this.onlineMode ? String(onlineResult?.matchId || '') : '';
        let scoreFinishedAt = onlineResult?.finishedAt || Date.now();
        this.refreshLocalStats();
        const isLocalFinish = !this.onlineMode && !this.aiMode && (this.players.length === 1 || detectedMode === 'Hotseat');
        const isOnlineDuelFinish = this.onlineMode && !this.isSpectator;
        const isSharedFinish = isLocalFinish || isOnlineDuelFinish;
        const isHeadToHeadFinish = detectedMode === 'Hotseat' || isOnlineDuelFinish;
        let soloRecordAchievements = isSharedFinish && Number(myScoreEntry?.score) <= 0 ? [] : null;
        let soloPowerIndexGain = null;
        let localResultAccepted = false;
        this.soloRewardPreview = null;

        if (this.onlineMode) {
            const duelType = this.inferOnlineDuelType(this.roomId, { duelType: this.onlineDuelType });
            if (duelType === 'tournament') saveMode = 'Turnir';
            else if (duelType === 'friend_invite') saveMode = 'Prijatelj';
            else if (duelType === 'challenge') saveMode = 'Duel';
            else saveMode = 'Online';
        }

        if (myScoreEntry) {
             const myIndex = accountPlayerIndex;
             if (myIndex !== -1 && this.allScores[myIndex]) {
                 try {
                     if (window.trophyManager && typeof window.trophyManager.checkEndGameTrophies === 'function') {
                         let detectedModeForTrophies = this.onlineMode ? "Online" : (this.aiMode ? "AI" : (this.players.length > 1 ? "Hotseat" : "Solo"));
                         const bestOpponentScore = finalResults.reduce((best, result, resultIndex) => {
                             if (resultIndex === myIndex) return best;
                             return best === null || result.score > best ? result.score : best;
                         }, null);
                         const scoreDiff = bestOpponentScore === null ? 0 : bestOpponentScore - myScoreEntry.score;
                         unlockedTrophiesNow = window.trophyManager.checkEndGameTrophies(
                             myScoreEntry.score,
                             this.allScores[myIndex],
                             detectedModeForTrophies,
                             {
                                 hasSvetiIlija: this.hasSvetiIlija,
                                 hasProphet: this.hasProphet,
                                 scoreDiff: scoreDiff
                             },
                             { silent: true }
                         ) || [];
                     } else if (this.features && typeof this.features.checkAchievements === 'function') {
                         this.features.checkAchievements(myScoreEntry.score, this.allScores[myIndex]);
                     }
                 } catch(err) {
                     console.warn("Greška pri dodeli trofeja, preskačem:", err);
                 }
             }
             
              this.pendingScore = myScoreEntry.score;
              this.rewardClaimed = false;
             this.rewardClaimInProgress = false;
             this.rewardClaimMode = '';
             this.rewardBaseClaimRequested = false;
             this.pendingRewardRejectedReason = '';
             ++this.rewardAdAttemptId;
             this.lastGameType = 'normal';
             let resultType = 'solo';
             if (this.players.length > 1) {
                 // FIX: Rešavanje nerešenog rezultata kako se ne bi upisivao lažni poraz
                 if (isDraw) {
                     resultType = 'draw';
                 } else if (this.onlineMode && serverWinnerIndex >= 0) {
                     resultType = serverWinnerIndex === this.myOnlineIndex ? 'win' : 'loss';
                 } else if (finalResults[myIndex]?.score === winnerScore) {
                     resultType = 'win';
                 } else {
                     resultType = 'loss';
                 }
             }
             
             let finalOppScore = 0;
             if (this.players.length === 2) {
                 const oppIndex = myIndex === 0 ? 1 : 0;
                 if (oppIndex !== -1) {
                     let oppScoreEntry = finalResults[oppIndex];
                     finalOppScore = oppScoreEntry ? oppScoreEntry.score : 0;
                 }
             }

             const myUid = this.getCurrentPlayerUid();
             const serverStatsApplied = !!(
                 this.onlineMode &&
                 onlineResult &&
                 Array.isArray(onlineResult.serverStatsAppliedUids) &&
                 onlineResult.serverStatsAppliedUids.includes(myUid)
             );
             if (!this.onlineMode) {
                 const queuedResult = await this.queueCompletedLocalMatchResult({
                     mode: detectedMode,
                     participants: finalResults,
                     playerIndex: myIndex >= 0 ? myIndex : 0
                 });
                 matchResultRef = queuedResult?.clientResultId || '';
                 scoreFinishedAt = queuedResult?.finishedAt || scoreFinishedAt;
                 localResultAccepted = queuedResult?.accepted === true;
                 this.pendingRewardRejectedReason = queuedResult?.rejectedReason || '';
                 if (isLocalFinish && Number.isFinite(queuedResult?.powerIndexGain)) {
                     soloPowerIndexGain = queuedResult.powerIndexGain;
                 }
                 if (this.socket && this.socket.connected) {
                     this.emitPlayerData(false).catch(err => {
                         console.warn("Nije moguće odmah sinhronizovati završenu lokalnu partiju:", err);
                     });
                 }
             }
             // Lokalna partija nikada ne sme sama da menja zvaničnu statistiku.
             // Kada MatchResult stigne, server šalje potpuni autoritativni profil.
             if (this.onlineMode) {
                 this.updateStats(myScoreEntry.score, resultType, finalOppScore, false, {
                     serverApplied: serverStatsApplied,
                     skipH2H: serverStatsApplied,
                     deferServerSync: true
                 });
             } else {
                 this.updateStats(myScoreEntry.score, resultType, finalOppScore, false, {
                     serverApplied: true,
                     skipH2H: true,
                     deferServerSync: true
                 });
             }
             this.lastLocalResultAccepted = localResultAccepted;
             this.pendingRewardMatchId = String(matchResultRef || '');
             if (this.pendingScore > 0 && this.pendingRewardMatchId) {
                 this.rememberPendingGameReward(this.pendingRewardMatchId, this.pendingScore);
             }
        }

        // The completed board is removed only after its result is durable.
        if(window.localforage) {
            const uid = localStorage.getItem('yamb_uid') || 'guest';
            await localforage.removeItem(`yamb_saved_game_${uid}_${this.players.length}`);
            await localforage.removeItem('yamb_saved_game');
            await localforage.removeItem('yamb_saved_game_' + this.players.length);
        }

        try {
            if (detectedMode === 'Hotseat' && this.topListManager) {
                await this.topListManager.saveHotseatGuests(finalResults, accountPlayerIndex, matchResultRef, scoreFinishedAt);
            }
            if (myScoreEntry && myScoreEntry.score > 0) {
                const myPhoto = localStorage.getItem('yamb_player_photo') || '';
                const scoreResult = await this.safeSubmitScore(this.playerName, myScoreEntry.score, saveMode, myPhoto, matchResultRef, {
                    serverVerified: this.onlineMode ? Boolean(onlineResult?.matchId) : localResultAccepted,
                    finishedAt: scoreFinishedAt
                });
                if (isSharedFinish && scoreResult?.ok) {
                    soloRecordAchievements = Array.isArray(scoreResult.recordAchievements)
                        ? scoreResult.recordAchievements : null;
                    this.soloRewardPreview = scoreResult.soloRewardPreview || null;
                }
            }
        } catch (err) {
            console.warn("Greška pri slanju na top listu, igra nastavlja dalje:", err);
        }
        if (window.adMobGlobal && myScoreEntry?.score > 0) {
            window.adMobGlobal.prepareReward({
                context: 'game_double',
                amount: this.soloRewardPreview?.adReward ?? Math.min(8000, myScoreEntry.score * 2),
                claimData: { matchId: this.pendingRewardMatchId, score: this.pendingScore }
            });
        }

        this.soundMgr.win();
        let title = gt('game_over'); let message = "";
        let scoreLabel = gt('go_msg_solo') || "OSVOJENI POENI";
        let resultOutcome = '';
        const activeSoloFinishTheme = localStorage.getItem('yamb_theme') || 'dark';
        // Every theme uses the Green Solo summary structure and score tiers.
        const isEnhancedSoloFinishTheme = true;

        if (this.players.length === 1) {
            const myScore = Math.max(0, Number(myScoreEntry ? myScoreEntry.score : 0) || 0);
            if (isEnhancedSoloFinishTheme) {
                let soloFinishKey = 'solo_rough';
                if (myScore > 3000) soloFinishKey = 'solo_perfect';
                else if (myScore > 2500) soloFinishKey = 'solo_masterful';
                else if (myScore > 2000) soloFinishKey = 'solo_good';
                else if (myScore > 1500) soloFinishKey = 'solo_progress';
                else if (myScore > 1000) soloFinishKey = 'solo_more';

                title = gt(`go_title_${soloFinishKey}`) || gt('go_title_good') || 'DOBRA PARTIJA';
                message = (gt(this.getSoloFinishMessageKey(soloFinishKey)) || 'Završio si partiju sa {0} poena.').replace('{0}', myScore);
                const celebrationThresholdReached = ['dark', 'easter'].includes(activeSoloFinishTheme)
                    ? myScore > 2500 : myScore >= 1000;
                if (celebrationThresholdReached && this.effectMgr) this.effectMgr.celebrateWin();
            } else if (myScore >= 1000) {
                this.effectMgr.celebrateWin();
                title = gt('go_title_great');
                message = (gt('go_msg_solo_great') || "Sjajna partija! Osvojio si {0} poena.").replace('{0}', myScore);
            } else {
                title = gt('go_title_good');
                message = (gt('go_msg_solo_good') || "Završio si partiju sa {0} poena. Sledeća može bolje.").replace('{0}', myScore);
            }
        } else if (isHeadToHeadFinish) {
            const myScore = Math.max(0, Number(myScoreEntry?.score) || 0);
            const soloFinishKey = myScore > 3000 ? 'solo_perfect'
                : myScore > 2500 ? 'solo_masterful'
                : myScore > 2000 ? 'solo_good'
                : myScore > 1500 ? 'solo_progress'
                : myScore > 1000 ? 'solo_more' : 'solo_rough';
            resultOutcome = isDraw ? 'draw' : this.onlineMode && serverWinnerIndex >= 0
                ? (serverWinnerIndex === accountPlayerIndex ? 'win' : 'loss')
                : myScore === winnerScore ? 'win' : 'loss';
            title = gt(resultOutcome === 'draw' ? 'go_draw' : resultOutcome === 'win' ? 'go_win' : 'go_loss');
            message = (gt(this.getSoloFinishMessageKey(soloFinishKey)) || '{0} poena.').replace('{0}', myScore);
            if (isDraw && this.isTournamentOnlineDuel(this.roomId, { duelType: this.onlineDuelType })) {
                message += ` ${gt('tourney_draw_replay') || 'Turnirski meč se ponavlja dok neko ne pobedi.'}`;
            }
            scoreLabel = gt('go_label_your_score') || 'TVOJ REZULTAT';
            if (resultOutcome === 'win' && this.effectMgr) this.effectMgr.celebrateWin();
        } else {
            const amIWinner = !!myScoreEntry && (this.onlineMode && serverWinnerIndex >= 0
                ? serverWinnerIndex === this.myOnlineIndex
                : myScoreEntry.score === winnerScore);
            scoreLabel = gt('go_label_your_score') || "TVOJ REZULTAT";

            if (isDraw) {
                resultOutcome = 'draw';
                title = gt('go_draw') || "NEREŠENO!";
                message = (gt('go_msg_online_draw') || "Partija je završena bez pobednika. Oboje imate {0} poena.").replace('{0}', winner.score);
                if (this.isTournamentOnlineDuel(this.roomId, { duelType: this.onlineDuelType })) {
                    message += ` ${gt('tourney_draw_replay') || 'Turnirski meč se ponavlja dok neko ne pobedi.'}`;
                }
            } else {
                resultOutcome = amIWinner ? 'win' : 'loss';
                title = amIWinner ? gt('go_win') : gt('go_loss');
                if (amIWinner) { this.effectMgr.celebrateWin(); }
                if (amIWinner) {
                    message = (gt('go_msg_online_win') || "Pobedio si sa {0} poena.").replace('{0}', winner.score);
                } else {
                    message = (gt('go_msg_online_loss') || "Pobednik je {0} sa {1} poena.")
                        .replace('{0}', winner.name)
                        .replace('{1}', winner.score);
                }
            }
        }

        document.getElementById('go-title').innerText = title;
        document.getElementById('go-msg').innerText = message;
        document.getElementById('go-score').innerText = myScoreEntry ? myScoreEntry.score : winner.score;
        const hotseatScores = document.getElementById('hotseat-result-scores');
        const tierTitle = document.getElementById('go-tier-title');
        if (hotseatScores) {
            hotseatScores.hidden = !isHeadToHeadFinish;
            if (isHeadToHeadFinish) {
                hotseatScores.querySelectorAll('[data-hotseat-player]').forEach((row, index) => {
                    const resultIndex = isOnlineDuelFinish
                        ? (index === 0 ? accountPlayerIndex : (accountPlayerIndex === 0 ? 1 : 0)) : index;
                    const result = finalResults[resultIndex];
                    if (!result) return;
                    const role = row.querySelector('.hotseat-result-role');
                    if (role) {
                        const roleKey = isOnlineDuelFinish
                            ? (index === 0 ? 'go_online_you' : 'go_online_opponent')
                            : (index === 0 ? 'go_hotseat_account' : 'go_hotseat_guest');
                        role.dataset.lang = roleKey;
                        role.textContent = gt(roleKey);
                    }
                    row.querySelector('.hotseat-result-name').textContent = result.name;
                    row.querySelector('.hotseat-result-points').textContent = Number(result.score).toLocaleString(localStorage.getItem('yamb_lang') === 'en' ? 'en-US' : 'sr-RS');
                    row.classList.toggle('is-winner', !isDraw && result.score === winnerScore);
                    row.classList.toggle('is-account', index === 0);
                });
            }
        }
        const hotseatComment = document.getElementById('hotseat-result-comment');
        if (hotseatComment) {
            hotseatComment.hidden = true;
            hotseatComment.textContent = '';
            if (isHeadToHeadFinish && finalResults.length === 2) {
                const [first, second] = finalResults;
                const difference = Math.abs(Number(first.score) - Number(second.score));
                const band = this.getHotseatFinishMarginBand(difference);
                const template = gt(this.getHotseatFinishCommentKey(band));
                if (template) {
                    const winner = Number(first.score) > Number(second.score) ? first : second;
                    const loser = winner === first ? second : first;
                    hotseatComment.textContent = template
                        .replaceAll('{winner}', winner.name)
                        .replaceAll('{loser}', loser.name)
                        .replaceAll('{player1}', first.name)
                        .replaceAll('{player2}', second.name);
                    hotseatComment.hidden = false;
                }
            }
        }
        if (tierTitle) {
            tierTitle.hidden = !isHeadToHeadFinish;
            if (isHeadToHeadFinish) {
                const score = Math.max(0, Number(myScoreEntry?.score) || 0);
                const tier = score > 3000 ? 'solo_perfect' : score > 2500 ? 'solo_masterful'
                    : score > 2000 ? 'solo_good' : score > 1500 ? 'solo_progress'
                    : score > 1000 ? 'solo_more' : 'solo_rough';
                tierTitle.textContent = gt(`go_title_${tier}`);
            }
        }
        const gameOverScreen = document.getElementById('game-over-screen');
        if (gameOverScreen) {
            gameOverScreen.classList.remove('is-technical-result', 'result-win', 'result-loss', 'result-draw');
            gameOverScreen.classList.toggle('is-solo-result', isSharedFinish);
            gameOverScreen.classList.toggle('is-hotseat-result', isHeadToHeadFinish);
            gameOverScreen.classList.remove('is-online-random-result');
            gameOverScreen.classList.toggle('is-online-duel-result', isOnlineDuelFinish);
            gameOverScreen.classList.toggle('has-result-winner', isHeadToHeadFinish && !isDraw);
            if (resultOutcome) gameOverScreen.classList.add(`result-${resultOutcome}`);
        }
        const soloRecordPanel = document.getElementById('solo-record-panel');
        if (soloRecordPanel) {
            soloRecordPanel.hidden = !isSharedFinish;
            const achieved = new Set(soloRecordAchievements || []);
            soloRecordPanel.querySelectorAll('[data-record-role]').forEach(item => {
                item.classList.toggle('is-achieved', achieved.has(item.dataset.recordRole));
            });
            const status = document.getElementById('solo-record-status');
            if (status) {
                const key = soloRecordAchievements === null ? 'go_record_pending'
                    : achieved.size === 0 ? 'go_record_none' : 'go_record_confirmed';
                status.dataset.lang = key;
                status.textContent = gt(key);
            }
            const piGain = document.getElementById('solo-power-index-gain');
            if (piGain) piGain.textContent = Number.isFinite(soloPowerIndexGain)
                ? `${soloPowerIndexGain > 0 ? '+' : ''}${soloPowerIndexGain}` : '—';
        }
        if (isSharedFinish) window.themeSoloResults?.sync(true);
        const isEnhancedSoloFinish = isSharedFinish && isEnhancedSoloFinishTheme;
        const soloFinishTier = document.getElementById('solo-finish-tier');
        const soloFinishStats = document.getElementById('solo-finish-stats');
        if (isEnhancedSoloFinish && myScoreEntry) {
            const myScore = Math.max(0, Number(myScoreEntry.score) || 0);
            const tierIndex = myScore > 3000 ? 5 : myScore > 2500 ? 4 : myScore > 2000 ? 3 : myScore > 1500 ? 2 : myScore > 1000 ? 1 : 0;
            const summary = this.getSoloFinishSummary(accountPlayerIndex);
            if (soloFinishTier) {
                soloFinishTier.hidden = false;
                soloFinishTier.querySelectorAll('.easter-solo-finish-tier-step').forEach((step, index) => {
                    step.classList.toggle('is-reached', index < tierIndex);
                    step.classList.toggle('is-current', index === tierIndex);
                });
            }
            if (soloFinishStats) soloFinishStats.hidden = false;
            const bestColumnEl = document.getElementById('solo-finish-best-column');
            const noZeroEl = document.getElementById('solo-finish-no-zero');
            if (bestColumnEl) {
                const columnMarks = {
                    Nadole: 'col_down', Slobodna: 'col_free', Sredina: 'col_middle',
                    Nagore: 'col_up', 'Ručno': 'col_manual', Najava: 'col_announce'
                };
                const columnClasses = {
                    Nadole: 'c-nadole', Slobodna: 'c-slobodna', Sredina: 'c-sredina',
                    Nagore: 'c-nagore', 'Ručno': 'c-rucno', Najava: 'c-najava'
                };
                const columnNames = {
                    Nadole: 'go_column_down', Slobodna: 'go_column_free', Sredina: 'go_column_middle',
                    Nagore: 'go_column_up', 'Ručno': 'go_column_manual', Najava: 'go_column_announce'
                };
                const col = summary.bestColumnKey;
                const score = summary.bestColumn.toLocaleString(localStorage.getItem('yamb_lang') === 'en' ? 'en-US' : 'sr-RS');
                const mark = bestColumnEl.querySelector('.solo-finish-column-mark');
                const points = bestColumnEl.querySelector('.solo-finish-column-points');
                if (mark) {
                    mark.replaceChildren();
                    mark.hidden = !col;
                    if (col) {
                        const boardHeader = document.querySelector(`#game-scene .player-table .col-header.${columnClasses[col]}`);
                        if (boardHeader) {
                            const headerStyle = getComputedStyle(boardHeader);
                            mark.style.color = headerStyle.color;
                            mark.style.fontSize = headerStyle.fontSize;
                            mark.style.fontWeight = headerStyle.fontWeight;
                            mark.style.fontFamily = headerStyle.fontFamily;
                            mark.style.textShadow = headerStyle.textShadow;
                            const boardIcon = [...boardHeader.querySelectorAll('img')]
                                .find(icon => getComputedStyle(icon).display !== 'none');
                            if (boardIcon) {
                                const icon = document.createElement('img');
                                icon.className = 'solo-finish-board-mark-image';
                                icon.src = boardIcon.getAttribute('src') || boardIcon.dataset.themeSrc || boardIcon.dataset.neonBoardSrc || '';
                                icon.alt = '';
                                const iconStyle = getComputedStyle(boardIcon);
                                icon.style.width = iconStyle.width;
                                icon.style.height = iconStyle.height;
                                mark.appendChild(icon);
                            } else {
                                mark.textContent = boardHeader.textContent.trim() || gt(columnMarks[col]);
                            }
                        } else {
                            mark.textContent = gt(columnMarks[col]);
                        }
                    }
                }
                if (points) points.textContent = col ? score : '—';
                bestColumnEl.title = col ? `${gt(columnNames[col])}: ${score}` : '';
                bestColumnEl.setAttribute('aria-label', col ? `${gt('go_best_column')}: ${gt(columnNames[col])}, ${score}` : gt('go_best_column'));
            }
            if (noZeroEl) noZeroEl.innerText = summary.hasNoZero ? (gt('go_yes') || 'DA') : (gt('go_no') || 'NE');
        } else {
            if (soloFinishTier) soloFinishTier.hidden = true;
            if (soloFinishStats) soloFinishStats.hidden = true;
        }
        const goScoreLabel = document.querySelector('#game-over-screen [data-lang="go_msg_solo"]');
        if (goScoreLabel) goScoreLabel.innerText = scoreLabel;
        
        const btnAd = document.getElementById('btn-ad-double');
        if (btnAd) {
            const noAdGain = isSharedFinish && this.soloRewardPreview
                && this.soloRewardPreview.adReward <= this.soloRewardPreview.baseReward;
            btnAd.style.display = (myScoreEntry && myScoreEntry.score <= 0) || noAdGain
                || !!this.pendingRewardRejectedReason ? 'none' : 'flex';
        }
        
        const claimLabel = document.getElementById('go-claim-label');
        const rewardNumberLocale = localStorage.getItem('yamb_lang') === 'en' ? 'en-US' : 'sr-RS';
        if (claimLabel) {
            const noReward = Math.max(0, Number(myScoreEntry?.score) || 0) === 0;
            claimLabel.dataset.lang = noReward ? 'go_exit_after_claim' : 'go_claim';
            claimLabel.innerText = noReward ? (gt('go_exit_after_claim') || 'Izađi')
                : isSharedFinish && this.soloRewardPreview
                    ? (gt('go_claim_amount') || 'Preuzmi {0} i izađi').replace('{0}', this.soloRewardPreview.baseReward.toLocaleString(rewardNumberLocale))
                    : gt('go_claim');
        }
        const btnDouble = document.getElementById('go-double-label');
        const doubleDucat = document.getElementById('go-double-ducat');
        const hasSoloRewardAmount = isSharedFinish && !!this.soloRewardPreview;
        if (doubleDucat) doubleDucat.hidden = !hasSoloRewardAmount;
        if (btnDouble) {
            if (hasSoloRewardAmount) {
                const amount = this.soloRewardPreview.adReward.toLocaleString(rewardNumberLocale);
                btnDouble.textContent = (gt('go_double_amount') || 'Dupliraj: {0}').replace('{0}', amount);
                btnAd?.setAttribute('aria-label', (gt('go_double_amount_accessible') || 'Dupliraj: {0} dukata').replace('{0}', amount));
            } else {
                btnDouble.textContent = this.players.length === 1
                    ? gt('go_double_easter') || 'DUPLIRAJ NAGRADU' : gt('go_double');
                btnAd?.removeAttribute('aria-label');
            }
        }

        const btnRematch = document.getElementById('btn-rematch');
        if (this.onlineMode) {
            const isTournament = this.isTournamentOnlineDuel(this.roomId, { duelType: this.onlineDuelType });
            const showRematch = !isTournament || isDraw;

            if (btnRematch) {
                btnRematch.hidden = !showRematch;
                btnRematch.style.display = showRematch ? 'flex' : 'none';
                btnRematch.disabled = false;
                btnRematch.dataset.state = 'ready';
            }
            const rematchLabel = document.getElementById('go-rematch-label');
            if (rematchLabel) rematchLabel.textContent = gt(isTournament ? 'go_tourney_replay' : 'go_rematch');
            if (showRematch) this.syncOnlineRematchAssets(activeSoloFinishTheme);
            
            if (this.socket) {
                this.socket.emit('game_over');

                if (isTournament) {
                    const amIWinner = !!myScoreEntry && (serverWinnerIndex >= 0
                        ? serverWinnerIndex === this.myOnlineIndex
                        : winner.name === myScoreEntry.name);
                    const parts = this.roomId.split('_');
                    
                    if (parts.length >= 3) {
                        const round = parts[1];
                        const index = parseInt(parts[2]);
                        
                        if (!isDraw && amIWinner) {
                            this.socket.emit('tourney_submit_winner', {
                                round: round, 
                                index: index, 
                                winnerId: this.playerId
                            });
                        }
                    }
                }
            }
        } else {
            if (this.socket) this.socket.emit('game_over');
            if (btnRematch) { btnRematch.hidden = true; btnRematch.style.display = 'none'; }
        }

        unlockedTrophiesNow = await this.confirmTrophyShowcaseEntries(unlockedTrophiesNow);
        await this.showTrophyUnlockShowcase(unlockedTrophiesNow);
        this.navigateTo('game-over-screen');
        this.soloFinishMatchId = isSharedFinish ? matchResultRef : '';
        if (this.soloFinishMatchId && !Number.isFinite(soloPowerIndexGain)) {
            void this.refreshSoloFinishPowerIndex(this.soloFinishMatchId);
        }
    }

    async safeSubmitScore(name, score, mode, photoUrl = undefined, matchId = '', options = {}) {
        try {
            let finalScore = parseInt(score); if (isNaN(finalScore)) finalScore = 0;
            if (options.serverVerified === true) this.recordSubmittedScoreAsHighscore(finalScore);
            if(this.topListManager) {
                return await this.topListManager.submitScore(name, finalScore, mode, photoUrl, matchId, options.finishedAt);
            }
        } catch(e) {
            console.warn("Nije moguće poslati rezultat u ovom trenutku:", e);
        }
        return { ok: false, reason: 'score_pending' };
    }

    getPendingGameRewardsKey() {
        const uid = getPlayerId();
        return uid ? `yamb_pending_game_rewards_${uid}` : '';
    }

    readPendingGameRewards() {
        const key = this.getPendingGameRewardsKey();
        if (!key) return [];
        try {
            const parsed = JSON.parse(localStorage.getItem(key) || '[]');
            return Array.isArray(parsed) ? parsed.filter(item => item && item.matchId) : [];
        } catch (_err) {
            return [];
        }
    }

    writePendingGameRewards(items) {
        const key = this.getPendingGameRewardsKey();
        if (!key) return;
        localStorage.setItem(key, JSON.stringify(Array.isArray(items) ? items : []));
    }

    rememberPendingGameReward(matchId, score, extra = {}) {
        const safeMatchId = String(matchId || '').trim();
        const safeScore = Math.max(0, Math.floor(Number(score) || 0));
        if (!safeMatchId || safeScore <= 0) return;
        const all = this.readPendingGameRewards();
        const previous = all.find(item => item.matchId === safeMatchId);
        const items = all.filter(item => item.matchId !== safeMatchId);
        items.push({
            ...previous,
            matchId: safeMatchId,
            score: safeScore,
            runtimeId: previous?.runtimeId || this.rewardRuntimeId,
            createdAt: previous?.createdAt || Date.now(), ...extra
        });
        this.writePendingGameRewards(items);
    }

    deferPendingGameReward(matchId) {
        const safeMatchId = String(matchId || '').trim();
        if (!safeMatchId) return;
        const items = this.readPendingGameRewards();
        const item = items.find(entry => entry.matchId === safeMatchId);
        if (item) {
            item.deferred = true;
            this.writePendingGameRewards(items);
        }
    }

    async ensurePendingRewardMatchSubmitted(matchId = this.pendingRewardMatchId) {
        const safeMatchId = String(matchId || '').trim();
        const pending = this.readPendingMatchResults().find(item => item.clientResultId === safeMatchId);
        if (!pending) return { ok: true };
        if (pending.syncRejected) return { ok: false, reason: pending.syncRejected, permanent: true };

        const response = await this.submitPendingMatchResult(pending);
        if (response?.ok) {
            this.writePendingMatchResults(this.readPendingMatchResults()
                .filter(item => item.clientResultId !== safeMatchId));
            return { ok: true };
        }
        if (response?.permanent) {
            this.writePendingMatchResults(this.readPendingMatchResults().map(item =>
                item.clientResultId === safeMatchId
                    ? { ...item, syncRejected: response.reason || 'server_rejected' } : item));
        }
        return { ok: false, reason: response?.reason || 'match_result_pending', permanent: !!response?.permanent };
    }

    forgetPendingGameReward(matchId) {
        const safeMatchId = String(matchId || '').trim();
        if (!safeMatchId) return;
        this.writePendingGameRewards(
            this.readPendingGameRewards().filter(item => item.matchId !== safeMatchId)
        );
    }

    applyAuthoritativeGameRewardBalance(balance) {
        const safeBalance = Math.max(0, parseInt(balance, 10) || 0);
        localStorage.setItem('yamb_dukati', safeBalance);
        if (window.statsManager) {
            window.statsManager.stats.balance = safeBalance;
            window.statsManager.saveStats();
        }
    }

    async recoverPendingGameRewards() {
        if (!this.socket || !this.socket.connected) return;
        const uid = getPlayerId(), version = Number(window.yambAuthSessionVersion) || 0;
        const current = () => uid && getPlayerId() === uid && version === (Number(window.yambAuthSessionVersion) || 0);
        const economy = window.adMobGlobal;
        if (typeof economy?.sendEconomyRequest === 'function') {
            let after = '';
            do {
                const page = await economy.sendEconomyRequest('get_pending_game_rewards', { after }, economy.economyIdentity(), 18000);
                if (!current() || !page.ok) break;
                for (const entry of page.entries || []) {
                    if (entry.matchId === this.pendingRewardMatchId && !this.rewardClaimed) continue;
                    if (!this.readPendingGameRewards().some(item => item.matchId === entry.matchId)) {
                        this.rememberPendingGameReward(entry.matchId, entry.score, { runtimeId: 'server-recovery', deferred: true });
                    }
                }
                after = page.next || '';
            } while (after);
        }
        if (!current()) return;
        const recoverable = this.readPendingGameRewards()
            .filter(item => item.deferred === true || item.runtimeId !== this.rewardRuntimeId);

        for (const item of recoverable) {
            if (!current()) return;
            const matchResult = await this.ensurePendingRewardMatchSubmitted(item.matchId);
            if (!matchResult.ok) continue;
            if (!current()) return;
            let ad = (economy?.readEconomyClaims?.(uid) || []).find(entry => !entry.blocked && entry.context === 'game_double' && entry.claimData?.matchId === item.matchId);
            const nonce = ad?.nonce || item.ssvNonce || '';
            const doubled = !!nonce && (item.doubled || !!ad);
            if (doubled && !ad && typeof economy?.rememberEconomyClaim === 'function') {
                ad = economy.rememberEconomyClaim({ uid, context: 'game_double', nonce,
                    claimData: { matchId: item.matchId, score: item.score } });
            }
            let result = await this.claimServerGameReward(item.score, doubled, doubled ? nonce : '', item.matchId);
            if (!current()) return;
            const doubleConfirmed = doubled && result?.ok;
            if (doubled && !result?.ok) {
                if (ad) economy.finishEconomyClaim(ad, result);
                result = await this.claimServerGameReward(item.score, false, '', item.matchId);
            }
            if (!current()) return;
            if (result && result.ok && typeof result.balance === 'number') {
                this.applyAuthoritativeGameRewardBalance(result.balance);
                this.forgetPendingGameReward(item.matchId);
                if (ad && doubleConfirmed) economy.finishEconomyClaim(ad, result);
            } else {
                console.warn(`Odložena nagrada još nije potvrđena: ${result?.reason || 'unknown_error'}`);
            }
        }
    }

    claimServerGameReward(score, doubled, ssvNonce = '', matchId = this.pendingRewardMatchId) {
        const uid = getPlayerId(), version = Number(window.yambAuthSessionVersion) || 0;
        return new Promise(resolve => {
            if (!this.socket || !this.socket.connected) {
                resolve({ ok: false, reason: 'socket_disconnected', localFallback: true });
                return;
            }

            let settled = false;
            const finish = (result) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve(getPlayerId() === uid && version === (Number(window.yambAuthSessionVersion) || 0)
                    ? (result || { ok: false, reason: 'empty_reward_response', permanent: false })
                    : { ok: false, reason: 'account_changed' });
            };
            const claimTimeoutMs = doubled ? 45000 : 18000;
            const timer = setTimeout(() => finish({ ok: false, reason: 'game_reward_timeout', permanent: false }), claimTimeoutMs);

            this.socket.emit('claim_game_reward', {
                matchId: String(matchId || ''),
                score: Math.max(0, parseInt(score) || 0),
                doubled: !!doubled,
                ssvNonce,
                clientRewarded: !!doubled,
                verificationWaitMs: doubled ? 4000 : 0,
                stats: this.getFullLocalStats()
            }, finish);
        });
    }

    async claimPendingBaseRewardBeforeRematch() {
        const baseScore = Math.max(0, parseInt(this.pendingScore, 10) || 0);
        if (this.lastGameType !== 'normal' || this.rewardClaimed || baseScore <= 0) return true;
        if (this.pendingBaseRewardClaimPromise) return this.pendingBaseRewardClaimPromise;
        if (this.rewardClaimInProgress) return false;

        this.rewardClaimInProgress = true;

        this.pendingBaseRewardClaimPromise = (async () => {
            const applyBalance = (balance) => {
                const safeBalance = Math.max(0, parseInt(balance, 10) || 0);
                localStorage.setItem('yamb_dukati', safeBalance);
                if (window.statsManager) {
                    window.statsManager.stats.balance = safeBalance;
                    window.statsManager.saveStats();
                }
            };

            const finishClaim = () => {
                this.forgetPendingGameReward(this.pendingRewardMatchId);
                this.rewardClaimed = true;
                this.rewardClaimInProgress = false;
                this.pendingScore = 0;
                this.pendingRewardMatchId = '';
                this.pendingBaseRewardClaimPromise = null;
                if (this.onlineMode && document.getElementById('game-over-screen')
                    ?.classList.contains('is-online-duel-result')) {
                    const adButton = document.getElementById('btn-ad-double');
                    if (adButton) adButton.style.display = 'none';
                    const claimLabel = document.getElementById('go-claim-label');
                    if (claimLabel) {
                        claimLabel.dataset.lang = 'go_exit_after_claim';
                        claimLabel.textContent = gt('go_exit_after_claim') || 'Izađi';
                    }
                }
            };

            try {
                const pendingMatchSync = await this.ensurePendingRewardMatchSubmitted();
                if (!pendingMatchSync.ok) {
                    this.rewardClaimInProgress = false;
                    this.pendingBaseRewardClaimPromise = null;
                    return false;
                }
                if (this.topListManager && typeof this.topListManager.syncOfflineScores === 'function') {
                    Promise.resolve().then(() => this.topListManager.syncOfflineScores())
                        .catch(err => console.warn('Sinhronizacija top liste će biti ponovljena:', err));
                }
                const result = await this.claimServerGameReward(baseScore, false);

                if (result && result.ok && typeof result.balance === 'number') {
                    applyBalance(result.balance);
                    finishClaim();
                    return true;
                }

                console.warn(`Nagrada pre revanša nije potvrđena: ${result?.reason || 'unknown_error'}`);
                this.rewardClaimInProgress = false;
                this.pendingBaseRewardClaimPromise = null;
                return false;
            } catch (err) {
                console.warn("Greška pri preuzimanju nagrade pre revanša:", err);
                this.rewardClaimInProgress = false;
                this.pendingBaseRewardClaimPromise = null;
                return false;
            }
        })();

        return this.pendingBaseRewardClaimPromise;
    }

    async claimPendingRewardBeforeExternalNavigation() {
        const gameOverScreen = document.getElementById('game-over-screen');
        const gameOverActive = !!gameOverScreen && gameOverScreen.classList.contains('active');
        const baseScore = Math.max(0, parseInt(this.pendingScore, 10) || 0);
        const hasPendingNormalReward = this.lastGameType === 'normal' && !this.rewardClaimed && baseScore > 0;
        if (!gameOverActive && !hasPendingNormalReward) return true;

        const rewardReady = await this.claimPendingBaseRewardBeforeRematch();
        if (!rewardReady && this.modal && typeof this.modal.alert === 'function') {
            this.modal.alert(
                gt('reward_claim_retry') || "Nagrada još nije potvrđena. Pokušajte ponovo za par sekundi.",
                gt('modal_title_info') || "INFO"
            );
        }
        return rewardReady;
    }

    async watchAdForDouble() {
        if (this.rewardClaimed || this.rewardClaimInProgress || this.rewardAdAttemptInProgress
            || this.pendingRewardRejectedReason) return;
        const attemptId = ++this.rewardAdAttemptId;
        this.rewardAdAttemptInProgress = true;
        try {
            const success = !!(this.adMob && this.adMob.showRewardVideo &&
                await this.adMob.showRewardVideo({
                    context: 'game_double',
                    amount: this.lastGameType === 'normal' && this.soloRewardPreview
                        ? this.soloRewardPreview.adReward
                        : Math.min(8000, (parseInt(this.pendingScore, 10) || 0) * 2),
                    claimData: { matchId: this.pendingRewardMatchId, score: this.pendingScore }
                }));
            // A base claim made while the ad was loading takes precedence over a late ad callback.
            if (!success || attemptId !== this.rewardAdAttemptId || this.rewardClaimed || this.rewardClaimInProgress) return;
            this.pendingRewardSsvNonce = typeof this.adMob.consumeLastRewardSsvNonce === 'function'
                ? this.adMob.consumeLastRewardSsvNonce()
                : '';
            this.rememberPendingGameReward(this.pendingRewardMatchId, this.pendingScore,
                { doubled: true, ssvNonce: this.pendingRewardSsvNonce });
            await this.claimReward(true);
        } catch (err) {
            console.warn('Dupliranje nagrade nije uspelo; osnovna nagrada ostaje dostupna.', err);
        } finally {
            this.rewardAdAttemptInProgress = false;
        }
    }
    
    async claimReward(doubled) {
        const onlineDuelFinish = this.onlineMode
            && document.getElementById('game-over-screen')?.classList.contains('is-online-duel-result');
        if (this.rewardClaimed && !doubled && onlineDuelFinish) {
            this.showMainMenu();
            return;
        }
        if (!doubled && this.lastGameType === 'normal' && !this.rewardClaimed
            && Math.max(0, parseInt(this.pendingScore, 10) || 0) === 0) {
            this.forgetPendingGameReward(this.pendingRewardMatchId);
            this.rewardClaimed = true;
            this.pendingRewardMatchId = '';
            this.showMainMenu();
            return;
        }
        if (!doubled) {
            ++this.rewardAdAttemptId;
            if (this.rewardClaimInProgress && this.rewardClaimMode === 'double') {
                this.rewardBaseClaimRequested = true;
                return;
            }
        }
        if (this.rewardClaimed || this.rewardClaimInProgress) return;
        this.rewardClaimInProgress = true;
        this.rewardClaimMode = doubled ? 'double' : 'base';
        this.rewardBaseClaimRequested = false;
        const finishRewardClaim = () => {
            this.forgetPendingGameReward(this.pendingRewardMatchId);
            this.rewardClaimed = true;
            this.rewardClaimInProgress = false;
            this.pendingScore = 0;
            this.pendingRewardMatchId = '';
        };
        const leaveWithPendingReward = async (result = {}) => {
            if (this.pendingRewardMatchId) {
                if (result.reason === 'game_too_short') this.forgetPendingGameReward(this.pendingRewardMatchId);
                else this.deferPendingGameReward(this.pendingRewardMatchId);
            }
            // The durable queue owns this claim after leaving the finish screen.
            // Do not let a stale pendingScore block navigation in a later room.
            this.pendingScore = 0;
            this.pendingRewardMatchId = '';
            this.pendingRewardSsvNonce = '';
            const messageKey = result.reason === 'game_too_short'
                ? 'reward_claim_short_game' : 'reward_claim_deferred';
            await this.modal.alert(gt(messageKey), gt('modal_title_info') || 'OBAVEŠTENJE');
            await this.showMainMenu({ deferPendingReward: true });
            if (this.socket?.connected && result.reason !== 'game_too_short') {
                setTimeout(() => this.recoverPendingGameRewards()
                    .catch(err => console.warn('Odloženo preuzimanje nagrade nije uspelo:', err)), 10000);
            }
        };
        try {
        if (this.lastGameType === 'technical') {
            finishRewardClaim();
            this.showMainMenu();
            return;
        }
        const syncRewardBalance = async () => {
            if (!this.socket || !this.socket.connected) return;
            try {
                const result = await this.emitPlayerData(false, { waitForSync: true, timeoutMs: 5000 });
                if (result && result.cloudStats && typeof this.applyCloudProfileSync === 'function') {
                    this.applyCloudProfileSync(result.cloudStats);
                }
                if (!result || !result.synced) {
                    console.warn("Dukati su sačuvani lokalno, ali cloud potvrda još nije stigla.");
                }
            } catch (err) {
                console.warn("Cloud potvrda dukata nije uspela:", err);
            }
        };
        const claimNormalGameReward = async (baseScore, wasDoubled) => {
            const pendingMatchSync = await this.ensurePendingRewardMatchSubmitted();
            if (!pendingMatchSync.ok) return { ok: false, reason: pendingMatchSync.reason, permanent: pendingMatchSync.permanent };
            if (this.topListManager && typeof this.topListManager.syncOfflineScores === 'function') {
                // Leaderboard synchronization must not hold the reward claim button hostage.
                Promise.resolve().then(() => this.topListManager.syncOfflineScores())
                    .catch(err => console.warn('Sinhronizacija top liste će biti ponovljena:', err));
            }

            const ssvNonce = wasDoubled ? (this.pendingRewardSsvNonce || '') : '';
            const result = wasDoubled && window.adMobGlobal && typeof window.adMobGlobal.claimRewardWithSsvRetry === 'function'
                ? await window.adMobGlobal.claimRewardWithSsvRetry(
                    () => this.claimServerGameReward(baseScore, wasDoubled, ssvNonce),
                    { nonce: ssvNonce, context: 'game_double', maxWaitMs: 22000,
                        shouldCancel: () => this.rewardBaseClaimRequested }
                )
                : await this.claimServerGameReward(baseScore, wasDoubled, ssvNonce);
            if (result && result.ok && typeof result.balance === 'number') {
                this.applyAuthoritativeGameRewardBalance(result.balance);
                this.pendingRewardSsvNonce = '';
                return { ok: true, reward: Math.max(0, Number(result.reward) || 0) };
            }

            console.warn(`Server nije potvrdio nagradu partije: ${result?.reason || 'unknown_error'}`);
            return { ok: false, reason: result?.reason || 'unknown_error', permanent: !!result?.permanent };
        };

        let finalAmount = this.pendingScore;
        
        if (doubled) { 
            if (this.lastGameType === 'daily') {
                this.soundMgr.win();
                this.effectMgr.celebrateWin('gold_rain');
                const uid = localStorage.getItem('yamb_uid') || this.playerId;
                const today = this.getDailyChallengeDayKey();
                let currentDukati = parseInt(localStorage.getItem('yamb_dukati')) || 0;
                currentDukati += finalAmount;
                localStorage.setItem('yamb_dukati', currentDukati);
                localStorage.setItem('yamb_daily_reward_claimed_' + uid, today);
                localStorage.setItem('yamb_daily_reward_amount_' + uid, String(finalAmount));

                if (window.statsManager) {
                    window.statsManager.stats.balance = currentDukati;
                    window.statsManager.saveStats();
                }

                await syncRewardBalance();

                finishRewardClaim();
                this.modal.alert(`${gt('msg_reward_doubled')} ${dukatIconHtml()} ${finalAmount * 2}`, gt('modal_title_reward')).then(() => { this.effectMgr.stop(); this.showMainMenu(); });
                return;
            } else {
                finalAmount *= 2;
            }
        } else {
            if (this.lastGameType === 'daily') {
                finishRewardClaim();
                this.showMainMenu();
                return;
            }
        }
        
        let confirmed;
        if (doubled) {
            confirmed = await claimNormalGameReward(this.pendingScore, true);
            if (!confirmed.ok) {
                this.rewardClaimInProgress = false;
                if (!this.rewardBaseClaimRequested) {
                    this.modal.alert(gt('ad_confirmation_retry') || "Potvrda reklame još nije stigla. Pokušajte preuzimanje nagrade za par sekundi.", gt('modal_title_info') || "INFO");
                }
                return;
            }
        } else {
            confirmed = await claimNormalGameReward(this.pendingScore, false);
            if (!confirmed.ok) {
                this.rewardClaimInProgress = false;
                await leaveWithPendingReward(confirmed);
                return;
            }
        }

        if (window.kvartalnaLiga) {
            window.kvartalnaLiga.syncWithServer();
        }

        finishRewardClaim();
        if (doubled) {
            this.soundMgr.win();
            this.effectMgr.celebrateWin('gold_rain');
            const paidAmount = confirmed.reward;
            if (onlineDuelFinish) {
                const adButton = document.getElementById('btn-ad-double');
                if (adButton) adButton.style.display = 'none';
                const claimLabel = document.getElementById('go-claim-label');
                if (claimLabel) {
                    claimLabel.dataset.lang = 'go_exit_after_claim';
                    claimLabel.textContent = gt('go_exit_after_claim') || 'Izađi';
                }
            }
            this.modal.alert(`${gt('msg_reward_doubled')} ${dukatIconHtml()} ${paidAmount}`, gt('modal_title_reward')).then(() => {
                this.effectMgr.stop();
                if (!onlineDuelFinish) this.showMainMenu();
            }); 
        } else { 
            this.showMainMenu(); 
        }
        } catch (err) {
            console.warn('Preuzimanje nagrade nije uspelo:', err);
            if (!doubled) {
                this.rewardClaimInProgress = false;
                await leaveWithPendingReward({ reason: 'server_error' });
            } else if (!this.rewardBaseClaimRequested) {
                this.modal.alert(
                    gt('ad_confirmation_retry'),
                    gt('modal_title_info') || 'OBAVEŠTENJE'
                );
            }
        } finally {
            this.rewardClaimInProgress = false;
            this.rewardClaimMode = '';
            if (this.rewardBaseClaimRequested && !this.rewardClaimed) {
                this.rewardBaseClaimRequested = false;
                await this.claimReward(false);
            } else {
                this.rewardBaseClaimRequested = false;
            }
        }
    }

    getBest5(row, dice) { const d = [...dice]; if (row === "Min") return d.sort((a,b)=>a-b).slice(0,5); if (row === "Max") return d.sort((a,b)=>b-a).slice(0,5); if (row === "Kenta") { const u = [...new Set(d)].sort((a,b)=>a-b); if ([2,3,4,5,6].every(v=>u.includes(v))) return [2,3,4,5,6]; if ([1,2,3,4,5].every(v=>u.includes(v))) return [1,2,3,4,5]; return d.sort((a,b)=>b-a).slice(0,5); } if (row === "Ful") { const c={}; d.forEach(x=>c[x]=(c[x]||0)+1); const k=Object.keys(c).map(Number); if(k.some(x=>c[x]>=5)) return Array(5).fill(k.find(x=>c[x]>=5)); const threes=k.filter(x=>c[x]>=3); const pairs=k.filter(x=>c[x]>=2); let cands=[]; threes.forEach(t=>{pairs.forEach(p=>{if(t!==p)cands.push([...Array(3).fill(t),...Array(2).fill(p)])})}); if(cands.length>0) return cands.sort((a,b)=>sum(b)-sum(a))[0]; } if (["1","2","3","4","5","6"].includes(row)) { const t=parseInt(row); const match=d.filter(x=>x===t); const rest=d.filter(x=>x!==t).sort((a,b)=>b-a); return [...match,...rest].slice(0,5); } const c={}; d.forEach(x=>c[x]=(c[x]||0)+1); d.sort((a,b)=>{if(c[b]!==c[a])return c[b]-c[a]; return b-a}); return d.slice(0,5); }
    calcPoints(row, v) { const s = sum(v); if (["1","2","3","4","5","6"].includes(row)) return v.filter(x=>x===parseInt(row)).length * parseInt(row); if (row === "Max" || row === "Min") return s; if (row === "Triling") { const c={}; v.forEach(x=>c[x]=(c[x]||0)+1); if(Object.values(c).some(cnt=>cnt>=3)) return (3*Number(Object.keys(c).find(k=>c[k]>=3)))+20; return 0; } if (row === "Kenta") { const u=[...new Set(v)].sort((a,b)=>a-b); const k1=[1,2,3,4,5].every(x=>u.includes(x)); const k2=[2,3,4,5,6].every(x=>u.includes(x)); if(k1||k2) { if(this.brojBacanja===1) return 66; if(this.brojBacanja===2) return 56; return 46; } return 0; } if (row === "Ful") { const c={}; v.forEach(x=>c[x]=(c[x]||0)+1); if (Object.values(c).includes(5)||(Object.values(c).includes(3)&&Object.values(c).includes(2))) return s+30; return 0; } if (row === "Poker") { const c={}; v.forEach(x=>c[x]=(c[x]||0)+1); if(Object.values(c).some(cnt=>cnt>=4)) return (Number(Object.keys(c).find(k=>c[k]>=4))*4)+40; return 0; } if (row === "Yamb") { const c={}; v.forEach(x=>c[x]=(c[x]||0)+1); if(Object.values(c).some(cnt=>cnt>=5)) return (Number(Object.keys(c).find(k=>c[k]>=5))*5)+50; return 0; } return 0; }
    
    updateTableVisuals() { 
        this.players.forEach((p, idx) => { 
            const data = this.allScores[idx]; let grandTotal = 0; 
            KOLONE.forEach(col => { 
                let sum1 = 0; ["1","2","3","4","5","6"].forEach(r => { if(data[col][r]!==null) sum1 += data[col][r]; }); 
                if(sum1 >= 60) sum1 += 30; 
                let s1El = document.getElementById(`sum-${idx}-${col}-ZBIR 1`);
                if(s1El && s1El.innerText != sum1) s1El.innerText = sum1; 

                let sum2 = this.calculateMiddleSectionScore(data, col);
                let s2El = document.getElementById(`sum-${idx}-${col}-ZBIR 2`);
                if(s2El && s2El.innerText != sum2) s2El.innerText = sum2; 

                let sum3 = 0; ["Triling","Kenta","Ful","Poker","Yamb"].forEach(r => { if(data[col][r]!==null) sum3 += data[col][r]; }); 
                let s3El = document.getElementById(`sum-${idx}-${col}-ZBIR 3`);
                if(s3El && s3El.innerText != sum3) s3El.innerText = sum3; 
                
                grandTotal += sum1 + sum2 + sum3; 
                
                REDOVI_PRIKAZ.forEach(row => { 
                    const btn = document.getElementById(`btn-${idx}-${col}-${row}`); if (!btn) return; 
                    const val = data[col][row]; 
                    
                    if (btn.classList.contains('highlight-najava')) btn.classList.remove('highlight-najava'); 
                    
                    if (val !== null) { 
                        if (btn.innerText !== String(val)) btn.innerText = val; 
                        if (!btn.classList.contains('filled')) btn.classList.add('filled'); 
                        if (!btn.disabled) btn.disabled = true; 
                    } else { 
                        if (btn.innerText !== "") btn.innerText = ""; 
                        if (btn.classList.contains('filled')) btn.classList.remove('filled');

                        const isMyTurnOnline = (this.onlineMode && this.currentPlayerIdx === this.myOnlineIndex) && !this.isSpectator;
                        const isLocalTurn = (!this.onlineMode && idx === this.currentPlayerIdx);
                        const isOnlineTurnPaused = this.onlineMode && this.onlineTurnTimerPaused;
                        const shouldBeDisabled = isOnlineTurnPaused || !((isMyTurnOnline || isLocalTurn) && this.brojBacanja > 0);
                        
                        if (btn.disabled !== shouldBeDisabled) btn.disabled = shouldBeDisabled; 
                        
                        if (this.najavljenoPolje && this.najavljenoPolje.row === row && this.najavljenoPolje.col === col) { 
                            btn.classList.add('highlight-najava'); 
                        } 
                    } 
                }); 
            }); 
            let totEl = document.getElementById(`total-${idx}`);
            if(totEl && totEl.innerText != grandTotal) totEl.innerText = grandTotal; 
        }); 
    }
    
    async checkSavedGame() {
        // Provera za prekinut online duel
        if (this.gameActive && this.onlineMode && !this.isSpectator) return;
        if (this.gameActive && !this.onlineMode) return;

        const activeOnlineRoom = localStorage.getItem('yamb_active_online_room');
        
        if (activeOnlineRoom) {
            this.initSocketConnection();
            this.setupOnlineRecoveryListeners();

            const checkRoom = () => {
                this.socket.emit('check_room_status', { roomId: activeOnlineRoom });
            };

            if (this.socket && this.socket.connected) {
                checkRoom();
            } else {
                this.socket.once('connect', checkRoom);
            }
            return;
        }

        await this.checkSavedLocalGame();
    }

    async findLatestSavedLocalGame() {
        if (!window.localforage) return null;

        const uid = localStorage.getItem('yamb_uid') || 'guest';
        const saves = [];

        for (const numPlayers of [1, 2]) {
            const saveKey = `yamb_saved_game_${uid}_${numPlayers}`;
            try {
                const data = await localforage.getItem(saveKey);
                if (data && Array.isArray(data.players) && data.players.length === numPlayers) {
                    saves.push({
                        numPlayers,
                        date: data.date ? new Date(data.date).getTime() : 0
                    });
                }
            } catch (e) {
                console.warn("Greška pri proveri snimljene lokalne partije:", e);
            }
        }

        saves.sort((a, b) => b.date - a.date);
        return saves[0] || null;
    }

    async checkSavedLocalGame() {
        if (this.localRecoveryPromptOpen || this.gameActive || this.inviteDetected) return;
        if (!document.getElementById('main-menu')?.classList.contains('active')) return;
        if (localStorage.getItem('yamb_local_recovery_pending') !== 'true') return;

        const latestSave = await this.findLatestSavedLocalGame();
        if (!latestSave) {
            localStorage.removeItem('yamb_local_recovery_pending');
            return;
        }
        if (this.localRecoveryPromptOpen || this.gameActive) return;

        this.localRecoveryPromptOpen = true;
        try {
            const recoveryKey = latestSave.numPlayers === 1 ? 'local_recovery_solo' : 'local_recovery_dual';
            const shouldResume = await this.modal.confirm(gt(recoveryKey));
            localStorage.removeItem('yamb_local_recovery_pending');
            if (shouldResume) {
                await this.loadSavedGame(latestSave.numPlayers);
            }
        } finally {
            this.localRecoveryPromptOpen = false;
        }
    }

    async confirmColdStartOnlineResume(roomId, options = {}) {
        const remainingMs = Number(options.recoveryGraceRemainingMs);
        const retryWindowMs = Number.isFinite(remainingMs) && remainingMs > 0
            ? Math.min(300000, Math.max(5000, remainingMs + 3000))
            : 30000;
        const stopAt = Date.now() + retryWindowMs;
        const appPlugin = window.Capacitor?.Plugins?.App;
        const isRecoveringRoom = () => this.coldStartRecoveryRoomId === roomId && this.isOnlineRecoveryEventRelevant(roomId);
        this.appLifecycleEpisodeId = `${this.appLifecycleSessionId}-${++this.appLifecycleEpisodeCounter}`;

        while (Date.now() < stopAt && isRecoveringRoom()) {
            if (!this.socket?.connected) {
                this.initSocketConnection();
            } else {
                let authResult;
                try {
                    authResult = await this.authenticateSocketIdentity();
                } catch (error) {
                    console.warn('Povratak u online sobu čeka ponovnu prijavu:', error);
                }
                if (authResult?.ok && isRecoveringRoom()) {
                    let nativeVerified = false;
                    let nativeActive = this.nativeAppActive;
                    if (appPlugin && typeof appPlugin.getState === 'function') {
                        try {
                            const state = await appPlugin.getState();
                            nativeActive = state?.isActive;
                            nativeVerified = nativeActive === true;
                            this.nativeAppActive = nativeActive;
                        } catch (_) {
                            nativeActive = null;
                        }
                    }
                    const visible = document.visibilityState === 'visible';
                    if (visible && (nativeVerified || !appPlugin) &&
                        this.socket?.connected && isRecoveringRoom()) {
                        const resumeSocket = this.socket;
                        const payload = {
                            roomId,
                            lifecycleEpisodeId: this.appLifecycleEpisodeId,
                            lifecycleSeq: ++this.appLifecycleSequence,
                            nativeVerified,
                            nativeActive: typeof nativeActive === 'boolean' ? nativeActive : null,
                            visibilityState: document.visibilityState || '',
                            ...this.getConnectionDiagnosticSnapshot()
                        };
                        const result = await new Promise(resolve => {
                            let settled = false;
                            const timer = setTimeout(() => {
                                if (!settled) { settled = true; resolve({ ok: false, reason: 'resume_ack_timeout' }); }
                            }, 2500);
                            resumeSocket.emit('online_app_resumed', payload, response => {
                                if (settled) return;
                                settled = true;
                                clearTimeout(timer);
                                resolve(response || { ok: false, reason: 'empty_resume_ack' });
                            });
                        });
                        if (result.ok && this.socket === resumeSocket && isRecoveringRoom()) {
                            this.coldStartRecoveryRoomId = '';
                            try {
                                await this.requestOnlineStateSync(roomId);
                            } catch (error) {
                                console.warn('Povratak je potvrđen; ponavljam sinhronizaciju table:', error);
                                resumeSocket.emit('request_state_sync', { roomId });
                            }
                            return true;
                        }
                        if (['disconnect_grace_expired', 'room_closed', 'room_mismatch'].includes(result.reason)) break;
                    }
                }
            }
            await new Promise(resolve => setTimeout(resolve, 700));
        }

        if (this.socket?.connected && isRecoveringRoom()) {
            this.socket.emit('check_room_status', { roomId });
        }
        return false;
    }

    resumeOnlineGame(roomId, options = {}) {
        this.openingBoard = false;
        this.boardMatchId = '';
        this.boardPending = false;
        this.coldStartRecoveryRoomId = options.coldStartRecovery === true ? roomId : '';
        this.onlineMode = true;
        this.gameActive = true;
        this.roomId = roomId;
        this.modeTag = "Online";
        this.isSpectator = false;
        this.dualBoardLastFollowedPlayerIdx = null;
        this.onlineDuelType = this.inferOnlineDuelType(roomId, options);
        const btnBacaj = document.getElementById('btn-bacaj');
        const btnNajava = document.getElementById('btn-najava');
        if (btnBacaj) btnBacaj.style.display = '';
        if (btnNajava) btnNajava.style.display = '';

        // Privremena imena dok ne stignu prava sa servera
        this.players = [this.playerName, gt('player_opponent') || "Protivnik"];
        this.initScores();
        
        // ---> FIX: Iscrtavanje table unapred kako ne bi bila prazna <---
        this.createScoreTables();
        this.updateTableVisuals();
        this.highlightCurrentPlayer();
        
        if (options && options.directDuel) {
            this.showQuoteAndProceed();
        } else {
            this.navigateTo('game-scene');
        }
        
        const lblTurn = document.getElementById('lbl-turn');
        if (lblTurn) lblTurn.innerText = gt('game_returning') || "Vraćanje u igru...";
        
        this.initSocketConnection();

        // 1. DODATO: Palimo "uši" klijenta da bi mogao da čuje odgovor servera!
        this.setupSocketListeners(this.playerName || getFallbackPlayerName());
        
        if (options.coldStartRecovery === true) {
            void this.confirmColdStartOnlineResume(roomId, options).catch(error => {
                console.warn('Povratak u online partiju nije završen:', error);
                if (this.socket?.connected && this.coldStartRecoveryRoomId === roomId && this.isOnlineRecoveryEventRelevant(roomId)) {
                    this.socket.emit('check_room_status', { roomId });
                }
            });
            return;
        }

        // 2. DODATO: Šaljemo serveru koji je roomId za slučaj da postoji mikro-delay
        const doSync = () => {
            this.requestOnlineStateSync(this.roomId);
        };
        
        if (this.socket && this.socket.connected) {
            doSync();
        } else {
            this.socket.once('connect', doSync);
        }
    }
    
    async autoSaveGame(immediate = false) { 
        if(this.onlineMode) return; 

        if(!this.gameActive) return;

        if (this._saveTimeout) {
            clearTimeout(this._saveTimeout);
            this._saveTimeout = null;
        }

        const saveNow = async () => {
            if(!this.gameActive) return;

            const uid = localStorage.getItem('yamb_uid') || 'guest';
            const saveKey = `yamb_saved_game_${uid}_${this.players.length}`;

            if (!this.hasLocalGameProgress()) {
                if (immediate && window.localforage) await localforage.removeItem(saveKey);
                return;
            }

            const data = { 
                players: this.players, 
                scores: this.allScores, 
                current: this.currentPlayerIdx, 
                kockiceVals: this.kockiceVals,
                zadrzane: this.zadrzane,
                brojBacanja: this.brojBacanja,
                najavaAktivna: this.najavaAktivna,
                najavljenoPolje: this.najavljenoPolje,
                consecutiveNajava: this.consecutiveNajava,
                hasSvetiIlija: this.hasSvetiIlija,
                hasProphet: this.hasProphet,
                localGameElapsedMs: this.getLocalGameElapsedMs(),
                localGameSessionToken: this.localGameSessionToken || '',
                aiMode: false, 
                diff: this.aiDifficulty, 
                date: new Date().toISOString() 
            }; 
            try {
                if(window.localforage) await localforage.setItem(saveKey, data); 
            } catch(e) { console.warn("Greška pri čuvanju:", e); }
        };

        if (immediate) {
            await saveNow();
            return;
        }

        this._saveTimeout = setTimeout(saveNow, 800);
    }

    hasLocalGameProgress() {
        if (this.brojBacanja > 0 || this.najavaAktivna || this.najavljenoPolje) return true;
        if (!Array.isArray(this.allScores)) return false;

        return this.allScores.some(sheet => {
            if (!sheet) return false;
            return KOLONE.some(col => {
                const column = sheet[col];
                return column && REDOVI_IGRA.some(row => column[row] !== null && column[row] !== undefined);
            });
        });
    }
    
    async loadSavedGame(numPlayers = this.pendingNewGamePlayers) { 
        const uid = localStorage.getItem('yamb_uid') || 'guest';
        const saveKey = `yamb_saved_game_${uid}_${numPlayers}`;

        try { 
            const data = await localforage.getItem(saveKey); 
            if (!data) { this.modal.alert(gt('msg_no_saved_game')); return; } 
            KOLONE.forEach(col => { data.players.forEach((_, idx) => { if (data.scores[idx] && !data.scores[idx][col]) { data.scores[idx][col] = {}; REDOVI_IGRA.forEach(r => data.scores[idx][col][r] = null); } }); });
            
            this.players = data.players; 
            this.allScores = data.scores; 
            this.currentPlayerIdx = data.current; 
            this.kockiceVals = data.kockiceVals || [0,0,0,0,0,0];
            this.zadrzane = data.zadrzane || [false,false,false,false,false,false];
            this.brojBacanja = data.brojBacanja || 0;
            this.najavaAktivna = data.najavaAktivna || false;
            this.najavljenoPolje = data.najavljenoPolje || null;
            this.consecutiveNajava = Math.max(0, parseInt(data.consecutiveNajava, 10) || 0);
            this.hasSvetiIlija = data.hasSvetiIlija === true;
            this.hasProphet = data.hasProphet === true;
            
            this.aiMode = false; 
            if (this.players.length > 1) this.modeTag = "Hotseat"; else this.modeTag = "Solo";

            this.roomId = "local_" + Math.random().toString(36).substring(2, 10);
            this.localGameSessionToken = String(data.localGameSessionToken || '');
            this.startLocalGameClock(data.localGameElapsedMs || 0);

            this.initSocketConnection();
            this.setupSocketListeners(this.playerName);

            const localSessionReady = await this.requireLocalGameSession();
            if (!localSessionReady) {
                this.pauseLocalGameClock();
                this.showMainMenu();
                return;
            }

            this.lastMoveSnapshot = null;
            const btnUndo = document.getElementById('btn-undo-move');
            if (btnUndo) {
                btnUndo.classList.add('gh-btn-inactive');
                btnUndo.classList.remove('gh-btn-active');
            }

            this.showQuoteAndProceed(); 
            
            this.createScoreTables(); 
            this.gameActive = true; 
            this.lastGameType = 'normal';
            this.effectMgr.stop(); this.loadEquippedEffect(); 
            
            this.highlightCurrentPlayer(); 
            this.updateTableVisuals(); 
            
            this.updateStatusLabel();

            const btnBacaj = document.getElementById('btn-bacaj');
            if(btnBacaj) {
                if (this.brojBacanja < 3) { btnBacaj.disabled = false; btnBacaj.innerText = gt('game_roll'); }
                else { btnBacaj.disabled = true; btnBacaj.innerText = gt('game_write'); }
            }

            const btnN = document.getElementById('btn-najava');
            if(btnN) {
                if (this.najavaAktivna) {
                    btnN.disabled = false; btnN.innerText = gt('game_announce_cancel'); btnN.classList.add('btn-active-toggle');
                } else if (this.najavljenoPolje) {
                    btnN.disabled = true; btnN.innerText = this.announcedRowButtonLabel(this.najavljenoPolje.row);
                } else if (this.brojBacanja === 1) {
                    btnN.disabled = false; btnN.classList.add('btn-highlight');
                } else {
                    btnN.disabled = true; btnN.classList.remove('btn-highlight');
                }
            }

            this.updateDiceVisuals();
        } catch (e) { 
            console.error(e); 
            this.modal.alert(gt('msg_save_error'), gt('err_title') || "GREŠKA"); 
            if (window.localforage) localforage.removeItem(saveKey); 
        } 
    }

    // --- UNDO MENU & TOKENS (Delegati za vracanjeupisa.js) ---
    
    openUndoMenu(options = {}) {
        this.reportMonitorRoomVisit('economy');
        if (!options.skipRoomIntro && this.shouldPlayThemedRoomIntro('economy')) {
            this.playEasterRoomIntro('economy', () => this.openUndoMenu({ skipRoomIntro: true }));
            return;
        }

        if (this.undoManager) this.undoManager.openMenu();
    }

    closeUndoMenu() {
        if (this.undoManager) this.undoManager.closeMenu();
    }

    async buyUndoTokens(type) {
        if (this.undoManager) await this.undoManager.buyTokens(type);
    }

    async claimCoinAdReward(type) {
        if (this.undoManager) await this.undoManager.claimCoinAdReward(type);
    }

    addUndoTokens(amount) {
        if (this.undoManager) this.undoManager.addTokens(amount);
    }

    async undoLastMove() {
        if (this.undoManager) await this.undoManager.executeUndo();
    }

    checkQuarterWinner(now = new Date()) {
        const { year, month, day } = Object.fromEntries(QUARTER_WINNER_DATE_FORMAT.formatToParts(now)
            .filter(part => part.type !== 'literal').map(part => [part.type, Number(part.value)]));
        if ((month - 1) % 3 !== 0 || day > 3 || this.gameActive || !getPlayerId()
            || document.visibilityState === 'hidden' || this.nativeAppActive === false
            || !document.getElementById('main-menu')?.classList.contains('active')) return;

        const period = { year: month === 1 ? year - 1 : year, quarter: month === 1 ? 4 : (month - 1) / 3 };
        const key = `yamb_winner_shown_${period.year}_Q${period.quarter}`;
        if (localStorage.getItem(key) || document.getElementById('winner-modal-overlay')) return;

        if (this.quarterWinnerCheck?.key !== key) {
            this.quarterWinnerCheck = { ...period, key, nextCheckAt: 0 };
        }
        const check = this.quarterWinnerCheck;
        if (check.winner) {
            this.showQuarterWinnerModal(check.winner);
            localStorage.setItem(key, 'true');
            return;
        }
        if (!this.socket?.connected || now.getTime() < check.nextCheckAt) return;

        check.awaitingResponse = true;
        check.nextCheckAt = now.getTime() + 15000;
        this.socket.emit('get_previous_quarter_winner', period);
    }

    receiveQuarterWinner(data, now = new Date()) {
        const check = this.quarterWinnerCheck;
        if (!check?.awaitingResponse) return;
        if (data && (data.year !== check.year || data.quarter !== check.quarter)) return;
        check.awaitingResponse = false;

        if (data?.settling) {
            const delay = Math.min(Math.max(1000, (Number(data.retryAfterMs) || 0) + 1000), 86400000);
            check.nextCheckAt = now.getTime() + delay;
            clearTimeout(this.quarterWinnerRetryTimer);
            this.quarterWinnerRetryTimer = setTimeout(() => this.checkQuarterWinner(), delay);
        } else if (!data?.playerName) {
            // An empty archive response should not count as a displayed announcement.
            check.nextCheckAt = now.getTime() + 60000;
        } else {
            check.winner = data;
            this.checkQuarterWinner(now);
        }
    }

    showQuarterWinnerModal(data) {
        const defaultAvatar = `https://ui-avatars.com/api/?name=${encodeURIComponent(data.playerName)}&background=333&color=FFD700`;
        const photo = /^https?:\/\//i.test(data.photoUrl || '') ? data.photoUrl : defaultAvatar;
        const activeQlWinnerTheme = localStorage.getItem('yamb_theme') || 'dark';
        const qlChampionMedalSource = getThemeMedalSource('quarterlyLeague', 'gold', activeQlWinnerTheme);
        
        let title = gt('league_champion_title') || "ŠAMPION KVARTALNE LIGE";
        let subText = (gt('league_winner_q') || "Pobednik za Q{0} / {1}.").replace('{0}', data.quarter).replace('{1}', data.year);
        let congratsText = gt('league_congrats') || "Čestitamo na osvajanju Kvartalne lige!<br>Nova sezona je počela, srećno svima!";
        let btnText = gt('btn_continue') || "NASTAVI";
        
        if(this.soundMgr) this.soundMgr.win(); 
        if(this.effectMgr) this.effectMgr.celebrateWin();

        let modalHtml = `
        <div id="winner-modal-overlay" class="modal-overlay active" role="dialog" aria-modal="true" aria-labelledby="quarter-winner-title" style="z-index: 9999999; display: flex;">
            <div class="modal-box quarter-winner-card" style="text-align: center; padding: 30px 20px; background: rgba(255, 255, 255, 0.03); border: 1px solid rgba(0, 0, 0, 0.2); border-top: 1px solid rgba(255, 255, 255, 0.15); border-left: 1px solid rgba(255, 255, 255, 0.08); max-width: 400px; width: 90%; border-radius: 24px; box-shadow: 0 20px 40px rgba(0,0,0,0.2), inset 0 1px 1px rgba(255,255,255,0.2); backdrop-filter: blur(30px); -webkit-backdrop-filter: blur(30px); animation: popIn 0.5s cubic-bezier(0.175, 0.885, 0.32, 1.275);">
                <div class="quarter-winner-brand" style="width: 96px; height: 96px; margin: 0 auto 12px auto; border-radius: 24px; display: flex; align-items: center; justify-content: center; background: radial-gradient(circle at 50% 42%, rgba(255,214,76,0.18), rgba(0,0,0,0.12) 70%); box-shadow: 0 0 22px rgba(255,214,76,0.24); animation: popIn 0.58s cubic-bezier(0.175, 0.885, 0.32, 1.275);">
                    ${window.ThemeQuarterlyLeagueRoom.markup('room', data.quarter)}
                </div>
                <h2 id="quarter-winner-title" class="quarter-winner-title" style="color: var(--gold-main); font-size: clamp(1.25rem, 6vw, 1.72rem); line-height: 1.08; margin-top: 0; margin-bottom: 7px; text-transform: uppercase;">${title}</h2>
                <p class="quarter-winner-period" style="color: #aaa; font-size: 0.9rem; margin-bottom: 20px; text-transform: uppercase;">${subText}</p>
                <img class="ql-quarter-champion-medal" src="${qlChampionMedalSource}" alt="" aria-hidden="true" decoding="async">

                <div class="quarter-winner-avatar-wrap" style="position: relative; width: 120px; height: 120px; margin: 0 auto 15px auto;">
                    <img class="quarter-winner-avatar" src="${this.escapeHtml(photo)}" alt="" style="width: 100%; height: 100%; object-fit: cover; border-radius: 50%; border: 3px solid var(--gold-main); box-shadow: 0 0 15px var(--gold-main);">
                    <div class="quarter-winner-mvp" style="position: absolute; bottom: -10px; left: 50%; transform: translateX(-50%); background: var(--gold-main); color: #000; padding: 2px 10px; border-radius: 10px; font-weight: 900; font-size: 0.8rem; letter-spacing: 1px;">MVP</div>
                </div>
                
                <h3 class="quarter-winner-name" style="color: #fff; font-size: 1.5rem; margin-bottom: 5px;">${this.escapeHtml(data.playerName)}</h3>
                <p class="quarter-winner-points" style="color: var(--gold-main); font-size: 1.2rem; font-weight: bold; margin-bottom: 25px;">${this.escapeHtml(data.score)} PTS</p>
                
                <p class="quarter-winner-message" style="color: #ddd; font-size: 0.95rem; margin-bottom: 25px; line-height: 1.4;">
                    ${congratsText}
                </p>
                
                <button type="button" class="btn-menu btn-primary quarter-winner-action" style="width: 100%;">${btnText}</button>
            </div>
        </div>`;

        document.body.insertAdjacentHTML('beforeend', modalHtml);
        const overlay = document.getElementById('winner-modal-overlay');
        const continueButton = overlay.querySelector('.quarter-winner-action');
        const previousFocus = document.activeElement;
        continueButton.addEventListener('click', () => {
            overlay.remove();
            this.effectMgr?.stop();
            previousFocus?.focus?.({ preventScroll: true });
        }, { once: true });
        continueButton.focus({ preventScroll: true });
    }
    
}

window.app = new YambApp();
if (typeof DnevniIzazov !== 'undefined') {
    window.dnevniIzazov = new DnevniIzazov(window.app);
}
