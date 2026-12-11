// turnir.js - LOGIKA ZA ASINHRONE TURNIRE (POVEZANO SA SERVEROM) - ID BAZIRANA IDENTIFIKACIJA SA DVORANOM SLAVNIH

const tt = (key) => {
    if (typeof t === 'function') return t(key);
    return key;
};

const TOURNEY_ENTRY_FEE = 5500;
const TOURNEY_PARTICIPATION_RULES_VERSION = '2026-10-23';

const getTournamentFinalistSource = (theme = localStorage.getItem('yamb_theme') || 'dark') => {
    if (['light', 'medium', 'winter', 'neon', 'amethyst', 'easter', 'desert', 'moon', 'severna'].includes(theme)) return `assets/theme-packs/${theme}/canonical/tournament-awards/finalist-silver-v${['winter', 'neon', 'amethyst', 'easter', 'desert', 'moon', 'severna'].includes(theme) ? 2 : 1}.png`;
    if (theme === 'dark') return 'assets/green-soft-clay/canonical/tournament-awards/finalist-silver-v1.png';
    return getThemeMedalSource('tournament', 'silver', theme);
};

const tourneySecurityFallback = {
    escapeHtml: (value) => String(value ?? '').replace(/[&<>"']/g, char => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    }[char])),
    escapeAttr(value) {
        return this.escapeHtml(value);
    },
    safeUrl(value, fallback = '') {
        const raw = String(value ?? '').trim();
        if (!raw) return fallback;
        try {
            const parsed = new URL(raw, window.location.origin);
            return ['http:', 'https:'].includes(parsed.protocol) ? parsed.href : fallback;
        } catch (err) {
            return fallback;
        }
    }
};

class TournamentManager {
    constructor(app) {
        this.app = app;

        this.state = {
            status: 'registration',
            tournamentNumber: 1,
            players: [],
            bracket: { qf: [], sf: [], f: [] },
            finishedAt: null,
            resetAt: null
        };

        this.tourneyLeaderboard = [];
        this.tourneyLeaderboardLoaded = false;

        this.activeTab = 'info';
        this.pendingRegistration = false;
        this.registrationRulesPromptOpen = false;
        this.pendingUnregister = false;
        this.pendingReadiness = false;
        this.readinessNotices = [];
        this.readinessPromptOpen = false;
        this.readinessClockTimer = null;
        this.reminderInFlight = false;
        this.isIntroPlaying = false;

        if (this.app) {
            this.app.openTournament = () => this.open();
        }

        this.setupSocketListeners();
    }

    sec() {
        return window.YambSecurity || tourneySecurityFallback;
    }

    escape(value) {
        return this.sec().escapeHtml(value);
    }

    escapeAttr(value) {
        return this.sec().escapeAttr(value);
    }

    playerPhotoUrl(player) {
        const name = String(player?.name || player?.playerName || 'Igrac');
        const fallback = `https://ui-avatars.com/api/?name=${encodeURIComponent(name)}&background=333&color=E0C995`;
        return this.escapeAttr(this.sec().safeUrl(player?.photoUrl, fallback));
    }

    serverMessage(key, fallback) {
        if (!key) return fallback || tt('err_server_conn');
        const translated = tt(key);
        return translated && translated !== key ? translated : (fallback || key || tt('err_server_conn'));
    }

    isTournamentSchedulingUnlocked() {
        return this.state.status === 'active' && Array.isArray(this.state.players) && this.state.players.length === 8;
    }

    showSchedulingLockedMessage() {
        if (this.app && this.app.modal) {
            this.app.modal.alert(
                this.hasReadinessPolicy()
                    ? this.tr('tourney_readiness_before_start', 'Mečevi počinju tek kada svih osam igrača potvrdi spremnost.')
                    : (tt('tourney_schedule_locked_until_full') || 'Termini za zakazivanje otključavaju se kada se prijavi svih 8 igrača.'),
                tt('tourney_alert_warning') || 'UPOZORENJE'
            );
        }
    }

    tr(key, fallback) {
        const translated = tt(key);
        return translated && translated !== key ? translated : fallback;
    }

    readinessCore() {
        return window.tournamentReadinessCore || null;
    }

    hasReadinessPolicy() {
        return this.readinessCore()?.isManaged(this.state) || false;
    }

    isReadinessPrestart() {
        return this.readinessCore()?.isPrestart(this.state) || false;
    }

    tournamentNow() {
        if (!this.readinessTimeBase) return Date.now();
        return this.readinessTimeBase.server + performance.now() - this.readinessTimeBase.local;
    }

    readinessDeadline(value) {
        const lang = localStorage.getItem('yamb_lang') === 'en' ? 'en-GB' : 'sr-RS';
        return new Date(value).toLocaleString(lang, {
            timeZone: 'Europe/Belgrade', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit'
        });
    }

    myReadinessPlayer() {
        return this.state.players.find(player => player.id === this.app.playerId) || null;
    }

    canJoinReadiness() {
        const core = this.readinessCore(), at = this.tournamentNow();
        return !this.currentTournamentReliability()?.blocked && !!(core?.canRegister(this.state, at) || core?.canJoinAndStart(this.state, at));
    }

    tournamentProtocolFields() {
        const protocol = window.tournamentReliabilityCore?.CLIENT_PROTOCOL;
        return protocol ? { clientProtocol: protocol } : {};
    }

    currentTournamentReliability() {
        const status = this.tournamentReliabilityStatus;
        return status?.cycleId === this.state.registrationCycleId && status?.recipientUid === this.app.playerId ? status : null;
    }

    requestTournamentReliability() {
        if (!window.tournamentReliabilityCore?.isManaged(this.state) || !this.app.socket?.connected || !this.app.playerId) return;
        const key = this.app.playerId + ':' + this.state.registrationCycleId;
        const at = Date.now();
        if (this.tournamentReliabilityRequest?.key === key && at - this.tournamentReliabilityRequest.at < 15000) return;
        this.tournamentReliabilityRequest = { key, at };
        this.app.socket.emit('tourney_get_reliability');
    }

    updateReadinessClock() {
        if (!this.isReadinessPrestart() || !this.state.readiness) {
            if (this.readinessClockTimer) clearInterval(this.readinessClockTimer);
            this.readinessClockTimer = null;
            return;
        }
        const now = this.tournamentNow();
        document.querySelectorAll('[data-readiness-countdown]').forEach(element => {
            const deadline = Number(element.dataset.readinessCountdown);
            const remaining = this.readinessCore().activeMsBetween(now, deadline);
            const minutes = Math.ceil(remaining / 60000);
            element.textContent = now >= deadline
                ? this.tr('tourney_readiness_checking', 'Provera roka na serveru')
                : `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
        });
        if (!this.readinessClockTimer) {
            this.readinessClockTimer = setInterval(() => {
                if (document.hidden) return;
                this.updateReadinessClock();
                this.maybeShowReadinessNotice();
                if (this.app.socket?.connected && Date.now() - (this.lastReadinessRefresh || 0) >= 30000) {
                    this.lastReadinessRefresh = Date.now();
                    this.app.socket.emit('tourney_get_state');
                }
            }, 1000);
        }
    }

    readinessAttemptKey() {
        return 'yamb_tourney_confirm_attempt_' + this.app.playerId;
    }

    readinessAttemptStatus(player) {
        if (!player || !this.readinessCore()?.hasDetailedReceipts(this.state.tournamentNumber)) return '';
        if (this.readinessCore().isReady(player)) return 'tourney_readiness_saved';
        if (localStorage.getItem(this.readinessAttemptKey()) !== this.state.registrationCycleId + ':' + player.entryId) return '';
        return this.pendingReadiness ? 'tourney_readiness_sending' : 'tourney_readiness_retry_status';
    }

    async confirmReadiness(expected = null) {
        const player = this.myReadinessPlayer();
        if (!this.isReadinessPrestart() || !player || !this.state.readiness || this.pendingReadiness
            || this.readinessCore().isReady(player)) return;
        if (expected && (expected.entryId !== player.entryId || expected.cycleId !== this.state.registrationCycleId
            || expected.recipientUid !== this.app.playerId)) return;
        if (this.readinessCore().hasDetailedReceipts(this.state.tournamentNumber)) {
            localStorage.setItem(this.readinessAttemptKey(), this.state.registrationCycleId + ':' + player.entryId);
        }
        if (!this.app.socket?.connected) {
            if (this.readinessAttemptStatus(player)) this.render();
            this.app.modal.alert(tt('sys_no_conn'), tt('err_title'));
            return;
        }
        const request = { entryId: player.entryId, cycleId: this.state.registrationCycleId, uid: this.app.playerId, notice: expected };
        this.pendingReadiness = request;
        this.app.socket.emit('tourney_readiness_confirm', {
            cycleId: request.cycleId, entryId: request.entryId, ...this.tournamentProtocolFields()
        });
        this.render();
        setTimeout(() => {
            if (this.pendingReadiness !== request) return;
            this.pendingReadiness = false;
            this.app.socket?.emit('tourney_get_state');
            this.showReadinessReceipt('tourney_readiness_unverified');
            if (document.getElementById('tournament-screen')?.classList.contains('active')) this.render();
        }, 12000);
    }

    showReadinessReceipt(key) {
        if (document.hidden || this.app.gameActive || document.getElementById('game-scene')?.classList.contains('active')
            || document.getElementById('custom-modal-overlay')?.style.display === 'flex') return;
        this.app.modal.alert(tt(key), tt('tourney_readiness_title'), { contextClass: 'tournament' });
    }

    reconcileReadinessRequest(player) {
        const request = this.pendingReadiness;
        if (!request) return;
        if (request.uid !== this.app.playerId || request.cycleId !== this.state.registrationCycleId
            || player?.entryId !== request.entryId) {
            this.pendingReadiness = false;
        } else if (this.readinessCore().isReady(player)) {
            this.pendingReadiness = false;
            if (request.notice) this.acknowledgeTournamentNotice(request.notice);
            if (!document.getElementById('tournament-screen')?.classList.contains('active')
                || (this.state.status === 'active' && this.readinessCore().hasDetailedReceipts(this.state.tournamentNumber))) {
                this.showReadinessReceipt('tourney_readiness_saved');
            }
        }
    }

    scheduleReadinessNoticeCheck() {
        if (!this.readinessNotices?.length || this.readinessNoticeTimer) return;
        this.readinessNoticeTimer = setTimeout(() => {
            this.readinessNoticeTimer = null;
            this.maybeShowReadinessNotice();
        }, 1000);
    }

    async maybeShowReadinessNotice(notice = null) {
        const matchNotices = window.tournamentNotificationsCore;
        const isMatchNotice = item => matchNotices?.isMatchNotice(item);
        this.readinessNotices = (this.readinessNotices || []).filter(item => item.recipientUid === this.app.playerId
            && !localStorage.getItem('yamb_tourney_notice_' + item.noticeId)
            && (!isMatchNotice(item) || !this.readinessTimeBase || matchNotices.isCurrent(this.state, item, this.tournamentNow())));
        if (isMatchNotice(notice) && (notice.recipientUid !== this.app.playerId
            || (this.readinessTimeBase && !matchNotices.isCurrent(this.state, notice, this.tournamentNow())))) return;
        if (notice?.recipientUid && notice.recipientUid !== this.app.playerId) return;
        if (notice && localStorage.getItem('yamb_tourney_notice_' + notice.noticeId)) return;
        if (notice && !this.readinessNotices.some(item => item.noticeId === notice.noticeId)) {
            this.readinessNotices.push({ ...notice, recipientUid: this.app.playerId });
        }
        if (!this.app?.modal || this.readinessPromptOpen || this.reminderInFlight || this.registrationRulesPromptOpen
            || this.app.gameActive || document.hidden || this.pendingNoticeNavigation
            || document.getElementById('waiting-screen')?.classList.contains('active')
            || document.getElementById('game-scene')?.classList.contains('active')) {
            this.scheduleReadinessNoticeCheck();
            return;
        }
        const overlay = document.getElementById('custom-modal-overlay');
        if (overlay?.style.display === 'flex' || overlay?.classList.contains('active')) {
            this.scheduleReadinessNoticeCheck();
            return;
        }
        const player = this.myReadinessPlayer();
        const pending = this.isReadinessPrestart() && this.state.readiness && player
            && !this.readinessCore().isReady(player) && this.tournamentNow() < player.readyDeadlineAt;
        let next = this.readinessNotices.find(item => !isMatchNotice(item) || this.readinessTimeBase);
        if (!next && pending) {
            next = { noticeId: player.entryId + ':readiness_requested', kind: 'readiness_requested',
                recipientUid: this.app.playerId,
                cycleId: this.state.registrationCycleId, entryId: player.entryId };
            if (localStorage.getItem('yamb_tourney_notice_' + next.noticeId)) return;
        }
        if (!next) {
            this.scheduleReadinessNoticeCheck();
            return;
        }
        const isConfirmation = ['readiness_requested', 'readiness_halfway', 'readiness_last_call'].includes(next.kind);
        if (isConfirmation && (this.pendingReadiness || !this.app.socket?.connected)) return;
        if (isConfirmation && (!pending || next.entryId !== player.entryId
            || next.cycleId !== this.state.registrationCycleId)) {
            this.readinessNotices = this.readinessNotices.filter(item => item.noticeId !== next.noticeId);
            return;
        }
        this.readinessPromptOpen = true;
        try {
            if (isMatchNotice(next)) {
                const copy = matchNotices.copy(next, localStorage.getItem('yamb_lang'));
                if (copy) {
                    const open = await this.app.modal.confirm(this.escape(copy.body), {
                        title: copy.title, okText: this.tr('push_open', 'Otvori'),
                        cancelText: this.tr('push_later', 'Kasnije'), contextClass: 'tournament'
                    });
                    if (open && matchNotices.isCurrent(this.state, next, this.tournamentNow())) this.openTournamentNotice(next);
                }
            } else if (window.tournamentReliabilityCore?.isNotice(next)) {
                const copy = window.tournamentReliabilityCore.copy(next, localStorage.getItem('yamb_lang'));
                await this.app.modal.alert(this.escape(copy.body), copy.title, { contextClass: 'tournament' });
                this.requestTournamentReliability();
            } else if (isConfirmation) {
                const message = this.tr('tourney_readiness_prompt',
                    'Potvrdite spremnost do {0} (Beograd). Bez potvrde mesto se oslobađa uz pun povraćaj kotizacije.')
                    .replace('{0}', this.readinessDeadline(player.readyDeadlineAt));
                const accepted = await this.app.modal.confirm(this.escape(message), {
                    title: this.tr('tourney_readiness_title', 'POTVRDA SPREMNOSTI'),
                    okText: this.tr('tourney_readiness_confirm', 'POTVRĐUJEM UČEŠĆE'),
                    cancelText: this.tr('tourney_readiness_later', 'KASNIJE'), contextClass: 'tournament'
                });
                if (accepted && next.recipientUid === this.app.playerId) {
                    this.confirmReadiness(next);
                    return;
                }
            } else {
                const why = this.readinessCore()?.refundExplanation(next, localStorage.getItem('yamb_lang'));
                const refund = why ? why + ' ' + tt('tourney_readiness_refund_balance') : this.tr('tourney_readiness_refund_recorded',
                    'Prijava je zatvorena bez kazne. Povraćaj kotizacije je evidentiran. Ako ste na limitu dukata, ostatak se vraća čim ima prostora.');
                await this.app.modal.alert(this.escape(refund),
                this.tr('tourney_readiness_refund_title', 'POVRAĆAJ KOTIZACIJE'), { contextClass: 'tournament' });
            }
            this.acknowledgeTournamentNotice(next);
        } finally {
            this.readinessPromptOpen = false;
            this.scheduleReadinessNoticeCheck();
        }
    }

    acknowledgeTournamentNotice(notice) {
        if (notice.recipientUid !== this.app.playerId) return;
        const key = 'yamb_tourney_notice_' + notice.noticeId;
        if (!localStorage.getItem(key)) {
            localStorage.setItem(key, '1');
            this.app.socket?.emit('tourney_notice_read', { noticeId: notice.noticeId });
        }
        this.readinessNotices = (this.readinessNotices || []).filter(item => item.noticeId !== notice.noticeId);
    }

    openTournamentNotice(notice) {
        if (!notice?.noticeId || notice.recipientUid !== this.app.playerId || this.app.gameActive
            || document.getElementById('waiting-screen')?.classList.contains('active')) return;
        const nav = { notice, until: Date.now() + 15000 };
        this.pendingNoticeNavigation = nav;
        if (!this.app.socket) this.app.initSocketConnection?.();
        const socket = this.app.socket;
        if (socket?.connected) socket.emit('tourney_get_state');
        else socket?.once('connect', () => {
            if (this.pendingNoticeNavigation === nav) socket.emit('tourney_get_state');
        });
        setTimeout(() => {
            if (this.pendingNoticeNavigation !== nav) return;
            this.pendingNoticeNavigation = null;
            this.maybeShowReadinessNotice();
        }, 15000);
    }

    applyTournamentNoticeNavigation() {
        const nav = this.pendingNoticeNavigation;
        if (!nav) return;
        this.pendingNoticeNavigation = null;
        const { notice } = nav;
        if (Date.now() >= nav.until || notice.recipientUid !== this.app.playerId || this.app.gameActive
            || document.getElementById('waiting-screen')?.classList.contains('active')) return;
        if (notice.scheduleId) {
            const index = Number(notice.index);
            if (!window.tournamentNotificationsCore?.isCurrent(this.state, { ...notice, index,
                expiresAt: Number(notice.expiresAt) }, this.tournamentNow())) return;
            this.activeTab = 'bracket';
            this.open({ skipIntro: true });
            this.openMatchModal(notice.round, index);
        } else {
            if (['readiness_requested', 'readiness_halfway', 'readiness_last_call'].includes(notice.kind)) {
                const player = this.myReadinessPlayer();
                if (notice.cycleId !== this.state.registrationCycleId || player?.entryId !== notice.entryId
                    || !this.isReadinessPrestart() || this.readinessCore().isReady(player)
                    || this.tournamentNow() >= player.readyDeadlineAt) return;
            }
            this.activeTab = 'info';
            this.open({ skipIntro: true });
            if (['readiness_requested', 'readiness_halfway', 'readiness_last_call'].includes(notice.kind)) return;
        }
        this.acknowledgeTournamentNotice(notice);
    }

    // --- NOVA BULLETPROOF FUNKCIJA ZA INDEKS MOĆI (AŽURIRANA ZA CENTRALNU BAZU) ---
    calculateMyPI() {
        // Pokušaj 1: Direktno preko app funkcija ako su već učitane i spremne
        if (this.app && typeof this.app.calculatePowerIndex === 'function' && typeof this.app.getFullLocalStats === 'function') {
            const stats = this.app.getFullLocalStats();
            if (stats && Object.keys(stats).length > 0 && stats.games > 0) {
                return this.app.calculatePowerIndex(stats).toString();
            }
        }

        if (!window.powerIndexCore) return '0';

        // Pokušaj 2: Čupanje direktno iz baze (localStorage) - SADA IZ CENTRALNOG yamb_stats JSON-a
        let s = JSON.parse(localStorage.getItem('yamb_stats') || '{}');

        // Fallback na statsManager u slučaju da su se ključevi drugačije sačuvali u memoriji
        if (window.statsManager && window.statsManager.stats) {
            let sm = window.statsManager.stats;
            s = {
                ...sm,
                ...s,
                games: s.games || s.totalGames || sm.games || sm.totalGames
            };
        }

        s.h2hStats = JSON.parse(localStorage.getItem('yamb_h2h_stats') || '{}');

        // Kvartalna liga bodovi
        let leaguePts;
        if (window.kvartalnaLiga && typeof window.kvartalnaLiga.getScores === 'function') {
            let ls = window.kvartalnaLiga.getScores();
            leaguePts = typeof window.powerIndexCore.calculateLeaguePowerPoints === 'function'
                ? window.powerIndexCore.calculateLeaguePowerPoints(ls)
                : ((parseInt(ls.baselineScore, 10) || 0) + (parseInt(ls.quarterlyScore, 10) || 0));
        }

        let unlocked = s.unlockedTrophies || [];
        if (!unlocked || unlocked.length === 0) {
            if (window.statsManager && window.statsManager.stats && window.statsManager.stats.unlockedTrophies) {
                unlocked = window.statsManager.stats.unlockedTrophies;
            }
        }
        s.unlockedTrophies = unlocked;

        return window.powerIndexCore.calculatePowerIndex(s, { leaguePts }).toString();
    }

    // --- NOVA FUNKCIJA: LOGIKA ZA PAMETNI BEDŽ TURNIRA ---
    updateTourneyBadge() {
        const badge = document.getElementById('tourney-status-badge');
        if (!badge) return;

        const hideBadge = () => {
            badge.style.display = 'none';
            badge.classList.remove('tourney-badge-pulse');
            badge.removeAttribute('title');
            badge.removeAttribute('aria-label');
        };

        const showBadge = (color, glow, pulse, label) => {
            badge.style.display = 'block';
            badge.style.background = color;
            badge.style.boxShadow = glow || 'none';
            badge.title = label;
            badge.setAttribute('aria-label', label);
            badge.classList.toggle('tourney-badge-pulse', Boolean(pulse));
        };

        if (!this.app || !this.app.playerId) {
            hideBadge();
            return;
        }

        const myId = this.app.playerId;
        const status = this.state.status;

        if (this.isReadinessPrestart() && this.state.readiness) {
            const player = this.myReadinessPlayer();
            if (player && !this.readinessCore().isReady(player)) {
                showBadge('var(--success)', '0 0 8px var(--success)', true,
                    this.tr('tourney_readiness_action', 'Potvrdite spremnost za turnir'));
            } else if (player) {
                showBadge('var(--text-muted)', 'none', false,
                    this.readinessCore().canJoinAndStart(this.state, this.tournamentNow())
                        ? tt('tourney_final_seat_wait') : this.tr('tourney_readiness_waiting', 'Čekamo potvrde ostalih igrača'));
            } else if (this.canJoinReadiness()) {
                showBadge('var(--success)', 'none', false, this.tr('tourney_badge_open', 'Turnir prima prijave'));
            } else hideBadge();
            return;
        }

        // 1. Faza prijave: Prikazujemo narandžasto (ako već nismo prijavljeni)
        if (status === 'registration') {
            const isRegistered = this.state.players.some(p => p.id === myId);
            if (!isRegistered) {
                showBadge('#ff9800', '0 0 5px #ff9800', false, this.tr('tourney_badge_open', 'Turnir prima prijave'));
            } else {
                // Ako je prijavljen, sakrijemo dok ne počne
                hideBadge();
            }
            return;
        }

        // 2. Faza aktivnog turnira: Proveravamo da li igrač ima neku akciju
        if (status === 'active' && this.state.bracket) {
            let hasActionNow = false;
            let stillInTournament = false;
            let eliminated = false;

            // Prolazimo kroz ceo kostur da vidimo stanje igrača
            ['qf', 'sf', 'f'].forEach(round => {
                if (this.state.bracket[round]) {
                    this.state.bracket[round].forEach(match => {
                        if (match && ((match.p1 && match.p1.id === myId) || (match.p2 && match.p2.id === myId))) {
                            if (['double_dq', 'void'].includes(match.review?.kind)) {
                                eliminated = true;
                                return;
                            }
                            if (match.winnerId) {
                                if (match.winnerId === myId) {
                                    stillInTournament = true;
                                } else {
                                    eliminated = true;
                                }
                                return;
                            }

                            stillInTournament = true;
                            const schedule = match.scheduling;
                            if (schedule) {
                                const now = this.tournamentNow();
                                if (now < schedule.deadlineAt && (schedule.accepted || !schedule.pending
                                    || now >= schedule.pending.replyDueAt || schedule.pending.by !== myId)) hasActionNow = true;
                            } else {
                                if (match.p1 && match.p2 && (match.timeAccepted || !match.proposedTime || match.proposedById !== myId)) {
                                    hasActionNow = true;
                                }
                            }
                        }
                    });
                }
            });

            if (eliminated) {
                hideBadge();
            } else if (hasActionNow) {
                showBadge(
                    'var(--success)',
                    '0 0 8px var(--success)',
                    true,
                    this.tr('tourney_badge_action', 'Turnirski mec ceka vasu akciju')
                );
            } else if (stillInTournament) {
                showBadge('#aaaaaa', 'none', false, this.tr('tourney_badge_waiting', 'U turniru ste i cekate druge'));
            } else {
                // Ispao iz turnira
                hideBadge();
            }
            return;
        }

        // 3. Turnir završen ili nepoznat status
        hideBadge();
    }

    findMyActiveMatch(state = this.state) {
        if (!this.app || !this.app.playerId || !state || state.status !== 'active' || !state.bracket) return null;

        const myId = this.app.playerId;
        const rounds = ['qf', 'sf', 'f'];

        for (const round of rounds) {
            const matches = Array.isArray(state.bracket[round]) ? state.bracket[round] : [];
            for (let index = 0; index < matches.length; index++) {
                const match = matches[index];
                if (!match || !match.p1 || !match.p2 || match.winnerId) continue;

                const isP1 = match.p1.id === myId;
                const isP2 = match.p2.id === myId;
                if (!isP1 && !isP2) continue;

                const opponent = isP1 ? match.p2 : match.p1;
                if (!opponent || !opponent.id) continue;

                return { round, index, match, opponent };
            }
        }

        return null;
    }

    getTournamentReminderKey(info) {
        if (!info || !info.match) return '';
        const match = info.match;
        const proposedPart = match.proposedTime || 'no-time';
        const acceptedPart = match.timeAccepted ? 'accepted' : 'pending';
        return [
            this.app && this.app.playerId ? this.app.playerId : 'player',
            this.state.status,
            info.round,
            info.index,
            proposedPart,
            acceptedPart,
            match.scheduling?.id || '',
            match.scheduling?.revision || 0
        ].join('|');
    }

    maybeShowTournamentReminder(state = this.state) {
        if (!this.app || !this.app.modal || this.reminderInFlight) return;
        if (window.tournamentNotificationsCore?.isManaged(state)) return;
        if (document.getElementById('tournament-screen')?.classList.contains('active')) return;
        if (document.getElementById('game-scene')?.classList.contains('active')) return;
        if (this.app.gameActive) return;

        const info = this.findMyActiveMatch(state);
        if (!info) return;
        if (info.match.scheduling && (this.tournamentNow() >= info.match.scheduling.deadlineAt
            || (!info.match.scheduling.accepted && info.match.scheduling.pending?.replyDueAt <= this.tournamentNow()))) return;

        const key = this.getTournamentReminderKey(info);
        if (!key) return;

        const reminderCooldownMs = 6 * 60 * 60 * 1000;
        let reminderState = null;
        try {
            reminderState = JSON.parse(localStorage.getItem('yamb_tourney_reminder_seen') || 'null');
        } catch (err) {
            reminderState = null;
        }

        if (
            reminderState &&
            reminderState.key === key &&
            Date.now() - Number(reminderState.time || 0) < reminderCooldownMs
        ) {
            return;
        }

        localStorage.setItem('yamb_tourney_reminder_seen', JSON.stringify({ key, time: Date.now() }));
        this.reminderInFlight = true;

        const opponentName = this.escape(info.opponent.name || 'Protivnik');
        let msg;

        if (info.match.scheduling?.pending && info.match.scheduling.pending.replyDueAt > this.tournamentNow()
            && info.match.scheduling.pending.by !== this.app.playerId) {
            msg = `${this.tr('tourney_reminder_pending_accept', 'Protivnik je predložio termin za turnirski meč.')}<br><br><strong>${opponentName}</strong><br>${this.readinessDeadline(info.match.scheduling.pending.at)}`;
        } else if (info.match.timeAccepted) {
            msg = `${this.tr('tourney_reminder_ready', 'Vaš turnirski meč je dogovoren.')}<br><br><strong>${opponentName}</strong><br>${this.formatDate(info.match.time || info.match.proposedTime)}<br><br>${this.tr('tourney_reminder_open', 'Otvorite turnir da pokrenete meč.')}`;
        } else if (info.match.proposedTime && info.match.proposedById !== this.app.playerId) {
            msg = `${this.tr('tourney_reminder_pending_accept', 'Protivnik je predložio termin za turnirski meč.')}<br><br><strong>${opponentName}</strong><br>${this.formatDate(info.match.proposedTime)}<br><br>${this.tr('tourney_reminder_open_accept', 'Otvorite turnir da prihvatite ili predložite drugo vreme.')}`;
        } else if (info.match.proposedTime) {
            msg = `${this.tr('tourney_reminder_waiting', 'Prijavljeni ste za turnir i čekate odgovor protivnika.')}<br><br><strong>${opponentName}</strong><br>${this.formatDate(info.match.proposedTime)}<br><br>${this.tr('tourney_reminder_open_change', 'Možete otvoriti turnir i promeniti predlog termina.')}`;
        } else {
            msg = `${this.tr('tourney_reminder_schedule', 'Prijavljeni ste za turnir. Vaš meč čeka zakazivanje.')}<br><br><strong>${opponentName}</strong><br><br>${this.tr('tourney_reminder_open_schedule', 'Otvorite turnir i zakažite termin sa ovim igračem.')}`;
        }

        this.app.modal.confirm(msg).then(open => {
            this.reminderInFlight = false;
            if (!open) return;
            this.openMatchFromReminder(info.round, info.index);
        });
    }

    openMatchFromReminder(round, index) {
        this.activeTab = 'bracket';
        this.open({ skipIntro: true });

        setTimeout(() => {
            const freshInfo = this.findMyActiveMatch();
            const targetRound = freshInfo ? freshInfo.round : round;
            const targetIndex = freshInfo ? freshInfo.index : index;
            this.openMatchModal(targetRound, targetIndex);
        }, 250);
    }

    setupSocketListeners() {
        if(this.app && !this.app.socket) {
            this.app.initSocketConnection();
        }

        setTimeout(() => {
            if(this.app && this.app.socket) {

                // >>> DODATA LINIJA KODA <<<
                // Odmah po uspostavljanju konekcije tražimo stanje da bismo ažurirali bedž
                this.app.socket.emit('tourney_get_state', this.tournamentProtocolFields());

                this.app.socket.on('tourney_state_update', (newState) => {
                    if (newState.registrationCycleId && newState.registrationCycleId === this.state.registrationCycleId
                        && newState.readinessRevision < this.state.readinessRevision) return;
                    const oldStatus = this.state.status;
                    this.state = newState;
                    this.requestTournamentReliability();
                    if (Number.isFinite(newState.serverTime)) {
                        this.readinessTimeBase = { server: newState.serverTime, local: performance.now() };
                    }
                    const readinessPlayer = this.myReadinessPlayer();
                    if (readinessPlayer || !this.isReadinessPrestart()) this.pendingRegistration = false;
                    if (!readinessPlayer) this.pendingUnregister = false;
                    this.reconcileReadinessRequest(readinessPlayer);
                    this.updateReadinessClock();

                    // --- POZIV NOVE FUNKCIJE ZA BEDŽ ---
                    this.updateTourneyBadge();

                    if (this.app && this.app.playerId) {
                        const myId = this.app.playerId;
                        const myPi = this.calculateMyPI(); // ⚡ Izračunaj trenutni PI

                        // --- NOVA LOGIKA ZA AUTO-SINHRONIZACIJU PI ---
                        let needsUpdate = false;

                        // Provera u listi za registraciju
                        let myServerPlayer = newState.players && newState.players.find(p => p.id === myId);
                        if (myServerPlayer && myServerPlayer.pi !== myPi) {
                            needsUpdate = true;
                        }

                        // Provera u kosturu (bracket)
                        if (newState.status !== 'registration' && newState.bracket) {
                            ['qf', 'sf', 'f'].forEach(round => {
                                if (newState.bracket[round]) {
                                    newState.bracket[round].forEach(match => {
                                        if (match) {
                                            if (match.p1 && match.p1.id === myId && match.p1.pi !== myPi) needsUpdate = true;
                                            if (match.p2 && match.p2.id === myId && match.p2.pi !== myPi) needsUpdate = true;
                                        }
                                    });
                                }
                            });
                        }

                        // Ako server ima staru vrednost, ispaljujemo update
                        if (needsUpdate && !this.isReadinessPrestart()) {
                            this.app.socket.emit('tourney_update_pi', { id: myId, pi: myPi });
                        }
                        // ---------------------------------------------

                        const isRegisteredServer = newState.players && newState.players.some(p => p.id === myId);

                        const storageKey = 'yamb_tourney_reg_' + myId;
                        const localRegTime = localStorage.getItem(storageKey);

                        if ((newState.status === 'registration' || this.isReadinessPrestart()) && localRegTime && !isRegisteredServer) {
                            localStorage.removeItem(storageKey);
                            if (this.hasReadinessPolicy()) {
                                localStorage.removeItem('yamb_tourney_entry_' + myId + '_' + newState.registrationCycleId);
                            }
                        }

                        if (newState.status !== 'registration' && newState.bracket && newState.bracket.f && newState.bracket.f[0] && newState.bracket.f[0].winnerId) {
                            localStorage.removeItem(storageKey);
                        }
                    }

                    if (this.isReadinessPrestart() && newState.readiness) {
                        this.activeTab = 'info';
                    }
                    else if (['registration', 'confirmation'].includes(oldStatus) && newState.status === 'active') {
                        this.activeTab = 'bracket';
                    }
                    else if (oldStatus !== 'registration' && newState.status === 'registration') {
                        this.activeTab = 'info';
                    }

                    this.applyTournamentNoticeNavigation();
                    this.maybeShowTournamentReminder(newState);
                    this.maybeShowReadinessNotice();

                    this.refreshManagedMatchModal();

                    if(document.getElementById('tournament-screen').classList.contains('active')) {
                        this.render();
                    }
                });

                this.app.socket.on('tourney_readiness_result', (result = {}) => {
                    const request = this.pendingReadiness;
                    if (!request || (result.entryId && result.entryId !== request.entryId)
                        || (result.cycleId && result.cycleId !== request.cycleId)) return;
                    if (!result.ok) {
                        this.pendingReadiness = false;
                        this.app.modal.alert(this.serverMessage(result.reason, tt('err_server_conn')), tt('warning_title'));
                    }
                    if (document.getElementById('tournament-screen')?.classList.contains('active')) this.render();
                });
                this.app.socket.on('tourney_schedule_result', (result = {}) => {
                    this.pendingSchedulingAction = null;
                    if (!result.ok) this.app.modal.alert(this.serverMessage(result.reason, tt('err_server_conn')), tt('warning_title'), { contextClass: 'tournament' });
                });
                this.app.socket.on('tourney_reliability_status', status => {
                    if (status?.recipientUid !== this.app.playerId || status.cycleId !== this.state.registrationCycleId) return;
                    this.tournamentReliabilityStatus = status;
                    if (this.isReadinessPrestart() && document.getElementById('tournament-screen')?.classList.contains('active')) this.render();
                });
                this.app.socket.on('tourney_notices', (notices = []) => {
                    if (!Array.isArray(notices)) return;
                    for (const notice of notices) this.maybeShowReadinessNotice(notice);
                });
                this.app.socket.on('tourney_notice', notice => this.maybeShowReadinessNotice(notice));
                this.app.socket.on('sync_local_stats', () => {
                    this.app.socket.emit('tourney_get_notices', this.tournamentProtocolFields());
                    this.requestTournamentReliability();
                });
                this.app.socket.on('disconnect', () => {
                    const refreshReceipt = this.pendingReadiness && this.readinessCore()?.hasDetailedReceipts(this.state.tournamentNumber);
                    this.pendingRegistration = false;
                    this.pendingUnregister = false;
                    this.pendingReadiness = false;
                    if (refreshReceipt && document.getElementById('tournament-screen')?.classList.contains('active')) this.render();
                    this.pendingSchedulingAction = null;
                    this.tournamentReliabilityRequest = null;
                    if (this.tournamentAttendance) {
                        this.tournamentAttendance.begin = true;
                        this.updateTournamentAttendanceStatus();
                    }
                });

                this.app.socket.on('tourney_register_result', (result = {}) => {
                    this.pendingRegistration = false;
                    if (result.reason === 'tourney_readiness_stale') {
                        localStorage.removeItem('yamb_tourney_entry_' + this.app.playerId + '_' + this.state.registrationCycleId);
                    }

                    if (result.ok) {
                        if (this.app && this.app.playerId) {
                            localStorage.setItem('yamb_tourney_reg_' + this.app.playerId, Date.now().toString());
                        }
                    } else if (this.app && this.app.modal) {
                        this.app.modal.alert(
                            this.serverMessage(result.reason, tt('err_server_conn') || 'Greška pri konekciji sa serverom.'),
                            tt('warning_title') || 'UPOZORENJE'
                        );
                    }

                    if(document.getElementById('tournament-screen').classList.contains('active')) {
                        this.render();
                    }
                });

                this.app.socket.on('tourney_unregister_result', (result = {}) => {
                    this.pendingUnregister = false;

                    if (result.ok) {
                        if (this.app && this.app.playerId) {
                            localStorage.removeItem('yamb_tourney_reg_' + this.app.playerId);
                            if (this.hasReadinessPolicy()) {
                                localStorage.removeItem('yamb_tourney_entry_' + this.app.playerId + '_' + this.state.registrationCycleId);
                            }
                        }
                        if (this.pendingWithdrawNoticeId) {
                            localStorage.setItem('yamb_tourney_notice_' + this.pendingWithdrawNoticeId, '1');
                            this.app.socket.emit('tourney_notice_read', { noticeId: this.pendingWithdrawNoticeId });
                            this.pendingWithdrawNoticeId = null;
                        }

                        if (!result.alreadyUnregistered && this.app && this.app.modal) {
                            this.app.modal.alert(
                                result.refundRecorded
                                    ? this.tr('tourney_readiness_refund_recorded', 'Povraćaj kotizacije je evidentiran.')
                                    : (tt('tourney_unregistered_success') || `Uspešno ste se odjavili. Vraćeno Vam je ${TOURNEY_ENTRY_FEE} ${dukatIconHtml()}.`),
                                tt('modal_title_info') || "INFO"
                            );
                        }
                    } else if (this.app && this.app.modal) {
                        this.app.modal.alert(
                            this.serverMessage(result.reason, tt('err_server_conn') || 'Greška pri konekciji sa serverom.'),
                            tt('warning_title') || 'UPOZORENJE'
                        );
                    }

                    if(document.getElementById('tournament-screen').classList.contains('active')) {
                        this.render();
                    }
                });

                this.app.socket.on('tourney_stats_data', (data) => {
                    this.tourneyLeaderboard = Array.isArray(data) ? data : [];
                    this.tourneyLeaderboardLoaded = true;
                    this.renderEasterIntroChampions();
                    if(document.getElementById('tournament-screen').classList.contains('active')) {
                        this.render();
                    }
                });

                const showTourneyDuelNotice = (message, title = tt('tourney_match_title') || 'TURNIRSKI MEČ') => {
                    if (typeof window.showNotification === 'function') {
                        window.showNotification(title, message);
                    } else if (this.app && this.app.modal) {
                        this.app.modal.alert(message, title);
                    }
                };

                this.app.socket.off('tourney_duel_ready');
                this.app.socket.off('tourney_duel_pending');
                this.app.socket.off('tourney_duel_declined');
                this.app.socket.off('tourney_duel_busy');
                this.app.socket.off('tourney_duel_expired');
                this.app.socket.off('tourney_join_allowed');

                this.app.socket.on('tourney_duel_ready', (data) => {
                    const myId = this.app.playerId;
                    if (data.targetId === myId) {
                        const sendResponse = (payload = {}) => {
                            if (!this.app.socket || !this.app.socket.connected) return;
                            this.app.socket.emit('tourney_duel_response', {
                                matchRoomId: data.matchRoomId,
                                ...payload, ...this.tournamentProtocolFields()
                            });
                        };

                        if (this.app.isDoNotDisturbActive && this.app.isDoNotDisturbActive()) {
                            sendResponse({ accepted: false, busy: true });
                            return;
                        }

                        const opponentName = this.escape(data.opponentName || 'Protivnik');
                        let msg = tt('tourney_opponent_ready');
                        if (msg !== 'tourney_opponent_ready') {
                            msg = msg.replace('{0}', opponentName);
                        } else {
                            msg = `${opponentName} je pokrenuo vaš turnirski meč. Da li ulazite?`;
                        }

                        this.app.modal.confirm(msg).then(acc => {
                            if (acc && data.expiresAt && this.tournamentNow() >= data.expiresAt) {
                                showTourneyDuelNotice(tt('room_invite_expired_self') || 'Istekao je rok za odgovor na pozivnicu.');
                                sendResponse({ accepted: false });
                                return;
                            }
                            sendResponse({ accepted: !!acc });
                        });
                    }
                });

                this.app.socket.on('tourney_duel_pending', (data = {}) => {
                    const opponentName = this.escape(data.opponentName || tt('player_guest') || 'Igrač');
                    const msg = (tt('tourney_duel_pending_notice') || 'Poziv za turnirski meč je poslat igraču {0}. Čekamo odgovor...').replace('{0}', opponentName);
                    showTourneyDuelNotice(msg);
                });

                this.app.socket.on('tourney_duel_declined', (data = {}) => {
                    const opponentName = this.escape(data.opponentName || tt('player_guest') || 'Igrač');
                    const msg = (tt('tourney_duel_declined_notice') || '{0} je odbio turnirski meč. Dogovorite novi trenutak i pokušajte ponovo.').replace('{0}', opponentName);
                    showTourneyDuelNotice(msg);
                });

                this.app.socket.on('tourney_duel_busy', (data = {}) => {
                    const opponentName = this.escape(data.opponentName || tt('player_guest') || 'Igrač');
                    const msg = (tt('tourney_duel_busy_notice') || '{0} je trenutno zauzet. Pokušajte ponovo kasnije.').replace('{0}', opponentName);
                    showTourneyDuelNotice(msg);
                });

                this.app.socket.on('tourney_duel_expired', (data = {}) => {
                    if (data.silent) return;
                    if (data.reason === 'tourney_schedule_stale') {
                        if (this.managedJoinRoomId !== data.matchRoomId) return;
                        this.managedJoinRoomId = null;
                        if (!this.app.gameActive && document.getElementById('waiting-screen')?.classList.contains('active')) {
                            this.app.cancelOnline({ closedRoom: true });
                            this.openScreen();
                        }
                        showTourneyDuelNotice(tt(data.reason));
                        return;
                    }
                    const opponentName = this.escape(data.opponentName || tt('player_guest') || 'Igrač');
                    const msg = (tt('tourney_duel_expired_notice') || '{0} nije odgovorio na vreme. Meč nije pokrenut.').replace('{0}', opponentName);
                    showTourneyDuelNotice(msg);
                });

                this.app.socket.on('tourney_join_allowed', (matchRoomId) => {
                    if (window.tournamentSchedulingCore?.isManaged(this.state)) this.managedJoinRoomId = matchRoomId;
                    this.app.joinPrivateGame(this.app.playerName, matchRoomId);
                });
            }
        }, 1000);
    }

    open(options = {}) {
        const skipIntro = Boolean(options.skipIntro);
        if (this.app && typeof this.app.reportMonitorRoomVisit === 'function') this.app.reportMonitorRoomVisit('tournament');
        if (this.app && typeof this.app.prepareThemeRoomAssets === 'function') this.app.prepareThemeRoomAssets('tournament');
        const tournamentScreen = document.getElementById('tournament-screen');
        const alreadyOpen = tournamentScreen?.classList.contains('active');

        if (!skipIntro && !alreadyOpen) {
            if (this.isIntroPlaying) return;
            this.playIntro(() => this.openScreen());
            return;
        }

        this.openScreen();
    }

    playIntro(onComplete) {
        const overlay = document.getElementById('tournament-intro');
        const title = overlay?.querySelector('.tournament-intro-title');

        if (!overlay) {
            onComplete();
            return;
        }

        this.isIntroPlaying = true;
        this.applyIntroTheme(overlay);
        if (title) {
            title.replaceChildren();
            title.setAttribute('aria-hidden', 'true');
        }
        const champions = overlay.querySelector('.tournament-intro-champions');
        if (champions) {
            champions.replaceChildren();
            champions.setAttribute('aria-hidden', 'true');
        }
        overlay.classList.remove('hidden');
        overlay.setAttribute('aria-hidden', 'false');

        let completed = false;
        const openBehindOverlayAt = window.ROOM_INTRO_TIMING?.openAtMs ?? 2400;
        const introDuration = window.ROOM_INTRO_TIMING?.durationMs ?? 3200;

        setTimeout(() => {
            if (completed) return;
            completed = true;
            onComplete();
        }, openBehindOverlayAt);

        setTimeout(() => {
            if (!completed) {
                completed = true;
                onComplete();
            }
            overlay.classList.add('hidden');
            overlay.setAttribute('aria-hidden', 'true');
            this.isIntroPlaying = false;
        }, introDuration);
    }

    applyIntroTheme(overlay) {
        const knownThemes = ['dark', 'light', 'medium', 'winter', 'neon', 'amethyst', 'easter', 'desert', 'moon', 'severna'];
        const activeTheme = localStorage.getItem('yamb_theme') || 'dark';
        const introTheme = knownThemes.includes(activeTheme) ? activeTheme : 'dark';

        knownThemes.forEach(theme => overlay.classList.remove(`theme-${theme}`));
        overlay.classList.add(`theme-${introTheme}`);
    }

    setIntroTitle(title) {
        if (!title) return;
        title.textContent = this.tr('tourney_intro_title', 'TURNIR');
    }

    setEasterIntroTitle(container, label) {
        if (!container) return;
        container.textContent = '';
        Array.from(String(label || '').toUpperCase()).forEach((character, index) => {
            const span = document.createElement('span');
            span.className = character === ' '
                ? 'easter-room-intro-wave-space'
                : 'easter-room-intro-wave-letter';
            span.style.setProperty('--wave-index', index);
            span.textContent = character === ' ' ? '\u00a0' : character;
            container.appendChild(span);
        });
    }

    requestTournamentStats() {
        if (this.app?.socket?.connected) {
            this.app.socket.emit('get_tourney_stats');
            return;
        }

        if (this.app && typeof this.app.initSocketConnection === 'function') {
            this.app.initSocketConnection();
            setTimeout(() => {
                if (this.app?.socket?.connected) {
                    this.app.socket.emit('get_tourney_stats');
                }
            }, 500);
        }
    }

    renderEasterIntroChampions() {
        const overlay = document.getElementById('tournament-intro');
        const container = overlay?.querySelector('.tournament-intro-champions');
        if (!container || (
            !overlay.classList.contains('theme-easter')
            && !overlay.classList.contains('theme-desert')
            && !overlay.classList.contains('theme-severna')
            && !overlay.classList.contains('theme-dark')
        )) return;

        const lang = localStorage.getItem('yamb_lang') || 'sr';
        const isEnglish = lang === 'en' || lang === 'en-GB';
        const safeLabel = this.escape(isEnglish ? 'MOST TOURNAMENT WINS' : 'NAJVIŠE OSVOJENIH TURNIRA');

        if (!this.tourneyLeaderboardLoaded) {
            container.innerHTML = `
                <div class="tournament-intro-champions-label">${safeLabel}</div>
                <div class="tournament-intro-champions-state">${this.escape(isEnglish ? 'Loading results…' : 'Učitavanje rezultata…')}</div>
            `;
            return;
        }

        const champions = [...this.tourneyLeaderboard]
            .sort((a, b) => Number(b?.wins || 0) - Number(a?.wins || 0))
            .slice(0, 3);

        if (champions.length === 0) {
            container.innerHTML = `
                <div class="tournament-intro-champions-label">${safeLabel}</div>
                <div class="tournament-intro-champions-state">${this.escape(isEnglish ? 'No tournament winners yet.' : 'Još nema osvajača turnira.')}</div>
            `;
            return;
        }

        const winsLabel = isEnglish ? 'tournament wins' : 'osvojenih turnira';
        container.innerHTML = `
            <div class="tournament-intro-champions-label">${safeLabel}</div>
            <div class="tournament-intro-champions-list">
                ${champions.map((player, index) => {
                    const name = String(player?.playerName || player?.name || this.tr('player_guest', 'Igrač'));
                    const safeName = this.escape(name);
                    const photo = this.playerPhotoUrl({ ...player, name });
                    const wins = Number.isFinite(Number(player?.wins))
                        ? Math.max(0, Math.floor(Number(player.wins)))
                        : 0;
                    const podiumTone = ['gold', 'silver', 'bronze'][index] || 'bronze';
                    const medalSrc = getThemeMedalSource('tournament', podiumTone);
                    return `
                        <div class="tournament-intro-champion-row">
                            <span class="tournament-intro-champion-rank" aria-label="${index + 1}">
                                <img class="tournament-intro-podium-medal-canonical" src="${medalSrc}" loading="lazy" alt="" aria-hidden="true" decoding="async">
                            </span>
                            <img class="tournament-intro-champion-avatar" src="${photo}" alt="" aria-hidden="true" decoding="async">
                            <span class="tournament-intro-champion-name">${safeName}</span>
                            <span class="tournament-intro-champion-wins" aria-label="${this.escapeAttr(`${wins} ${winsLabel}`)}">
                                <img class="tournament-intro-wins-icon-green" data-theme-src="assets/green-soft-clay/canonical/tournament-awards/champion-trophy-v1.png?v=1" loading="lazy" alt="" aria-hidden="true" decoding="async">
                                <strong>${wins}</strong>
                            </span>
                        </div>
                    `;
                }).join('')}
            </div>
        `;
    }

    openScreen() {
        if (this.state.status !== 'registration' && !this.isReadinessPrestart() && this.activeTab === 'info') {
            this.activeTab = 'bracket';
        }

        this.app.navigateTo('tournament-screen');
        if(this.app.socket && this.app.socket.connected) {
            this.app.socket.emit('tourney_get_state', this.tournamentProtocolFields());
            this.app.socket.emit('get_tourney_stats');
        } else {
            this.app.initSocketConnection();
            setTimeout(() => {
                if(this.app.socket) {
                    this.app.socket.emit('tourney_get_state', this.tournamentProtocolFields());
                    this.app.socket.emit('get_tourney_stats');
                }
            }, 500);
        }
        this.render();
    }

    switchTab(tab) {
        this.app.soundMgr.click();
        this.activeTab = tab;
        this.render();
    }

    render() {
        const container = document.getElementById('tourney-content');
        if (!container) return;

        container.style.flex = "1";
        container.style.width = "100%";
        container.style.overflow = "hidden";
        container.style.display = "flex";
        container.style.flexDirection = "column";
        container.style.alignItems = "stretch";

        container.style.height = "";
        container.style.paddingTop = "";
        container.style.paddingBottom = "";

        container.innerHTML = `
            <div class="tourney-tabs" role="tablist" aria-label="${tt('tourney_tabs_aria') || 'Sekcije turnira'}">
                <button class="tourney-tab-btn ${this.activeTab === 'info' ? 'active' : ''}" role="tab" aria-selected="${this.activeTab === 'info'}" aria-label="${tt('tourney_tab_info') || 'Info'}" title="${tt('tourney_tab_info') || 'Info'}" onclick="app.tournamentManager.switchTab('info')">
                    <img class="tourney-tab-green-soft-clay-icon" data-theme-src="assets/green-soft-clay/canonical/tournament-navigation/tab-info-v1.png?v=1" loading="lazy" alt="" aria-hidden="true" decoding="async">
                </button>
                <button class="tourney-tab-btn ${this.activeTab === 'bracket' ? 'active' : ''}" role="tab" aria-selected="${this.activeTab === 'bracket'}" aria-label="${tt('tourney_tab_bracket') || 'Kostur'}" title="${tt('tourney_tab_bracket') || 'Kostur'}" onclick="app.tournamentManager.switchTab('bracket')">
                    <img class="tourney-tab-green-soft-clay-icon" data-theme-src="assets/green-soft-clay/canonical/tournament-navigation/tab-bracket-v1.png?v=1" loading="lazy" alt="" aria-hidden="true" decoding="async">
                </button>
                <button class="tourney-tab-btn ${this.activeTab === 'leaderboard' ? 'active' : ''}" role="tab" aria-selected="${this.activeTab === 'leaderboard'}" aria-label="${tt('tourney_tab_fame') || 'Slavni'}" title="${tt('tourney_tab_fame') || 'Slavni'}" onclick="app.tournamentManager.switchTab('leaderboard')">
                    <img class="tourney-tab-green-soft-clay-icon" data-theme-src="assets/green-soft-clay/canonical/tournament-navigation/tab-hall-of-fame-v1.png?v=1" loading="lazy" alt="" aria-hidden="true" decoding="async">
                </button>
            </div>

            <div id="tourney-tab-content" class="tourney-tab-content"></div>
        `;

        const tabContent = document.getElementById('tourney-tab-content');

        if (this.activeTab === 'bracket' && this.isReadinessPrestart()) {
            tabContent.style.overflowY = 'auto';
            this.renderReadiness(tabContent);
        } else if (this.activeTab === 'bracket') {
            tabContent.classList.add('tourney-tab-content--bracket');
            tabContent.style.overflowY = 'hidden';
            tabContent.style.overflowX = 'hidden';
            this.renderBracket(tabContent);
        } else if (this.activeTab === 'info') {
            tabContent.style.overflowY = 'auto';
            this.renderRegistration(tabContent);
            if (this.state.status === 'active' && this.readinessAttemptStatus(this.myReadinessPlayer()) === 'tourney_readiness_saved') {
                tabContent.insertAdjacentHTML('afterbegin', '<p class="tourney-readiness-summary" role="status">'
                    + this.escape(tt('tourney_readiness_saved')) + '</p>');
            }
        } else if (this.activeTab === 'leaderboard') {
            tabContent.style.overflowY = 'auto';
            tabContent.innerHTML = this.getLeaderboardHTML();
        }
    }

    getLatestChampionship(player) {
        const championships = Array.isArray(player?.championships) ? player.championships : [];
        return this.getSavedChampionships(player)[0] || championships.find(item => item && typeof item === 'object') || null;
    }

    getSavedChampionships(player) {
        const championships = Array.isArray(player?.championships) ? player.championships : [];
        return championships.filter(item => item && typeof item === 'object' && item.bracket);
    }

    getTournamentHistoryEntries() {
        const entries = [];
        const seenTournamentNumbers = new Set();

        (Array.isArray(this.tourneyLeaderboard) ? this.tourneyLeaderboard : []).forEach((player, playerIndex) => {
            this.getSavedChampionships(player).forEach((championship, championshipIndex) => {
                const parsedNumber = Number(championship?.tournamentNumber);
                const tournamentNumber = Number.isFinite(parsedNumber)
                    ? Math.max(1, Math.floor(parsedNumber))
                    : null;
                const historyKey = tournamentNumber === null
                    ? `legacy:${championship?.winnerId || player?.playerId || playerIndex}:${championship?.wonAt || championshipIndex}`
                    : `tournament:${tournamentNumber}`;
                if (seenTournamentNumbers.has(historyKey)) return;
                seenTournamentNumbers.add(historyKey);
                entries.push({ player, playerIndex, championship, championshipIndex, tournamentNumber });
            });
        });

        return entries.sort((a, b) => {
            if (a.tournamentNumber !== null && b.tournamentNumber !== null) {
                return a.tournamentNumber - b.tournamentNumber;
            }
            if (a.tournamentNumber !== null) return -1;
            if (b.tournamentNumber !== null) return 1;
            return new Date(a.championship?.wonAt || 0).getTime() - new Date(b.championship?.wonAt || 0).getTime();
        });
    }

    toRomanNumeral(value) {
        const num = Math.max(1, Math.min(3999, Math.floor(Number(value) || 1)));
        const table = [
            [1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'],
            [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'],
            [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']
        ];
        let remaining = num;
        let result = '';
        table.forEach(([arabic, roman]) => {
            while (remaining >= arabic) {
                result += roman;
                remaining -= arabic;
            }
        });
        return result;
    }

    getTournamentEditionLabel(player, idx) {
        const latest = this.getLatestChampionship(player);
        return this.getChampionshipEditionLabel(latest, idx + 1);
    }

    getChampionshipEditionLabel(championship, fallbackNumber = 1) {
        const number = Number.isFinite(Number(championship?.tournamentNumber))
            ? Math.max(1, Math.floor(Number(championship.tournamentNumber)))
            : Math.max(1, Math.floor(Number(fallbackNumber) || 1));
        return `${this.toRomanNumeral(number)} ${this.tr('tourney_edition_suffix', 'TURNIR')}`;
    }

    getChampionSharePayload(index, championshipIndex = 0) {
        const player = Array.isArray(this.tourneyLeaderboard) ? this.tourneyLeaderboard[index] : null;
        if (!player) return null;

        const savedChampionships = this.getSavedChampionships(player);
        const selectedIndex = Math.max(0, Math.min(savedChampionships.length - 1, Math.floor(Number(championshipIndex) || 0)));
        const championship = savedChampionships[selectedIndex] || this.getLatestChampionship(player) || {};
        const name = String(championship.winnerName || player.playerName || tt('player_guest') || 'Igrač').trim();
        const wins = Number.isFinite(Number(player.wins)) ? Math.max(0, Math.floor(Number(player.wins))) : 0;
        const edition = this.getChampionshipEditionLabel(championship, index + 1);
        const finalScore = this.getChampionshipFinalScore(championship);
        const { runnerUpName, finalDecision } = this.getChampionshipFinalDetails(championship);
        const wonAt = championship.wonAt ? this.formatDate(championship.wonAt) : '';
        const path = this.getChampionPathMatches(championship).map(step => ({
            round: this.getHistoryRoundLabel(step.round),
            opponent: this.getHistoryOpponentName(step.match, championship.winnerId),
            score: this.getMatchResultText(step.match) || '-',
            drawCount: Number(step.match?.drawCount || 0)
        }));

        return {
            name,
            wins,
            edition,
            finalScore,
            runnerUpName,
            finalDecision,
            wonAt,
            path
        };
    }

    async shareChampionCard(index, championshipIndex = 0) {
        const data = this.getChampionSharePayload(index, championshipIndex);
        if (!data) return;

        const shareBtn = document.querySelector(`.tourney-champion-share-btn[data-champion-index="${index}"][data-championship-index="${championshipIndex}"]`);
        const originalHtml = shareBtn ? shareBtn.innerHTML : '';
        if (shareBtn) {
            shareBtn.disabled = true;
            shareBtn.innerHTML = `<span>${this.escape(tt('tourney_share_generating') || 'Priprema...')}</span>`;
        }

        try {
            const blob = await this.createChampionShareImage(data);
            const slug = this.slugifyShareName(data.name || 'champion');
            const filename = `yamb-turnir-${slug}.png`;
            const title = tt('tourney_share_title') || 'Yamb osvajač turnira';
            const text = (tt('tourney_share_text') || 'Moja Yamb kartica osvajača turnira: {0}.').replace('{0}', data.name || 'šampion');
            const isNativeApp = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
            const nativeShare = window.Capacitor?.Plugins?.H2HShare || window.Capacitor?.Plugins?.ShareImage;

            if (nativeShare && typeof nativeShare.shareImage === 'function') {
                const dataUrl = await this.blobToDataUrl(blob);
                await nativeShare.shareImage({
                    dataUrl,
                    filename,
                    title,
                    text,
                    dialogTitle: title
                });
                return;
            }

            if (isNativeApp) {
                await this.app.modal.alert(
                    tt('tourney_share_update_required') || 'Za deljenje slike potrebno je ažurirati aplikaciju na najnoviju verziju.',
                    title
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
                        console.log('Deljenje turnirske kartice nije uspelo:', err);
                    }
                }
            }

            this.downloadBlob(blob, filename);
            await this.app.modal.alert(
                tt('tourney_share_fallback') || 'Deljenje slike nije dostupno na ovom uređaju. PNG kartica je pripremljena za preuzimanje.',
                title
            );
        } catch (err) {
            console.warn('Nije moguće pripremiti turnirsku share karticu:', err);
            await this.app.modal.alert(
                tt('tourney_share_error') || 'Nije moguće pripremiti sliku za deljenje.',
                tt('err_title') || 'GREŠKA'
            );
        } finally {
            if (shareBtn) {
                shareBtn.disabled = false;
                shareBtn.innerHTML = originalHtml;
            }
        }
    }

    async createChampionShareImage(data) {
        const canvas = document.createElement('canvas');
        const width = 1080;
        const height = 1350;
        canvas.width = width;
        canvas.height = height;

        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Canvas nije dostupan');

        const colors = {
            bgTop: '#16231D',
            bgMid: '#15100A',
            bgBottom: '#070A0E',
            card: 'rgba(18, 22, 28, 0.95)',
            line: 'rgba(224, 201, 149, 0.42)',
            text: '#F8EFD6',
            muted: '#B9AE92',
            gold: '#E0C995',
            green: '#4ADE80',
            dark: '#090D11'
        };
        const clean = (value) => String(value ?? '').replace(/<[^>]*>/g, '').trim();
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
        const fitText = (text, x, y, maxWidth, size, minSize, color, weight = 900, align = 'center') => {
            const cleanText = clean(text) || ' ';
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
            const parts = clean(name).split(/\s+/).filter(Boolean);
            if (parts.length >= 2) return `${parts[0][0] || ''}${parts[1][0] || ''}`.toUpperCase();
            return (parts[0] || '?').slice(0, 2).toUpperCase();
        };

        const bg = ctx.createLinearGradient(0, 0, width, height);
        bg.addColorStop(0, colors.bgTop);
        bg.addColorStop(0.52, colors.bgMid);
        bg.addColorStop(1, colors.bgBottom);
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, width, height);

        ctx.globalAlpha = 0.16;
        ctx.beginPath();
        ctx.arc(170, 150, 260, 0, Math.PI * 2);
        ctx.fillStyle = colors.gold;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(910, 1090, 330, 0, Math.PI * 2);
        ctx.fillStyle = colors.green;
        ctx.fill();
        ctx.globalAlpha = 1;

        fillRound(58, 58, width - 116, height - 116, 48, colors.card, colors.line, 3);
        fitText('YAMB OF THE BALKAN', width / 2, 145, 780, 34, 24, colors.gold, 900);
        fitText(clean(tt('tourney_hall_of_fame') || 'OSVAJAČI TURNIRA'), width / 2, 207, 820, 54, 34, colors.text, 900);

        fillRound(405, 255, 270, 270, 135, 'rgba(224,201,149,0.12)', colors.line, 5);
        fitText(initialsFor(data.name), width / 2, 415, 230, 82, 52, colors.gold, 900);
        fitText(data.edition, width / 2, 590, 520, 38, 24, colors.gold, 900);
        fitText(data.name, width / 2, 665, 780, 58, 34, colors.text, 900);

        fillRound(230, 725, 620, 108, 28, 'rgba(224,201,149,0.12)', 'rgba(224,201,149,0.24)', 2);
        fitText(clean(tt('tourney_champion_titles') || 'Osvojeni turniri'), 380, 770, 280, 28, 20, colors.muted, 800);
        fitText(`${data.wins || 0}`, 702, 790, 220, 72, 46, colors.gold, 900);

        const finalLabel = clean(this.getHistoryRoundLabel('f'));
        fitText(`${finalLabel}: ${data.finalScore || '-'}`, width / 2, 910, 760, 42, 28, colors.text, 900);
        const subtitle = data.runnerUpName ? `${clean(tt('tourney_finalist_title'))}: ${data.runnerUpName}` : data.finalDecision;
        if (subtitle) fitText(subtitle, width / 2, 968, 760, 30, 22, colors.muted, 800);

        const rows = Array.isArray(data.path) && data.path.length ? data.path.slice(0, 3) : [];
        const startY = 1040;
        rows.forEach((step, index) => {
            const y = startY + (index * 78);
            fillRound(135, y, width - 270, 58, 18, index % 2 === 0 ? 'rgba(255,255,255,0.055)' : 'rgba(255,255,255,0.03)', 'rgba(255,255,255,0.075)', 1);
            fitText(step.round, 165, y + 38, 230, 24, 18, colors.gold, 900, 'left');
            if (step.opponent) fitText(step.opponent, width / 2, y + 38, 360, 24, 18, colors.text, 800);
            fitText(step.score, width - 165, y + 38, step.opponent ? 160 : 510, 26, 18, colors.gold, 900, 'right');
        });

        if (data.wonAt) {
            fitText(data.wonAt, width / 2, 1300, 760, 26, 18, colors.muted, 800);
        }

        return new Promise((resolve, reject) => {
            canvas.toBlob((blob) => {
                if (blob) resolve(blob);
                else reject(new Error('PNG nije generisan'));
            }, 'image/png', 0.95);
        });
    }

    slugifyShareName(value) {
        return String(value || 'champion')
            .toLowerCase()
            .replace(/[^a-z0-9čćžšđ]+/gi, '-')
            .replace(/^-+|-+$/g, '') || 'champion';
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

    getLeaderboardHTML() {
        const tournamentHistory = this.getTournamentHistoryEntries();
        let leaderboardHtml = `
            <div class="tourney-champions-view">
                <img class="tourney-hof-trophy-green" data-theme-src="assets/green-soft-clay/canonical/tournament-awards/champion-trophy-v1.png?v=1" loading="lazy" alt="" aria-hidden="true" decoding="async">
                <h3 class="tourney-champions-title">
                    ${tt('tourney_hall_of_fame') || 'OSVAJAČI TURNIRA'}
                </h3>
                <div class="tourney-champions-list">
        `;

        if (tournamentHistory.length === 0) {
            leaderboardHtml += `<div class="tourney-champions-empty">${tt('tourney_no_champs_yet') || 'Još uvek nema osvajača turnira.'}</div>`;
        } else {
            tournamentHistory.forEach(entry => {
                const { player, playerIndex, championship, championshipIndex } = entry;
                const winnerName = championship.winnerName || player.playerName || tt('player_guest') || 'Igrač';
                const photo = this.playerPhotoUrl({
                    name: winnerName,
                    playerName: winnerName,
                    photoUrl: championship.winnerPhotoUrl || player.photoUrl
                });
                const safePlayerName = this.escape(winnerName);
                const editionLabel = this.getChampionshipEditionLabel(championship, entry.tournamentNumber || 1);
                const safeEditionLabel = this.escape(editionLabel);
                const safeFinalScore = this.escape(this.getChampionshipFinalScore(championship));
                const { runnerUpName, finalDecision } = this.getChampionshipFinalDetails(championship);
                const finalLabel = this.escape(this.getHistoryRoundLabel('f'));
                const runnerLabel = this.escape(tt('tourney_finalist_title') || 'Finalista');
                const runnerLine = runnerUpName
                    ? `<img class="tourney-champion-finalist-icon-canonical" src="${getTournamentFinalistSource()}" loading="lazy" alt="" aria-hidden="true" decoding="async"><span>${runnerLabel}:</span> ${this.escape(runnerUpName)}`
                    : this.escape(finalDecision);
                const cardClass = 'tourney-champion-card is-openable';
                const clickAttr = `onclick="app.tournamentManager.openChampionJourney(${playerIndex}, ${championshipIndex})"`;
                const ariaLabel = this.escapeAttr(`${editionLabel} - ${winnerName}`);
                const journeyButton = `<button type="button" class="tourney-champion-action-btn" onclick="event.stopPropagation(); app.tournamentManager.openChampionJourney(${playerIndex}, ${championshipIndex})">${this.escape(tt('tourney_champion_journey_btn') || 'Put do titule')}</button>`;
                const shareLabel = this.escape(tt('tourney_share_card') || 'Podeli karticu');

                leaderboardHtml += `
                    <div class="${cardClass}" ${clickAttr} role="group" aria-label="${ariaLabel}">
                        <div class="tourney-champion-edition">${safeEditionLabel}</div>
                        <img class="tourney-champion-avatar" src="${photo}" alt="" aria-hidden="true" decoding="async">
                        <div class="tourney-champion-name">${safePlayerName}</div>
                        <div class="tourney-champion-count" aria-label="${this.escapeAttr(`${finalLabel}: ${safeFinalScore}`)}">
                            <span class="tourney-champion-final-label">${finalLabel}</span>
                            <strong>${safeFinalScore}</strong>
                        </div>
                        ${runnerLine ? `<div class="tourney-champion-runner-up">${runnerLine}</div>` : ''}
                        <div class="tourney-champion-actions">
                            ${journeyButton}
                            <button type="button" class="tourney-champion-action-btn tourney-champion-share-btn" data-champion-index="${playerIndex}" data-championship-index="${championshipIndex}" aria-label="${this.escapeAttr(tt('tourney_share_aria') || 'Podeli karticu osvajača')}" onclick="event.stopPropagation(); app.tournamentManager.shareChampionCard(${playerIndex}, ${championshipIndex})">
                                <span aria-hidden="true">↗</span>
                                <span>${shareLabel}</span>
                            </button>
                        </div>
                    </div>
                `;
            });
        }

        leaderboardHtml += `
                </div>
            </div>
            <style>
                .tourney-champions-view { width: 100%; max-width: 380px; margin: 0 auto; display: flex; flex-direction: column; align-items: center; padding: 2px 10px max(28px, calc(env(safe-area-inset-bottom) + 18px)); color: var(--text-main); }
                .tourney-champions-title { color: var(--gold-main); text-align: center; margin: 0 0 14px; border-bottom: var(--glass-border); padding-bottom: 9px; text-transform: uppercase; font-size: 1.12rem; letter-spacing: 0; width: 100%; text-shadow: none; }
                .tourney-champions-list { display: grid; grid-template-columns: 1fr; gap: 10px; width: 100%; }
                .tourney-champions-empty { text-align: center; color: var(--text-muted); font-size: 1rem; padding: 40px 0; }
                .tourney-champion-card { --tourney-card-surface: rgba(127,127,127,0.10); --tourney-card-strong: var(--text-main); --tourney-card-soft: var(--text-muted); width: 100%; min-height: 178px; background: var(--glass-bg); border: var(--glass-border); border-radius: 8px; padding: 12px 14px; display: grid; grid-template-columns: 68px minmax(0, 1fr) auto; grid-template-rows: auto minmax(52px, auto) auto auto; column-gap: 12px; row-gap: 10px; align-items: center; color: var(--tourney-card-strong); box-shadow: inset 0 1px 0 rgba(255,255,255,0.08), 0 8px 18px rgba(0,0,0,0.18); transition: transform 0.16s ease, border-color 0.16s ease, box-shadow 0.16s ease, background 0.16s ease; }
                .tourney-champion-card.is-top { background: linear-gradient(135deg, rgba(255,255,255,0.09), rgba(127,127,127,0.08)), var(--glass-bg); border-color: var(--gold-main); box-shadow: inset 0 1px 0 rgba(255,255,255,0.10), 0 0 0 1px rgba(255,255,255,0.04), 0 10px 22px rgba(0,0,0,0.22); }
                .tourney-champion-card.is-openable { cursor: pointer; }
                .tourney-champion-card.is-openable:active { transform: scale(0.99); }
                .tourney-champion-edition { grid-column: 1 / -1; justify-self: start; color: var(--gold-main); font-size: 0.76rem; line-height: 1; font-weight: 1000; letter-spacing: 0; text-transform: uppercase; border: var(--glass-border); border-radius: 999px; padding: 6px 10px; background: var(--tourney-card-surface); text-shadow: none; }
                .tourney-champion-avatar { grid-row: 2 / 4; width: 58px; height: 58px; border-radius: 50%; object-fit: cover; border: 2px solid var(--gold-main); background: rgba(0,0,0,0.24); box-shadow: 0 5px 14px rgba(0,0,0,0.35), 0 0 0 4px rgba(127,127,127,0.08); }
                .tourney-champion-name { min-width: 0; color: var(--tourney-card-strong); font-size: 1.03rem; line-height: 1.12; font-weight: 900; word-break: break-word; text-shadow: none; }
                .tourney-champion-card.is-top .tourney-champion-name { color: var(--gold-main); }
                .tourney-champion-count { justify-self: end; display: inline-flex; flex-direction: column; align-items: flex-end; gap: 3px; min-width: 68px; justify-content: center; background: var(--tourney-card-surface); padding: 6px 10px; border-radius: 8px; border: var(--glass-border); color: var(--tourney-card-strong); }
                .tourney-champion-final-label { color: var(--tourney-card-soft); font-size: 0.58rem; line-height: 1; font-weight: 900; text-transform: uppercase; }
                .tourney-champion-count strong { color: var(--tourney-card-strong); font-weight: 1000; font-size: 1.08rem; line-height: 1; }
                .tourney-champion-runner-up { grid-column: 2 / -1; min-width: 0; color: var(--tourney-card-soft); font-size: 0.75rem; line-height: 1.15; font-weight: 800; overflow-wrap: anywhere; }
                .tourney-champion-runner-up span { color: var(--tourney-card-strong); font-weight: 900; text-transform: uppercase; }
                .tourney-champion-actions { grid-column: 1 / -1; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; width: 100%; }
                .tourney-champion-action-btn { min-width: 0; min-height: 40px; border: var(--glass-border); border-radius: 8px; background: var(--tourney-card-surface); color: var(--tourney-card-strong); font-family: 'Montserrat', sans-serif; font-size: 0.72rem; line-height: 1.05; font-weight: 1000; text-transform: uppercase; letter-spacing: 0; padding: 8px 9px; display: inline-flex; align-items: center; justify-content: center; gap: 6px; cursor: pointer; box-shadow: inset 0 1px 0 rgba(255,255,255,0.08); overflow: hidden; text-overflow: ellipsis; }
                .tourney-champion-action-btn:hover, .tourney-champion-action-btn:focus-visible { outline: none; border-color: var(--gold-main); color: var(--gold-main); }
                .tourney-champion-action-btn:active { transform: scale(0.985); }
                .tourney-champion-action-btn:disabled { opacity: 0.68; cursor: wait; transform: none; }
                .tourney-champion-share-btn { background: linear-gradient(135deg, rgba(127,127,127,0.12), rgba(127,127,127,0.06)); }
                .tourney-champion-action-placeholder { min-height: 40px; border: var(--glass-border); border-radius: 8px; color: var(--tourney-card-soft); background: rgba(127,127,127,0.06); font-size: 0.68rem; line-height: 1.12; font-weight: 800; display: flex; align-items: center; justify-content: center; text-align: center; padding: 7px; }
                @media (max-width: 340px) {
                    .tourney-champion-card { grid-template-columns: 58px 1fr auto; column-gap: 9px; padding: 11px; }
                    .tourney-champion-avatar { width: 52px; height: 52px; }
                    .tourney-champion-name { font-size: 0.96rem; }
                    .tourney-champion-actions { grid-template-columns: 1fr; }
                }
            </style>
        `;
        return leaderboardHtml;
    }

    getHistoryRoundLabel(round) {
        if (round === 'qf') return tt('tourney_qf') || 'ČETVRTFINALE';
        if (round === 'sf') return tt('tourney_sf') || 'POLUFINALE';
        return (tt('tourney_f') || 'FINALE').replace(/🏆/g, '').trim() || 'FINALE';
    }

    getChampionshipFinalScore(championship) {
        return String(championship.scoreLabel || '').trim() || this.getMatchResultText(championship.bracket?.f?.[0]) || '-';
    }

    getChampionshipFinalDetails(championship) {
        const match = championship.bracket?.f?.[0];
        const opponent = this.getHistoryOpponent(match, championship.winnerId);
        const saved = String(championship.runnerUpName || '').trim();
        // Old archives sometimes stored the title "Finalista" in place of an absent name.
        const placeholder = !opponent && !championship.runnerUpId && /^(finalista|finalist)$/i.test(saved);
        return {
            runnerUpName: opponent?.name || (placeholder ? '' : saved),
            finalDecision: match?.technicalWinReason === 'administrative_walkover' ? this.getTechnicalReasonLabel(match.technicalWinReason) : ''
        };
    }

    getHistoryOpponent(match, championId) {
        if (!championId) return null;
        return match?.p1?.id === championId ? match.p2 : match?.p2?.id === championId ? match.p1 : null;
    }

    getHistoryOpponentName(match, championId) {
        const opponent = this.getHistoryOpponent(match, championId);
        return opponent ? (opponent.name || tt('player_guest') || 'Igrač') : '';
    }

    getChampionPathMatches(championship) {
        const championId = championship?.winnerId;
        const bracket = championship?.bracket || {};
        if (!championId) return [];

        return ['qf', 'sf', 'f'].map(round => {
            const matches = Array.isArray(bracket[round]) ? bracket[round] : [];
            const match = matches.find(item => {
                return item && (
                    (item.p1 && item.p1.id === championId) ||
                    (item.p2 && item.p2.id === championId)
                );
            });
            return match ? { round, match } : null;
        }).filter(Boolean);
    }

    createChampionPathHTML(championship) {
        const path = this.getChampionPathMatches(championship);
        if (!path.length) {
            return `<div class="tourney-journey-empty">${tt('tourney_champion_no_path') || 'Put ovog turnira nije sačuvan.'}</div>`;
        }

        return path.map((step, index) => {
            const opponentName = this.escape(this.getHistoryOpponentName(step.match, championship.winnerId));
            const resultLabel = this.getMatchResultLabel(step.match) || '-';
            const technicalReason = this.isTechnicalMatchResult(step.match)
                ? `<span class="tourney-journey-reason">${this.escape(this.getTechnicalReasonLabel(step.match.technicalWinReason))}</span>`
                : '';
            const drawCountLabel = this.getMatchDrawCountLabel(step.match);
            const drawCountHtml = drawCountLabel
                ? `<span class="tourney-journey-reason">${this.escape(drawCountLabel)}</span>`
                : '';

            return `
                <div class="tourney-journey-step">
                    <div class="tourney-journey-index">${index + 1}</div>
                    <div class="tourney-journey-main">
                        <span class="tourney-journey-round">${this.getHistoryRoundLabel(step.round)}</span>
                        ${opponentName ? `<strong>${opponentName}</strong>` : ''}
                    </div>
                    <div class="tourney-journey-score">
                        <span>${resultLabel}</span>
                        ${technicalReason}
                        ${drawCountHtml}
                    </div>
                </div>
            `;
        }).join('');
    }

    createHistoryBracketMatchHTML(match, championId) {
        if (!match || (!match.p1 && !match.p2)) {
            return `<div class="tourney-history-match is-empty">${this.escape(this.getTournamentReviewLabel(match) || '---')}</div>`;
        }

        const playerHtml = (player) => {
            if (!player) return `<span class="tourney-history-player is-empty">---</span>`;
            const isWinner = match.winnerId === player.id;
            const isChampion = championId === player.id;
            return `
                <span class="tourney-history-player${isWinner ? ' is-winner' : ''}${isChampion ? ' is-champion' : ''}">
                    ${this.escape(player.name || tt('player_guest') || 'Igrač')}
                </span>
            `;
        };

        const resultLabel = this.getMatchResultLabel(match);
        const drawCountLabel = this.getMatchDrawCountLabel(match);
        return `
            <div class="tourney-history-match">
                <div class="tourney-history-versus">
                    ${playerHtml(match.p1)}
                    <span>vs</span>
                    ${playerHtml(match.p2)}
                </div>
                ${resultLabel ? `<div class="tourney-history-scorebox"><strong class="tourney-history-score">${resultLabel}</strong>${drawCountLabel ? `<span class="tourney-history-score-note">${this.escape(drawCountLabel)}</span>` : ''}</div>` : ''}
            </div>
        `;
    }

    createHistoryBracketHTML(championship) {
        const bracket = championship?.bracket || {};
        return ['qf', 'sf', 'f'].map(round => {
            const matches = Array.isArray(bracket[round]) ? bracket[round] : [];
            return `
                <div class="tourney-history-round">
                    <h4>${this.getHistoryRoundLabel(round)}</h4>
                    <div class="tourney-history-round-matches">
                        ${matches.map(match => this.createHistoryBracketMatchHTML(match, championship.winnerId)).join('')}
                    </div>
                </div>
            `;
        }).join('');
    }

    openChampionJourney(index, championshipIndex = 0) {
        const player = Array.isArray(this.tourneyLeaderboard) ? this.tourneyLeaderboard[index] : null;
        const savedChampionships = this.getSavedChampionships(player);
        const selectedIndex = Math.max(0, Math.min(savedChampionships.length - 1, Math.floor(Number(championshipIndex) || 0)));
        const championship = savedChampionships[selectedIndex] || this.getLatestChampionship(player);
        if (!player || !championship || !championship.bracket) {
            this.app.modal.alert(
                tt('tourney_champion_no_path') || 'Put ovog turnira nije sačuvan.',
                tt('modal_title_info') || 'INFO'
            );
            return;
        }

        if (this.app.soundMgr) this.app.soundMgr.click();

        const safeName = this.escape(championship.winnerName || player.playerName || tt('player_guest') || 'Igrač');
        const photo = this.playerPhotoUrl({
            name: championship.winnerName || player.playerName,
            playerName: championship.winnerName || player.playerName,
            photoUrl: championship.winnerPhotoUrl || player.photoUrl
        });
        const editionLabel = this.getChampionshipEditionLabel(championship, selectedIndex + 1);
        const edition = this.escape(editionLabel);
        const finalScore = this.escape(this.getChampionshipFinalScore(championship));
        const wonAt = championship.wonAt ? this.escape(this.formatDate(championship.wonAt)) : '';
        const finalLabel = this.escape(this.getHistoryRoundLabel('f'));
        const selectorHtml = savedChampionships.length > 1
            ? `
                <div class="tourney-journey-picker" aria-label="${this.escapeAttr(tt('tourney_champion_pick_title') || 'Izaberi titulu')}">
                    <span class="tourney-journey-picker-label">${tt('tourney_champion_pick_title') || 'Izaberi titulu'}</span>
                    ${savedChampionships.map((item, itemIndex) => {
                        const itemLabel = this.escape(this.getChampionshipEditionLabel(item, itemIndex + 1));
                        const activeClass = itemIndex === selectedIndex ? ' is-active' : '';
                        return `<button type="button" class="tourney-journey-pick${activeClass}" onclick="app.tournamentManager.openChampionJourney(${index}, ${itemIndex})">${itemLabel}</button>`;
                    }).join('')}
                </div>
            `
            : '';

        this.app.modal.alert(`
            <div class="tourney-journey-modal">
                <div class="tourney-journey-hero">
                    <div class="tourney-journey-edition">${edition}</div>
                    <img class="tourney-journey-avatar" src="${photo}" alt="" aria-hidden="true" decoding="async">
                    <h3>${safeName}</h3>
                    <div class="tourney-journey-final">
                        <img class="tourney-journey-final-trophy" data-theme-src="assets/green-soft-clay/canonical/tournament-awards/champion-trophy-v1.png?v=1" alt="" aria-hidden="true" decoding="async">
                        <span>${finalLabel}: <strong>${finalScore}</strong></span>
                    </div>
                    ${wonAt ? `<div class="tourney-journey-date">${wonAt}</div>` : ''}
                </div>

                ${selectorHtml}

                <section class="tourney-journey-section">
                    <h4>${tt('tourney_champion_journey_title') || 'PUT DO TITULE'}</h4>
                    <div class="tourney-journey-path">
                        ${this.createChampionPathHTML(championship)}
                    </div>
                </section>

                <section class="tourney-journey-section">
                    <h4>${tt('tourney_champion_all_matches') || 'Bracket turnira'}</h4>
                    <div class="tourney-history-browser">
                        ${this.createHistoryBracketHTML(championship)}
                    </div>
                </section>
            </div>
            <style>
                .tourney-journey-modal { --journey-surface: var(--glass-bg, rgba(127,127,127,0.12)); --journey-lift: rgba(127,127,127,0.16); --journey-border: var(--glass-border, 1px solid rgba(127,127,127,0.28)); --journey-accent: var(--gold-main, #d4af37); --journey-text: var(--text-main, #f5f5f5); --journey-muted: var(--text-muted, rgba(245,245,245,0.72)); width: 100%; max-height: min(72dvh, 620px); overflow-y: auto; padding-right: 2px; text-align: center; color: var(--journey-text); font-family: 'Montserrat', sans-serif; letter-spacing: 0; }
                .tourney-journey-hero { display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 4px 4px 12px; border-bottom: var(--journey-border); }
                .tourney-journey-edition { color: var(--journey-accent); border: var(--journey-border); border-radius: 999px; padding: 5px 10px; font-size: 0.74rem; line-height: 1; font-weight: 1000; text-transform: uppercase; background: var(--journey-surface); }
                .tourney-journey-avatar { width: 68px; height: 68px; border-radius: 50%; object-fit: cover; border: 2px solid var(--journey-accent); background: var(--journey-surface); box-shadow: 0 5px 14px rgba(0,0,0,0.24); }
                .tourney-journey-hero h3 { margin: 0; color: var(--journey-accent); font-size: 1.18rem; line-height: 1.12; word-break: break-word; text-shadow: none; }
                .tourney-journey-final { display: inline-flex; align-items: center; justify-content: center; gap: 7px; color: var(--journey-text); font-size: 0.92rem; line-height: 1.2; }
                .tourney-journey-final img { width: 22px; height: 22px; object-fit: contain; filter: drop-shadow(0 0 7px var(--gold-glow)); }
                .tourney-journey-date { color: var(--journey-muted); font-size: 0.78rem; line-height: 1.2; }
                .tourney-journey-picker { display: flex; flex-wrap: wrap; justify-content: center; gap: 7px; padding: 11px 0 2px; }
                .tourney-journey-picker-label { flex: 0 0 100%; color: var(--journey-muted); text-align: center; font-size: 0.72rem; line-height: 1; font-weight: 900; text-transform: uppercase; }
                .tourney-journey-pick { min-height: 32px; border: var(--journey-border); border-radius: 999px; background: var(--journey-surface); color: var(--journey-text); padding: 7px 11px; font-family: 'Montserrat', sans-serif; font-size: 0.75rem; line-height: 1; font-weight: 1000; letter-spacing: 0; cursor: pointer; }
                .tourney-journey-pick.is-active { background: var(--journey-lift); color: var(--journey-accent); border-color: var(--journey-accent); box-shadow: 0 0 10px var(--gold-glow, rgba(255,215,0,0.18)); }
                .tourney-journey-section { margin-top: 14px; text-align: left; }
                .tourney-journey-section h4 { margin: 0 0 8px; color: var(--journey-accent); font-size: 0.82rem; line-height: 1.1; text-transform: uppercase; letter-spacing: 0; text-align: center; }
                .tourney-journey-path { display: flex; flex-direction: column; gap: 8px; }
                .tourney-journey-step { display: grid; grid-template-columns: 28px 1fr auto; gap: 8px; align-items: center; background: var(--journey-surface); border: var(--journey-border); border-radius: 8px; padding: 9px; }
                .tourney-journey-index { width: 24px; height: 24px; border-radius: 50%; background: var(--journey-lift); border: var(--journey-border); color: var(--journey-accent); display: flex; align-items: center; justify-content: center; font-weight: 1000; font-size: 0.78rem; }
                .tourney-journey-main { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
                .tourney-journey-main strong { color: var(--journey-text); font-size: 0.92rem; line-height: 1.14; word-break: break-word; }
                .tourney-journey-round { color: var(--journey-muted); font-size: 0.68rem; line-height: 1; text-transform: uppercase; font-weight: 800; }
                .tourney-journey-score { justify-self: end; color: var(--journey-accent); font-size: 0.82rem; font-weight: 1000; text-align: right; line-height: 1.1; display: flex; flex-direction: column; gap: 2px; }
                .tourney-journey-reason { color: var(--journey-muted); font-size: 0.66rem; font-weight: 700; }
                .tourney-journey-empty { text-align: center; color: var(--journey-muted); padding: 16px; background: var(--journey-surface); border: var(--journey-border); border-radius: 8px; }
                .tourney-history-browser { display: grid; grid-template-columns: 1fr; gap: 9px; }
                .tourney-history-round { background: var(--journey-surface); border: var(--journey-border); border-radius: 8px; padding: 9px; }
                .tourney-history-round h4 { margin-bottom: 7px; font-size: 0.76rem; }
                .tourney-history-round-matches { display: flex; flex-direction: column; gap: 6px; }
                .tourney-history-match { min-height: 38px; background: var(--journey-surface); border: var(--journey-border); border-radius: 7px; padding: 7px; display: flex; align-items: center; justify-content: space-between; gap: 8px; }
                .tourney-history-match.is-empty { justify-content: center; color: var(--journey-muted); opacity: 0.7; }
                .tourney-history-versus { min-width: 0; display: flex; align-items: center; gap: 5px; color: var(--journey-muted); font-size: 0.7rem; }
                .tourney-history-player { color: var(--journey-text); font-size: 0.78rem; line-height: 1.1; font-weight: 700; word-break: break-word; }
                .tourney-history-player.is-winner { color: var(--success); font-weight: 1000; }
                .tourney-history-player.is-champion { color: var(--journey-accent); }
                .tourney-history-scorebox { flex-shrink: 0; display: flex; flex-direction: column; align-items: flex-end; gap: 2px; text-align: right; }
                .tourney-history-score { color: var(--journey-accent); font-size: 0.78rem; line-height: 1; white-space: nowrap; }
                .tourney-history-score-note { color: var(--journey-muted); font-size: 0.62rem; line-height: 1; white-space: nowrap; }
            </style>
        `, `${tt('tourney_champion_journey_title') || 'PUT DO TITULE'} - ${edition}`);
    }

    renderReadiness(container) {
        const core = this.readinessCore();
        const text = key => this.escape(this.tr(key, key));
        const player = this.myReadinessPlayer();
        const session = this.state.readiness;
        const confirmed = core.isReady(player);
        const pending = player && session && !confirmed;
        const canJoin = this.canJoinReadiness();
        const finalSeat = core.canJoinAndStart(this.state, this.tournamentNow());
        const reliability = this.currentTournamentReliability();
        const working = this.pendingReadiness || this.pendingUnregister || this.pendingRegistration;
        const title = session ? text('tourney_readiness_title') : text('tourney_readiness_registration');
        const receipt = this.readinessAttemptStatus(player);
        const summary = finalSeat && confirmed ? text('tourney_final_seat_wait') : receipt ? text(receipt) : pending ? text('tourney_readiness_action')
            : confirmed ? text('tourney_readiness_confirmed_wait')
            : player ? text('tourney_readiness_registered_wait') : text('tourney_readiness_rules');
        const deadline = pending ? Number(player.readyDeadlineAt) : 0;
        const count = session ? core.countReady(this.state) : this.state.players.length;
        const action = pending
            ? `<button type="button" class="btn-menu btn-primary tourney-readiness-confirm" ${working ? 'disabled' : ''} onclick="app.tournamentManager.confirmReadiness()">${text(this.pendingReadiness ? 'tourney_readiness_sending' : 'tourney_readiness_confirm')}</button>`
            : !player
                ? `<button type="button" class="btn-menu btn-primary tourney-readiness-confirm" ${!canJoin || working ? 'disabled' : ''} onclick="app.tournamentManager.registerPlayer()">${text(reliability?.blocked ? 'tourney_reliability_blocked_button' : finalSeat ? 'tourney_final_seat_join' : canJoin ? 'tourney_register_me' : 'tourney_readiness_waiting')}${canJoin ? `<span>${TOURNEY_ENTRY_FEE} ${dukatIconHtml()}</span>` : ''}</button>`
                : '';
        container.innerHTML = `
            <section class="tourney-readiness">
                <header class="tourney-readiness-heading">
                    <img class="tourney-readiness-trophy" data-theme-src="assets/green-soft-clay/canonical/tournament-awards/champion-trophy-v1.png?v=1" alt="" aria-hidden="true" decoding="async">
                    <div><h3>${this.escape(this.getCurrentTournamentEditionLabel())}</h3><p>${title}</p></div>
                    <strong class="tourney-readiness-total">${count}<span>/8</span></strong>
                </header>
                <p class="tourney-readiness-count-label">${session ? this.escape(this.tr('tourney_readiness_counts', '').replace('{0}', this.state.players.length).replace('{1}', count)) : text('tourney_registered')}</p>
                <p class="tourney-readiness-summary">${summary}</p>
                ${reliability?.blocked || reliability?.warningEdition ? `<p class="tourney-readiness-summary" role="status">${text(reliability.blocked ? 'tourney_reliability_blocked' : 'tourney_reliability_warning_summary')}</p>` : ''}
                ${pending ? `<div class="tourney-readiness-deadline"><time datetime="${new Date(deadline).toISOString()}">${text('tourney_readiness_until')} ${this.escape(this.readinessDeadline(deadline))} · ${text('tourney_readiness_belgrade')}</time><strong data-readiness-countdown="${deadline}"></strong><p>${text('tourney_readiness_clock_note')}</p></div>` : ''}
                <div class="tourney-readiness-actions">
                    ${action}
                    ${player ? `<button type="button" class="btn-menu btn-secondary tourney-readiness-withdraw" ${working ? 'disabled' : ''} onclick="app.tournamentManager.unregisterPlayer()">${text(this.pendingUnregister ? 'tourney_unregistering' : 'tourney_readiness_withdraw')}</button>` : ''}
                </div>
                ${session ? `<p class="tourney-readiness-session-end">${text('tourney_readiness_session_until')} ${this.escape(this.readinessDeadline(session.expiresAt))} · ${text('tourney_readiness_belgrade')}</p>` : ''}
                <ul class="tourney-readiness-roster" aria-label="${this.escapeAttr(this.tr('tourney_readiness_roster', 'Učesnici turnira'))}">
                    ${this.state.players.map(participant => `<li class="${core.isReady(participant) ? 'is-ready' : ''}"><span class="tourney-readiness-roster-name">${this.escape(participant.name)}</span><span class="tourney-readiness-roster-status">${text(core.isReady(participant) ? 'tourney_readiness_ready' : session ? 'tourney_readiness_pending' : 'tourney_readiness_registered')}</span></li>`).join('')}
                </ul>
                <p class="tourney-readiness-footnote">${text('tourney_readiness_before_start')}</p>
            </section>
        `;
        this.updateReadinessClock();
    }

    renderRegistration(container) {
        if (this.isReadinessPrestart()) {
            this.renderReadiness(container);
            return;
        }
        const myId = this.app.playerId;
        const isRegistered = this.state.players.some(p => p.id === myId);
        const isRegistrationOpen = this.state.status === 'registration';
        const isFinished = this.state.status === 'finished';
        const spotsLeft = 8 - this.state.players.length;
        const currentEdition = this.getCurrentTournamentEditionLabel();
        const nextEdition = this.getNextTournamentEditionLabel();
        const resetCountdown = this.formatTournamentResetCountdown(this.state.resetAt);
        const registrationDesc = isFinished
            ? (window.tournamentAdjudicationCore?.isManaged(this.state) && !this.state.bracket?.f?.[0]?.winnerId
                ? tt('tourney_finished_without_champion') : (tt('tourney_finished_desc') || 'Turnir je završen. Rezultati i put do titule ostaju sačuvani.'))
            : (tt('tourney_desc') || 'Prijavite se za nedeljni turnir! 8 igrača se bori za prestiž i veliku nagradu.');

        let buttonHtml = '';
        if (!isRegistrationOpen) {
            const labelPrimary = isFinished
                ? (tt('tourney_finished_title') || 'Turnir je završen')
                : (isRegistered
                    ? (tt('tourney_reg_active_title') || 'Prijavljeni ste')
                    : (tt('tourney_reg_started') || 'Turnir je već počeo'));
            const labelSecondary = isFinished
                ? `${tt('tourney_next_registration_in') || 'Nove prijave'}: ${nextEdition}${resetCountdown ? ` (<span data-tourney-reset-countdown>${resetCountdown}</span>)` : ''}`
                : (isRegistered ? (tt('tourney_reg_active_subtitle') || 'Turnir u toku') : '');
            const greenState = isFinished ? 'state-match-complete-v1' : (isRegistered ? 'state-start-v1' : 'state-registration-locked-v1');
            buttonHtml = `
                <button class="btn-menu btn-secondary tourney-action-button tourney-action-button--locked" disabled>
                    <img class="tourney-action-green-soft-clay-icon" data-theme-src="assets/green-soft-clay/canonical/tournament-states/${greenState}.png?v=1" loading="lazy" alt="" aria-hidden="true" decoding="async">
                    <span class="tourney-action-label">
                        <span class="tourney-action-primary">${labelPrimary}</span>
                        ${labelSecondary ? `<span class="tourney-action-secondary">${labelSecondary}</span>` : ''}
                    </span>
                </button>
            `;
        } else if (isRegistered) {
            const disabledAttr = this.pendingUnregister ? 'disabled' : '';
            const labelPrimary = this.pendingUnregister
                ? (tt('tourney_unregistering') || 'Odjava u toku...')
                : (tt('tourney_unregister') || 'ODJAVI SE');
            const labelSecondary = this.pendingUnregister ? '' : (tt('tourney_refund') || 'Povraćaj');
            buttonHtml = `
                <button class="btn-menu btn-secondary tourney-action-button tourney-action-button--unregister" ${disabledAttr} onclick="app.tournamentManager.unregisterPlayer()">
                    <img class="tourney-action-green-soft-clay-icon${this.pendingUnregister ? ' is-pending' : ''}" data-theme-src="assets/green-soft-clay/canonical/tournament-states/state-unregister-v1.png?v=1" loading="lazy" alt="" aria-hidden="true" decoding="async">
                    <span class="tourney-action-label">
                        <span class="tourney-action-primary">${labelPrimary}</span>
                        ${labelSecondary ? `<span class="tourney-action-secondary">${labelSecondary}</span>` : ''}
                    </span>
                </button>
            `;
        } else {
            const disabledAttr = this.pendingRegistration ? 'disabled' : '';
            const labelPrimary = this.pendingRegistration
                ? (tt('tourney_registering') || 'Prijava u toku...')
                : (tt('tourney_register_me') || 'PRIJAVI SE');
            const labelSecondary = this.pendingRegistration ? '' : `${TOURNEY_ENTRY_FEE} ${dukatIconHtml()}`;
            buttonHtml = `
                <button class="btn-menu btn-primary tourney-action-button tourney-action-button--register" ${disabledAttr} onclick="app.tournamentManager.registerPlayer()">
                    <img class="tourney-action-green-soft-clay-icon${this.pendingRegistration ? ' is-pending' : ''}" data-theme-src="assets/green-soft-clay/canonical/tournament-states/state-register-v1.png?v=1" loading="lazy" alt="" aria-hidden="true" decoding="async">
                    <span class="tourney-action-label">
                        <span class="tourney-action-primary">${labelPrimary}</span>
                        ${labelSecondary ? `<span class="tourney-action-secondary">${labelSecondary}</span>` : ''}
                    </span>
                </button>
            `;
        }

        container.innerHTML = `
            <div class="tourney-registration-panel">
                <div class="tourney-icon-large tourney-registration-icon"><img class="tourney-registration-green-soft-clay-icon" data-theme-src="assets/green-soft-clay/canonical/tournament-awards/champion-trophy-v1.png?v=1" loading="lazy" alt="" aria-hidden="true" decoding="async"></div>
                <h3 class="tourney-registration-title">${currentEdition}</h3>
                <p class="tourney-registration-desc">${registrationDesc}</p>

                <div class="tourney-register-status">
                    <span class="tourney-register-label">${tt('tourney_registered') || 'Prijavljeno igrača'}</span>
                    <div class="tourney-register-count" style="color: ${isRegistrationOpen && spotsLeft === 0 ? 'var(--danger)' : 'var(--success)'};">
                        ${this.state.players.length}<span>/8</span>
                    </div>
                    <div class="tourney-register-dots" aria-hidden="true">
                        ${Array.from({ length: 8 }, (_, i) => `<span class="${i < this.state.players.length ? 'filled' : ''}"></span>`).join('')}
                    </div>
                </div>

                <div class="tourney-register-action">
                    ${buttonHtml}
                </div>
            </div>
        `;
        clearTimeout(this.resetCountdownTimer);
        if (isFinished && resetCountdown) {
            const label = container.querySelector('[data-tourney-reset-countdown]');
            const resetAt = this.state.resetAt;
            const tick = () => {
                if (!label?.isConnected || this.state.status !== 'finished' || this.state.resetAt !== resetAt) return;
                label.textContent = this.formatTournamentResetCountdown(resetAt);
                const remaining = new Date(resetAt).getTime() - this.tournamentNow();
                if (remaining > 0) this.resetCountdownTimer = setTimeout(tick, (remaining % 60000 || 60000) + 1);
            };
            tick();
        }
    }

    buildTournamentParticipationRules(fee) {
        const text = (key, fallback) => this.escape(this.tr(key, fallback));
        const reliability = window.tournamentReliabilityCore?.isManaged(this.state);
        const feeNotice = this.escape(
            this.tr(
                'tourney_participation_rules_fee',
                'Prihvatanjem pravila potvrđujete prijavu i kotizaciju od {0} dukata.'
            ).replace('{0}', String(fee))
        );

        return `
            <section class="tourney-participation-rules" aria-label="${this.escapeAttr(this.tr('tourney_participation_rules_title', 'PRAVILA UČEŠĆA'))}">
                <div class="tourney-participation-rules__hero">
                    <img class="tourney-participation-rules__trophy" data-theme-src="assets/green-soft-clay/canonical/tournament-awards/champion-trophy-v1.png?v=1" loading="lazy" alt="" aria-hidden="true" decoding="async">
                    <div>
                        <p class="tourney-participation-rules__kicker">${text('tourney_participation_rules_kicker', 'OBAVEZA FER-IGRE')}</p>
                        <p class="tourney-participation-rules__intro">${text('tourney_participation_rules_intro', 'Prijavljujte se samo ako možete da pratite obaveštenja, odgovorite protivniku i odigrate dogovoreni meč. Turnir zavisi od svih osam igrača.')}</p>
                    </div>
                </div>
                <div class="tourney-participation-rules__list" role="list">
                    <div class="tourney-participation-rules__rule" role="listitem">
                        <span class="tourney-participation-rules__number" aria-hidden="true">1</span>
                        <div>
                            <p class="tourney-participation-rules__rule-title">${text('tourney_participation_rules_activity_title', 'Budite dostupni')}</p>
                            <p class="tourney-participation-rules__rule-copy">${text('tourney_participation_rules_activity_text', 'Redovno proveravajte turnir, predložite ili prihvatite termin i odazovite se na poziv za meč.')}</p>
                        </div>
                    </div>
                    <div class="tourney-participation-rules__rule tourney-participation-rules__rule--technical" role="listitem">
                        <span class="tourney-participation-rules__number" aria-hidden="true">2</span>
                        <div>
                            <p class="tourney-participation-rules__rule-title">${text('tourney_participation_rules_tp_title', 'Ako meč ostane bez odgovora')}</p>
                            <p class="tourney-participation-rules__rule-copy">${reliability ? this.escape(tt('tourney_reliability_evidence')) : text('tourney_participation_rules_tp_text', 'Kod dugog neodgovaranja ili neodigravanja, nakon provere aktivnosti i pokušaja dogovora, tehnička pobeda može pripasti aktivnijem protivniku.')}</p>
                        </div>
                    </div>
                    ${reliability ? `<div class="tourney-participation-rules__rule" role="listitem"><span class="tourney-participation-rules__number" aria-hidden="true">3</span><div><p class="tourney-participation-rules__rule-title">${this.escape(tt('tourney_reliability_rules_title'))}</p><p class="tourney-participation-rules__rule-copy">${this.escape(tt('tourney_reliability_rules_text'))}</p></div></div>` : ''}
                </div>
                ${this.hasReadinessPolicy() ? `<p class="tourney-participation-rules__fee">${text('tourney_readiness_rules', 'Kada se popuni osam mesta, potrebno je posebno potvrditi spremnost u roku od šest sati, računajući vreme 09–22h po Beogradu. Bez potvrde vraća se kotizacija. Mečevi počinju tek kada svi potvrde.')}</p>` : ''}
                <p class="tourney-participation-rules__fee">${feeNotice}</p>
            </section>
        `;
    }

    async confirmTournamentParticipationRules(fee) {
        if (!this.app?.modal || typeof this.app.modal.confirm !== 'function') return false;

        return this.app.modal.confirm(
            this.buildTournamentParticipationRules(fee),
            {
                title: this.tr('tourney_participation_rules_title', 'PRAVILA UČEŠĆA'),
                okText: this.tr('tourney_participation_rules_accept', 'PRIHVATAM PRAVILA'),
                cancelText: this.tr('tourney_participation_rules_decline', 'NE PRIHVATAM'),
                contextClass: 'tournament'
            }
        );
    }

    async registerPlayer() {
        this.app.soundMgr.click();
        if (this.pendingRegistration || this.registrationRulesPromptOpen) return;
        if (this.currentTournamentReliability()?.blocked) {
            this.app.modal.alert(tt('tourney_reliability_blocked'));
            return;
        }

        if (this.hasReadinessPolicy() ? !this.canJoinReadiness() : (this.state.status !== 'registration' || this.state.players.length >= 8)) {
            this.app.modal.alert(tt('msg_room_full') || "Turnir je popunjen ili je već počeo!");
            return;
        }

        const fee = TOURNEY_ENTRY_FEE;
        const expectedCycle = this.hasReadinessPolicy() ? this.state.registrationCycleId : null;
        const expectedTournament = this.getSafeTournamentNumber();
        const joinAndStart = this.readinessCore()?.canJoinAndStart(this.state, this.tournamentNow()) === true;
        let currentBalance = parseInt(localStorage.getItem('yamb_dukati')) || 0;

        if (currentBalance < fee) {
            if(this.app.soundMgr.error) this.app.soundMgr.error();
            this.app.modal.alert(
                tt('tourney_not_enough_money') || `Nemate dovoljno dukata za prijavu!\nCena prijave je ${fee} ${dukatIconHtml()}.`,
                tt('warning_title') || "UPOZORENJE"
            );
            return;
        }

        this.registrationRulesPromptOpen = true;
        let acceptedRules = false;
        try {
            acceptedRules = await this.confirmTournamentParticipationRules(fee);
            if (acceptedRules && joinAndStart) {
                acceptedRules = await this.app.modal.confirm(this.escape(tt('tourney_final_seat_consent').replace('{0}', String(fee))), {
                    title: tt('tourney_readiness_title'), okText: tt('tourney_final_seat_join'),
                    cancelText: tt('tourney_participation_rules_decline'), contextClass: 'tournament'
                });
            }
        } finally {
            this.registrationRulesPromptOpen = false;
        }

        if (!acceptedRules || this.pendingRegistration) return;

        if (Boolean(expectedCycle) !== this.hasReadinessPolicy()
            || expectedTournament !== this.getSafeTournamentNumber()
            || (expectedCycle && (expectedCycle !== this.state.registrationCycleId
                || joinAndStart !== this.readinessCore().canJoinAndStart(this.state, this.tournamentNow())))) {
            this.app.modal.alert(this.tr('tourney_readiness_stale', 'Prijava ili rok su promenjeni. Proverite novo stanje turnira.'));
            return;
        }
        if (this.hasReadinessPolicy() ? !this.canJoinReadiness() : (this.state.status !== 'registration' || this.state.players.length >= 8)) {
            this.app.modal.alert(tt('msg_room_full') || "Turnir je popunjen ili je već počeo!");
            return;
        }

        currentBalance = parseInt(localStorage.getItem('yamb_dukati')) || 0;
        if (currentBalance < fee) {
            if(this.app.soundMgr.error) this.app.soundMgr.error();
            this.app.modal.alert(
                tt('tourney_not_enough_money') || `Nemate dovoljno dukata za prijavu!\nCena prijave je ${fee} ${dukatIconHtml()}.`,
                tt('warning_title') || "UPOZORENJE"
            );
            return;
        }

        if (!this.app.socket || !this.app.socket.connected) {
            this.app.modal.alert(tt('sys_no_conn') || "Niste povezani na server.", tt('err_title') || "GREŠKA");
            return;
        }

        this.pendingRegistration = true;
        this.render();

        const playerData = {
            id: this.app.playerId,
            name: this.app.playerName,
            photoUrl: localStorage.getItem('yamb_player_photo') || '',
            pi: this.calculateMyPI(),
            tournamentRulesAccepted: true,
            tournamentRulesVersion: TOURNEY_PARTICIPATION_RULES_VERSION
        };
        if (this.hasReadinessPolicy()) {
            const key = 'yamb_tourney_entry_' + this.app.playerId + '_' + this.state.registrationCycleId + (joinAndStart ? '_start' : '');
            if (joinAndStart) playerData.joinAndStart = true;
            const requestId = localStorage.getItem(key) || (window.crypto?.randomUUID?.()
                || ('entry_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2)));
            localStorage.setItem(key, requestId);
            Object.assign(playerData, { cycleId: this.state.registrationCycleId, entryRequestId: requestId,
                readinessPolicyVersion: this.readinessCore().VERSION, readinessPolicyAccepted: true });
            if (window.tournamentReliabilityCore?.isManaged(this.state)) Object.assign(playerData,
                { ...this.tournamentProtocolFields(), reliabilityRulesAccepted: true });
        }
        this.app.socket.emit('tourney_register', playerData);
        if (this.hasReadinessPolicy()) setTimeout(() => {
            if (!this.pendingRegistration) return;
            this.pendingRegistration = false;
            this.app.socket?.emit('tourney_get_state');
            if (document.getElementById('tournament-screen')?.classList.contains('active')) this.render();
        }, 12000);
    }

    async unregisterPlayer() {
        this.app.soundMgr.click();
        if (this.pendingUnregister) return;
        const selectedPlayer = this.myReadinessPlayer();
        const expected = this.hasReadinessPolicy()
            ? { cycleId: this.state.registrationCycleId, entryId: selectedPlayer?.entryId }
            : {};

        if (this.state.status !== 'registration' && !this.isReadinessPrestart()) {
            this.app.modal.alert(tt('tourney_cannot_unregister') || "Turnir je već počeo, odjava više nije moguća!");
            return;
        }

        const confirmMsg = tt('tourney_confirm_unregister') || "Da li ste sigurni da želite da se odjavite sa turnira?\nDukati će biti vraćeni na vaše stanje.";
        const potvrda = await this.app.modal.confirm(confirmMsg);

        if (potvrda) {
            if (!this.app.socket || !this.app.socket.connected) {
                this.app.modal.alert(tt('sys_no_conn') || "Niste povezani na server.", tt('err_title') || "GREŠKA");
                return;
            }

            this.pendingUnregister = true;
            this.pendingWithdrawNoticeId = expected.entryId ? expected.entryId + ':readiness_withdrawn' : null;
            this.render();
            this.app.socket.emit('tourney_unregister', expected);
            if (this.hasReadinessPolicy()) setTimeout(() => {
                if (!this.pendingUnregister) return;
                this.pendingUnregister = false;
                this.app.socket?.emit('tourney_get_state');
                if (document.getElementById('tournament-screen')?.classList.contains('active')) this.render();
            }, 12000);
        }
    }

    formatDate(dateString) {
        if (!dateString) return '';
        if (window.tournamentSchedulingCore?.isManaged(this.state)) return this.readinessDeadline(dateString);
        const d = new Date(dateString);
        const lang = localStorage.getItem('yamb_lang') || 'sr';
        const locale = lang === 'en' ? 'en-GB' : 'sr-RS';
        const atStr = lang === 'en' ? 'at' : 'u';
        return d.toLocaleDateString(locale) + ` ${atStr} ` + d.toLocaleTimeString(locale, {hour: '2-digit', minute:'2-digit'});
    }

    getSafeTournamentNumber(value = this.state.tournamentNumber) {
        const num = Number(value);
        if (!Number.isFinite(num)) return 1;
        return Math.max(1, Math.floor(num));
    }

    getTournamentEditionByNumber(value) {
        return `${this.toRomanNumeral(this.getSafeTournamentNumber(value))} ${this.tr('tourney_edition_suffix', 'TURNIR')}`;
    }

    getCurrentTournamentEditionLabel() {
        return this.getTournamentEditionByNumber(this.state.tournamentNumber);
    }

    getNextTournamentEditionLabel() {
        return this.getTournamentEditionByNumber(this.getSafeTournamentNumber(this.state.tournamentNumber) + 1);
    }

    formatTournamentResetCountdown(resetAt) {
        const target = resetAt ? new Date(resetAt).getTime() : 0;
        if (!this.readinessTimeBase || !Number.isFinite(target) || target <= 0) return '';
        const remainingMs = Math.max(0, target - this.tournamentNow());
        if (remainingMs <= 0) return this.tr('tourney_next_registration_soon', 'uskoro');

        const totalMinutes = Math.ceil(remainingMs / 60000);
        const hours = Math.floor(totalMinutes / 60);
        const minutes = totalMinutes % 60;
        if (hours <= 0) return `${minutes}m`;
        return `${hours}h ${minutes}m`;
    }

    normalizeMatchScore(value) {
        if (typeof value !== 'number' && !(typeof value === 'string' && value.trim())) return null;
        const num = Number(value);
        if (!Number.isFinite(num)) return null;
        return Math.max(0, Math.floor(num));
    }

    isTechnicalMatchResult(match) {
        return Boolean(match && (match.resultType === 'technical' || match.technicalWinReason));
    }

    getMatchResultLabel(match) {
        return this.escape(this.getMatchResultText(match));
    }

    getMatchResultText(match) {
        const reviewLabel = this.getTournamentReviewLabel(match);
        if (reviewLabel) return reviewLabel;
        if (!match || !match.winnerId) return '';
        if (match.scoreLabel) return String(match.scoreLabel);

        const p1Score = this.normalizeMatchScore(match.p1Score);
        const p2Score = this.normalizeMatchScore(match.p2Score);
        const technical = this.isTechnicalMatchResult(match);
        // Old archives encoded missing scores as two zeroes, even for unplayed matches.
        const ambiguousZeros = p1Score === 0 && p2Score === 0 && (technical || !match.p1 || !match.p2);
        if (p1Score !== null && p2Score !== null && !ambiguousZeros) {
            return `${p1Score}-${p2Score}${technical ? ' TP' : ''}`;
        }

        if (technical && match.p1 && match.p2) {
            if (match.winnerId === match.p1.id) return '1-0 TP';
            if (match.winnerId === match.p2.id) return '0-1 TP';
        }

        return '';
    }

    getTournamentReviewLabel(match) {
        const kind = match?.review?.kind;
        return ['double_dq', 'void', 'bye', 'empty'].includes(kind) ? tt('tourney_review_' + kind) : '';
    }

    getMatchDrawReplayLabel(match) {
        if (!match || match.winnerId || !match.rematchRequired) return '';
        if (match.replayReason === 'server_interruption') return this.escape(tt('tourney_server_replay_short'));
        if (match.replayReason === 'board_ready_timeout') return this.escape(tt('tourney_board_replay_short'));
        const isNetworkReplay = match.replayReason === 'mutual_disconnect';
        const label = this.escape(isNetworkReplay
            ? (tt('tourney_network_replay_short') || 'MREŽNI PREKID - PONAVLJANJE')
            : (tt('tourney_draw_replay_short') || 'NEREŠENO - PONAVLJANJE'));
        const score = match.lastDrawScoreLabel ? this.escape(match.lastDrawScoreLabel) : '';
        return !isNetworkReplay && score ? `${label}: ${score}` : label;
    }

    getMatchDrawCountLabel(match) {
        const drawCount = Number(match?.drawCount || 0);
        if (!Number.isFinite(drawCount) || drawCount <= 0) return '';
        const safeCount = Math.max(0, Math.floor(drawCount));
        return `${tt('tourney_draws_before_win') || 'Remija pre pobede'}: ${safeCount}`;
    }

    getMatchDrawReplayNoticeHTML(match) {
        if (!match || match.winnerId || !match.rematchRequired) return '';
        const isServerReplay = match.replayReason === 'server_interruption';

        const isNetworkReplay = match.replayReason === 'mutual_disconnect';
        const isBoardTimeout = match.replayReason === 'board_ready_timeout';
        const title = this.getMatchDrawReplayLabel({ ...match, lastDrawScoreLabel: '' });
        const text = this.escape(isBoardTimeout ? tt('tourney_board_start_timeout') : isServerReplay ? tt('tourney_server_replay_modal') : isNetworkReplay
            ? (tt('tourney_network_replay_modal') || 'Veza oba igrača je prekinuta. Pobednik nije dodeljen i turnirski meč mora da se ponovi.')
            : (tt('tourney_draw_replay_modal') || 'Partija je završena nerešeno. Meč se ponavlja dok neko ne pobedi.'));
        const score = match.lastDrawScoreLabel ? this.escape(match.lastDrawScoreLabel) : '';
        const scoreHtml = !isServerReplay && !isNetworkReplay && !isBoardTimeout && score
            ? `<p style="margin-top: 8px; color: var(--text-main); font-size: 0.88rem;">${this.escape(tt('tourney_draw_score') || 'Skor remija')}: <strong style="color: var(--gold-main);">${score}</strong></p>`
            : '';
        const countLabel = this.getMatchDrawCountLabel(match);
        const countHtml = countLabel
            ? `<p style="margin-top: 4px; color: var(--text-muted); font-size: 0.8rem;">${this.escape(countLabel)}</p>`
            : '';

        return `
            <div style="background: rgba(255, 152, 0, 0.12); padding: 13px; border-radius: 8px; margin-bottom: 15px; border: 1px solid rgba(255, 152, 0, 0.75); text-align: left;">
                <p style="color: #ffb74d; font-weight: 1000; margin-bottom: 6px; text-transform: uppercase; font-size: 0.86rem; line-height: 1.1;">${title}</p>
                <p style="color: var(--text-main); font-size: 0.88rem; line-height: 1.35; margin: 0;">${text}</p>
                ${scoreHtml}
                ${countHtml}
            </div>
        `;
    }

    getTechnicalReasonLabel(reason) {
        switch (String(reason || 'technical')) {
            case 'administrative_walkover': return tt('tourney_technical_walkover');
            case 'back_to_menu':
                return this.tr('tourney_technical_quit', 'napuštanje');
            case 'turn_timeout':
                return this.tr('tourney_technical_timeout', 'istek vremena');
            case 'disconnect_grace_expired':
                return this.tr('tourney_technical_disconnect', 'prekid veze');
            case 'opponent_disqualified':
                return this.tr('tourney_technical_opponent_dq', 'diskvalifikacija protivnika');
            case 'verified_no_show': return tt('tourney_technical_no_show');
            case 'unanswered_valid_proposal': return tt('tourney_technical_no_reply');
            default:
                return this.tr('tourney_technical_default', 'tehnički');
        }
    }

    updateTourneyPagination() {
        const carousel = document.getElementById('tourney-carousel');
        if(!carousel) return;
        const scrollLeft = carousel.scrollLeft;
        const width = carousel.clientWidth;
        if (!width) return;
        const activeIndex = Math.round(scrollLeft / width);

        for (let i = 0; i <= 2; i++) {
            const dot = document.getElementById('tdot-' + i);
            if (dot) {
                const active = i === activeIndex;
                dot.classList.toggle('active', active);
                if (active) dot.setAttribute('aria-current', 'page');
                else dot.removeAttribute('aria-current');
            }
        }
    }

    goToTourneyPage(index) {
        const carousel = document.getElementById('tourney-carousel');
        if (!carousel || !carousel.clientWidth) return;
        const page = Math.max(0, Math.min(2, index));
        carousel.scrollLeft = page * carousel.clientWidth;
        this.updateTourneyPagination();
    }

    initTourneySwipe() {
        const carousel = document.getElementById('tourney-carousel');
        if (!carousel) return;
        let startX = 0;
        let startY = 0;
        let startPage = 0;
        let horizontal = false;

        carousel.addEventListener('touchstart', event => {
            const touch = event.touches[0];
            if (!touch) return;
            startX = touch.clientX;
            startY = touch.clientY;
            startPage = Math.round(carousel.scrollLeft / carousel.clientWidth);
            horizontal = false;
        }, { passive: true });
        carousel.addEventListener('touchmove', event => {
            const touch = event.touches[0];
            if (!touch) return;
            const dx = touch.clientX - startX;
            const dy = touch.clientY - startY;
            if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.2) horizontal = true;
            if (horizontal && event.cancelable) event.preventDefault();
        }, { passive: false });
        carousel.addEventListener('touchend', event => {
            const touch = event.changedTouches[0];
            if (!touch) return;
            const dx = touch.clientX - startX;
            const dy = touch.clientY - startY;
            if (Math.abs(dx) >= 45 && Math.abs(dx) > Math.abs(dy) * 1.2) {
                this.goToTourneyPage(startPage + (dx < 0 ? 1 : -1));
            }
            horizontal = false;
        }, { passive: true });

        document.querySelectorAll('#tournament-screen .tourney-pagination .dot').forEach((dot, index) => {
            dot.addEventListener('click', () => this.goToTourneyPage(index));
        });
    }

    renderBracket(container) {
        let qf = this.state.bracket.qf || [];
        let sf = this.state.bracket.sf || [];
        let f = this.state.bracket.f || [];

        if (this.state.status === 'registration') {
            const serverQf = Array.isArray(this.state.bracket && this.state.bracket.qf) ? this.state.bracket.qf : [];
            const hasServerBracketPreview = serverQf.some(match => match && (match.p1 || match.p2));

            qf = hasServerBracketPreview
                ? Array(4).fill(null).map((_, i) => {
                    const match = serverQf[i];
                    if (!match || (!match.p1 && !match.p2)) return null;
                    return { p1: match.p1 || null, p2: match.p2 || null };
                })
                : Array(4).fill(null).map((_, i) => {
                    const p1 = this.state.players[i*2] || null;
                    const p2 = this.state.players[i*2+1] || null;
                    if (!p1 && !p2) return null;
                    return { p1: p1 || null, p2: p2 || null };
                });
        }

        if (qf.length === 0) qf = Array(4).fill(null);
        if (sf.length === 0) sf = Array(2).fill(null);
        if (f.length === 0) f = Array(1).fill(null);
        const finalTitle = (tt('tourney_f') || 'FINALE').replace(/🏆/g, '').trim() || 'FINALE';

        container.innerHTML = `
            <div class="tourney-bracket-layout">
                <div class="tourney-carousel" id="tourney-carousel">

                    <div class="tourney-page">
                        <div class="tourney-card">
                            <h3 class="tourney-round-title">
                                ${tt('tourney_qf') || '1/4 FINALA'}
                            </h3>
                            <div class="tourney-matches tourney-matches--qf">
                                ${qf.map((m, i) => this.createMatchHTML(m, 'qf', i)).join('')}
                            </div>
                        </div>
                    </div>

                    <div class="tourney-page">
                        <div class="tourney-card">
                            <h3 class="tourney-round-title">
                                ${tt('tourney_sf') || 'POLUFINALE'}
                            </h3>
                            <div class="tourney-matches tourney-matches--sf">
                                ${sf.map((m, i) => this.createMatchHTML(m, 'sf', i)).join('')}
                            </div>
                        </div>
                    </div>

                    <div class="tourney-page">
                        <div class="tourney-card">
                            <h3 class="tourney-round-title">
                                <span>${finalTitle}</span>
                                <img class="tourney-round-trophy-green" data-theme-src="assets/green-soft-clay/canonical/tournament-awards/champion-trophy-v1.png?v=1" loading="lazy" alt="" aria-hidden="true" decoding="async">
                            </h3>
                            <div class="tourney-matches tourney-matches--f">
                                ${f.map((m, i) => this.createMatchHTML(m, 'f', i)).join('')}
                            </div>
                        </div>
                    </div>

                </div>

                <div class="tourney-pagination">
                    <button type="button" class="dot active" id="tdot-0" aria-label="${this.escapeAttr(tt('tourney_qf') || 'Četvrtfinale')}" aria-current="page"></button>
                    <button type="button" class="dot" id="tdot-1" aria-label="${this.escapeAttr(tt('tourney_sf') || 'Polufinale')}"></button>
                    <button type="button" class="dot" id="tdot-2" aria-label="${this.escapeAttr(finalTitle)}"></button>
                </div>
            </div>

            <style>
                .tourney-bracket-layout { width: 100%; height: 100%; min-height: 0; display: flex; flex-direction: column; overflow: hidden; }
                .tourney-carousel { display: flex; overflow-x: auto; overflow-y: hidden; scroll-snap-type: x mandatory; width: 100%; flex: 1 1 auto; min-height: 0; scrollbar-width: none; -ms-overflow-style: none; }
                .tourney-carousel::-webkit-scrollbar { display: none; }
                .tourney-page { flex: 0 0 100%; width: 100%; min-height: 0; scroll-snap-align: center; padding: 0 10px; display: flex; flex-direction: column; }
                .tourney-card { background: rgba(0,0,0,0.3); border: 1px solid rgba(255,255,255,0.05); border-radius: 12px; padding: 12px; flex: 1 1 auto; min-height: 0; overflow: hidden; display: flex; flex-direction: column; }
                .tourney-round-title { color: var(--gold-main); text-align: center; margin: 0 0 10px; font-size: 1.05rem; line-height: 1.15; letter-spacing: 0; border-bottom: 1px solid rgba(255,215,0,0.2); padding-bottom: 7px; flex: 0 0 auto; display: inline-flex; align-items: center; justify-content: center; gap: 7px; }
                .tourney-round-trophy { width: 22px; height: 22px; object-fit: contain; flex: 0 0 auto; filter: drop-shadow(0 2px 5px rgba(0,0,0,0.45)) drop-shadow(0 0 7px var(--gold-glow)); }
                .tourney-matches { width: 100%; flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; align-items: stretch; }
                .tourney-matches--qf { justify-content: space-between; gap: 7px; }
                .tourney-matches--sf { justify-content: center; gap: 28px; }
                .tourney-matches--f { justify-content: center; }
                .tourney-match { width: 100%; min-height: var(--match-min-height, 62px); background: rgba(0,0,0,0.5); border: 1px solid rgba(255,255,255,0.1); border-radius: 10px; display: flex; flex-direction: column; cursor: default; position: relative; overflow: hidden; transition: transform 0.1s, border-color 0.2s, box-shadow 0.2s; }
                .tourney-match--mine { border-color: var(--gold-main); box-shadow: 0 0 10px rgba(255,215,0,0.3); }
                .tourney-match--open { cursor: pointer; }
                .tourney-match--open:active { transform: scale(0.99); }
                .tourney-match--empty { justify-content: center; align-items: center; padding: 10px; box-sizing: border-box; background: rgba(0,0,0,0.4); border: 1px dashed rgba(255,215,0,0.3); }

                .tourney-pagination { display: flex; gap: 4px; justify-content: center; margin: 2px 0 0; flex-shrink: 0; }
                .tourney-pagination .dot { width: 44px; height: 44px; padding: 0; border: 0; border-radius: 50%; background: transparent; display: inline-grid; place-items: center; cursor: pointer; }
                .tourney-pagination .dot::before { content: ''; width: 10px; height: 10px; border-radius: 50%; background: var(--carousel-dot-idle); box-shadow: inset 0 0 3px rgba(0,0,0,0.5); transition: transform .2s ease, background .2s ease, box-shadow .2s ease; }
                .tourney-pagination .dot.active::before { background: var(--carousel-dot-active); transform: scale(1.35); box-shadow: 0 0 10px var(--carousel-dot-glow); }
                .tourney-pagination .dot:focus-visible { outline: 2px solid var(--carousel-dot-active); outline-offset: -2px; }
                @media (max-height: 700px) {
                    .tourney-card { padding: 10px; }
                    .tourney-round-title { margin-bottom: 8px; font-size: 1rem; padding-bottom: 6px; }
                    .tourney-matches--qf { gap: 5px; }
                    .tourney-matches--sf { gap: 18px; }
                    .tourney-pagination { margin-top: 0; }
                }
            </style>
        `;
        document.getElementById('tourney-carousel')?.addEventListener('scroll', () => this.updateTourneyPagination(), { passive: true });
        this.initTourneySwipe();
    }

    createMatchHTML(match, round, index) {
        if (!match || (!match.p1 && !match.p2)) {
            return `
                <div class="tourney-match tourney-match--empty" style="--match-min-height: 62px;">
                    <span style="color: var(--tourney-readable-ink, var(--text-main)); font-size: 0.8rem; font-weight: bold;">${this.escape(this.getTournamentReviewLabel(match) || '---')}</span>
                </div>`;
        }

        const myId = this.app.playerId;
        const isMyMatch = (match.p1 && match.p1.id === myId) || (match.p2 && match.p2.id === myId);

        const getPlayerHtml = (p, isTop) => {
            if (!p) {
                return `
                    <div style="display: flex; align-items: center; justify-content: space-between; padding: 6px 8px; ${isTop ? 'border-bottom: 1px solid rgba(255,215,0,0.1);' : ''}">
                        <div style="display: flex; align-items: center;">
                            <div style="width: 26px; height: 26px; border-radius: 50%; background: rgba(255,255,255,0.1); margin-right: 8px; flex-shrink: 0;"></div>
                            <span style="color: rgba(255,255,255,0.3); font-size: 0.8rem;">---</span>
                        </div>
                    </div>`;
            }

            let photo = this.playerPhotoUrl(p);
            let safeName = this.escape(p.name || tt('player_guest') || 'Igrač');
            let isWinner = match.winnerId === p.id;
            let isLoser = match.winnerId && match.winnerId !== p.id;

            let opacity = isLoser ? '0.4' : '1';
            let filter = isLoser ? 'grayscale(100%)' : 'none';
            let nameColor = isWinner ? 'var(--success)' : 'var(--text-main)';
            let fontWeight = isWinner ? '900' : '600';

            let powerIndex = p.pi || p.powerIndex;
            if (powerIndex === undefined || powerIndex === null || powerIndex === '') {
                powerIndex = '?';
            }
            powerIndex = this.escape(powerIndex);
            const powerMark = '<img class="tourney-participant-power-icon-green" data-theme-src="assets/green-soft-clay/canonical/statistics-overview/power-index-v1.png?v=1" loading="lazy" alt="" aria-hidden="true" decoding="async">';

            return `
                <div class="tourney-participant-row${isLoser ? ' is-loser' : ''}" style="display: flex; align-items: center; justify-content: space-between; padding: 5px 8px; ${isTop ? 'border-bottom: 1px solid rgba(255,215,0,0.1);' : ''} opacity: ${opacity}; filter: ${filter};">
                    <div class="tourney-participant-identity" style="display: flex; align-items: center; overflow: hidden; padding-right: 5px;">
                        <img src="${photo}" style="width: 24px; height: 24px; border-radius: 50%; object-fit: cover; border: 2px solid ${isWinner ? 'var(--success)' : 'rgba(255,215,0,0.4)'}; margin-right: 8px; flex-shrink: 0; box-shadow: 0 0 5px rgba(0,0,0,0.5);">
                        <span class="tourney-participant-name" style="font-size: 0.78rem; font-weight: ${fontWeight}; color: ${nameColor}; line-height: 1.15; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; word-break: break-word;">${safeName}</span>
                    </div>
                    <span class="tourney-participant-power" style="font-size: 0.62rem; color: var(--gold-main); font-weight: 900; flex-shrink: 0; text-shadow: 0 0 5px rgba(255,215,0,0.3);">${powerMark} ${powerIndex}</span>
                </div>
            `;
        };

        let statusDot = '';
        if (['double_dq', 'void'].includes(match.review?.kind)) {
            statusDot = '';
        } else if (match.rematchRequired && !match.winnerId) {
            statusDot = `<div style="position: absolute; top: -5px; right: -5px; width: 12px; height: 12px; background: #ff9800; border-radius: 50%; box-shadow: 0 0 8px #ff9800;"></div>`;
        } else if (match.timeAccepted && match.time) {
            statusDot = `<div style="position: absolute; top: -5px; right: -5px; width: 12px; height: 12px; background: var(--success); border-radius: 50%; box-shadow: 0 0 8px var(--success);"></div>`;
        } else if (match.proposedTime) {
            statusDot = `<div style="position: absolute; top: -5px; right: -5px; width: 12px; height: 12px; background: #ff9800; border-radius: 50%; box-shadow: 0 0 8px #ff9800;"></div>`;
        }

        const resultLabel = this.getMatchResultLabel(match);
        const drawReplayLabel = this.getMatchDrawReplayLabel(match);
        const resultHtml = resultLabel
            ? `<div class="tourney-completed-match-result" style="text-align: center; padding: 2px 8px; font-size: 0.7rem; line-height: 1.15; font-weight: 900; color: var(--gold-main); background: rgba(76,175,80,0.1); border-bottom: 1px solid var(--glass-border);"><img class="tourney-inline-match-state-green" data-theme-src="assets/green-soft-clay/canonical/tournament-states/state-match-complete-v1.png?v=1" loading="lazy" alt="" aria-hidden="true" decoding="async"><span>${resultLabel}</span></div>`
            : (drawReplayLabel ? `<div style="text-align: center; padding: 2px 8px; font-size: 0.66rem; line-height: 1.15; font-weight: 1000; color: #ffb74d; background: rgba(255,152,0,0.1); border-bottom: 1px solid rgba(255,152,0,0.18); text-shadow: 0 0 5px rgba(255,152,0,0.2);">${drawReplayLabel}</div>` : '');
        const cardMinHeight = (resultLabel || drawReplayLabel) ? '76px' : '62px';
        const canOpenMatch = Boolean(match.p1 && match.p2 && (this.state.status === 'finished' || this.isTournamentSchedulingUnlocked()));
        const matchClasses = [
            'tourney-match',
            isMyMatch ? 'tourney-match--mine' : '',
            canOpenMatch ? 'tourney-match--open' : ''
        ].filter(Boolean).join(' ');

        const clickAttr = canOpenMatch ? `onclick="app.tournamentManager.openMatchModal('${round}', ${index})"` : '';

        return `
            <div ${clickAttr} class="${matchClasses}" style="--match-min-height: ${cardMinHeight};">
                ${statusDot}
                ${getPlayerHtml(match.p1, true)}
                ${resultHtml}
                ${getPlayerHtml(match.p2, false)}
            </div>
        `;
    }

    openMatchModal(round, index) {
        if (this.state.status !== 'finished' && !this.isTournamentSchedulingUnlocked()) {
            this.showSchedulingLockedMessage();
            return;
        }

        const match = this.state.bracket?.[round]?.[index];
        if (!match || !match.p1 || !match.p2) return;
        if (['double_dq', 'void'].includes(match.review?.kind)) {
            this.app.modal.alert(this.escape(match.review.kind === 'void' ? tt('tourney_review_void_detail') : tt('tourney_review_double_dq')),
                this.getTournamentReviewLabel(match), { contextClass: 'tournament' });
            return;
        }
        if (!match.winnerId && window.tournamentSchedulingCore?.isScheduled(match)) {
            this.openManagedMatchModal(round, index);
            return;
        }

        const myId = this.app.playerId;
        const isMyMatch = match.p1.id === myId || match.p2.id === myId;
        const rematchNoticeHtml = this.getMatchDrawReplayNoticeHTML(match);
        let akcijeHtml = '';

        if (match.winnerId) {
            const winnerName = this.escape(match.winnerId === match.p1.id ? match.p1.name : match.p2.name);
            const finalistName = this.escape(match.winnerId === match.p1.id ? match.p2.name : match.p1.name);
            const resultLabel = this.getMatchResultLabel(match);
            const technicalReason = this.isTechnicalMatchResult(match)
                ? this.escape(this.getTechnicalReasonLabel(match.technicalWinReason))
                : '';
            const resultHtml = resultLabel
                ? `<div style="margin-top: 8px; color: var(--text-main); font-size: 0.95rem;">${this.tr('tourney_result', 'Rezultat')}: <strong style="color: var(--gold-main);">${resultLabel}</strong>${technicalReason ? ` <span style="color: var(--text-muted); font-size: 0.82rem;">(${technicalReason})</span>` : ''}</div>`
                : '';
            const drawCountLabel = this.getMatchDrawCountLabel(match);
            const drawCountHtml = drawCountLabel
                ? `<div style="margin-top: 5px; color: var(--text-muted); font-size: 0.82rem;">${this.escape(drawCountLabel)}</div>`
                : '';
            const greenResultIcon = round === 'f'
                ? 'assets/green-soft-clay/canonical/tournament-awards/champion-trophy-v1.png?v=1'
                : 'assets/green-soft-clay/canonical/tournament-states/state-match-complete-v1.png?v=1';
            const finalistHtml = round === 'f'
                ? `<div class="tourney-finalist-result"><img class="tourney-finalist-result-icon-canonical" src="${getTournamentFinalistSource()}" loading="lazy" alt="" aria-hidden="true" decoding="async"><span>${tt('tourney_finalist_title') || 'Finalista'}: <strong>${finalistName}</strong></span></div>`
                : '';
            akcijeHtml = `<div class="tourney-match-result" style="color: var(--success); font-size: 1.1rem; padding: 10px; background: var(--tourney-modal-status-fill, rgba(76, 175, 80, 0.1)); border-radius: 8px;">${tt('tourney_winner') || 'Pobednik:'} <strong style="text-transform: uppercase;">${winnerName}</strong> <img class="tourney-match-result-icon-green" data-theme-src="${greenResultIcon}" loading="lazy" alt="" aria-hidden="true" decoding="async">${finalistHtml}${resultHtml}${drawCountHtml}</div>`;
        }
        else if (isMyMatch) {
            if (match.timeAccepted) {
                const replayScheduleHtml = match.rematchRequired ? `
                    <hr style="border: 0; border-top: 1px dashed rgba(255,255,255,0.1); margin: 15px 0;">
                    <div style="text-align: left; margin-bottom: 10px;">
                        <label style="font-size: 0.75rem; color: var(--text-muted);">${tt('tourney_want_to_change_time') || 'Želite da promenite termin?'}</label>
                        <input type="datetime-local" id="tourney-time-input" class="modal-input" style="margin-top: 5px; font-size: 1rem;">
                    </div>
                    <button class="btn-menu btn-secondary" style="width: 100%;" onclick="app.tournamentManager.proposeTime('${round}', ${index})">${tt('tourney_schedule_new_time') || 'Zakaži novi termin'}</button>
                ` : '';
                akcijeHtml = `
                    ${rematchNoticeHtml}
                    <div style="background: var(--tourney-modal-status-fill, rgba(76, 175, 80, 0.1)); padding: 15px; border-radius: 8px; margin-bottom: 15px; border: 1px solid var(--success);">
                        <p style="color: var(--success); font-weight: bold; margin-bottom: 5px;">${tt('tourney_time_agreed') || 'Vreme meča je dogovoreno!'}</p>
                        <p style="font-size: 1.1rem;">${this.formatDate(match.time)}</p>
                    </div>
                    <button class="btn-menu btn-primary tourney-start-match-button" style="width: 100%; font-size: 1.1rem; padding: 15px;" onclick="app.tournamentManager.startDuel('${round}', ${index})"><img class="tourney-inline-active-match-icon-green" data-theme-src="assets/green-soft-clay/canonical/tournament-states/state-match-active-v1.png?v=1" loading="lazy" alt="" aria-hidden="true" decoding="async"><span>${match.rematchRequired ? (tt('tourney_replay_match') || 'POKRENI PONAVLJANJE') : (tt('tourney_start_match') || 'POKRENI MEČ')}</span></button>
                    ${replayScheduleHtml}
                `;
            }
            else if (match.proposedTime) {
                if (match.proposedById === myId) {
                    akcijeHtml = `
                        ${rematchNoticeHtml}
                        <div style="background: var(--tourney-modal-status-fill, rgba(255, 152, 0, 0.1)); padding: 15px; border-radius: 8px; margin-bottom: 15px; border: 1px solid var(--tourney-warning, #ff9800);">
                            <p style="color: var(--tourney-warning, #ff9800); font-weight: bold; margin-bottom: 5px;">${tt('tourney_waiting_opp_response') || 'Čeka se odgovor protivnika'}</p>
                            <p style="font-size: 0.9rem; color: var(--text-main);">${tt('tourney_you_proposed') || 'Predložili ste:'} <strong>${this.formatDate(match.proposedTime)}</strong></p>
                        </div>
                        <div style="text-align: left; margin-bottom: 10px;">
                            <label style="font-size: 0.75rem; color: var(--text-muted);">${tt('tourney_want_to_change_time') || 'Želite da promenite termin?'}</label>
                            <input type="datetime-local" id="tourney-time-input" class="modal-input" style="margin-top: 5px; font-size: 1rem;">
                        </div>
                        <button class="btn-menu btn-secondary" style="width: 100%;" onclick="app.tournamentManager.proposeTime('${round}', ${index})">${tt('tourney_change_proposal') || 'Promeni predlog'}</button>
                    `;
                } else {
                    akcijeHtml = `
                        ${rematchNoticeHtml}
                        <div style="background: var(--tourney-modal-status-fill, rgba(33, 150, 243, 0.1)); padding: 15px; border-radius: 8px; margin-bottom: 15px; border: 1px solid var(--tourney-info, #2196F3);">
                            <p style="color: var(--tourney-info, #2196F3); font-weight: bold; margin-bottom: 5px;">${tt('tourney_opp_proposes_time') || 'Protivnik predlaže vreme:'}</p>
                            <p style="font-size: 1.1rem; color: var(--text-main); font-weight: bold;">${this.formatDate(match.proposedTime)}</p>
                        </div>
                        <button class="btn-menu" style="width: 100%; background: var(--success); color: var(--tourney-action-ink, white); border: none; margin-bottom: 15px; padding: 15px; box-shadow: var(--tourney-action-shadow, 0 0 10px rgba(76, 175, 80, 0.4));" onclick="app.tournamentManager.acceptTime('${round}', ${index})">${tt('tourney_accept_time') || 'PRIHVATI TERMIN'}</button>

                        <hr style="border: 0; border-top: 1px dashed rgba(255,255,255,0.1); margin: 15px 0;">

                        <div style="text-align: left; margin-bottom: 10px;">
                            <label style="font-size: 0.75rem; color: var(--text-muted);">${tt('tourney_not_suit_q') || 'Ne odgovara Vam? Predložite drugo vreme:'}</label>
                            <input type="datetime-local" id="tourney-time-input" class="modal-input" style="margin-top: 5px; font-size: 1rem;">
                        </div>
                        <button class="btn-menu btn-secondary" style="width: 100%;" onclick="app.tournamentManager.proposeTime('${round}', ${index})">${tt('tourney_propose_new_time') || 'Predloži novo vreme'}</button>
                    `;
                }
            }
            else {
                akcijeHtml = `
                    ${rematchNoticeHtml}
                    <div style="background: rgba(0,0,0,0.2); padding: 15px; border-radius: 8px; margin-bottom: 15px; border: 1px solid var(--glass-border);">
                        <p style="font-size:0.85rem; color:var(--text-muted); margin-bottom:15px;">${tt('tourney_time_not_scheduled') || 'Vreme odigravanja meča još uvek nije zakazano.'}</p>
                        <div style="text-align: left;">
                            <label style="font-size: 0.75rem; color: var(--gold-main); font-weight: bold; letter-spacing: 1px;">${tt('tourney_choose_time_match') || 'Izaberite termin za meč:'}</label>
                            <input type="datetime-local" id="tourney-time-input" class="modal-input" style="margin-top: 5px; font-size: 1rem;">
                        </div>
                    </div>
                    <button class="btn-menu btn-primary" style="width: 100%;" onclick="app.tournamentManager.proposeTime('${round}', ${index})">${tt('tourney_schedule_match') || 'Zakaži meč'}</button>
                `;
            }
        }
        else {
            akcijeHtml = match.rematchRequired
                ? `${rematchNoticeHtml}<p style="color: var(--text-muted); font-size:0.85rem; padding: 14px 10px; background: rgba(0,0,0,0.2); border-radius: 8px;">${tt('tourney_draw_waiting_replay') || 'Meč čeka ponavljanje.'}</p>`
                : `<p style="color: var(--text-muted); font-size:0.85rem; padding: 20px 0; background: rgba(0,0,0,0.2); border-radius: 8px;">${tt('tourney_not_your_match') || 'Ovo nije Vaš meč. Čekamo ishod ovog duela.'}</p>`;
        }

        const titleFallback = tt('tourney_match_title') || 'TURNIRSKI MEČ';
            const p1Name = this.escape(match.p1.name || tt('player_guest') || 'Igrač');
            const p2Name = this.escape(match.p2.name || tt('player_guest') || 'Igrač');

        const duelIcon = match.winnerId
            ? (round === 'f'
                ? 'assets/green-soft-clay/canonical/tournament-awards/champion-trophy-v1.png?v=1'
                : 'assets/green-soft-clay/canonical/tournament-states/state-match-complete-v1.png?v=1')
            : 'assets/green-soft-clay/canonical/tournament-states/state-match-active-v1.png?v=1';
        this.app.modal.alert(`
            <div style="text-align:center;">
                <img class="tourney-duel-heading-icon" data-theme-src="${duelIcon}" loading="lazy" alt="" aria-hidden="true" decoding="async">
                <h3 style="color:var(--gold-main); margin-bottom: 5px; font-size: 1.4rem;">${p1Name} <span style="color:var(--text-muted); font-size:0.9rem;">VS</span> ${p2Name}</h3>
                <hr style="border: 0; border-top: 1px solid rgba(255,215,0,0.2); margin: 15px 0;">
                ${akcijeHtml}
            </div>
        `, titleFallback);
    }

    openManagedMatchModal(round, index) {
        const match = this.state.bracket[round][index];
        const s = match.scheduling;
        const core = window.tournamentSchedulingCore;
        const now = this.tournamentNow();
        const mine = [match.p1.id, match.p2.id].includes(this.app.playerId);
        const expired = now >= s.deadlineAt;
        const pending = s.pending;
        const pendingExpired = core.responseExpired(match, now);
        const attendanceCore = window.tournamentAdjudicationCore;
        const attendance = mine && attendanceCore?.isManaged(this.state) ? attendanceCore.windowFor(match) : null;
        const canCheckIn = Boolean(attendance && now >= attendance.opens && now <= attendance.closes);
        this.managedSchedulingView = { round, index, cycleId: this.state.registrationCycleId,
            scheduleId: s.id, revision: s.revision, proposalId: pending?.id, acceptedId: s.accepted?.id };
        this.managedSchedulingPhase = { expired, pendingExpired, canCheckIn };
        const line = (key, value, extra = '') => `<div class="tourney-scheduling-line ${extra}"><span>${this.escape(tt(key))}</span><strong>${this.escape(this.readinessDeadline(value))}</strong></div>`;
        const agreed = s.accepted ? `<section class="tourney-scheduling-block">${line('tourney_schedule_agreed', s.accepted.at)}
            ${mine && !expired ? `<p class="tourney-scheduling-note">${tt('tourney_schedule_preserved')}</p>` : ''}</section>` : '';
        const offer = pending ? `<section class="tourney-scheduling-block">${line(pending.by === this.app.playerId ? 'tourney_you_proposed' : 'tourney_opp_proposes_time', pending.at)}
            ${line('tourney_schedule_reply_due', pending.replyDueAt)}
            ${pendingExpired ? `<p class="tourney-scheduling-status">${tt('tourney_schedule_response_expired')}</p>` : ''}
            ${mine && !expired && !pendingExpired && pending.by !== this.app.playerId ? `<button class="btn-menu btn-primary" data-schedule-action onclick="app.tournamentManager.acceptTime('${round}',${index})">${tt('tourney_accept_time')}</button>` : ''}</section>` : '';
        const firstDue = !s.firstProposedAt ? line('tourney_schedule_first_due', s.firstProposalDueAt) : '';
        const form = mine && !expired && now + core.MIN_LEAD_MS < s.deadlineAt ? `<section class="tourney-scheduling-block">
            <label for="tourney-time-input">${tt('tourney_schedule_input')}</label>
            <input type="datetime-local" id="tourney-time-input" class="modal-input" min="${core.localInput(Math.ceil((now + core.MIN_LEAD_MS) / 60000) * 60000)}" max="${core.localInput(s.deadlineAt - 1)}">
            <button class="btn-menu btn-secondary" data-schedule-action onclick="app.tournamentManager.proposeTime('${round}',${index})">${tt('tourney_schedule_send')}</button></section>` : '';
        this.app.modal.alert(`<div class="tourney-scheduling">
            <h3>${this.escape(match.p1.name)} <span>VS</span> ${this.escape(match.p2.name)}</h3>
            ${this.getMatchDrawReplayNoticeHTML(match)}
            ${line('tourney_schedule_deadline', s.deadlineAt, 'tourney-scheduling-deadline')}
            <p class="tourney-scheduling-note">${tt('tourney_schedule_zone')}</p>
            ${firstDue}
            ${match.review?.kind === 'extension' ? `<p class="tourney-scheduling-status">${tt('tourney_review_extension')}</p>` : ''}
            ${expired ? `<p class="tourney-scheduling-status">${tt('tourney_schedule_expired')}</p>` : ''}
            ${agreed}${offer}
            ${canCheckIn ? `<section class="tourney-scheduling-block">
                <button class="btn-menu btn-secondary" onclick="app.tournamentManager.checkInForTournamentMatch('${round}',${index})">${tt('tourney_attendance_checkin')}</button>
                <p id="tourney-attendance-status" class="tourney-scheduling-note" aria-live="polite"></p></section>` : ''}
            ${mine && !expired && s.accepted ? `<button class="btn-menu btn-primary" data-schedule-action onclick="app.tournamentManager.startDuel('${round}',${index})">${tt(match.rematchRequired ? 'tourney_replay_match' : 'tourney_start_match')}</button>` : ''}
            ${form}
            ${!mine ? `<p class="tourney-scheduling-note">${tt('tourney_not_your_match')}</p>` : ''}
        </div>`, tt('tourney_match_title'), { contextClass: 'tournament' });
        clearTimeout(this.managedSchedulingTimer);
        const nextChange = Math.min(expired ? Infinity : s.deadlineAt, pending && !pendingExpired ? pending.replyDueAt : Infinity,
            attendance && now < attendance.opens ? attendance.opens : canCheckIn ? attendance.closes : Infinity);
        this.updateTournamentAttendanceStatus();
        if (Number.isFinite(nextChange)) this.managedSchedulingTimer = setTimeout(() => this.refreshManagedMatchModal(), Math.max(1, nextChange - now + 50));
    }

    refreshManagedMatchModal() {
        const overlay = document.getElementById('custom-modal-overlay');
        const view = this.managedSchedulingView;
        if (!view || !overlay?.querySelector('.tourney-scheduling') || overlay.style.display === 'none') return;
        const current = this.state.bracket?.[view.round]?.[view.index];
        if (this.state.registrationCycleId !== view.cycleId || !current?.p1 || !current.p2) {
            this.app.modal.close();
            return;
        }
        const s = current.scheduling;
        const now = this.tournamentNow();
        const attendanceCore = window.tournamentAdjudicationCore;
        const attendance = attendanceCore?.isManaged(this.state) && [current.p1.id, current.p2.id].includes(this.app.playerId)
            ? attendanceCore.windowFor(current) : null;
        const canCheckIn = Boolean(attendance && now >= attendance.opens && now <= attendance.closes);
        if (!current.winnerId && s?.id === view.scheduleId && s.revision === view.revision
            && this.managedSchedulingPhase.expired === (now >= s.deadlineAt)
            && this.managedSchedulingPhase.canCheckIn === canCheckIn
            && !attendanceCore?.terminal(current)
            && this.managedSchedulingPhase.pendingExpired === window.tournamentSchedulingCore.responseExpired(current, now)) return;
        const draft = document.getElementById('tourney-time-input')?.value;
        this.openMatchModal(view.round, view.index);
        const input = document.getElementById('tourney-time-input');
        if (input && s?.id === view.scheduleId && draft) input.value = draft;
    }

    updateTournamentAttendanceStatus() {
        const label = document.getElementById('tourney-attendance-status');
        const session = this.tournamentAttendance;
        const view = this.managedSchedulingView;
        if (!label || !session || session.input.scheduleId !== view?.scheduleId || session.input.acceptedId !== view.acceptedId) return;
        const text = tt(session.begin ? 'tourney_attendance_pending' : 'tourney_attendance_wait');
        if (label.textContent !== text) label.textContent = text;
    }

    checkInForTournamentMatch(round, index) {
        const input = this.managedSchedulingView;
        const match = this.state.bracket?.[round]?.[index];
        const core = window.tournamentAdjudicationCore;
        if (!core?.isManaged(this.state) || input?.round !== round || input.index !== index || input.scheduleId !== match?.scheduling?.id
            || input.acceptedId !== match.scheduling.accepted?.id || !this.app.socket?.connected) return;
        const current = this.tournamentAttendance;
        if (current?.input.scheduleId === input.scheduleId && current.input.acceptedId === input.acceptedId && current.uid === this.app.playerId) return;
        const session = { input: { ...input }, uid: this.app.playerId, begin: true, inFlight: false };
        clearInterval(this.tournamentAttendanceTimer);
        this.tournamentAttendance = session;
        const tick = () => {
            const live = this.state.bracket?.[round]?.[index];
            const window = core.windowFor(live);
            const now = this.tournamentNow();
            if (!window || now > window.closes || this.app.playerId !== session.uid || this.state.registrationCycleId !== input.cycleId
                || live.scheduling.id !== input.scheduleId || live.scheduling.accepted?.id !== input.acceptedId) {
                clearInterval(this.tournamentAttendanceTimer);
                this.tournamentAttendance = null;
                return;
            }
            const socket = this.app.socket;
            if (now < window.opens || !socket?.connected || session.inFlight || this.app.gameActive || document.hidden
                || this.app.appLifecyclePaused || this.app.nativeAppActive === false
                || !document.getElementById('tournament-screen')?.classList.contains('active')) return;
            session.inFlight = true;
            const retry = setTimeout(() => { session.inFlight = false; }, 8000);
            socket.emit('tourney_attendance', { ...session.input, begin: session.begin, ...this.tournamentProtocolFields() }, reply => {
                clearTimeout(retry);
                session.inFlight = false;
                if (reply?.ok && this.tournamentAttendance === session) {
                    session.begin = false;
                    this.updateTournamentAttendanceStatus();
                }
            });
        };
        this.tournamentAttendanceTimer = setInterval(tick, core.PING_MS);
        this.updateTournamentAttendanceStatus();
        tick();
    }

    sendManagedSchedulingAction(event, round, index, extra = {}) {
        const view = this.managedSchedulingView;
        if (this.pendingSchedulingAction || !view || view.round !== round || view.index !== index || !this.app.socket?.connected) return;
        this.pendingSchedulingAction = view;
        this.app.socket.emit(event, { ...view, ...extra, ...this.tournamentProtocolFields() });
        this.app.modal.close();
        setTimeout(() => {
            if (this.pendingSchedulingAction !== view) return;
            this.pendingSchedulingAction = null;
            this.app.socket?.emit('tourney_get_state');
        }, 12000);
    }

    proposeTime(round, index) {
        if (!this.isTournamentSchedulingUnlocked()) {
            this.showSchedulingLockedMessage();
            return;
        }

        const input = document.getElementById('tourney-time-input');
        if (!input || !input.value) {
            this.app.modal.alert(tt('tourney_alert_select_time') || "Molimo Vas da prvo izaberete vreme u kalendaru!", tt('tourney_alert_warning') || "UPOZORENJE");
            return;
        }

        this.app.soundMgr.click();

        if (window.tournamentSchedulingCore?.isManaged(this.state)) {
            const value = window.tournamentSchedulingCore.parseTime(input.value);
            const now = this.tournamentNow();
            const deadline = this.state.bracket?.[round]?.[index]?.scheduling?.deadlineAt;
            if (!Number.isFinite(value) || value < now + window.tournamentSchedulingCore.MIN_LEAD_MS || value >= deadline) {
                this.app.modal.alert(tt('tourney_schedule_invalid_time'), tt('warning_title'), { contextClass: 'tournament' });
                return;
            }
            return this.sendManagedSchedulingAction('tourney_propose_time', round, index, { proposedTime: new Date(value).toISOString() });
        }

        if (this.app.socket) {
            this.app.socket.emit('tourney_propose_time', {
                round: round,
                index: index,
                proposedTime: input.value,
                playerId: this.app.playerId
            });
        }

        const overlay = document.querySelector('.modal-overlay[style*="display: flex"]');
        if (overlay) overlay.style.display = 'none';
    }

    acceptTime(round, index) {
        if (!this.isTournamentSchedulingUnlocked()) {
            this.showSchedulingLockedMessage();
            return;
        }

        this.app.soundMgr.click();
        if (window.tournamentSchedulingCore?.isManaged(this.state)) return this.sendManagedSchedulingAction('tourney_accept_time', round, index);

        if (this.app.socket) {
            this.app.socket.emit('tourney_accept_time', { round, index });
        }

        const overlay = document.querySelector('.modal-overlay[style*="display: flex"]');
        if (overlay) overlay.style.display = 'none';
    }

    startDuel(round, index) {
        if (!this.isTournamentSchedulingUnlocked()) {
            this.showSchedulingLockedMessage();
            return;
        }

        const match = this.state.bracket[round][index];
        const myId = this.app.playerId;
        const opponent = match.p1.id === myId ? match.p2 : match.p1;

        this.app.soundMgr.click();

        if (this.app.socket) {
            this.app.socket.emit('tourney_start_duel', {
                round,
                index,
                targetId: opponent.id,
                opponentName: opponent.name,
                ...this.tournamentProtocolFields(),
                ...(window.tournamentSchedulingCore?.isManaged(this.state) ? {
                    cycleId: this.managedSchedulingView?.cycleId,
                    scheduleId: this.managedSchedulingView?.scheduleId,
                    acceptedId: this.managedSchedulingView?.acceptedId
                } : {})
            });
        }

        const overlay = document.querySelector('.modal-overlay[style*="display: flex"]');
        if (overlay) overlay.style.display = 'none';
    }
}
