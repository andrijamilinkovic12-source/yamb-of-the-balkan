// server.js - FIX: KOMPLETAN CLOUD SAVE SISTEM + ORPHAN SOCKET SYNC FIX + GRACE PERIOD STABILITY + STATE DESYNC FIX

require('dotenv').config(process.env.YAMB_RUNTIME_ENV === 'test' && process.env.YAMB_TEST_ENV_FILE
    ? { path: process.env.YAMB_TEST_ENV_FILE } : undefined);

if (require.main === module && /^(production|prod)$/i.test(process.env.YAMB_RUNTIME_ENV || 'production')) {
    require('./scripts/start-single-instance.cjs').startDrain({ port: Number(process.env.PORT) || 3000,
        load: () => { delete require.cache[__filename]; require(__filename); } });
    return;
}

const express = require('express');
const http = require('http');
const { Server } = require("socket.io");
const mongoose = require('mongoose');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const { createGlobalChatActivity } = require('./lib/global-chat-activity');
const { createGlobalChatMutations, persistGlobalChatMutation } = require('./lib/global-chat-mutations');
const { createGlobalChatModeration } = require('./lib/global-chat-moderation');
const { createGlobalChatModerationStore } = require('./lib/global-chat-moderation-store');
const { createDuelChat } = require('./lib/duel-chat');
const powerIndexCore = require('./www/powerIndexCore');
const dailyChallengeCore = require('./www/dailyChallengeCore');
const tournamentReadinessCore = require('./www/tournamentReadinessCore');
const tournamentSchedulingCore = require('./www/tournamentSchedulingCore');
const tournamentNotificationsCore = require('./www/tournamentNotificationsCore');
const tournamentAudit = require('./lib/tournament-match-audit');
const { createMail, appendMail, parseGameNotices, registerPlayerMailbox } = require('./lib/player-mailbox');
const { createMailboxStore, mailboxEntrySchema } = require('./lib/player-mailbox-store');
const { createTournamentMailbox } = require('./lib/tournament-mailbox');
const { startPlayUpdateNotices } = require('./lib/play-update-notices');
const { createPlayerReferrals, REFERRAL_REWARDS } = require('./lib/player-referrals');
const PLAYER_REFERRALS_ENABLED = process.env.YAMB_REFERRALS_ENABLED !== 'false';
const { createTournamentMailWarnings } = require('./lib/tournament-mail-warnings');
const { isRecentMailboxEvent } = require('./lib/mailbox-event-time');
const { tournamentChampionNotice, leagueChampionNotice, persistChampionNotice } = require('./lib/mailbox-champions');
const { leaderboardRecordNotice, publishLeaderboardRecordNotice } = require('./lib/mailbox-leaderboard');
const { installLeagueRankMail, publishLeagueRankMail } = require('./lib/league-rank-mail');
const { installStatisticsMail, publishStatisticsMail } = require('./lib/statistics-mail');
const { CATEGORIES: SUPPORT_CATEGORIES, createPlayerSupport } = require('./lib/player-support');
const tournamentAdjudicationCore = require('./www/tournamentAdjudicationCore');
const tournamentAdjudication = require('./lib/tournament-adjudication');
const tournamentReliability = require('./www/tournamentReliabilityCore');
const { createTournamentReadinessService } = require('./lib/tournament-readiness');
const { createTournamentReadinessStore } = require('./lib/tournament-readiness-store');
const { createProfileWrites } = require('./lib/profile-writes');
const { createAdMobRewardClaims } = require('./lib/admob-reward-claims');
const { createLegacyTournamentWithdrawals } = require('./lib/legacy-tournament-withdrawals');
const { createLegacyTournamentRegistration, registrationSnapshotFilter } = require('./lib/legacy-tournament-registration');
const { walletState, changeDucats, walletUpdate } = require('./lib/ducat-wallet');
const { createShopPurchases } = require('./lib/shop-purchases');
const { removeFriendship } = require('./lib/friendships');
const profileWrites = createProfileWrites();
const leaderboardWrites = createProfileWrites();
const legacyTournamentWrites = createProfileWrites();
const { createTournamentSchedulingRuntime } = require('./lib/tournament-scheduling-runtime');
const {
    createAccountDeletion, scrubEmbedded: scrubDeletedAccountReferences,
    referenceHashes: deletionReferenceHashes, hash: deletionIdentityHash
} = require('./lib/account-deletion');
const { createAnalyticsDeletion } = require('./lib/analytics-deletion');
const { createAnalyticsPrivacy } = require('./lib/analytics-privacy');
const { createPushDeliveryPolicy } = require('./lib/push-delivery-policy');
const {
    getServerRuntimeDescriptor,
    validateStagingFirebaseRuntime
} = require('./scripts/reconnect-staging-safety');

const MAINTENANCE_MODE = /^(?:1|true|yes|on)$/i.test(String(process.env.MAINTENANCE_MODE || '').trim());
const MAINTENANCE_RETRY_AFTER_SECONDS = 300;
const MAINTENANCE_PAGE_PATH = path.join(__dirname, 'www', 'maintenance.html');
const SERVER_RUNTIME = getServerRuntimeDescriptor(process.env);
const pushDeliveryPolicy = createPushDeliveryPolicy({ environment: SERVER_RUNTIME.environment, env: process.env });

let firebaseAuth = null;
let firebaseMessaging = null;
let firebaseAppCheck = null;
let firebaseAdminProjectId = null;
let firebaseAdminCredentialSource = 'none';
let firebaseWebApiKey = process.env.FIREBASE_WEB_API_KEY || process.env.FIREBASE_API_KEY || '';
const FIREBASE_APP_CHECK_ENFORCE = /^(?:1|true|yes|on)$/i.test(String(process.env.FIREBASE_APP_CHECK_ENFORCE || '').trim());
// Deployment is deliberately opt-in until isolated account-deletion QA passes.
const ACCOUNT_DELETION_ENABLED = /^(?:1|true)$/i.test(process.env.ACCOUNT_DELETION_ENABLED || '');
const ANALYTICS_PRIVACY_ENABLED = /^(?:1|true)$/i.test(process.env.ANALYTICS_PRIVACY_ENABLED || '');
// Enable only after all tournament rollout steps and client compatibility QA.
const TOURNAMENT_READINESS_ENABLED = /^(?:1|true)$/i.test(process.env.TOURNAMENT_READINESS_ENABLED || '')
    && (SERVER_RUNTIME.environment !== 'production' || /^(?:1|true)$/i.test(process.env.TOURNAMENT_ROLLOUT_APPROVED || ''));
let analyticsGoogleAuth = null;
if (ANALYTICS_PRIVACY_ENABLED && !ACCOUNT_DELETION_ENABLED) {
    throw new Error('Account deletion must be enabled before account-linked Analytics.');
}
if (SERVER_RUNTIME.environment === 'production' && ACCOUNT_DELETION_ENABLED && !ANALYTICS_PRIVACY_ENABLED) {
    throw new Error('Production account deletion requires the reviewed Analytics deletion integration.');
}
const analyticsProvider = ANALYTICS_PRIVACY_ENABLED ? createAnalyticsDeletion({
    propertyId: process.env.ANALYTICS_PROPERTY_ID,
    productionPropertyId: '527510324', environment: SERVER_RUNTIME.environment,
    getAccessToken: async () => {
        if (!analyticsGoogleAuth) throw new Error('analytics_credentials_unavailable');
        const token = await analyticsGoogleAuth.getAccessToken();
        return token;
    }
}) : null;
const analyticsPrivacy = createAnalyticsPrivacy({
    enabled: ANALYTICS_PRIVACY_ENABLED,
    getDb: () => mongoose.connection.readyState === 1 ? mongoose.connection.db : null,
    getAuth: () => firebaseAuth,
    guardWrite: values => accountDeletion.guardWrite(values),
    provider: analyticsProvider
});
if (SERVER_RUNTIME.environment === 'production' && process.env.FIREBASE_AUTH_EMULATOR_HOST) {
    throw new Error('Firebase Authentication emulator must never be used in production.');
}
if (ACCOUNT_DELETION_ENABLED && process.env.ACCOUNT_DELETION_SINGLE_INSTANCE !== 'true') {
    throw new Error('Account deletion requires a confirmed single server instance; multi-instance deployment needs distributed write coordination.');
}
const accountDeletion = createAccountDeletion({
    enabled: ACCOUNT_DELETION_ENABLED,
    analytics: ANALYTICS_PRIVACY_ENABLED ? analyticsPrivacy : null,
    getDb: () => mongoose.connection.readyState === 1 ? mongoose.connection.db : null,
    getAuth: () => firebaseAuth,
    getModels: () => mongoose.models,
    monitorId: uid => monitorActivityId(uid),
    beforeDelete: (uid, replacement) => prepareRuntimeForAccountDeletion(uid, replacement)
});
accountDeletion.installWriteGuards(mongoose);

function getFirebaseCredentialSource() {
    if (process.env.FIREBASE_SERVICE_ACCOUNT) return 'FIREBASE_SERVICE_ACCOUNT';
    if (process.env.FIREBASE_ADMIN_CREDENTIALS) return 'FIREBASE_ADMIN_CREDENTIALS';
    if (process.env.FIREBASE_SERVICE_ACCOUNT_BASE64) return 'FIREBASE_SERVICE_ACCOUNT_BASE64';
    if (process.env.FIREBASE_SERVICE_ACCOUNT_PATH) return 'FIREBASE_SERVICE_ACCOUNT_PATH';
    if (process.env.GOOGLE_APPLICATION_CREDENTIALS) return 'GOOGLE_APPLICATION_CREDENTIALS';
    if (process.env.FIREBASE_CONFIG) return 'FIREBASE_CONFIG';
    if (process.env.GOOGLE_CLOUD_PROJECT) return 'GOOGLE_CLOUD_PROJECT';
    if (process.env.GCLOUD_PROJECT) return 'GCLOUD_PROJECT';
    return 'none';
}

function getConfiguredFirebaseProjectId(serviceAccount = null) {
    return serviceAccount?.project_id ||
        process.env.GOOGLE_CLOUD_PROJECT ||
        process.env.GCLOUD_PROJECT ||
        null;
}

function readAndroidGoogleServices() {
    try {
        const googleServicesPath = path.join(__dirname, 'android', 'app', 'google-services.json');
        return JSON.parse(fs.readFileSync(googleServicesPath, 'utf8'));
    } catch (err) {
        return null;
    }
}

function getFirebaseWebApiKey() {
    if (firebaseWebApiKey) return firebaseWebApiKey;

    const googleServices = readAndroidGoogleServices();
    const key = googleServices?.client?.[0]?.api_key?.[0]?.current_key || '';
    if (key) firebaseWebApiKey = key;
    return firebaseWebApiKey;
}

function parseFirebaseServiceAccount() {
    let raw = process.env.FIREBASE_SERVICE_ACCOUNT || process.env.FIREBASE_ADMIN_CREDENTIALS || '';

    if (!raw && process.env.FIREBASE_SERVICE_ACCOUNT_BASE64) {
        raw = Buffer.from(process.env.FIREBASE_SERVICE_ACCOUNT_BASE64, 'base64').toString('utf8');
    }

    if (!raw && process.env.FIREBASE_SERVICE_ACCOUNT_PATH) {
        raw = fs.readFileSync(process.env.FIREBASE_SERVICE_ACCOUNT_PATH, 'utf8');
    }

    if (!raw) return null;

    const parsed = JSON.parse(raw);
    if (parsed.private_key) {
        parsed.private_key = parsed.private_key.replace(/\\n/g, '\n');
    }
    return parsed;
}

try {
    const { cert, getApps, getApp, initializeApp } = require('firebase-admin/app');
    const { getAppCheck } = require('firebase-admin/app-check');
    const { getAuth } = require('firebase-admin/auth');
    const { getMessaging } = require('firebase-admin/messaging');
    const serviceAccount = parseFirebaseServiceAccount();
    firebaseAdminCredentialSource = getFirebaseCredentialSource();
    firebaseAdminProjectId = getConfiguredFirebaseProjectId(serviceAccount);
    const stagingProjectIdOnlyAuth = SERVER_RUNTIME.environment === 'staging' &&
        !serviceAccount &&
        !process.env.GOOGLE_APPLICATION_CREDENTIALS &&
        !process.env.FIREBASE_CONFIG &&
        firebaseAdminProjectId === process.env.YAMB_STAGING_FIREBASE_PROJECT_ID;
    const hasDefaultCredentials = Boolean(
        process.env.GOOGLE_APPLICATION_CREDENTIALS ||
        process.env.FIREBASE_CONFIG ||
        process.env.GOOGLE_CLOUD_PROJECT ||
        process.env.GCLOUD_PROJECT
    );
    const appOptions = serviceAccount
        ? { credential: cert(serviceAccount) }
        : (stagingProjectIdOnlyAuth ? { projectId: firebaseAdminProjectId } : undefined);

    if (serviceAccount || hasDefaultCredentials) {
        const firebaseApp = getApps().length ? getApp() : initializeApp(appOptions);
        firebaseAuth = getAuth(firebaseApp);
        if (ANALYTICS_PRIVACY_ENABLED) {
            const { GoogleAuth } = require('google-auth-library');
            analyticsGoogleAuth = new GoogleAuth({
                ...(serviceAccount ? { credentials: serviceAccount } : {}),
                scopes: ['https://www.googleapis.com/auth/analytics.edit']
            });
        }
        firebaseAppCheck = getAppCheck(firebaseApp);
        if (pushDeliveryPolicy.mode === 'staging') {
            pushDeliveryPolicy.validateCredentials(serviceAccount);
            const messagingApp = initializeApp({ credential: cert(serviceAccount), projectId: pushDeliveryPolicy.projectId },
                'yamb-staging-messaging');
            firebaseMessaging = getMessaging(messagingApp);
        } else {
            firebaseMessaging = pushDeliveryPolicy.enabled ? getMessaging(firebaseApp) : null;
        }
        if (stagingProjectIdOnlyAuth) firebaseAdminCredentialSource = 'staging_project_id_only';
        console.log(`✅ Firebase Admin Auth spreman (${firebaseAdminProjectId || 'project_id nepoznat'}, ${firebaseAdminCredentialSource}; Messaging: ${firebaseMessaging ? 'aktivan' : 'isključen'}).`);
    } else {
        console.warn('⚠️ Firebase Admin Auth nije aktivan: nedostaju service account credentials.');
    }
} catch (err) {
    console.warn('⚠️ Firebase Admin Auth nije aktivan:', err.message);
}

if (SERVER_RUNTIME.environment === 'staging') {
    validateStagingFirebaseRuntime(firebaseAdminProjectId, process.env);
    if (pushDeliveryPolicy.mode === 'staging' && !firebaseMessaging) throw new Error('staging_fcm_initialization_failed');
}

// Inicijalizacija aplikacije
const app = express();
const server = http.createServer(app);

// Socket.io konfiguracija (POBOLJŠANA ZA MOBILNE MREŽE)
const io = new Server(server, {
    cors: {
        origin: "*",
        methods: ["GET", "POST"]
    },
    // WebSocket je primaran, ali polling ostaje dozvoljen kao pouzdan fallback
    // za mreže/proxy-je koji blokiraju ili prekidaju WebSocket vezu.
    transports: ["polling", "websocket"],
    allowUpgrades: true,
    pingInterval: 25000,
    pingTimeout: 20000
});

io.use((socket, next) => {
    if (!MAINTENANCE_MODE) return next();

    const error = new Error('Server je trenutno na održavanju. Vratite se malo kasnije.');
    error.data = { code: 'server_maintenance' };
    return next(error);
});

// Middleware
app.use(cors());
app.use(express.json());

// Hosting health check ostaje dostupan i dok igra prikazuje ekran održavanja.
app.get('/healthz', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({
        ok: true,
        maintenance: MAINTENANCE_MODE,
        environment: SERVER_RUNTIME.environment,
        instanceId: SERVER_RUNTIME.instanceId,
        tournamentReadinessEnabled: TOURNAMENT_READINESS_ENABLED
    });
});

app.use((req, res, next) => {
    if (!MAINTENANCE_MODE) return next();

    const isMaintenanceUiResource = req.path === '/maintenance.css' || req.path === '/maintenance-mode.js';
    const isMaintenanceAsset = req.path.startsWith('/assets/');
    const isAndroidAppLink = req.path === '/.well-known/assetlinks.json';
    if (isMaintenanceUiResource || isMaintenanceAsset || isAndroidAppLink) return next();

    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Retry-After', String(MAINTENANCE_RETRY_AFTER_SECONDS));
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');

    if (req.path.startsWith('/api/') || req.path.startsWith('/socket.io/') || !['GET', 'HEAD'].includes(req.method)) {
        return res.status(503).json({
            ok: false,
            reason: 'server_maintenance',
            message: 'Server je trenutno na održavanju. Vratite se malo kasnije.'
        });
    }

    return res.status(503).sendFile(MAINTENANCE_PAGE_PATH);
});

// ==================================================================
// 0. FILTER VULGARNOSTI ZA GLOBALNI CHAT I IMENA (PAMETNI FILTER)
// ==================================================================
const { containsProfanity: sadrziPsovku, filterProfanity: cenzurisiPoruku } = require('./lib/profanity');

// ==================================================================
// 1. RUTA ZA ANDROID APP LINKS (ASSETLINKS.JSON)
// ==================================================================
app.get('/.well-known/assetlinks.json', (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    const assetLinksPath = SERVER_RUNTIME.environment === 'staging'
        ? path.join(__dirname, 'scripts', 'assetlinks-reconnect-staging.json')
        : path.join(__dirname, 'www', '.well-known', 'assetlinks.json');
    res.sendFile(assetLinksPath);
});

function readAndroidFirebaseProjectId() {
    const googleServices = readAndroidGoogleServices();
    return googleServices?.project_info?.project_id || null;
}

function httpsJsonRequest(urlString, options = {}) {
    return new Promise(resolve => {
        const url = new URL(urlString);
        const method = options.method || 'GET';
        const timeoutMs = options.timeoutMs || 7000;
        const body = options.body ? JSON.stringify(options.body) : null;

        const request = https.request({
            protocol: url.protocol,
            hostname: url.hostname,
            path: `${url.pathname}${url.search}`,
            method,
            timeout: timeoutMs,
            headers: {
                ...(body ? {
                    'Content-Type': 'application/json',
                    'Content-Length': Buffer.byteLength(body)
                } : {}),
                ...(options.headers || {})
            }
        }, response => {
            let raw = '';
            response.setEncoding('utf8');
            response.on('data', chunk => {
                raw += chunk;
                if (raw.length > 1024 * 1024) {
                    request.destroy(new Error('response_too_large'));
                }
            });
            response.on('end', () => {
                let parsed = null;
                try {
                    parsed = raw ? JSON.parse(raw) : null;
                } catch (err) {}
                resolve({
                    ok: response.statusCode >= 200 && response.statusCode < 300,
                    statusCode: response.statusCode,
                    headers: response.headers,
                    body: parsed,
                    rawLength: raw.length
                });
            });
        });

        request.on('timeout', () => request.destroy(new Error('request_timeout')));
        request.on('error', error => resolve({
            ok: false,
            reason: error.message || 'request_error',
            code: error.code || ''
        }));

        if (body) request.write(body);
        request.end();
    });
}

app.get('/api/firebase-auth-status', (req, res) => {
    res.json({
        firebaseAdminActive: !!firebaseAuth,
        firebaseAdminProjectId: firebaseAdminProjectId || null,
        firebaseAdminCredentialSource,
        androidFirebaseProjectId: readAndroidFirebaseProjectId(),
        firebaseWebApiKeyPresent: !!getFirebaseWebApiKey(),
        firebaseAppCheckActive: !!firebaseAppCheck,
        firebaseAppCheckEnforced: FIREBASE_APP_CHECK_ENFORCE,
        firebaseMessagingActive: !!firebaseMessaging,
        stagingPushRestricted: pushDeliveryPolicy.mode === 'staging'
    });
});

app.get('/api/google-certs-status', async (req, res) => {
    const certs = await httpsJsonRequest('https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com', {
        timeoutMs: 7000
    });

    res.json({
        ok: !!certs.ok,
        statusCode: certs.statusCode || null,
        reason: certs.reason || null,
        code: certs.code || null,
        cacheControl: certs.headers?.['cache-control'] || null,
        keyCount: certs.body && typeof certs.body === 'object' ? Object.keys(certs.body).length : 0,
        rawLength: certs.rawLength || 0
    });
});

// ==================================================================
// 2. SERVIRANJE STATIČKIH FAJLOVA (IGRA)
// ==================================================================
// Asseti su veliki i aplikacija ih učitava kroz udaljeni Capacitor WebView.
// Verzije u imenu fajla ili URL-u (`-v2`, `?v=2`) garantuju da nova verzija
// dobija novi URL, pa takve assete možemo bezbedno čuvati godinu dana.
// Neversionisani asseti imaju kraći cache kako bi naknadna zamena istog fajla
// ipak stigla do postojećih instalacija bez Play Store ažuriranja.
const themeAssetCacheControl = (req, res, next) => {
    const assetUrl = String(req.originalUrl || req.url || '');
    const immutableAsset = /(?:[?&](?:v|rev|hash)=[^&]+|-[vV]\d+\.(?:png|webp|jpg|jpeg|svg|glb)(?:[?&#]|$))/i.test(assetUrl);
    res.setHeader(
        'Cache-Control',
        immutableAsset
            ? 'public, max-age=31536000, immutable'
            : 'public, max-age=86400, stale-while-revalidate=604800'
    );
    next();
};

app.use(
    '/assets',
    themeAssetCacheControl,
    express.static(path.join(__dirname, 'www', 'assets'), {
        cacheControl: false,
        etag: true,
        lastModified: true
    })
);
if (SERVER_RUNTIME.environment === 'staging') {
    for (const file of ['delete-account.html', 'privacy.html', 'privacy_en.html', 'terms.html', 'terms_en.html']) {
        app.get('/' + file, (_req, res) => {
            res.set('Cache-Control', 'no-store');
            res.sendFile(path.join(__dirname, 'qa', 'account-privacy-site', file));
        });
    }
}
app.use(express.static(path.join(__dirname, 'www')));

// ==================================================================
// --- GLOBALNE PROMENLJIVE ZA TURNIR I FUNKCIJE ZA BAZU ---
// ==================================================================
let tournamentState = {
    status: 'registration',
    tournamentNumber: 1,
    players: [],
    bracket: { qf: [null, null, null, null], sf: [null, null], f: [null] },
    pushFlags: {},
    finishedAt: null,
    resetAt: null
};
let tournamentStateInitialized = !process.env.MONGO_URI;

// Funkcija za učitavanje turnira iz baze na startu
async function initTournamentFromDb() {
    if (!process.env.MONGO_URI) return;
    try {
        const TournamentStateDb = mongoose.model('TournamentState');
        const dbState = await TournamentStateDb.findOne().lean();
        if (dbState) {
            tournamentState.status = dbState.status;
            tournamentState.tournamentNumber = dbState.tournamentNumber || 1;
            tournamentState.players = dbState.players || [];
            tournamentState.bracket = dbState.bracket || { qf: [null, null, null, null], sf: [null, null], f: [null] };
            tournamentState.pushFlags = dbState.pushFlags || {};
            tournamentState.finishedAt = dbState.finishedAt || null;
            tournamentState.resetAt = dbState.resetAt || null;
            tournamentState.readinessPolicyVersion = dbState.readinessPolicyVersion || '';
            tournamentState.registrationCycleId = dbState.registrationCycleId || '';
            tournamentState.readinessRevision = dbState.readinessRevision || 0;
            tournamentState.readiness = dbState.readiness || null;
            tournamentState.schedulingPolicyVersion = dbState.schedulingPolicyVersion || '';
            tournamentState.notificationPolicyVersion = dbState.notificationPolicyVersion || '';
            tournamentState.auditPolicyVersion = dbState.auditPolicyVersion || '';
            tournamentState.adjudicationPolicyVersion = dbState.adjudicationPolicyVersion || '';
            tournamentState.reliabilityPolicyVersion = dbState.reliabilityPolicyVersion || '';
            normalizeTournamentLifecycleState();
            if (tournamentAudit.isManaged(tournamentState)) await recoverAuditedTournamentGames();
            if (!tournamentReadinessCore.isPrestart(tournamentState)) await saveTournamentToDb();
            await persistCurrentFinishedTournamentHistoryIfNeeded();
            scheduleTournamentAutoReset();
            console.log("🏆 Turnir uspešno učitan iz MongoDB baze.");
        } else {
            tournamentState = createFreshTournamentState(1);
            let newState = new TournamentStateDb(tournamentState);
            await newState.save();
            scheduleTournamentAutoReset();
            console.log("🏆 Kreiran novi čist turnir u MongoDB bazi.");
        }
        tournamentStateInitialized = true;
        emitTournamentStateUpdate();
    } catch (err) {
        console.error("Greška pri učitavanju turnira iz baze:", err);
        if (tournamentState.auditPolicyVersion) setTimeout(initTournamentFromDb, 15000).unref();
    }
}

// Funkcija za čuvanje turnira u bazu nakon svake promene
async function saveTournamentToDb() {
    if (!process.env.MONGO_URI) return;
    try {
        const TournamentStateDb = mongoose.model('TournamentState');
        if (tournamentSchedulingCore.isManaged(tournamentState) && !tournamentReadinessCore.isPrestart(tournamentState)) {
            await getTournamentSchedulingRuntime().save();
            return;
        }
        if (tournamentReadinessCore.isPrestart(tournamentState)) {
            const snapshot = structuredClone(tournamentState);
            const revision = Number(snapshot.readinessRevision || 0);
            snapshot.readinessRevision = revision + 1;
            const saved = await TournamentStateDb.findOneAndUpdate({
                registrationCycleId: snapshot.registrationCycleId, readinessRevision: revision
            }, { $set: snapshot }, { writeConcern: { w: 'majority' } });
            if (!saved) throw new Error('tournament_readiness_revision_conflict');
            if (tournamentState.registrationCycleId === snapshot.registrationCycleId
                && tournamentState.readinessRevision === revision) tournamentState.readinessRevision = revision + 1;
            return;
        }
        if (tournamentState.status === 'registration' && !tournamentState.readinessPolicyVersion) {
            // A late PI or push-flag save must not restore an older paid roster.
            const snapshot = structuredClone(tournamentState);
            await TournamentStateDb.updateOne(registrationSnapshotFilter(snapshot), {
                $set: { players: snapshot.players, bracket: snapshot.bracket, pushFlags: snapshot.pushFlags }
            });
            return;
        }
        await TournamentStateDb.findOneAndUpdate({}, tournamentState, { upsert: true });
    } catch (err) {
        console.error("Greška pri čuvanju turnira u bazu:", err);
    }
}

let tournamentAutoResetTimer = null;

function safeTournamentNumber(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return 1;
    return Math.max(1, Math.floor(num));
}

function getTournamentFinishedAtFallback() {
    const finalMatch = tournamentState?.bracket?.f?.[0];
    const recordedAt = finalMatch?.resultRecordedAt ? new Date(finalMatch.resultRecordedAt).getTime() : NaN;
    return Number.isFinite(recordedAt) && recordedAt > 0 ? new Date(recordedAt) : new Date();
}

function createFreshTournamentState(tournamentNumber = 1) {
    return {
        status: 'registration',
        tournamentNumber: safeTournamentNumber(tournamentNumber),
        players: [],
        bracket: { qf: [null, null, null, null], sf: [null, null], f: [null] },
        pushFlags: {},
        finishedAt: null,
        resetAt: null,
        readinessPolicyVersion: TOURNAMENT_READINESS_ENABLED ? tournamentReadinessCore.VERSION : '',
        registrationCycleId: TOURNAMENT_READINESS_ENABLED ? crypto.randomUUID() : '',
        readinessRevision: 0,
        schedulingPolicyVersion: TOURNAMENT_READINESS_ENABLED ? tournamentSchedulingCore.VERSION : '',
        notificationPolicyVersion: TOURNAMENT_READINESS_ENABLED ? tournamentNotificationsCore.VERSION : '',
        auditPolicyVersion: TOURNAMENT_READINESS_ENABLED ? tournamentAudit.VERSION : '',
        adjudicationPolicyVersion: TOURNAMENT_READINESS_ENABLED ? tournamentAdjudicationCore.VERSION : '',
        reliabilityPolicyVersion: TOURNAMENT_READINESS_ENABLED ? tournamentReliability.VERSION : '',
        readiness: null
    };
}

function normalizeTournamentLifecycleState() {
    tournamentState.tournamentNumber = safeTournamentNumber(tournamentState.tournamentNumber);
    if (!tournamentState.pushFlags || typeof tournamentState.pushFlags !== 'object') {
        tournamentState.pushFlags = {};
    }

    if (tournamentState.status === 'finished') {
        const finishedAt = tournamentState.finishedAt
            ? new Date(tournamentState.finishedAt)
            : getTournamentFinishedAtFallback();
        const safeFinishedAt = Number.isFinite(finishedAt.getTime()) ? finishedAt : new Date();
        tournamentState.finishedAt = safeFinishedAt;

        const resetAt = tournamentState.resetAt
            ? new Date(tournamentState.resetAt)
            : new Date(safeFinishedAt.getTime() + TOURNEY_FINISHED_RESET_DELAY_MS);
        const safeResetAt = Number.isFinite(resetAt.getTime())
            ? resetAt
            : new Date(safeFinishedAt.getTime() + TOURNEY_FINISHED_RESET_DELAY_MS);
        tournamentState.resetAt = safeResetAt;
    } else {
        tournamentState.finishedAt = null;
        tournamentState.resetAt = null;
    }
}

function markTournamentFinishedForReset() {
    const finishedAt = tournamentState.finishedAt ? new Date(tournamentState.finishedAt) : new Date();
    const safeFinishedAt = Number.isFinite(finishedAt.getTime()) ? finishedAt : new Date();
    tournamentState.status = 'finished';
    tournamentState.finishedAt = safeFinishedAt;
    tournamentState.resetAt = new Date(safeFinishedAt.getTime() + TOURNEY_FINISHED_RESET_DELAY_MS);
}

function emitTournamentStateUpdate() {
    if (io && io.emit) io.emit('tourney_state_update', { ...tournamentState, serverTime: Date.now() });
}

async function resetTournamentForNextCycle(reason = 'auto') {
    clearTournamentAutoResetTimer();
    const previous = tournamentState;
    await persistCurrentFinishedTournamentHistoryIfNeeded();
    if (tournamentState !== previous) return;
    const nextNumber = safeTournamentNumber(tournamentState.tournamentNumber) + 1;
    const nextState = createFreshTournamentState(nextNumber);
    if (MONGO_URI && previous.auditPolicyVersion) {
        const reset = await mongoose.model('TournamentState').findOneAndUpdate({ registrationCycleId: previous.registrationCycleId,
            readinessRevision: previous.readinessRevision, status: previous.status,
            ...(previous.status === 'finished' ? { 'bracket.f.0.prizesAwarded': true } : { players: { $size: 0 } }) },
        { $set: nextState }, { writeConcern: { w: 'majority' } });
        if (!reset) throw new Error('tournament_reset_revision_conflict');
    } else if (MONGO_URI) {
        await mongoose.model('TournamentState').findOneAndUpdate({}, nextState, { upsert: true });
    }
    tournamentState = nextState;
    console.log(`🏆 Turnir resetovan za ${nextNumber}. turnir (${reason}).`);
    emitTournamentStateUpdate();
}

function clearTournamentAutoResetTimer() {
    if (tournamentAutoResetTimer) {
        clearTimeout(tournamentAutoResetTimer);
        tournamentAutoResetTimer = null;
    }
}

function scheduleTournamentAutoReset() {
    clearTournamentAutoResetTimer();
    if (tournamentState.status !== 'finished' || !tournamentState.resetAt) return;
    if (tournamentState.auditPolicyVersion && !tournamentState.bracket?.f?.[0]?.prizesAwarded) return;

    const remainingMs = new Date(tournamentState.resetAt).getTime() - Date.now();
    if (remainingMs <= 0) {
        resetTournamentForNextCycle('auto_due').catch(err => console.error('Greška pri automatskom resetu turnira:', err));
        return;
    }

    const delay = Math.min(remainingMs, 2147483647);
    tournamentAutoResetTimer = setTimeout(() => {
        tournamentAutoResetTimer = null;
        normalizeTournamentLifecycleState();
        if (tournamentState.status === 'finished' && tournamentState.resetAt && new Date(tournamentState.resetAt).getTime() <= Date.now()) {
            resetTournamentForNextCycle('auto_24h').catch(err => console.error('Greška pri automatskom resetu turnira:', err));
        } else {
            scheduleTournamentAutoReset();
        }
    }, delay);
    if (typeof tournamentAutoResetTimer.unref === 'function') tournamentAutoResetTimer.unref();
}


// ==================================================================
// --- MONGODB KONEKCIJA (POBOLJŠANA) ---
// ==================================================================
const MONGO_URI = process.env.MONGO_URI;

if (MONGO_URI) {
    mongoose.connect(MONGO_URI, {
        serverSelectionTimeoutMS: 5000, 
        socketTimeoutMS: 45000,        
    })
    .then(() => {
        console.log('✅ MongoDB connected & stable!');
        initTournamentFromDb();
        initChatFromDb();
        queueMatchResultReconciliation(1000);
        backfillMissingLeaderboardScoresFromMatchResults(1000)
            .then(count => {
                if (count > 0) console.log(`🏆 TOP LISTA BACKFILL: Dopisano ${count} propuštenih skorova.`);
            })
            .catch(err => console.error('Greška pri backfill-u online skorova za top listu:', err));
        recoverLegacyCappedLeagueScores()
            .then(result => {
                if (result.recovered > 0) {
                    console.log(`🏆 KVARTALNA LIGA OPORAVAK: vraćeno ${result.recovered} ranije odsečenih rezultata.`);
                }
            })
            .catch(err => console.error('Greška pri oporavku odsečenih ligaških rezultata:', err));
    })
    .catch(err => {
        console.error('❌ MongoDB connection error:', err.message);
    });

    mongoose.connection.on('disconnected', () => {
        console.log('⚠️ MongoDB diskonektovan! Pokušavam ponovno povezivanje...');
    });
} else {
    console.log('⚠️ UPOZORENJE: MONGO_URI nije podešen. Baza neće raditi.');
}

// --- MODELI PODATAKA ---
const ScoreSchema = new mongoose.Schema({
    playerId: String,
    uid: String,
    matchId: { type: String, default: '' },
    playerName: String,
    score: Number,
    mode: String,
    photoUrl: { type: String, default: '' },
    recordAchievements: { type: [String], default: [] },
    mailboxRecordNotice: { type: mongoose.Schema.Types.Mixed, default: undefined },
    mailboxRecordPending: { type: Boolean, default: undefined },
    date: { type: Date, default: Date.now }
});
ScoreSchema.index({ mailboxRecordPending: 1, date: 1 }, { partialFilterExpression: { mailboxRecordPending: true } });
ScoreSchema.index({ playerId: 1, score: -1 });
ScoreSchema.index({ uid: 1, score: -1 });
ScoreSchema.index({ date: -1 });
ScoreSchema.index(
    { playerId: 1, matchId: 1 },
    { unique: true, partialFilterExpression: { matchId: { $type: 'string', $gt: '' } } }
);
const Score = mongoose.model('Score', ScoreSchema);

const MatchParticipantSchema = new mongoose.Schema({
    uid: { type: String, default: '' },
    name: { type: String, default: 'Nepoznat' },
    score: { type: Number, default: null },
    result: { type: String, enum: ['win', 'loss', 'draw', 'solo'], required: true },
    recordAchievements: { type: [String], default: undefined },
    playerIndex: { type: Number, default: -1 }
}, { _id: false });

const MatchResultSchema = new mongoose.Schema({
    matchId: { type: String, required: true },
    roomId: { type: String, default: '' },
    clientResultId: { type: String, default: '' },
    gameSessionId: { type: String, default: '' },
    mode: { type: String, required: true },
    resultType: { type: String, enum: ['regular', 'technical'], required: true },
    reason: { type: String, default: '' },
    verification: { type: String, enum: ['server', 'authenticated_client'], required: true },
    economyEligible: { type: Boolean, default: false },
    participants: { type: [MatchParticipantSchema], default: [] },
    winnerUid: { type: String, default: '' },
    loserUid: { type: String, default: '' },
    isDraw: { type: Boolean, default: false },
    winnerReward: { type: Number, default: 0 },
    loserCoinPenalty: { type: Number, default: 0 },
    leagueBooking: { type: Object, default: null },
    penaltyPoints: { type: Number, default: 0 },
    statsAppliedUids: { type: [String], default: [] },
    rewardClaimedUids: { type: [String], default: [] },
    rewardPayouts: { type: Object, default: {} },
    statsComplete: { type: Boolean, default: false },
    lastReconcileAt: { type: Date, default: null },
    reconcileAttempts: { type: Number, default: 0 },
    startedAt: { type: Date, default: null },
    finishedAt: { type: Date, default: Date.now },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now }
}, { versionKey: false });
MatchResultSchema.index({ matchId: 1 }, { unique: true });
MatchResultSchema.index(
    { gameSessionId: 1 },
    { unique: true, partialFilterExpression: { gameSessionId: { $type: 'string', $gt: '' } } }
);
MatchResultSchema.index({ 'participants.uid': 1, finishedAt: -1 });
MatchResultSchema.index({ mode: 1, resultType: 1, finishedAt: -1 });
MatchResultSchema.index({ finishedAt: -1 });
const MatchResult = mongoose.model('MatchResult', MatchResultSchema);

// Privatni trag prijema lokalnih rezultata za podrsku igracima.
// Ne cuva IP adresu ni tabelu partije i automatski se brise nakon 30 dana.
const MatchResultSubmissionDiagnosticSchema = new mongoose.Schema({
    occurredAt: { type: Date, default: Date.now },
    uid: { type: String, default: '' },
    playerName: { type: String, default: '' },
    clientResultId: { type: String, default: '' },
    matchId: { type: String, default: '' },
    mode: { type: String, default: '' },
    stage: { type: String, default: '' },
    outcome: { type: String, enum: ['accepted', 'rejected'], required: true },
    reason: { type: String, default: '' },
    permanent: { type: Boolean, default: false },
    duplicate: { type: Boolean, default: false },
    statsApplied: { type: Boolean, default: false }
}, { versionKey: false });
MatchResultSubmissionDiagnosticSchema.index({ occurredAt: 1 }, { expireAfterSeconds: 30 * 24 * 60 * 60 });
MatchResultSubmissionDiagnosticSchema.index({ uid: 1, occurredAt: -1 });
const MatchResultSubmissionDiagnostic = mongoose.model('MatchResultSubmissionDiagnostic', MatchResultSubmissionDiagnosticSchema);

// Privatna operativna dijagnostika prekida tokom aktivnih duela.
// Ne čuva IP adresu; automatski se briše nakon 30 dana.
const DisconnectDiagnosticSchema = new mongoose.Schema({
    eventId: { type: String, unique: true, required: true },
    uid: { type: String, default: '', index: true },
    opponentUid: { type: String, default: '', index: true },
    occurredAt: { type: Date, default: Date.now },
    resolvedAt: { type: Date, default: null },
    roomId: { type: String, default: '' },
    mode: { type: String, default: '' },
    matchId: { type: String, default: '' },
    playerName: { type: String, default: '' },
    opponentName: { type: String, default: '' },
    trigger: { type: String, default: 'disconnect' },
    socketReason: { type: String, default: '' },
    reasonClass: { type: String, default: 'unknown' },
    transport: { type: String, default: '' },
    graceMs: { type: Number, default: 0 },
    outcome: { type: String, enum: ['pending', 'recovered', 'technical_result', 'ended_without_penalty', 'mutual_disconnect'], default: 'pending' },
    reconnectDurationMs: { type: Number, default: 0 },
    clientOnlineAtDisconnect: { type: Boolean, default: null },
    clientConnectionType: { type: String, default: '' },
    clientDisconnectReason: { type: String, default: '' },
    clientReconnectTransport: { type: String, default: '' },
    clientLifecycleSource: { type: String, default: '' },
    clientLifecycleEpisodeId: { type: String, default: '' },
    clientLifecycleSeq: { type: Number, default: 0 },
    clientNativeConfirmed: { type: Boolean, default: null },
    clientNativeActive: { type: Boolean, default: null },
    clientVisibilityState: { type: String, default: '' },
    subsequentSocketReason: { type: String, default: '' },
    socketDisconnectedAt: { type: Date, default: null },
    resolutionReason: { type: String, default: '' },
    winnerConnectedAtResolution: { type: Boolean, default: null },
    reconnectTurnKey: { type: String, default: '' },
    reconnectBudgetMs: { type: Number, default: 0 },
    reconnectBudgetUsedMsAtStart: { type: Number, default: 0 },
    reconnectBudgetRemainingMsAtStart: { type: Number, default: 0 },
    matchStartedAt: { type: Date, default: null },
    matchAgeMs: { type: Number, default: 0 },
    moveCount: { type: Number, default: 0 }
}, { versionKey: false });
DisconnectDiagnosticSchema.index({ occurredAt: 1 }, { expireAfterSeconds: 30 * 24 * 60 * 60 });
const DisconnectDiagnostic = mongoose.model('DisconnectDiagnostic', DisconnectDiagnosticSchema);

// Privatni operativni podaci za read-only Yamb Server Dashboard.
// Ne čuva imena, naloge ni sadržaj partija — samo zbirne dnevne vrednosti.
const ServerMonitorDailySchema = new mongoose.Schema({
    dayKey: { type: String, unique: true, required: true },
    peakOnline: { type: Number, default: 0 },
    disconnectsToday: { type: Number, default: 0 },
    matchmakingWaitTotalMs: { type: Number, default: 0 },
    matchmakingWaitSamples: { type: Number, default: 0 },
    roomVisits: { type: Object, default: {} },
    adRewardsGranted: { type: Number, default: 0 },
    adRewardErrors: { type: Number, default: 0 },
    updatedAt: { type: Date, default: Date.now }
}, { versionKey: false });
const ServerMonitorDaily = mongoose.model('ServerMonitorDaily', ServerMonitorDailySchema);

// Jednosmerni identifikator služi isključivo za brojanje aktivnih naloga.
// Dashboard nikada ne dobija Firebase UID, ime, e-mail ni sadržaj aktivnosti.
const ServerMonitorActivitySchema = new mongoose.Schema({
    anonId: { type: String, unique: true, required: true },
    lastSeenAt: { type: Date, default: Date.now, index: true },
    lastDayKey: { type: String, default: '', index: true },
    updatedAt: { type: Date, default: Date.now }
}, { versionKey: false });
const ServerMonitorActivity = mongoose.model('ServerMonitorActivity', ServerMonitorActivitySchema);

// Jedan dokument po anonimnom aktivnom igraču i danu. Ovo je istorijski
// analitički zapis, ne „slika” ekrana: omogućava kasnije grupisanje po danu
// i temi bez čuvanja Firebase UID-a ili imena igrača.
const ServerMonitorDailyActivitySchema = new mongoose.Schema({
    dayKey: { type: String, required: true, index: true },
    anonId: { type: String, required: true },
    theme: { type: String, default: 'dark' },
    firstSeenAt: { type: Date, default: Date.now },
    lastSeenAt: { type: Date, default: Date.now }
}, { versionKey: false });
ServerMonitorDailyActivitySchema.index({ dayKey: 1, anonId: 1 }, { unique: true });
const ServerMonitorDailyActivity = mongoose.model('ServerMonitorDailyActivity', ServerMonitorDailyActivitySchema);

const LeagueScoreSchema = new mongoose.Schema({
    playerId: String,
    playerName: String,
    photoUrl: { type: String, default: '' },
    score: Number,
    year: Number,
    quarter: Number,
    date: { type: Date, default: Date.now }
});
LeagueScoreSchema.index(
    { playerId: 1, year: 1, quarter: 1 },
    {
        unique: true,
        partialFilterExpression: {
            playerId: { $type: 'string' },
            year: { $type: 'number' },
            quarter: { $type: 'number' }
        }
    }
);
LeagueScoreSchema.index({ year: 1, quarter: 1, score: -1 });
const LeagueScore = mongoose.model('LeagueScore', LeagueScoreSchema);
const LeagueClosing = mongoose.model('LeagueClosing', new mongoose.Schema({
    _id: String, sealed: Boolean, revision: Number
}, { versionKey: false }));

const LeagueHallOfFameSchema = new mongoose.Schema({
    periodKey: { type: String, unique: true, required: true },
    year: Number,
    quarter: Number,
    topScores: { type: Array, default: [] },
    champion: { type: Object, default: null },
    championPushSentAt: { type: Date, default: null },
    championPushDateKey: { type: String, default: '' },
    archivedAt: { type: Date, default: Date.now }
});
const LeagueHallOfFame = mongoose.model('LeagueHallOfFame', LeagueHallOfFameSchema);

const TourneyStatsSchema = new mongoose.Schema({
    playerId: String,
    playerName: String,
    photoUrl: { type: String, default: '' },
    wins: { type: Number, default: 0 },
    lastWinDate: { type: Date, default: Date.now },
    championships: { type: Array, default: [] }
});
const TourneyStats = mongoose.model('TourneyStats', TourneyStatsSchema);

const TournamentStateSchema = new mongoose.Schema({
    status: { type: String, default: 'registration' },
    tournamentNumber: { type: Number, default: 1 },
    players: { type: Array, default: [] },
    bracket: { type: Object, default: { qf: [null, null, null, null], sf: [null, null], f: [null] } },
    pushFlags: { type: Object, default: {} },
    finishedAt: { type: Date, default: null },
    resetAt: { type: Date, default: null },
    readinessPolicyVersion: { type: String, default: '' },
    registrationCycleId: { type: String, default: '' },
    readinessRevision: { type: Number, default: 0 },
    readiness: { type: Object, default: null },
    schedulingPolicyVersion: { type: String, default: '' },
    notificationPolicyVersion: { type: String, default: '' },
    auditPolicyVersion: { type: String, default: '' },
    adjudicationPolicyVersion: { type: String, default: '' },
    reliabilityPolicyVersion: { type: String, default: '' }
});
mongoose.model('TournamentState', TournamentStateSchema);

const TournamentEntrySchema = new mongoose.Schema({
    _id: String, entryId: String, cycleId: String, tournamentNumber: Number,
    uid: String, requestId: String, amount: Number, status: String,
    chargedAt: Number, startedAt: Number, refundedAmount: Number,
    readinessPolicyVersion: String, readinessRequestedAt: Number,
    readinessDeadlineAt: Number, readinessConfirmedAt: Number,
    refundReason: String, refundRequestedAt: Number, clientProtocol: String, reliabilityPolicyVersion: String, reliabilityAcceptedAt: Number
}, { collection: 'tournamententries', versionKey: false });
TournamentEntrySchema.index({ cycleId: 1, uid: 1, requestId: 1 }, { unique: true });
TournamentEntrySchema.index({ status: 1, refundRequestedAt: 1 });
TournamentEntrySchema.index({ uid: 1, tournamentNumber: 1, startedAt: 1 });
mongoose.model('TournamentEntry', TournamentEntrySchema);

const TournamentReliabilitySchema = new mongoose.Schema({
    _id: String, uid: String, warningEdition: Number, blockedEdition: Number, lastIncidentEdition: Number, updatedAt: Number
}, { collection: 'tournamentreliabilities', versionKey: false });
TournamentReliabilitySchema.index({ uid: 1 });
mongoose.model('TournamentReliability', TournamentReliabilitySchema);

const TournamentNoticeSchema = new mongoose.Schema({
    _id: String, noticeId: String, cycleId: String, tournamentNumber: Number,
    uid: String, entryId: String, kind: String, createdAt: Number, dueAt: Number,
    deadlineAt: Number, amount: Number, refundPending: Number, pushSentAt: Number,
    readAt: Number, obsoleteAt: Number, pushLeaseAt: Number, nextPushAt: Number,
    round: String, index: Number, scheduleId: String, referenceId: String, key: String,
    expiresAt: Number, purgeAt: Date, nightAllowed: Boolean, scheduledAt: Number,
    replyDueAt: Number, resultType: String, scoreLabel: String, won: Boolean, reviewKind: String, blockedEdition: Number
}, { collection: 'tournamentnotices', versionKey: false });
TournamentNoticeSchema.index({ uid: 1, readAt: 1, dueAt: -1 });
TournamentNoticeSchema.index({ pushSentAt: 1, obsoleteAt: 1, nextPushAt: 1 });
TournamentNoticeSchema.index({ entryId: 1, dueAt: 1 });
TournamentNoticeSchema.index({ purgeAt: 1 }, { expireAfterSeconds: 0 });
mongoose.model('TournamentNotice', TournamentNoticeSchema);

const TournamentMatchAuditSchema = new mongoose.Schema({
    _id: String, cycleId: String, tournamentNumber: Number, round: String, index: Number,
    scheduleId: String, attempt: Number, kind: String, at: Number, participantUids: [String],
    actorUid: String, roomId: String, matchId: String, open: Boolean, closedAt: Number, details: Object
}, { collection: 'tournamentmatchaudits', versionKey: false });
TournamentMatchAuditSchema.index({ cycleId: 1, round: 1, index: 1, at: 1 });
TournamentMatchAuditSchema.index({ cycleId: 1, kind: 1, open: 1, at: 1 });
TournamentMatchAuditSchema.index({ participantUids: 1 });
mongoose.model('TournamentMatchAudit', TournamentMatchAuditSchema);

const GlobalChatMessageSchema = new mongoose.Schema({
    id: { type: String, required: true },
    sender: { type: String, default: 'Nepoznat' },
    senderId: { type: String, default: '' },
    senderUid: { type: String, default: '' },
    msg: { type: String, default: '' },
    createdAt: { type: Number, default: Date.now },
    editedAt: { type: Number, default: 0 },
    revision: { type: Number, default: 0 }
}, { _id: false });

const GlobalChatSchema = new mongoose.Schema({
    messages: { type: [GlobalChatMessageSchema], default: [] },
    systemAnnouncementIds: { type: [String], default: [] },
    lastResetWeekKey: { type: String, default: '' },
    lastResetAt: { type: Number, default: 0 }
});
mongoose.model('GlobalChat', GlobalChatSchema);

const GlobalChatReportSchema = new mongoose.Schema({
    messageId: { type: String, required: true },
    reportedByUid: { type: String, required: true },
    reportedByName: { type: String, default: 'Nepoznat' },
    senderUid: { type: String, default: '' },
    senderName: { type: String, default: 'Nepoznat' },
    msg: { type: String, default: '' },
    messageCreatedAt: { type: Number, default: 0 },
    reportedAt: { type: Number, default: Date.now },
    messageRevision: { type: Number, default: 0 },
    reportReason: { type: String, default: '' },
    source: { type: String, enum: ['global', 'duel'], default: 'global' },
    duelRoomId: { type: String, default: '' },
    duelMatchId: { type: String, default: '' },
    status: { type: String, enum: ['open', 'resolved', 'dismissed'], default: 'open' },
    resolvedByUid: { type: String, default: '' },
    resolvedAt: { type: Number, default: 0 },
    resolutionReason: { type: String, default: '' }
});
GlobalChatReportSchema.index({ status: 1, reportedAt: -1, _id: -1 });
mongoose.model('GlobalChatReport', GlobalChatReportSchema);

const GlobalChatModerationLogSchema = new mongoose.Schema({
    action: { type: String, default: 'auto_profanity_ban' },
    uid: { type: String, default: '' },
    playerName: { type: String, default: 'Nepoznat' },
    socketId: { type: String, default: '' },
    ip: { type: String, default: '' },
    originalMsg: { type: String, default: '' },
    filteredMsg: { type: String, default: '' },
    previousStrikes: { type: Number, default: 0 },
    nextStrikes: { type: Number, default: 0 },
    banUntil: { type: Number, default: 0 },
    banDurationMs: { type: Number, default: 0 },
    createdAt: { type: Number, default: Date.now },
    actorUid: { type: String, default: '' },
    actorName: { type: String, default: '' },
    reason: { type: String, default: '' },
    messageId: { type: String, default: '' },
    reportId: { type: String, default: '' },
    permanent: { type: Boolean, default: false },
    commandId: { type: String }
});
GlobalChatModerationLogSchema.index({ createdAt: -1, _id: -1 });
GlobalChatModerationLogSchema.index({ commandId: 1 }, { unique: true, sparse: true });
mongoose.model('GlobalChatModerationLog', GlobalChatModerationLogSchema);

const FriendNotificationSchema = new mongoose.Schema({
    type: { type: String, default: '' },
    fromUid: { type: String, default: '' },
    fromName: { type: String, default: '' },
    photoUrl: { type: String, default: '' },
    createdAt: { type: Number, default: Date.now }
}, { _id: false });

const TournamentPrizeNoticeSchema = new mongoose.Schema({
    id: String, matchId: String, role: String, reward: Number
}, { _id: false });

const PlayerMailSchema = new mongoose.Schema({
    id: String, type: String, createdAt: Number, readAt: { type: Number, default: null },
    fromUid: String, fromName: String, reward: Number, rank: Number, text: String, reference: String,
    tournament: { tournamentNumber: Number, round: String, outcome: String, reason: String, deadlineAt: Number },
    tournamentWarning: { tournamentNumber: Number, round: String, index: Number, cycleId: String,
        scheduleId: String, stage: String, deadlineAt: Number, actionDeadlineAt: Number, scheduledAt: Number, opponentName: String },
    leagueRank: { year: Number, quarter: Number, previousRank: String, nextRank: String, score: Number, direction: String },
    statistics: { milestone: Number, value: Number, next: Number, best: Number }
}, { _id: false });

const PlayerSupportTicketSchema = new mongoose.Schema({
    uid: { type: String, required: true }, requestId: { type: String, required: true }, minute: { type: Number, required: true },
    category: { type: String, enum: SUPPORT_CATEGORIES, required: true }, description: { type: String, required: true },
    diagnostics: mongoose.Schema.Types.Mixed, createdAt: { type: Number, required: true },
    reply: String, repliedAt: { type: Number, default: null }
}, { versionKey: false });
PlayerSupportTicketSchema.index({ uid: 1, requestId: 1 }, { unique: true });
PlayerSupportTicketSchema.index({ uid: 1, minute: 1 }, { unique: true });
PlayerSupportTicketSchema.index({ repliedAt: 1, _id: -1 });
const PlayerSupportTicket = mongoose.model('PlayerSupportTicket', PlayerSupportTicketSchema);

const PlayerGameNoticeSchema = new mongoose.Schema({
    _id: String, type: { type: String, default: 'game_notice' }, title: String, text: String, createdAt: Number,
    versionCode: Number, versionName: String,
    tournamentEvent: mongoose.Schema.Types.Mixed,
    pinned: { type: Boolean, default: false }, protected: { type: Boolean, default: false },
    action: { type: { type: String }, url: String },
    champion: { playerId: String, playerName: String, tournamentNumber: Number, year: Number, quarter: Number,
        score: Number, runnerUpName: String, resultType: String, finalScore: String },
    leaderboard: { playerId: String, playerName: String, score: Number,
        periods: { type: [new mongoose.Schema({ period: String, change: String, previousScore: Number, periodStartedAt: Number }, { _id: false })], default: undefined } }
}, { versionKey: false, minimize: true });
PlayerGameNoticeSchema.index({ createdAt: -1, _id: -1 });
const PlayerGameNotice = mongoose.model('PlayerGameNotice', PlayerGameNoticeSchema);
const PlayerMailboxEntry = mongoose.model('PlayerMailboxEntry', mailboxEntrySchema(mongoose));

const UserProfileSchema = new mongoose.Schema({
    firebaseUid: { type: String, unique: true, required: true },
    playerName: String,
    photoUrl: { type: String, default: '' },
    friends: { type: [String], default: [] },
    referralCode: String,
    referralRewardsClaimed: { type: Number, default: 0, min: 0, max: REFERRAL_REWARDS.length },
    referral: { type: new mongoose.Schema({
        inviterUid: String, startedAt: Date, checkAfter: Date, settledAt: Date,
        reward: Number, rewardNumber: Number, outcome: String
    }, { _id: false }), default: undefined },
    friendRequests: { type: [String], default: [] },
    friendNotifications: { type: [FriendNotificationSchema], default: [] },
    playerMailbox: { type: [PlayerMailSchema], default: undefined },
    pendingLeagueRankMail: { type: [PlayerMailSchema], default: undefined },
    pendingStatisticsMail: { type: [PlayerMailSchema], default: undefined },
    statisticsMailDirty: { type: Boolean, default: false },
    statisticsMailState: { type: new mongoose.Schema({ powerMilestone: Number, streakMilestone: Number,
        streakCount: Number, episode: String }, { _id: false }), default: undefined },
    readMailboxGameNotices: { type: [String], default: undefined },
    wins: { type: Number, default: 0 },
    losses: { type: Number, default: 0 },
    games: { type: Number, default: 0 },
    highscore: { type: Number, default: 0 },
    totalScoreSum: { type: Number, default: 0 },
    balance: { type: Number, default: 0 },
    pendingDucats: { type: Number, default: 0 },
    undoTokens: { type: Number, default: 0 },
    currentWinStreak: { type: Number, default: 0 },
    maxWinStreak: { type: Number, default: 0 },
    tournamentWins: { type: Number, default: 0 },
    pendingTournamentPrizes: { type: [TournamentPrizeNoticeSchema], default: undefined },
    lastTournamentPrizeId: String,
    unlockedTrophies: { type: [String], default: [] },
    claimedTrophyRewards: { type: [String], default: undefined },
    unlockedSkins: { type: [String], default: [] },
    unlockedEffects: { type: [String], default: [] },
    yamb_unlocked: { type: [String], default: [] }, 
    claimedLeagueRewards: { type: [String], default: [] },
    activeSkin: { type: String, default: 'default' },
    activeEffect: { type: String, default: 'confetti' },
    activeTheme: { type: String, default: 'dark' },
    lastDaily: { type: String, default: "" },
    lastDailyRewardClaimed: { type: String, default: "" },
    dailyRewardPayouts: { type: Object, default: {} },
    lastShopAdRewardAt: { type: Number, default: 0 },
    lastShopInterstitialRewardAt: { type: Number, default: 0 },
    lastUndoRewardedRewardAt: { type: Number, default: 0 },
    lastUndoInterstitialRewardAt: { type: Number, default: 0 },
    shopDiscounts: { type: Object, default: {} },
    shopAdUnlocks: { type: Object, default: {} },
    soundEnabled: { type: Boolean, default: true },
    vibrationEnabled: { type: Boolean, default: true },
    musicEnabled: { type: Boolean, default: true },
    musicVolume: { type: Number, default: 0.4 },
    language: { type: String, default: 'sr' },
    penaltyPoints: { type: Number, default: 0 },         
    h2hStats: { type: Object, default: {} },             
    chatBanUntil: { type: Number, default: 0 },
    chatBanStrikes: { type: Number, default: 0 },
    chatBanPermanent: { type: Boolean, default: false },
    chatBanReason: { type: String, default: '' },
    chatBanActorUid: { type: String, default: '' },
    chatBanAt: { type: Number, default: 0 },
    leagueData: {
        year: { type: Number, default: 0 },
        quarter: { type: Number, default: 0 },
        baselineScore: { type: Number, default: 0 },
        quarterlyScore: { type: Number, default: 0 } 
    },
    legacyMigrationApplied: { type: Boolean, default: false },
    legacyMigratedAt: { type: Date, default: null },
    economyMigrationApplied: { type: Boolean, default: false },
    economyMigratedAt: { type: Date, default: null },
    statsMigrationApplied: { type: Boolean, default: false },
    statsMigratedAt: { type: Date, default: null },
    h2hMigrationApplied: { type: Boolean, default: false },
    h2hMigratedAt: { type: Date, default: null },
    h2hLedgerVersion: { type: Number, default: 0 },
    h2hLedgerMigratedAt: { type: Date, default: null },
    recentMatchResultIds: { type: [String], default: [] },
    recentPowerIndexDeltas: { type: [{ matchId: String, gain: Number }], default: [] },
    claimedGameRewardIds: { type: [String], default: [] },
    lastLogin: { type: Date, default: Date.now }
});
UserProfileSchema.pre('save', function () { Object.assign(this, walletState(this, MAX_BALANCE)); });
UserProfileSchema.index({ 'pendingLeagueRankMail.id': 1 }, { sparse: true });
UserProfileSchema.index({ 'pendingStatisticsMail.id': 1 }, { sparse: true });
installStatisticsMail(UserProfileSchema, { calculatePowerIndex: powerIndexCore.calculatePowerIndex,
    publish: uid => queueRecordPush(publishStatisticsMail(UserProfile, uid, notifyPlayerMailbox), 'statistics_mailbox') });
installLeagueRankMail(UserProfileSchema, {
    currentPeriod: getServerQuarterInfo,
    rankFor: score => LEAGUE_RANK_IDS[LEAGUE_RANK_BANDS.findIndex(band => score >= band.min && score <= band.max)],
    publish: uid => queueRecordPush(publishLeagueRankMail(UserProfile, uid, notifyPlayerMailbox), 'league_rank_mailbox')
});
UserProfileSchema.index({ referralCode: 1 }, { unique: true, sparse: true });
UserProfileSchema.index({ 'referral.checkAfter': 1 }, { sparse: true });
UserProfileSchema.index({ 'referral.inviterUid': 1 }, { sparse: true });
const UserProfile = mongoose.model('UserProfile', UserProfileSchema);

const UserProfileBackupSchema = new mongoose.Schema({
    firebaseUid: { type: String, required: true, index: true },
    playerName: { type: String, default: '' },
    reason: { type: String, default: 'profile_sync' },
    profile: { type: Object, default: () => ({}) },
    createdAt: { type: Date, default: Date.now, index: true }
});
UserProfileBackupSchema.index({ firebaseUid: 1, createdAt: -1 });
const UserProfileBackup = mongoose.model('UserProfileBackup', UserProfileBackupSchema);
const PROFILE_BACKUP_KEEP_LIMIT = 25;

const PushTokenSchema = new mongoose.Schema({
    uid: { type: String, required: true, index: true },
    token: { type: String, required: true, unique: true },
    platform: { type: String, default: 'unknown' },
    appId: { type: String, default: 'com.yamb.balkan' },
    language: { type: String, enum: ['sr', 'en'], default: 'sr' },
    categories: {
        tournament: { type: Boolean, default: true },
        records: { type: Boolean, default: true },
        league: { type: Boolean, default: true }
    },
    enabled: { type: Boolean, default: true },
    createdAt: { type: Number, default: Date.now },
    lastSeenAt: { type: Number, default: Date.now }
});
PushTokenSchema.index({ uid: 1, enabled: 1, lastSeenAt: -1 });
const PushToken = mongoose.model('PushToken', PushTokenSchema);

const AdMobRewardVerificationSchema = new mongoose.Schema({
    transactionId: { type: String, unique: true, required: true },
    uid: { type: String, index: true },
    nonce: { type: String, index: true },
    context: { type: String, index: true },
    adUnit: String,
    adNetwork: String,
    rewardAmount: { type: Number, default: 0 },
    rewardItem: String,
    adTimestamp: { type: Number, default: 0 },
    receivedAt: { type: Date, default: Date.now },
    claimedAt: { type: Date, default: null },
    claimedBy: { type: String, default: '' },
    claimKey: { type: String, default: '' },
    claimResult: { type: Object, default: null },
    claimData: { type: Object, default: {} },
    raw: { type: Object, default: {} }
});
AdMobRewardVerificationSchema.index({ claimedAt: -1 });
const AdMobRewardVerification = mongoose.model('AdMobRewardVerification', AdMobRewardVerificationSchema);
const ShopPurchaseSchema = new mongoose.Schema({
    _id: String, uid: { type: String, index: true }, requestId: String, itemId: String, price: Number, createdAt: Date
}, { versionKey: false });
const ShopPurchase = mongoose.model('ShopPurchase', ShopPurchaseSchema);
const adMobRewardClaims = createAdMobRewardClaims({ connection: mongoose.connection,
    receipts: AdMobRewardVerification, profiles: UserProfile, profileWrites,
    guardWrite: accountDeletion.guardWrite });
accountDeletion.protectModelBatches(mongoose.models);
let deletionWebFirebaseConfig = require('./www/account-deletion-firebase.json');
if (SERVER_RUNTIME.environment !== 'production') {
    deletionWebFirebaseConfig = process.env.ACCOUNT_DELETION_FIREBASE_WEB_CONFIG_JSON
        ? JSON.parse(process.env.ACCOUNT_DELETION_FIREBASE_WEB_CONFIG_JSON) : null;
    if (deletionWebFirebaseConfig && deletionWebFirebaseConfig.projectId !== firebaseAdminProjectId) {
        throw new Error('Account-deletion Web config must belong to the staging Firebase project.');
    }
}
accountDeletion.mount(app, deletionWebFirebaseConfig);
analyticsPrivacy.mount(app);
app.get('/api/referrals/config', (_req, res) => {
    res.set('Cache-Control', 'no-store').json({ enabled: referralAttributionAvailable() });
});

// --- GLOBALNE PROMENLJIVE ZA IGRU ---
let waitingPlayer = null; 
let privateRooms = {};
let playerRooms = {};
let gameStartTimes = {};
const pendingGameRewards = {};
const pendingGameRewardsByUid = {};
const chatBans = {};
const globalChatRateLimits = {};
const globalChatReportLimits = {};
const onlinePlayers = {};
const registeredSockets = {};
const pendingChallenges = {};
const pendingRoomInvites = {};
const pendingTournamentDuelInvites = {};

const GLOBAL_CHAT_MIN_INTERVAL_MS = 1200;
const GLOBAL_CHAT_SPAM_STRIKE_LIMIT = 4;
const GLOBAL_CHAT_SPAM_MUTE_MS = 15000;
const GLOBAL_CHAT_PROFANITY_BAN_BASE_MS = 60 * 60 * 1000;
const GLOBAL_CHAT_RATE_LIMIT_TTL_MS = 60 * 60 * 1000;
const GLOBAL_CHAT_REPORT_COOLDOWN_MS = 30000;
const CHALLENGE_RESPONSE_WINDOW_MS = 60 * 1000;
const ROOM_INVITE_RESPONSE_WINDOW_MS = 60 * 1000;

const MAX_SCORE = 3500;
const MAX_NAME_LENGTH = 24;
const MIN_GAME_DURATION = 120000;
const MAX_GAME_DURATION = 6 * 60 * 60 * 1000;
// Liga nema takmičarski plafon. Number.MAX_SAFE_INTEGER je samo tehnička
// granica preciznog čuvanja celih brojeva u JavaScript-u.
const MAX_LEAGUE_SCORE = Number.MAX_SAFE_INTEGER;
const MAX_LEAGUE_ALL_TIME_SCORE = Number.MAX_SAFE_INTEGER;
// Raniji plafon se čuva isključivo radi bezbedne migracije već odsečenih
// rezultata iz postojećih serverom potvrđenih partija.
const LEGACY_MAX_LEAGUE_SCORE = 1000000;
const LEAGUE_SETTLEMENT_GRACE_MS = MAX_GAME_DURATION + (5 * 60 * 1000);
const MAX_LEAGUE_SCORE_DELTA = MAX_SCORE + 500;
const MIN_LEAGUE_SESSION_DURATION = 30000;
const MAX_BALANCE = 5000000;
function referralAttributionAvailable() {
    return PLAYER_REFERRALS_ENABLED && !!MONGO_URI && !!firebaseAuth && firebaseAdminCredentialSource !== 'staging_project_id_only';
}
const playerReferrals = createPlayerReferrals({ profiles: UserProfile, matches: MatchResult,
    enabled: PLAYER_REFERRALS_ENABLED, connection: mongoose.connection, profileWrites,
    guardWrite: accountDeletion.guardWrite, isBlocked: accountDeletion.isBlocked, maxBalance: MAX_BALANCE,
    onReward: async uid => {
        notifyPlayerMailbox(uid);
        const user = await UserProfile.findOne({ firebaseUid: uid });
        if (user) notifyChatUid(uid, 'sync_local_stats', { balance: user.balance, recipientUid: uid });
    }
});
const MAX_UNDO_TOKENS = 250;
const MAX_DAILY_BASE_REWARD = dailyChallengeCore.MAX_REWARD;
const MAX_DAILY_REWARD = MAX_DAILY_BASE_REWARD * 2;
const MAX_REWARD_PER_GAME = 8000;
const SOLO_RECORD_BONUS_BPS = Object.freeze({ personal: 1000, weekly: 1000, monthly: 1000, all_time: 2000 });
const SOLO_RECORD_ORDER = Object.freeze(['weekly', 'monthly', 'all_time', 'personal']);
const MAX_TOURNEY_REWARD = 50000;
const TOP_SCORE_SUBMIT_GRACE_MS = 15000;
const GAME_REWARD_CLAIM_WINDOW_MS = 5 * 60 * 1000;
const TOURNEY_ENTRY_FEE = 5500;
const TOURNEY_PARTICIPATION_RULES_VERSION = '2026-10-23';
const TOURNEY_WINNER_REWARD = 44000;
const TOURNEY_RUNNER_UP_REWARD = 5500;
const legacyTournamentRegistration = createLegacyTournamentRegistration({ connection: mongoose.connection,
    profiles: UserProfile, states: mongoose.model('TournamentState'), profileWrites,
    guardWrite: accountDeletion.guardWrite, entryFee: TOURNEY_ENTRY_FEE, maxBalance: MAX_BALANCE,
    seatPlayer: seatLegacyTournamentPlayer });
const legacyTournamentWithdrawals = createLegacyTournamentWithdrawals({ connection: mongoose.connection,
    profiles: UserProfile, states: mongoose.model('TournamentState'), profileWrites,
    guardWrite: accountDeletion.guardWrite, entryFee: TOURNEY_ENTRY_FEE, maxBalance: MAX_BALANCE,
    removeFromBracket: removePlayerFromTournamentBracket });
const TOURNEY_FINISHED_RESET_DELAY_MS = 24 * 60 * 60 * 1000;
const PUSH_TOKEN_STALE_DAYS = Number.isFinite(parseInt(process.env.PUSH_TOKEN_STALE_DAYS || '90', 10))
    ? parseInt(process.env.PUSH_TOKEN_STALE_DAYS || '90', 10)
    : 90;
const PUSH_TOKEN_STALE_MS = Math.max(
    30 * 24 * 60 * 60 * 1000,
    Math.min(365 * 24 * 60 * 60 * 1000, PUSH_TOKEN_STALE_DAYS * 24 * 60 * 60 * 1000)
);
const PUSH_NOTIFICATION_CHANNEL_ID = 'tournament_notifications';
const LEADERBOARD_RECORD_PERIODS = ['weekly', 'monthly', 'all_time'];
const LEAGUE_CHAMPION_PUSH_INTERVAL_MS = 30 * 60 * 1000;
const ADMOB_REWARD_KEYS_URL = process.env.ADMOB_REWARD_KEYS_URL || 'https://www.gstatic.com/admob/reward/verifier-keys.json';
const ADMOB_REWARD_KEYS_CACHE_MS = 23 * 60 * 60 * 1000;
const ADMOB_SSV_WAIT_TIMEOUT_MS = Math.max(3000, Math.min(30000, parseInt(process.env.ADMOB_SSV_WAIT_TIMEOUT_MS || '20000', 10)));
const ADMOB_SSV_POLL_MS = 750;
const ADMOB_SSV_MAX_AGE_MS = Math.max(60000, Math.min(15 * 60 * 1000, parseInt(process.env.ADMOB_SSV_MAX_AGE_MS || '600000', 10)));
function parseRequiredAdMobSsv(value) {
    const normalized = String(value ?? '').trim().toLowerCase();
    if (!normalized) return true;
    return !['0', 'false', 'off', 'no', 'disabled'].includes(normalized);
}
function parseOptionalBooleanEnv(value, defaultValue = false) {
    const normalized = String(value ?? '').trim().toLowerCase();
    if (!normalized) return !!defaultValue;
    if (['1', 'true', 'on', 'yes', 'enabled'].includes(normalized)) return true;
    if (['0', 'false', 'off', 'no', 'disabled'].includes(normalized)) return false;
    return !!defaultValue;
}
const REQUIRE_ADMOB_SSV = parseRequiredAdMobSsv(process.env.REQUIRE_ADMOB_SSV);
if (!REQUIRE_ADMOB_SSV) {
    console.warn(SERVER_RUNTIME.environment === 'production'
        ? 'Production ignores REQUIRE_ADMOB_SSV=false; signed SSV is required.'
        : 'Local rewarded-ad verification bypass is enabled.');
}
// Kept for configuration compatibility; unsigned client signals never authorize a payout.
const ALLOW_ADMOB_CLIENT_REWARD_FALLBACK = parseOptionalBooleanEnv(process.env.ALLOW_ADMOB_CLIENT_REWARD_FALLBACK, false);
if (REQUIRE_ADMOB_SSV && ALLOW_ADMOB_CLIENT_REWARD_FALLBACK) {
    console.warn('AdMob client fallback is ignored: signed SSV is required for rewarded payouts.');
}
const ADMOB_REWARDED_AD_UNIT_ID = process.env.ADMOB_REWARDED_AD_UNIT_ID || 'ca-app-pub-4319963185096437/7896891915';
const ADMOB_REWARDED_AD_UNIT_NUMERIC_ID = ADMOB_REWARDED_AD_UNIT_ID.includes('/')
    ? ADMOB_REWARDED_AD_UNIT_ID.split('/').pop()
    : ADMOB_REWARDED_AD_UNIT_ID;
const ADMOB_ALLOWED_REWARDED_AD_UNITS = new Set(
    (process.env.ADMOB_ALLOWED_REWARDED_AD_UNITS || '')
        .split(',')
        .map(id => id.trim())
        .filter(Boolean)
        .concat([ADMOB_REWARDED_AD_UNIT_ID, ADMOB_REWARDED_AD_UNIT_NUMERIC_ID].filter(Boolean))
);

const gameCarriedDurations = {};

function sanitizePushToken(token) {
    if (typeof token !== 'string') return '';
    const trimmed = token.trim();
    if (trimmed.length < 20 || trimmed.length > 4096) return '';
    return trimmed;
}

function sanitizePushPlatform(platform) {
    const value = typeof platform === 'string' ? platform.trim().toLowerCase() : '';
    return ['android', 'ios', 'web'].includes(value) ? value : 'unknown';
}

function normalizePushLanguage(language) {
    return String(language || '').trim().toLowerCase() === 'en' ? 'en' : 'sr';
}

function normalizePushCategories(categories = {}) {
    return {
        tournament: categories.tournament !== false,
        records: categories.records !== false,
        league: categories.league !== false
    };
}

function stringifyPushData(data = {}) {
    const result = {};
    Object.entries(data || {}).forEach(([key, value]) => {
        if (!key) return;
        if (value === null || value === undefined) return;
        result[String(key).substring(0, 64)] = String(value).substring(0, 512);
    });
    return result;
}

async function registerPushToken(uid, data = {}) {
    if (!MONGO_URI) return { ok: false, reason: 'mongo_unavailable' };

    const token = sanitizePushToken(data.token);
    if (!uid || !token) return { ok: false, reason: 'invalid_push_token' };

    try {
        await PushToken.findOneAndUpdate(
            { token },
            {
                $set: {
                    uid,
                    token,
                    platform: sanitizePushPlatform(data.platform),
                    appId: typeof data.appId === 'string' ? data.appId.substring(0, 80) : 'com.yamb.balkan',
                    language: normalizePushLanguage(data.language),
                    categories: normalizePushCategories(data.categories),
                    enabled: true,
                    lastSeenAt: Date.now()
                },
                $setOnInsert: { createdAt: Date.now() }
            },
            { upsert: true, new: true }
        );
        return { ok: true };
    } catch (err) {
        console.error('Greška pri upisu push tokena:', err);
        return { ok: false, reason: 'err_server_conn' };
    }
}

async function unregisterPushToken(uid, data = {}) {
    if (!MONGO_URI) return { ok: false, reason: 'mongo_unavailable' };

    const token = sanitizePushToken(data.token);
    if (!uid || !token) return { ok: false, reason: 'invalid_push_token' };

    try {
        await PushToken.deleteOne({ uid, token });
        return { ok: true };
    } catch (err) {
        console.error('Greška pri brisanju push tokena:', err);
        return { ok: false, reason: 'err_server_conn' };
    }
}

function createPushReply(socket, ack, fallbackEvent) {
    return (payload) => {
        if (typeof ack === 'function') ack(payload);
        else socket.emit(fallbackEvent, payload);
    };
}

function rejectPushWithoutAuth(socket, reply) {
    const result = { ok: false, reason: 'firebase_token_required' };
    reply(result);
    socket.emit('auth_required', result);
}

async function getPushTokenDocsForUids(uids, category = 'tournament') {
    if (!MONGO_URI || !Array.isArray(uids) || uids.length === 0) return [];
    uids = pushDeliveryPolicy.selectUids(uids);

    const uniqueUids = Array.from(new Set(uids.map(uid => String(uid || '').trim()).filter(Boolean)));
    if (uniqueUids.length === 0) return [];

    const query = {
        uid: { $in: uniqueUids },
        enabled: true,
        lastSeenAt: { $gte: Date.now() - PUSH_TOKEN_STALE_MS }
    };
    query[`categories.${category}`] = { $ne: false };

    return PushToken.find(query).select('uid token language').lean();
}

async function removeInvalidPushTokens(tokens) {
    const invalidTokens = Array.from(new Set((tokens || []).map(sanitizePushToken).filter(Boolean)));
    if (!MONGO_URI || invalidTokens.length === 0) return;

    try {
        await PushToken.deleteMany({ token: { $in: invalidTokens } });
    } catch (err) {
        console.error('Greška pri čišćenju nevažećih push tokena:', err);
    }
}

function isInvalidFcmTokenError(error) {
    const code = error?.code || '';
    return code === 'messaging/registration-token-not-registered' ||
        code === 'messaging/invalid-registration-token';
}

function buildPushMessage(baseMessage, tokens) {
    const notification = {
        title: String(baseMessage.title || 'Yamb of the Balkan').substring(0, 80),
        body: String(baseMessage.body || '').substring(0, 240)
    };

    return {
        tokens,
        notification,
        data: stringifyPushData({
            scope: baseMessage.scope || 'tournament',
            type: baseMessage.type || 'tournament_update',
            ...(baseMessage.data || {})
        }),
        android: {
            priority: 'high',
            ...(Number.isFinite(baseMessage.expiresAt) ? { ttl: Math.max(0, baseMessage.expiresAt - Date.now()) } : {}),
            notification: {
                channelId: PUSH_NOTIFICATION_CHANNEL_ID,
                sound: 'default',
                tag: String(baseMessage.tag || baseMessage.type || 'tournament_update').substring(0, 80)
            }
        }
    };
}

function getLocalizedPushMessage(baseMessage, language) {
    const localized = baseMessage.localizations?.[normalizePushLanguage(language)];
    return localized ? { ...baseMessage, ...localized } : baseMessage;
}

async function sendPushToUids(uids, baseMessage = {}) {
    if (!firebaseMessaging) return { ok: false, reason: 'firebase_messaging_unavailable' };

    try {
        const docs = await getPushTokenDocsForUids(uids, baseMessage.category || 'tournament');
        const tokenGroups = new Map();
        docs.forEach(doc => {
            if (!doc.token || !pushDeliveryPolicy.allowsUid(doc.uid)) return;
            const language = normalizePushLanguage(doc.language);
            if (!tokenGroups.has(language)) tokenGroups.set(language, new Set());
            tokenGroups.get(language).add(doc.token);
        });
        if (tokenGroups.size === 0) return { ok: true, sent: 0 };

        let successCount = 0;
        let failedCount = 0;
        const invalidTokens = [];

        for (const [language, group] of tokenGroups) {
            const tokens = Array.from(group);
            const localizedMessage = getLocalizedPushMessage(baseMessage, language);
            for (let i = 0; i < tokens.length; i += 500) {
                if ((Number.isFinite(baseMessage.expiresAt) && (Date.now() >= baseMessage.expiresAt
                    || (!baseMessage.nightAllowed && tournamentNotificationsCore.inQuietHours(Date.now()))))
                    || (baseMessage.isCurrent && !baseMessage.isCurrent())) break;
                const batch = tokens.slice(i, i + 500);
                const message = buildPushMessage(localizedMessage, batch);

                try {
                    if (typeof firebaseMessaging.sendEachForMulticast === 'function') {
                        const response = await firebaseMessaging.sendEachForMulticast(message);
                        successCount += response.successCount || 0;
                        response.responses.forEach((item, index) => {
                            if (item.success) return;
                            if (isInvalidFcmTokenError(item.error)) invalidTokens.push(batch[index]);
                            else failedCount += 1;
                        });
                    } else {
                        await Promise.all(batch.map(async token => {
                            try {
                                const { tokens: _tokens, ...singleMessage } = message;
                                await firebaseMessaging.send({ ...singleMessage, token });
                                successCount += 1;
                            } catch (error) {
                                if (isInvalidFcmTokenError(error)) invalidTokens.push(token);
                                else failedCount += 1;
                            }
                        }));
                    }
                } catch (error) {
                    failedCount += batch.length;
                    console.warn('FCM paket nije prihvacen:', error?.code || 'push_send_failed');
                }
            }
        }

        await removeInvalidPushTokens(invalidTokens);
        if (failedCount > 0) {
            console.warn(`FCM isporuka nije potpuna: prihvaceno=${successCount}, neuspesno=${failedCount}, nevazeci=${invalidTokens.length}`);
        }
        // Repeating an entire partially accepted broadcast would duplicate successful deliveries.
        const ok = successCount > 0 || failedCount === 0;
        return { ok, sent: successCount, invalid: invalidTokens.length, failed: failedCount,
            ...(!ok ? { reason: 'push_send_failed' } : {}) };
    } catch (err) {
        console.error('Greška pri slanju push notifikacije:', err);
        return { ok: false, reason: 'push_send_failed' };
    }
}

async function getPushEnabledUids(category = 'records') {
    if (!MONGO_URI) return [];

    const query = {
        enabled: true,
        lastSeenAt: { $gte: Date.now() - PUSH_TOKEN_STALE_MS }
    };
    query[`categories.${category}`] = { $ne: false };

    return PushToken.distinct('uid', query);
}

function getLeaderboardPeriodLabel(period, language = 'sr') {
    if (language === 'en') {
        if (period === 'weekly') return 'Weekly';
        if (period === 'monthly') return 'Monthly';
        return 'All-time';
    }
    if (period === 'weekly') return 'Nedeljni';
    if (period === 'monthly') return 'Mesečni';
    return 'Rekord svih vremena';
}

function getLeaderboardRecordTag(period, language = 'sr') {
    if (language === 'en') {
        if (period === 'weekly') return 'weekly record';
        if (period === 'monthly') return 'monthly record';
        return 'all-time record';
    }
    if (period === 'weekly') return 'nedeljni rekord';
    if (period === 'monthly') return 'mesečni rekord';
    return 'rekord svih vremena';
}

const STABLE_LEADERBOARD_UID_REGEX = /^(?!.*guest).{20,}$/i;

function getLeaderboardUidCandidateExpression(fieldPath) {
    return {
        $trim: {
            input: {
                $convert: {
                    input: fieldPath,
                    to: "string",
                    onError: "",
                    onNull: ""
                }
            }
        }
    };
}

function getStableLeaderboardUidExpression() {
    return {
        $let: {
            vars: {
                uidCandidate: getLeaderboardUidCandidateExpression("$uid"),
                playerIdCandidate: getLeaderboardUidCandidateExpression("$playerId")
            },
            in: {
                $cond: [
                    { $regexMatch: { input: "$$uidCandidate", regex: STABLE_LEADERBOARD_UID_REGEX } },
                    "$$uidCandidate",
                    {
                        $cond: [
                            { $regexMatch: { input: "$$playerIdCandidate", regex: STABLE_LEADERBOARD_UID_REGEX } },
                            "$$playerIdCandidate",
                            null
                        ]
                    }
                ]
            }
        }
    };
}

function getLeaderboardScoreAddFields() {
    return {
        numScore: { $convert: { input: "$score", to: "double", onError: 0, onNull: 0 } },
        stableUid: getStableLeaderboardUidExpression()
    };
}

function getLeaderboardRecordMatchFilter(period) {
    const matchFilter = {
        $or: [
            { playerId: { $type: 'string', $not: /guest/i, $regex: /.{20,}/ } },
            { uid: { $type: 'string', $not: /guest/i, $regex: /.{20,}/ } }
        ]
    };

    const periodStart = getLeaderboardPeriodStart(period);
    if (periodStart) matchFilter.date = { $gte: periodStart };

    return matchFilter;
}

async function getLeaderboardRecordSnapshot(period) {
    if (!MONGO_URI) return null;

    const records = await Score.aggregate([
        { $match: getLeaderboardRecordMatchFilter(period) },
        { $addFields: getLeaderboardScoreAddFields() },
        { $match: { stableUid: { $ne: null } } },
        { $sort: { numScore: -1, date: 1 } },
        {
            $group: {
                _id: "$stableUid",
                bestEntry: { $first: "$$ROOT" }
            }
        },
        { $replaceRoot: { newRoot: "$bestEntry" } },
        { $sort: { numScore: -1, date: 1, stableUid: 1 } },
        { $limit: 1 }
    ]);

    const top = records[0];
    if (!top) return null;

    return {
        period,
        score: Math.max(0, toSafeInt(top.score, 0)),
        uid: String(top.stableUid || top.playerId || top.uid || ''),
        playerName: String(top.playerName || 'Nepoznat Igrač'),
        date: top.date
    };
}

async function captureLeaderboardRecordSnapshots() {
    const snapshots = {};
    await Promise.all(LEADERBOARD_RECORD_PERIODS.map(async period => {
        snapshots[period] = await getLeaderboardRecordSnapshot(period);
    }));
    return snapshots;
}

function normalizeSoloRecordAchievements(value) {
    const selected = new Set(Array.isArray(value) ? value : []);
    // The all-time leaderboard contains every score in the active week and month.
    // Its new high also exceeds this account's earlier Solo best.
    if (selected.has('all_time')) {
        selected.add('personal');
        selected.add('weekly');
        selected.add('monthly');
    }
    return SOLO_RECORD_ORDER.filter(role => selected.has(role));
}

function calculateSoloRecordPayout(score, achievements = []) {
    const safeScore = Math.max(0, Math.min(MAX_SCORE, toSafeInt(score, 0)));
    const flags = normalizeSoloRecordAchievements(achievements);
    const bonusBps = flags.reduce((sum, role) => sum + SOLO_RECORD_BONUS_BPS[role], 0);
    const baseReward = Math.min(MAX_REWARD_PER_GAME, Math.floor(safeScore * (10000 + bonusBps) / 10000));
    return {
        achievements: flags,
        bonusBps,
        baseReward,
        adReward: Math.min(MAX_REWARD_PER_GAME, baseReward * 2)
    };
}

async function getSoloRecordAchievementsBeforeInsert(uid, score, recordDate, snapshots, mode = 'Solo', history = {}) {
    const flags = [];
    const personalModes = ['random', 'online', 'friend_invite', 'challenge', 'tournament'].includes(String(mode).toLowerCase())
        ? /^(random|online|friend_invite|challenge|tournament|duel|prijatelj|turnir)$/i : /^(solo|hotseat)$/i;
    const previousSolo = await Score.findOne({
        $or: [{ playerId: uid }, { uid }],
        ...(history.scoreFilter || { date: { $lte: recordDate } }),
        mode: personalModes
    }).sort({ score: -1 }).select('score').lean();
    if ((!previousSolo || score > Math.max(0, toSafeInt(previousSolo.score, 0))) &&
        !(history.matchFilter && await MatchResult.exists({ ...history.matchFilter, mode: personalModes,
            participants: { $elemMatch: { uid, score: { $gte: score } } } }))) flags.push('personal');
    for (const period of LEADERBOARD_RECORD_PERIODS) {
        const start = getLeaderboardPeriodStart(period, recordDate);
        if (start && recordDate < start) continue;
        // A valid all-time top score also exceeds this account's earlier local best.
        if (period === 'all_time' && !flags.includes('personal')) continue;
        const previous = snapshots?.[period];
        if (!previous || score > Math.max(0, toSafeInt(previous.score, 0))) flags.push(period);
    }
    return normalizeSoloRecordAchievements(flags);
}

async function freezeMatchRecordAchievements(uid, matchId, score) {
    const eligible = { resultType: 'regular', economyEligible: true, verification: { $in: ['server', 'authenticated_client'] } };
    const match = await MatchResult.findOne({ matchId, ...eligible,
        'participants.uid': uid }).select('participants mode finishedAt createdAt').lean();
    const index = match?.participants.findIndex(p => p.uid === uid && p.score === score) ?? -1;
    if (index < 0) throw new Error('verified_record_participant_missing');
    const saved = match.participants[index].recordAchievements;
    if (Array.isArray(saved)) return saved;

    const date = match.finishedAt || match.createdAt;
    if (!(date instanceof Date) || !Number.isFinite(date.getTime())) throw new Error('verified_record_date_missing');
    // Equal timestamps use match ID, then the stored participant order, even on recovery.
    const before = field => ({ $and: [{ $or: [
        { [field]: { $lt: date } }, { [field]: date, matchId: { $lt: matchId } },
        ...(field === 'date' ? [{ date, matchId: null }, { date: null }] : [])
    ] }] });
    const scoreFilter = before('date');
    const matchFilter = { ...before('finishedAt'), ...eligible };
    const earlierOpponent = match.participants.slice(0, index).some(p =>
        STABLE_LEADERBOARD_UID_REGEX.test(p.uid) && p.score >= score);
    // The most recent equal-or-higher score tells us which historical periods it blocks.
    // Check verified matches too: their leaderboard rows may still be awaiting recovery.
    const [scored, verified] = earlierOpponent ? [null, null] : await Promise.all([
        Score.aggregate([
            { $match: { ...getLeaderboardRecordMatchFilter('all_time'), ...scoreFilter } },
            { $sort: { date: -1 } },
            { $addFields: getLeaderboardScoreAddFields() },
            { $match: { stableUid: { $ne: null }, numScore: { $gte: score } } },
            { $limit: 1 }, { $project: { date: 1 } }
        ]).then(rows => rows[0]),
        MatchResult.findOne({ ...matchFilter, participants: { $elemMatch: {
            uid: STABLE_LEADERBOARD_UID_REGEX, score: { $gte: score }
        } } }).sort({ finishedAt: -1 }).select('finishedAt').lean()
    ]);
    const last = earlierOpponent ? date.getTime() : Math.max(scored ? Number(scored.date || 0) : -Infinity,
        verified ? Number(verified.finishedAt) : -Infinity);
    const snapshots = Object.fromEntries(LEADERBOARD_RECORD_PERIODS.map(period => {
        const start = getLeaderboardPeriodStart(period, date);
        return [period, last !== -Infinity && (!start || last >= start.getTime()) ? { score } : null];
    }));
    const achievements = await getSoloRecordAchievementsBeforeInsert(uid, score, date, snapshots, match.mode,
        { scoreFilter, matchFilter });
    const key = 'participants.' + index;
    const path = key + '.recordAchievements';
    const stored = await MatchResult.updateOne({ _id: match._id, [key + '.uid']: uid, [path]: { $exists: false } },
        { $set: { [path]: achievements } });
    if (stored.matchedCount) return achievements;
    const winner = await MatchResult.findOne({ _id: match._id }).select('participants').lean();
    const frozen = winner?.participants.find(p => p.uid === uid)?.recordAchievements;
    if (!Array.isArray(frozen)) throw new Error('verified_record_award_pending');
    return frozen;
}

function formatRecordScore(score, language = 'sr') {
    try {
        return Number(score || 0).toLocaleString(language === 'en' ? 'en-US' : 'sr-RS');
    } catch (_err) {
        return String(score || 0);
    }
}

async function notifyBrokenLeaderboardRecords(previousRecords, newEntry) {
    if (!newEntry || !newEntry.uid) return { ok: false, reason: 'missing_entry' };

    const newScore = Math.max(0, toSafeInt(newEntry.score, 0));
    if (newScore <= 0) return { ok: false, reason: 'invalid_score' };

    const changedPeriods = LEADERBOARD_RECORD_PERIODS.filter(period => {
        const periodStart = getLeaderboardPeriodStart(period);
        if (periodStart && newEntry.date && new Date(newEntry.date) < periodStart) return false;
        const previous = previousRecords ? previousRecords[period] : null;
        return previous && newScore > Math.max(0, toSafeInt(previous.score, 0));
    });

    if (changedPeriods.length === 0) return { ok: true, sent: 0 };

    const uids = await getPushEnabledUids('records');
    if (uids.length === 0) return { ok: true, sent: 0 };

    const playerName = sanitizeTournamentName(newEntry.playerName || 'Igrač');
    const jobs = changedPeriods.map(period => {
        const title = `${getLeaderboardRecordTag(period).replace(/^./, letter => letter.toUpperCase())} je oboren`;
        const body = `${playerName} sada drži ${getLeaderboardRecordTag(period)}: ${formatRecordScore(newScore)} poena.`;
        const titleEn = `${getLeaderboardPeriodLabel(period, 'en')} record broken`;
        const bodyEn = `${playerName} now holds the ${getLeaderboardRecordTag(period, 'en')}: ${formatRecordScore(newScore, 'en')} points.`;

        return sendPushToUids(uids, {
            category: 'records',
            scope: 'records',
            type: 'record_broken',
            tag: `record_broken_${period}`,
            title,
            body,
            localizations: {
                sr: { title, body },
                en: { title: titleEn, body: bodyEn }
            },
            data: {
                period,
                score: newScore,
                playerName,
                uid: newEntry.uid || ''
            }
        });
    });

    const results = await Promise.all(jobs);
    return {
        ok: true,
        periods: changedPeriods,
        sent: results.reduce((sum, item) => sum + Math.max(0, toSafeInt(item?.sent, 0)), 0)
    };
}

function queueRecordPush(promise, label) {
    Promise.resolve(promise).catch(err => {
        console.error(`Greška pri rekord push notifikaciji (${label}):`, err);
    });
}

function normalizeCarriedGameDuration(value) {
    const duration = toSafeInt(value, 0);
    return Math.max(0, Math.min(MAX_GAME_DURATION, duration));
}

function startScoreSession(socketId, carriedDurationMs = 0) {
    gameStartTimes[socketId] = Date.now();
    gameCarriedDurations[socketId] = normalizeCarriedGameDuration(carriedDurationMs);
}

function getScoreSessionDuration(socketId) {
    const startTime = gameStartTimes[socketId];
    if (!startTime) return null;
    return (Date.now() - startTime) + (gameCarriedDurations[socketId] || 0);
}

function clearScoreSession(socketId) {
    delete gameStartTimes[socketId];
    delete gameCarriedDurations[socketId];
}
const SHOP_AD_REWARD_AMOUNT = 500;
const UNDO_REWARDED_REWARD_AMOUNT = 1;
const SHOP_AD_REWARD_COOLDOWN_MS = 15000;
const UNDO_REWARDED_REWARD_COOLDOWN_MS = 15000;
const SHOP_DISCOUNT_MULTIPLIER = 0.8;
const SHOP_DISCOUNT_WINDOW_MS = 10 * 60 * 1000;
const MAX_IMPORTED_UNDO_TOKENS_BASE = 20;
const MAX_PROFILE_GAMES = 250000;
const MAX_PROFILE_LEGACY_GAME_IMPORT = 5000;
const MAX_PROFILE_COMPETITIVE_BUFFER = 250;
const MAX_PENALTY_POINTS = 100000;
const LEADERBOARD_TIME_ZONE = 'Europe/Belgrade';
const DAILY_CHALLENGE_TIME_ZONE = LEADERBOARD_TIME_ZONE;
const DAILY_CHALLENGE_SECRET = process.env.DAILY_CHALLENGE_SECRET ||
    process.env.FIREBASE_PROJECT_ID ||
    process.env.GOOGLE_CLOUD_PROJECT ||
    'yamb-daily-challenge-v1';
const LOCAL_GAME_SESSION_SECRET = process.env.LOCAL_GAME_SESSION_SECRET ||
    process.env.FIREBASE_SERVICE_ACCOUNT ||
    process.env.FIREBASE_ADMIN_CREDENTIALS ||
    process.env.FIREBASE_SERVICE_ACCOUNT_BASE64 ||
    process.env.MONGO_URI ||
    crypto.randomBytes(32).toString('hex');
const DAILY_REWARD_CLAIM_SECRET = process.env.DAILY_REWARD_CLAIM_SECRET || LOCAL_GAME_SESSION_SECRET;
if (!process.env.LOCAL_GAME_SESSION_SECRET) {
    console.warn('⚠️ LOCAL_GAME_SESSION_SECRET nije podešen; koristi se privatna serverska konfiguracija ili privremeni ključ.');
}

function encodeLocalGameSessionPart(value) {
    return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

function signLocalGameSessionPayload(encodedPayload) {
    return crypto.createHmac('sha256', LOCAL_GAME_SESSION_SECRET)
        .update(encodedPayload)
        .digest('base64url');
}

function createLocalGameSessionToken(uid, carriedDurationMs = 0) {
    const carriedDuration = Math.min(
        Math.max(0, normalizeCarriedGameDuration(carriedDurationMs)),
        MAX_GAME_DURATION - 1000
    );
    const payload = {
        v: 1,
        uid: String(uid || '').trim(),
        sessionId: crypto.randomBytes(18).toString('hex'),
        startedAt: Date.now() - carriedDuration
    };
    const encodedPayload = encodeLocalGameSessionPart(payload);
    return `${encodedPayload}.${signLocalGameSessionPayload(encodedPayload)}`;
}

function verifyLocalGameSessionToken(token, expectedUid, options = {}) {
    const parts = String(token || '').split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
        return { ok: false, reason: 'missing_game_session' };
    }

    const expectedSignature = signLocalGameSessionPayload(parts[0]);
    const receivedSignature = parts[1];
    const expectedBuffer = Buffer.from(expectedSignature);
    const receivedBuffer = Buffer.from(receivedSignature);
    if (expectedBuffer.length !== receivedBuffer.length || !crypto.timingSafeEqual(expectedBuffer, receivedBuffer)) {
        return { ok: false, reason: 'invalid_game_session' };
    }

    try {
        const payload = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
        const uid = String(payload?.uid || '').trim();
        const sessionId = String(payload?.sessionId || '').trim();
        const startedAt = Number(payload?.startedAt);
        if (payload?.v !== 1 || uid !== String(expectedUid || '').trim() || !/^[a-f0-9]{36}$/.test(sessionId) || !Number.isFinite(startedAt)) {
            return { ok: false, reason: 'invalid_game_session' };
        }

        const duration = Date.now() - startedAt;
        if (duration < 0 || (!options.allowExpired && duration > MAX_GAME_DURATION)) {
            return { ok: false, reason: 'stale_game_session' };
        }

        return {
            ok: true,
            uid,
            sessionId,
            startedAt,
            duration,
            expired: duration > MAX_GAME_DURATION,
            token: String(token)
        };
    } catch (err) {
        return { ok: false, reason: 'invalid_game_session' };
    }
}

function getTimeZoneParts(date, timeZone) {
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23'
    }).formatToParts(date);

    return Object.fromEntries(parts
        .filter(part => part.type !== 'literal')
        .map(part => [part.type, Number(part.value)]));
}

function getDailyChallengeDayKey(now = new Date()) {
    const parts = getTimeZoneParts(now, DAILY_CHALLENGE_TIME_ZONE);
    return `${parts.year}-${padDatePart(parts.month)}-${padDatePart(parts.day)}`;
}

function getLegacyDailyDayKey(now = new Date()) {
    return now.toDateString();
}

function isDailyKeyToday(value, todayKey = getDailyChallengeDayKey(), legacyTodayKey = getLegacyDailyDayKey()) {
    return value === todayKey || value === legacyTodayKey;
}

function normalizeDailyKeyForSync(value, todayKey = getDailyChallengeDayKey(), legacyTodayKey = getLegacyDailyDayKey()) {
    if (!value) return "";
    return isDailyKeyToday(value, todayKey, legacyTodayKey) ? todayKey : value;
}

function getDailyChallengeDice(uid, dayKey) {
    const digest = crypto
        .createHmac('sha256', DAILY_CHALLENGE_SECRET)
        .update(`${uid}:${dayKey}:daily-challenge`)
        .digest();

    return Array.from({ length: 6 }, (_, index) => (digest[index] % 6) + 1);
}

function calculateDailyChallengeReward(dice = []) {
    return dailyChallengeCore.calculateReward(dice).reward;
}

function getDailyChallengeForUid(uid, now = new Date()) {
    const dayKey = getDailyChallengeDayKey(now);
    const dice = getDailyChallengeDice(uid, dayKey);
    return {
        dayKey,
        claimToken: crypto.createHmac('sha256', DAILY_REWARD_CLAIM_SECRET).update(JSON.stringify(['daily-claim', uid, dayKey])).digest('hex'),
        timeZone: DAILY_CHALLENGE_TIME_ZONE,
        dice,
        ...dailyChallengeCore.calculateReward(dice)
    };
}

function verifyDailyClaimToken(uid, dayKey, token) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dayKey || '') || !/^[a-f0-9]{64}$/.test(token || '')) return false;
    const date = new Date(dayKey + 'T12:00:00Z');
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== dayKey || dayKey > getDailyChallengeDayKey()) return false;
    const expected = crypto.createHmac('sha256', DAILY_REWARD_CLAIM_SECRET).update(JSON.stringify(['daily-claim', uid, dayKey])).digest('hex');
    return crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expected));
}

function getTimeZoneOffsetMs(date, timeZone) {
    const parts = getTimeZoneParts(date, timeZone);
    const zonedAsUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
    return zonedAsUtc - date.getTime();
}

function zonedLocalDateTimeToUtc(year, month, day, hour, minute, second, timeZone) {
    const localAsUtc = Date.UTC(year, month - 1, day, hour, minute, second);
    let result = new Date(localAsUtc - getTimeZoneOffsetMs(new Date(localAsUtc), timeZone));
    result = new Date(localAsUtc - getTimeZoneOffsetMs(result, timeZone));
    return result;
}

function zonedLocalMidnightToUtc(year, month, day, timeZone) {
    return zonedLocalDateTimeToUtc(year, month, day, 0, 0, 0, timeZone);
}

function getLeaderboardPeriodStart(period, now = new Date(), timeZone = LEADERBOARD_TIME_ZONE) {
    const parts = getTimeZoneParts(now, timeZone);

    if (period === 'monthly') {
        return zonedLocalMidnightToUtc(parts.year, parts.month, 1, timeZone);
    }

    if (period === 'weekly') {
        const utcCalendarDay = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
        const dayOfWeek = utcCalendarDay.getUTCDay() || 7;
        const monday = new Date(Date.UTC(parts.year, parts.month - 1, parts.day - dayOfWeek + 1));
        return zonedLocalMidnightToUtc(
            monday.getUTCFullYear(),
            monday.getUTCMonth() + 1,
            monday.getUTCDate(),
            timeZone
        );
    }

    return null;
}

const LEAGUE_CHAMPION_ANNOUNCEMENT_MONTHS = new Set([1, 4, 7, 10]);

function padDatePart(value) {
    return String(value).padStart(2, '0');
}

function getLeagueChampionAnnouncementTarget(now = new Date()) {
    const parts = getTimeZoneParts(now, LEADERBOARD_TIME_ZONE);
    if (parts.day !== 1 || !LEAGUE_CHAMPION_ANNOUNCEMENT_MONTHS.has(parts.month)) return null;

    const year = parts.month === 1 ? parts.year - 1 : parts.year;
    const quarter = parts.month === 1 ? 4 : (parts.month - 1) / 3;
    if (!Number.isInteger(quarter) || quarter < 1 || quarter > 4) return null;

    return {
        year,
        quarter,
        periodKey: getLeaguePeriodKey(year, quarter),
        dateKey: `${parts.year}-${padDatePart(parts.month)}-${padDatePart(parts.day)}`
    };
}

function toRomanCycle(num) {
    const value = Math.max(0, toSafeInt(num, 0));
    if (value <= 0) return '';

    const lookup = [
        ['M', 1000], ['CM', 900], ['D', 500], ['CD', 400],
        ['C', 100], ['XC', 90], ['L', 50], ['XL', 40],
        ['X', 10], ['IX', 9], ['V', 5], ['IV', 4], ['I', 1]
    ];
    let remaining = value;
    let roman = '';

    for (const [symbol, amount] of lookup) {
        while (remaining >= amount) {
            roman += symbol;
            remaining -= amount;
        }
    }

    return roman;
}

async function getLeagueChampionCycleNumber(year, quarter) {
    if (!MONGO_URI) return null;

    const archivedQuarters = await LeagueHallOfFame.find()
        .sort({ year: 1, quarter: 1 })
        .select('year quarter topScores champion')
        .lean();

    let cycleCounter = 0;
    for (const quarterArchive of archivedQuarters) {
        const qScores = Array.isArray(quarterArchive.topScores) ? quarterArchive.topScores : [];
        const champion = quarterArchive.champion || qScores[0];
        if (!champion) continue;

        cycleCounter += 1;
        if (Number(quarterArchive.year) === year && Number(quarterArchive.quarter) === quarter) {
            return cycleCounter;
        }
    }

    return null;
}

function buildLeagueChampionPushPayload(champion, cycle) {
    const playerName = sanitizeTournamentName(champion?.playerName || 'Igrač');
    const score = Math.max(0, toSafeInt(champion?.score, 0));
    const romanCycle = toRomanCycle(cycle);
    const cycleText = romanCycle ? `${romanCycle} ciklusa` : 'prethodnog ciklusa';
    const cycleTextEn = romanCycle ? `cycle ${romanCycle}` : 'the previous cycle';
    const title = 'Pobednik Kvartalne lige';
    const body = `Pobednik ${cycleText} Kvartalne lige je ${playerName} sa ${formatRecordScore(score)} poena.`;
    const titleEn = 'Quarterly League winner';
    const bodyEn = `The winner of Quarterly League ${cycleTextEn} is ${playerName} with ${formatRecordScore(score, 'en')} points.`;

    return {
        title,
        body,
        localizations: {
            sr: { title, body },
            en: { title: titleEn, body: bodyEn }
        },
        playerName,
        score,
        romanCycle
    };
}

async function notifyQuarterlyLeagueChampionIfDue(now = new Date()) {
    if (!MONGO_URI) return { ok: false, reason: 'mongo_unavailable' };

    const target = getLeagueChampionAnnouncementTarget(now);
    if (!target) return { ok: true, skipped: 'not_announcement_day' };

    const archivedQuarter = await archiveLeagueQuarter(target.year, target.quarter);
    const archivedScores = Array.isArray(archivedQuarter?.topScores) ? archivedQuarter.topScores : [];
    const champion = archivedQuarter?.champion || archivedScores[0];
    if (!champion) return { ok: true, skipped: 'no_champion', periodKey: target.periodKey };

    const claimedArchive = await LeagueHallOfFame.findOneAndUpdate(
        {
            periodKey: target.periodKey,
            championPushDateKey: { $ne: target.dateKey }
        },
        {
            $set: {
                championPushDateKey: target.dateKey,
                championPushSentAt: new Date()
            }
        },
        { new: true }
    ).lean();

    if (!claimedArchive) return { ok: true, skipped: 'already_sent', periodKey: target.periodKey };

    let pushCompleted = false;
    try {
        const claimedScores = Array.isArray(claimedArchive.topScores) ? claimedArchive.topScores : [];
        const claimedChampion = claimedArchive.champion || claimedScores[0] || champion;
        const cycle = await getLeagueChampionCycleNumber(target.year, target.quarter);
        const payload = buildLeagueChampionPushPayload(claimedChampion, cycle);
        const uids = await getPushEnabledUids('league');
        const result = uids.length > 0
            ? await sendPushToUids(uids, {
                category: 'league',
                scope: 'league',
                type: 'league_champion_announced',
                tag: `league_champion_${target.periodKey}`,
                title: payload.title,
                body: payload.body,
                localizations: payload.localizations,
                data: {
                    year: target.year,
                    quarter: target.quarter,
                    periodKey: target.periodKey,
                    cycle: cycle || '',
                    cycleRoman: payload.romanCycle,
                    playerName: payload.playerName,
                    score: payload.score,
                    photoUrl: claimedChampion.photoUrl || ''
                }
            })
            : { ok: true, sent: 0 };

        if (!result?.ok) return { ...result, periodKey: target.periodKey };
        pushCompleted = true;
        return {
            ok: true,
            periodKey: target.periodKey,
            sent: Math.max(0, toSafeInt(result.sent, 0)),
            playerName: payload.playerName,
            score: payload.score,
            cycle
        };
    } finally {
        if (!pushCompleted) {
            await LeagueHallOfFame.updateOne(
                { periodKey: target.periodKey, championPushDateKey: target.dateKey },
                { $set: { championPushDateKey: '', championPushSentAt: null } }
            );
        }
    }
}

let leagueChampionPushCheckInProgress = false;
async function runLeagueChampionPushCheck() {
    if (leagueChampionPushCheckInProgress) return;
    leagueChampionPushCheckInProgress = true;

    try {
        if (MONGO_URI) {
            const current = getLeagueQuarterInfoForTimestamp(new Date());
            if (current) await archiveLeagueQuarter(current.quarter === 1 ? current.year - 1 : current.year,
                current.quarter === 1 ? 4 : current.quarter - 1);
        }
        const result = await notifyQuarterlyLeagueChampionIfDue();
        if (result?.sent > 0) {
            console.log(`✅ Kvartalna liga push poslat (${result.periodKey}): ${result.playerName}, ${result.sent} uređaja.`);
        }
    } catch (err) {
        console.error('Greška pri kvartalna liga push proveri:', err);
    } finally {
        leagueChampionPushCheckInProgress = false;
    }
}

const TROPHY_REWARDS = Object.freeze({
    first_play: 500,
    apprentice: 1000,
    kafana: 500,
    score_1000: 2500,
    grandmaster: 5000,
    legend: 7500,
    mythic: 15000,
    godlike: 30000,
    surgeon: 3000,
    prophet: 1500,
    sniper: 2500,
    math: 1000,
    sveti_ilija: 10000,
    hazard: 3000,
    firecracker: 4000,
    concrete: 2500,
    perfectionist: 3500,
    miner: 2000,
    immortal: 10000,
    potato: 500,
    minimal: 2000,
    achilles: 5000,
    close_call: 1000,
    night_owl: 1000,
    spite: 1000,
    veteran: 3000
});

const ALL_TROPHY_IDS = new Set(Object.keys(TROPHY_REWARDS));
const SPECIAL_TROPHY_IDS = new Set([
    'kafana',
    'surgeon',
    'prophet',
    'sniper',
    'math',
    'sveti_ilija',
    'hazard',
    'firecracker',
    'concrete',
    'perfectionist',
    'miner',
    'immortal',
    'potato',
    'minimal',
    'achilles',
    'close_call',
    'night_owl',
    'spite'
]);

const SHOP_ITEM_PRICES = Object.freeze({
    default: 0,
    classic_red: 1500,
    classic_blue: 1500,
    classic_black: 2000,
    bronze_antique: 2500,
    bronze_patina: 3000,
    bronze_steampunk: 3500,
    bronze_spartan: 4000,
    bronze_rose: 4500,
    bronze_forge: 5000,
    silver_classic: 5500,
    silver_brushed: 6000,
    silver_moonlight: 6500,
    silver_knight: 7000,
    silver_titanium: 7500,
    silver_chrome: 8000,
    gold_classic: 10000,
    gold_rose: 12000,
    gold_ancient: 14000,
    gold_midas: 16000,
    wood: 18000,
    marble: 20000,
    pearl: 22000,
    carbon: 25000,
    obsidian: 28000,
    leather: 30000,
    neon_blue: 35000,
    neon_pink: 35000,
    neon_green: 35000,
    stealth: 40000,
    glass_clear: 45000,
    glass_ruby: 50000,
    glass_emerald: 50000,
    glass_sapphire: 50000,
    green_clay: 0,
    theme_light_gold: 0,
    theme_dark_cherry: 0,
    theme_blue_ocean: 0,
    theme_neon_cyber: 0,
    theme_royal_amethyst: 0,
    theme_easter: 0,
    theme_desert: 0,
    theme_moonlight: 0,
    theme_northern_nebula: 0,
    magma: 75000,
    galaxy: 85000,
    retro: 100000,
    hologram: 150000,
    confetti: 0,
    gold_rain: 10000,
    fireflies: 5000,
    bubbles: 8000,
    ice_age: 12000,
    black_hole: 15000,
    supernova: 18000,
    neon_pulse: 15000,
    thunder: 20000,
    balkan: 25000,
    fireworks: 30000,
    drones: 25000,
    cosmic_dust: 40000,
    ufo_abduction: 35000,
    dragon_fire: 45000,
    royal_yamb: 60000,
    dark: 0,
    light: 0,
    medium: 0,
    winter: 0,
    neon: 15000,
    amethyst: 20000,
    easter: 10000,
    desert: 0,
    moon: 25000,
    severna: 45000
});

const SHOP_AD_UNLOCK_TARGETS = Object.freeze({
    desert: 3
});
const SHOP_AD_UNLOCK_IDS = new Set(Object.keys(SHOP_AD_UNLOCK_TARGETS));
const THEME_GIFT_SKINS = Object.freeze({
    dark: 'green_clay', light: 'theme_light_gold', medium: 'theme_dark_cherry',
    winter: 'theme_blue_ocean', neon: 'theme_neon_cyber', amethyst: 'theme_royal_amethyst',
    easter: 'theme_easter', desert: 'theme_desert', moon: 'theme_moonlight',
    severna: 'theme_northern_nebula'
});
const GIFT_SKIN_THEMES = Object.freeze(Object.fromEntries(Object.entries(THEME_GIFT_SKINS).map(([theme, skin]) => [skin, theme])));
const RETIRED_SKIN_IDS = new Set(['desert_glass', 'easter_neumorphic', 'severna_nebula']);
const FREE_UNLOCK_IDS = new Set(
    Object.entries(SHOP_ITEM_PRICES)
        .filter(([id, price]) => price === 0 && !SHOP_AD_UNLOCK_IDS.has(id)
            && (!GIFT_SKIN_THEMES[id] || ['dark', 'light', 'medium', 'winter'].includes(GIFT_SKIN_THEMES[id])))
        .map(([id]) => id)
);
const SKIN_UNLOCK_IDS = new Set([
    'default', 'classic_red', 'classic_blue', 'classic_black',
    'bronze_antique', 'bronze_patina', 'bronze_steampunk', 'bronze_spartan', 'bronze_rose', 'bronze_forge',
    'silver_classic', 'silver_brushed', 'silver_moonlight', 'silver_knight', 'silver_titanium', 'silver_chrome',
    'gold_classic', 'gold_rose', 'gold_ancient', 'gold_midas',
    'wood', 'marble', 'pearl', 'carbon', 'obsidian', 'leather',
    'neon_blue', 'neon_pink', 'neon_green', 'stealth',
    'glass_clear', 'glass_ruby', 'glass_emerald', 'glass_sapphire', 'green_clay',
    'theme_light_gold', 'theme_dark_cherry', 'theme_blue_ocean', 'theme_neon_cyber',
    'theme_royal_amethyst', 'theme_easter', 'theme_desert', 'theme_moonlight', 'theme_northern_nebula',
    'magma', 'galaxy', 'retro', 'hologram'
]);
const EFFECT_UNLOCK_IDS = new Set([
    'confetti', 'gold_rain', 'fireflies', 'bubbles', 'ice_age', 'black_hole',
    'supernova', 'neon_pulse', 'thunder', 'balkan', 'fireworks', 'drones',
    'cosmic_dust', 'ufo_abduction', 'dragon_fire', 'royal_yamb'
]);
const THEME_UNLOCK_IDS = new Set([
    'dark', 'light', 'medium', 'winter', 'neon', 'amethyst', 'easter', 'desert', 'moon', 'severna'
]);

// NOVE PROMENLJIVE ZA ČUVANJE CHATA
let globalChatHistory = [];
const globalChatActivity = createGlobalChatActivity({ io, getHistory: () => globalChatHistory });
let globalChatSaveQueue = Promise.resolve();
let globalChatWeeklyResetTimer = null;
let globalChatLastResetWeekKey = '';
let globalChatLastResetAt = 0;
const MAX_CHAT_HISTORY = 50;
const GLOBAL_CHAT_RESET_TIME_ZONE = LEADERBOARD_TIME_ZONE;
const GLOBAL_CHAT_SYSTEM_ANNOUNCEMENTS = [
    {
        id: 'yotb-support-result-recording-20260902',
        msg: 'Obaveštenje: Ispravljen je problem sa upisom rezultata lokalnih partija. Nakon server potvrde, rezultati se pravilno evidentiraju u statistici, Kvartalnoj ligi, dukatima i rang-listama. Ako primetite novi problem nakon partije, javite nam što pre kako bismo proverili konkretan slučaj.'
    },
    {
        id: 'yotb-support-h2h-rebuild-20260902',
        msg: 'Obaveštenje: H2H kartice su usklađene sa potvrđenim online mečevima. Kod pojedinih igrača broj kartica može biti manji, jer su uklonjene stare, duplirane ili nepotpune kartice bez pouzdano evidentiranog duela. Validne partije nisu obrisane; preostale kartice prikazuju proverene H2H rezultate.'
    }
];

function createGlobalChatMessageId() {
    return crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function normalizeGlobalChatMessage(raw, index = 0) {
    if (!raw || typeof raw !== 'object') return null;

    const msg = String(raw.msg ?? '').replace(/\s+/g, ' ').trim().substring(0, 550).trim();
    if (!msg) return null;

    const createdAt = Math.max(0, toSafeInt(raw.createdAt, 0)) || Date.now();

    return {
        id: String(raw.id || `legacy_${createdAt}_${index}_${Math.random().toString(36).slice(2, 8)}`),
        sender: String(raw.sender || 'Nepoznat').substring(0, 20),
        senderId: String(raw.senderId || ''),
        senderUid: String(raw.senderUid || ''),
        msg,
        createdAt,
        editedAt: Math.max(0, toSafeInt(raw.editedAt, 0)),
        revision: Math.max(0, toSafeInt(raw.revision, 0))
    };
}

function publishGlobalChat(event, data) {
    for (const client of io.sockets.sockets.values()) {
        if (client.connected && client.verifiedUid && client.playerName) client.emit(event, data);
    }
}

function enqueueGlobalChatWrite(operation) {
    const result = globalChatSaveQueue.catch(() => {}).then(operation);
    globalChatSaveQueue = result.catch(() => {});
    return result;
}

function getGlobalChatWeekKey(now = new Date()) {
    const weekStart = getLeaderboardPeriodStart('weekly', now, GLOBAL_CHAT_RESET_TIME_ZONE);
    if (!weekStart) return '';
    const parts = getTimeZoneParts(weekStart, GLOBAL_CHAT_RESET_TIME_ZONE);
    return `${parts.year}-${padDatePart(parts.month)}-${padDatePart(parts.day)}`;
}

function getNextGlobalChatResetAt(now = new Date()) {
    const currentWeekStart = getLeaderboardPeriodStart('weekly', now, GLOBAL_CHAT_RESET_TIME_ZONE);
    const startParts = getTimeZoneParts(currentWeekStart || now, GLOBAL_CHAT_RESET_TIME_ZONE);
    const nextWeekStartCalendar = new Date(Date.UTC(startParts.year, startParts.month - 1, startParts.day + 7));

    return zonedLocalMidnightToUtc(
        nextWeekStartCalendar.getUTCFullYear(),
        nextWeekStartCalendar.getUTCMonth() + 1,
        nextWeekStartCalendar.getUTCDate(),
        GLOBAL_CHAT_RESET_TIME_ZONE
    );
}

function clearGlobalChatWeeklyResetTimer() {
    if (globalChatWeeklyResetTimer) {
        clearTimeout(globalChatWeeklyResetTimer);
        globalChatWeeklyResetTimer = null;
    }
}

async function resetGlobalChatHistory(reason = 'weekly') {
    return enqueueGlobalChatWrite(async () => {
        const weekKey = getGlobalChatWeekKey();
        const resetAt = Date.now();
        if (MONGO_URI) {
            const GlobalChatDb = mongoose.model('GlobalChat');
            await GlobalChatDb.findOneAndUpdate({}, {
                $set: { messages: [], lastResetWeekKey: weekKey, lastResetAt: resetAt }
            }, { upsert: true });
        }
        globalChatHistory = [];
        globalChatLastResetWeekKey = weekKey;
        globalChatLastResetAt = resetAt;
        publishGlobalChat('global_chat_history', globalChatHistory);
        console.log(`💬 Global chat istorija resetovana (${reason}, week=${weekKey}).`);
    });
}

function scheduleGlobalChatWeeklyReset(retryMs = 0) {
    clearGlobalChatWeeklyResetTimer();
    const resetAt = retryMs ? new Date(Date.now() + retryMs) : getNextGlobalChatResetAt();
    const remainingMs = resetAt.getTime() - Date.now();
    const delay = Math.min(Math.max(1000, remainingMs), 2147483647);

    globalChatWeeklyResetTimer = setTimeout(() => {
        globalChatWeeklyResetTimer = null;
        resetGlobalChatHistory('weekly_timer')
            .then(() => scheduleGlobalChatWeeklyReset(), err => {
                console.error('Greška pri automatskom nedeljnom resetu Global chat-a:', err);
                scheduleGlobalChatWeeklyReset(60000);
            });
    }, delay);
    if (typeof globalChatWeeklyResetTimer.unref === 'function') globalChatWeeklyResetTimer.unref();

    console.log(`💬 Sledeći Global chat reset zakazan za ${resetAt.toISOString()} (${GLOBAL_CHAT_RESET_TIME_ZONE}).`);
}

// Funkcije za manipulaciju chatom
async function initChatFromDb() {
    if (!process.env.MONGO_URI) return;
    try {
        const GlobalChatDb = mongoose.model('GlobalChat');
        let dbChat = await GlobalChatDb.findOne();
        if (dbChat) {
            const rawMessages = Array.isArray(dbChat.messages) ? dbChat.messages : [];
            const currentWeekKey = getGlobalChatWeekKey();
            const storedWeekKey = String(dbChat.lastResetWeekKey || '');
            globalChatLastResetWeekKey = storedWeekKey || currentWeekKey;
            globalChatLastResetAt = Math.max(0, toSafeInt(dbChat.lastResetAt, 0));
            if (!storedWeekKey && !globalChatLastResetAt) {
                globalChatLastResetAt = Date.now();
            }
            globalChatHistory = rawMessages
                .map((message, index) => normalizeGlobalChatMessage(message, index))
                .filter(Boolean)
                .slice(-MAX_CHAT_HISTORY);

            if (storedWeekKey && storedWeekKey !== currentWeekKey) {
                await resetGlobalChatHistory('weekly_startup');
            } else if (!storedWeekKey || globalChatHistory.length !== rawMessages.length || globalChatHistory.some((message, index) => message.id !== rawMessages[index]?.id)) {
                await saveChatToDb();
            }
            await ensureGlobalChatSystemAnnouncements(dbChat.systemAnnouncementIds);
            console.log("💬 Globalni chat uspešno učitan iz baze.");
        } else {
            const currentWeekKey = getGlobalChatWeekKey();
            globalChatLastResetWeekKey = currentWeekKey;
            globalChatLastResetAt = Date.now();
            let newChat = new GlobalChatDb({
                messages: [],
                lastResetWeekKey: globalChatLastResetWeekKey,
                lastResetAt: globalChatLastResetAt
            });
            await newChat.save();
            await ensureGlobalChatSystemAnnouncements([]);
            console.log("💬 Kreiran novi čist globalni chat u bazi.");
        }
    } catch (err) {
        console.error("Greška pri učitavanju chata iz baze:", err);
    }
}

async function ensureGlobalChatSystemAnnouncements(existingIds = []) {
    if (!process.env.MONGO_URI) return;

    const announcedIds = new Set(Array.isArray(existingIds) ? existingIds.map(String) : []);
    const pendingAnnouncements = GLOBAL_CHAT_SYSTEM_ANNOUNCEMENTS.filter(announcement => !announcedIds.has(announcement.id));
    if (pendingAnnouncements.length === 0) return;

    const createdAt = Date.now();
    const messages = pendingAnnouncements.map((announcement, index) => ({
        id: announcement.id,
        sender: 'YotB Support',
        senderId: 'support',
        senderUid: 'support',
        msg: announcement.msg,
        createdAt: createdAt + index
    }));

    globalChatHistory = [...globalChatHistory, ...messages].slice(-MAX_CHAT_HISTORY);
    try {
        const GlobalChatDb = mongoose.model('GlobalChat');
        await GlobalChatDb.findOneAndUpdate(
            {},
            {
                $push: {
                    messages: { $each: messages, $slice: -MAX_CHAT_HISTORY },
                    systemAnnouncementIds: { $each: pendingAnnouncements.map(announcement => announcement.id) }
                }
            },
            { upsert: true }
        );
    } catch (err) {
        globalChatHistory = globalChatHistory.filter(message => !messages.some(announcement => announcement.id === message.id));
        console.error("Greška pri dodavanju sistemskih Global chat poruka:", err);
    }
}

async function saveChatToDb() {
    if (!process.env.MONGO_URI) return;
    try {
        const GlobalChatDb = mongoose.model('GlobalChat');
        const messages = globalChatHistory
            .map((message, index) => normalizeGlobalChatMessage(message, index))
            .filter(Boolean)
            .slice(-MAX_CHAT_HISTORY);
        globalChatHistory = messages;
        if (!globalChatLastResetWeekKey) {
            globalChatLastResetWeekKey = getGlobalChatWeekKey();
        }
        await GlobalChatDb.findOneAndUpdate(
            {},
            {
                messages,
                lastResetWeekKey: globalChatLastResetWeekKey,
                lastResetAt: globalChatLastResetAt
            },
            { upsert: true }
        );
    } catch (err) {
        console.error("Greška pri čuvanju chata u bazu:", err);
    }
}

async function appendGlobalChatMessageToDb(message) {
    const normalizedMessage = normalizeGlobalChatMessage(message, globalChatHistory.length);
    if (!normalizedMessage) throw new Error('invalid_global_chat_message');
    if (MONGO_URI) {
        const GlobalChatDb = mongoose.model('GlobalChat');
        await GlobalChatDb.findOneAndUpdate(
            {},
            {
                $push: {
                    messages: {
                        $each: [normalizedMessage],
                        $slice: -MAX_CHAT_HISTORY
                    }
                }
            },
            { upsert: true }
        );
    }
    return normalizedMessage;
}

const globalChatMutations = createGlobalChatMutations({
    getHistory: () => globalChatHistory,
    enqueue: enqueueGlobalChatWrite,
    persist: change => MONGO_URI
        ? persistGlobalChatMutation(mongoose.model('GlobalChat'), change)
        : Promise.resolve(true),
    publish: publishGlobalChat,
    filterText: text => cenzurisiPoruku(text),
    checkRate: uid => {
        const now = Date.now();
        const state = globalChatRateLimits[uid] || {};
        if (now - (state.lastMutationAt || 0) < GLOBAL_CHAT_MIN_INTERVAL_MS) return false;
        state.lastMutationAt = now;
        state.lastSeenAt = now;
        globalChatRateLimits[uid] = state;
        return true;
    },
    canEdit: async (socket, uid) => {
        if (MONGO_URI) {
            try {
                const profile = await UserProfile.findOne({ firebaseUid: uid }).select('chatBanUntil chatBanPermanent').lean();
                return profile?.chatBanPermanent || Number(profile?.chatBanUntil) > Date.now() ? 'err_chat_suspended' : '';
            } catch (_) { return 'err_server_conn'; }
        }
        const ip = String(socket.handshake.headers['x-forwarded-for'] || socket.handshake.address || '').split(',')[0].trim();
        return chatBans[ip]?.banUntil > Date.now() ? 'err_chat_suspended' : '';
    }
});

const GLOBAL_CHAT_OWNER_UID = String(process.env.GLOBAL_CHAT_OWNER_UID || '').trim();
const notifyChatUid = (uid, event, data) => {
    if (!uid) return;
    for (const client of io.sockets.sockets.values()) if (client.verifiedUid === uid) client.emit(event, data);
};
const globalChatModeration = createGlobalChatModeration({
    ownerUid: GLOBAL_CHAT_OWNER_UID,
    store: createGlobalChatModerationStore({ connection: mongoose.connection, profileWrites,
        models: { Profile: UserProfile, Chat: mongoose.model('GlobalChat'),
            Report: mongoose.model('GlobalChatReport'), Audit: mongoose.model('GlobalChatModerationLog') } }),
    enqueue: enqueueGlobalChatWrite,
    getHistory: () => globalChatHistory,
    publish: publishGlobalChat,
    notify: notifyChatUid
});

// GRACE PERIOD PROMENLJIVE
const disconnectTimers = {};
const ghostSessions = {};
const DISCONNECT_GRACE_MS = 30 * 1000;
const TOURNAMENT_DISCONNECT_GRACE_MS = 5 * 60 * 1000;
const LIFECYCLE_PROVISIONAL_MS = 2 * 1000;
const LIFECYCLE_FLAP_MERGE_MS = 5 * 1000;
const MUTUAL_DISCONNECT_WINDOW_MS = 2 * 1000;
// Native lifecycle callbacks from two devices can cross the wire a few hundred
// milliseconds apart. This is only a classification tolerance; it does not add
// time to either player's reconnect grace.
const MUTUAL_APP_BACKGROUND_WINDOW_MS = 2500;
const RECONNECT_RESUME_MIN_TURN_MS = 15 * 1000;
const TOURNAMENT_PRESENCE_STALE_MS = 4500;
const SERVER_TECHNICAL_SYNC_IGNORE_WINDOW_MS = 20000;
const RECENT_ENDED_ROOM_REASON_TTL_MS = 10 * 60 * 1000;
const recentServerTechnicalResults = new Map();
const recentEndedOnlineRooms = new Map();
const disconnectDiagnosticWrites = new Map();
const recentLifecycleGraceByUid = new Map();

function isTournamentRoomId(roomId) {
    return !!parseTournamentRoomId(roomId);
}

function getDisconnectGraceMs(roomId) {
    return isTournamentRoomId(roomId) ? TOURNAMENT_DISCONNECT_GRACE_MS : DISCONNECT_GRACE_MS;
}

function hasActiveDisconnectGraceForRoom(roomId) {
    if (!roomId) return false;
    return Object.entries(ghostSessions).some(([uid, ghost]) => (
        ghost &&
        ghost.roomId === roomId &&
        !!disconnectTimers[uid]
    ));
}

function getRoomDisconnectGraceRemainingMs(roomId) {
    if (!roomId) return 0;

    const now = Date.now();
    return Object.entries(ghostSessions).reduce((remaining, [uid, ghost]) => {
        if (!ghost || ghost.roomId !== roomId || !disconnectTimers[uid]) return remaining;

        const deadlineAt = toSafeInt(
            ghost.deadlineAt,
            toSafeInt(ghost.startedAt, now) + getDisconnectGraceMs(roomId)
        );
        return Math.max(remaining, Math.max(0, deadlineAt - now));
    }, 0);
}

function rememberEndedOnlineRoom(roomId, reason, matchId = '') {
    if (!roomId) return;
    const marker = {
        reason: String(reason || '').substring(0, 60),
        matchId: String(matchId || '').substring(0, 128),
        expiresAt: Date.now() + RECENT_ENDED_ROOM_REASON_TTL_MS
    };
    recentEndedOnlineRooms.set(roomId, marker);

    const cleanupTimer = setTimeout(() => {
        if (recentEndedOnlineRooms.get(roomId) === marker) recentEndedOnlineRooms.delete(roomId);
    }, RECENT_ENDED_ROOM_REASON_TTL_MS);
    if (typeof cleanupTimer.unref === 'function') cleanupTimer.unref();
}

function getRecentEndedOnlineRoom(roomId) {
    const marker = roomId ? recentEndedOnlineRooms.get(roomId) : null;
    if (!marker) return null;
    if (marker.expiresAt <= Date.now()) {
        recentEndedOnlineRooms.delete(roomId);
        return null;
    }
    return marker;
}

function getMutualDisconnectGraceState(roomId, state, now = Date.now()) {
    if (!roomId || !state || !Array.isArray(state.players) || state.players.length !== 2) return null;

    const participants = state.players.map((socketId) => ({
        socketId,
        uid: getRoomParticipantMeta(state, socketId).uid
    }));
    if (participants.some((participant) => !participant.uid)) return null;
    if (new Set(participants.map((participant) => participant.uid)).size !== participants.length) return null;

    const entries = participants.map((participant) => ({
        ...participant,
        ghost: ghostSessions[participant.uid]
    }));
    const allDisconnected = entries.every(({ uid, socketId, ghost }) => (
        ghost &&
        ghost.roomId === roomId &&
        ghost.oldSocketId === socketId &&
        !!disconnectTimers[uid]
    ));
    if (!allDisconnected) return null;

    const startedAtValues = entries.map(({ ghost }) => toSafeInt(ghost.startedAt, now));
    const mutualWindowMs = entries.every(({ ghost }) => ghost.source === 'app_backgrounded')
        ? MUTUAL_APP_BACKGROUND_WINDOW_MS
        : MUTUAL_DISCONNECT_WINDOW_MS;

    // Rok svakog igrača ostaje vezan za njegov prvi prekid. Ako su obojica
    // istovremeno odsutna, ne dodeljujemo pobedu odsutnom protivniku samo zato
    // što je njegov prekid stigao nekoliko sekundi kasnije.
    const resolveAt = Math.max(...entries.map(({ ghost }) => (
        toSafeInt(ghost.deadlineAt, toSafeInt(ghost.startedAt, now) + getDisconnectGraceMs(roomId))
    )));
    return {
        entries,
        resolveAt,
        remainingMs: Math.max(0, resolveAt - now),
        withinClassificationWindow: Math.max(...startedAtValues) - Math.min(...startedAtValues) <= mutualWindowMs
    };
}

function getRoomPresenceKeys(state, socketId) {
    const keys = [];
    if (socketId) keys.push(socketId);

    const participant = getRoomParticipantMeta(state, socketId);
    if (participant?.uid) keys.push(`uid:${participant.uid}`);
    return keys;
}

function rememberRoomPresence(roomId, socket) {
    const state = roomState[roomId];
    if (!state || state.gameFinished || !Array.isArray(state.players) || !state.players.includes(socket.id)) return false;

    if (!state.playerPresenceAt || typeof state.playerPresenceAt !== 'object') {
        state.playerPresenceAt = {};
    }

    const now = Date.now();
    const uid = getSocketUid(socket.id) || socket.verifiedUid || socket.playerId;
    state.playerPresenceAt[socket.id] = now;
    if (uid) state.playerPresenceAt[`uid:${uid}`] = now;
    return true;
}

function getLatestRoomPresenceAt(state, socketId) {
    if (!state || !state.playerPresenceAt || typeof state.playerPresenceAt !== 'object') return 0;
    return getRoomPresenceKeys(state, socketId).reduce((latest, key) => {
        return Math.max(latest, toSafeInt(state.playerPresenceAt[key], 0));
    }, 0);
}

function hasStaleTournamentPresence(roomId, socketId) {
    if (!isTournamentRoomId(roomId)) return false;

    const state = roomState[roomId];
    if (!state || state.gameFinished) return false;

    const lastPresenceAt = getLatestRoomPresenceAt(state, socketId);
    return !lastPresenceAt || Date.now() - lastPresenceAt > TOURNAMENT_PRESENCE_STALE_MS;
}

function getReconnectTurnKey(state) {
    if (!state) return '';
    return `${Math.max(0, toSafeInt(state.moveCount, 0))}:${Math.max(0, toSafeInt(state.turnIndex, 0))}`;
}

function getReconnectTurnBudgetState(roomId, state, uid) {
    const graceMs = getDisconnectGraceMs(roomId);
    const turnKey = getReconnectTurnKey(state);
    if (!state.reconnectGraceBudgetByUid || typeof state.reconnectGraceBudgetByUid !== 'object') {
        state.reconnectGraceBudgetByUid = {};
    }

    let budget = state.reconnectGraceBudgetByUid[uid];
    if (!budget || budget.turnKey !== turnKey) {
        budget = { turnKey, usedMs: 0 };
        state.reconnectGraceBudgetByUid[uid] = budget;
    }
    budget.usedMs = Math.max(0, Math.min(graceMs, toSafeInt(budget.usedMs, 0)));
    return {
        turnKey,
        graceMs,
        usedMs: budget.usedMs,
        remainingMs: Math.max(0, graceMs - budget.usedMs)
    };
}

function consumeReconnectTurnBudget(uid, ghost, now = Date.now()) {
    if (!uid || !ghost?.roomId) return 0;
    const state = roomState[ghost.roomId];
    const budget = state?.reconnectGraceBudgetByUid?.[uid];
    if (!state || !budget || budget.turnKey !== ghost.reconnectTurnKey) return 0;

    const allocatedMs = Math.max(0, toSafeInt(ghost.reconnectBudgetAllocatedMs, 0));
    const elapsedMs = Math.max(0, now - toSafeInt(ghost.reconnectBudgetStartedAt, now));
    const consumedMs = Math.min(allocatedMs, elapsedMs);
    budget.usedMs = Math.min(
        getDisconnectGraceMs(ghost.roomId),
        Math.max(0, toSafeInt(budget.usedMs, 0)) + consumedMs
    );
    return consumedMs;
}

function pauseRoomForDisconnectGrace(roomId) {
    const state = roomState[roomId];
    if (!state || state.gameFinished) return false;
    if (state.disconnectGracePausedAt && state.pausedTurnRemainingMs) return false;

    const currentDuration = Math.max(1, toSafeInt(state.turnTimeoutMs, TOTAL_TIMEOUT));
    const elapsed = Math.max(0, Date.now() - Math.max(0, toSafeInt(state.turnStartTime, Date.now())));
    state.pausedTurnRemainingMs = Math.max(1, currentDuration - elapsed);
    state.disconnectGracePausedAt = Date.now();
    stopTurnTimer(roomId);
    return true;
}

function resumeRoomAfterDisconnectGrace(roomId) {
    const state = roomState[roomId];
    if (!state || state.gameFinished || hasActiveDisconnectGraceForRoom(roomId)) return false;
    if (state.boardGate) {
        if (state.disconnectGracePausedAt) state.boardGate.deadline += Date.now() - state.disconnectGracePausedAt;
        delete state.disconnectGracePausedAt;
        delete state.pausedTurnRemainingMs;
        return true;
    }

    const storedRemainingMs = Math.min(TOTAL_TIMEOUT, toSafeInt(state.pausedTurnRemainingMs, TOTAL_TIMEOUT));
    const recoveryFloorMs = RECONNECT_RESUME_MIN_TURN_MS + GRACE_PERIOD;
    const turnKey = getReconnectTurnKey(state);
    const canGrantRecoveryFloor = storedRemainingMs < recoveryFloorMs && state.disconnectRecoveryFloorTurnKey !== turnKey;
    const remainingMs = canGrantRecoveryFloor ? recoveryFloorMs : Math.max(1, storedRemainingMs);
    if (canGrantRecoveryFloor) state.disconnectRecoveryFloorTurnKey = turnKey;
    delete state.disconnectGracePausedAt;
    delete state.pausedTurnRemainingMs;
    startTurnTimer(roomId, remainingMs);
    return true;
}

function rememberRecentLifecycleGrace(uid, ghost) {
    if (!uid || !ghost || ghost.source !== 'app_backgrounded') return;
    const marker = {
        roomId: ghost.roomId,
        startedAt: toSafeInt(ghost.startedAt, Date.now()),
        deadlineAt: toSafeInt(ghost.deadlineAt, Date.now()),
        recoveredAt: Date.now()
    };
    recentLifecycleGraceByUid.set(uid, marker);
    const cleanupTimer = setTimeout(() => {
        if (recentLifecycleGraceByUid.get(uid) === marker) recentLifecycleGraceByUid.delete(uid);
    }, LIFECYCLE_FLAP_MERGE_MS);
    if (typeof cleanupTimer.unref === 'function') cleanupTimer.unref();
}

function clearDisconnectGraceForUid(uid, roomId = null) {
    if (!uid) return false;

    const ghost = ghostSessions[uid];
    if (roomId && ghost && ghost.roomId !== roomId) return false;
    if (ghost && Date.now() >= toSafeInt(ghost.deadlineAt, Number.MAX_SAFE_INTEGER)) {
        ghost.deadlineExpiredAt = ghost.deadlineExpiredAt || Date.now();
        return false;
    }
    const ghostRoomId = ghost && (!roomId || ghost.roomId === roomId) ? ghost.roomId : null;

    let cleared = false;
    if (disconnectTimers[uid]) {
        clearTimeout(disconnectTimers[uid]);
        delete disconnectTimers[uid];
        cleared = true;
    }

    if (ghost && (!roomId || ghost.roomId === roomId)) {
        consumeReconnectTurnBudget(uid, ghost);
        if (ghost.diagnosticConfirmTimer) {
            clearTimeout(ghost.diagnosticConfirmTimer);
            ghost.diagnosticConfirmTimer = null;
        }
        if (ghost.diagnosticEventId && !ghost.diagnosticResolved) {
            resolveDisconnectDiagnostic(ghost.diagnosticEventId, {
                outcome: 'recovered',
                reconnectDurationMs: Math.max(0, Date.now() - toSafeInt(ghost.startedAt, Date.now()))
            });
        }
        rememberRecentLifecycleGrace(uid, ghost);
        if (ghost.tournamentAuditGame) observeTournamentRoom(ghost.roomId, 'reconnect_restored', uid,
            Date.now(), { startedAt: ghost.startedAt, deadlineAt: ghost.deadlineAt });
        delete ghostSessions[uid];
        cleared = true;
    }

    if (cleared) {
        console.log(`♻️ Grace period poništen za igrača ${uid}${roomId ? ` u sobi ${roomId}` : ''}.`);
        if (ghostRoomId) {
            resumeRoomAfterDisconnectGrace(ghostRoomId);
        }
    }

    return cleared;
}

function clearDisconnectGraceForRoom(roomId) {
    if (!roomId) return;

    Object.entries(ghostSessions).forEach(([uid, ghost]) => {
        if (!ghost || ghost.roomId !== roomId) return;
        if (ghost.diagnosticConfirmTimer) {
            clearTimeout(ghost.diagnosticConfirmTimer);
            ghost.diagnosticConfirmTimer = null;
        }
        if (ghost.diagnosticEventId && !ghost.diagnosticResolved) {
            resolveDisconnectDiagnostic(ghost.diagnosticEventId, { outcome: 'ended_without_penalty' });
        }
        if (disconnectTimers[uid]) {
            clearTimeout(disconnectTimers[uid]);
            delete disconnectTimers[uid];
        }
        delete ghostSessions[uid];
    });
}

function classifySocketDisconnectReason(reason) {
    const normalized = String(reason || '').trim().toLowerCase();
    if (!normalized) return 'unknown';
    if (normalized.includes('ping timeout')) return 'ping_timeout';
    if (normalized.includes('transport error')) return 'transport_error';
    if (normalized.includes('transport close')) return 'transport_closed';
    if (normalized.includes('server namespace disconnect')) return 'server_disconnect';
    if (normalized.includes('client namespace disconnect')) return 'client_disconnect';
    return 'other';
}

function getSocketTransport(socket) {
    return String(socket?.conn?.transport?.name || '').substring(0, 32);
}

function rememberClientConnectionDiagnosticSnapshot(socket, data = {}) {
    if (!socket) return;
    socket.clientConnectionDiagnosticSnapshot = {
        online: typeof data.onlineAtDisconnect === 'boolean'
            ? data.onlineAtDisconnect
            : (typeof data.online === 'boolean' ? data.online : null),
        connectionType: String(data.connectionType || '').substring(0, 32),
        lifecycleEpisodeId: String(data.lifecycleEpisodeId || '').substring(0, 96),
        lifecycleSeq: Math.max(0, toSafeInt(data.lifecycleSeq, 0)),
        nativeConfirmed: typeof data.nativeConfirmed === 'boolean' ? data.nativeConfirmed : null,
        nativeActive: typeof data.nativeActive === 'boolean' ? data.nativeActive : null,
        visibilityState: String(data.visibilityState || '').substring(0, 24),
        reportedAt: Date.now()
    };
}

function createDisconnectDiagnostic(socket, roomId, state, playerId, source, socketReason, graceMs, options = {}) {
    if (!MONGO_URI || !socket || !roomId || !state || !playerId) return '';

    const opponentSocketId = Array.isArray(state.players)
        ? state.players.find((socketId) => socketId !== socket.id)
        : '';
    const player = getRoomParticipantMeta(state, socket.id);
    const opponent = opponentSocketId ? getRoomParticipantMeta(state, opponentSocketId) : null;
    const eventId = createServerMatchId();
    const occurredAt = new Date(toSafeInt(options.occurredAt, Date.now()));
    const clientSnapshot = options.clientSnapshot || socket.clientConnectionDiagnosticSnapshot || {};
    const record = {
        eventId,
        uid: String(playerId),
        opponentUid: String(opponent?.uid || ''),
        occurredAt,
        roomId: String(roomId).substring(0, 160),
        mode: String(getOnlineDuelType(roomId) || '').substring(0, 32),
        matchId: String(state.matchId || '').substring(0, 128),
        playerName: String(player?.name || socket.playerName || 'Nepoznat').substring(0, MAX_NAME_LENGTH),
        opponentName: String(opponent?.name || 'Nepoznat').substring(0, MAX_NAME_LENGTH),
        trigger: String(source || 'disconnect').substring(0, 48),
        socketReason: String(socketReason || '').substring(0, 120),
        reasonClass: source === 'app_backgrounded' ? 'app_backgrounded' : classifySocketDisconnectReason(socketReason),
        clientLifecycleSource: source === 'app_backgrounded' ? String(socket.clientLifecycleSource || 'legacy_unspecified').substring(0, 48) : '',
        clientLifecycleEpisodeId: String(clientSnapshot.lifecycleEpisodeId || '').substring(0, 96),
        clientLifecycleSeq: Math.max(0, toSafeInt(clientSnapshot.lifecycleSeq, 0)),
        clientNativeConfirmed: typeof clientSnapshot.nativeConfirmed === 'boolean' ? clientSnapshot.nativeConfirmed : null,
        clientNativeActive: typeof clientSnapshot.nativeActive === 'boolean' ? clientSnapshot.nativeActive : null,
        clientVisibilityState: String(clientSnapshot.visibilityState || '').substring(0, 24),
        subsequentSocketReason: String(options.subsequentSocketReason || '').substring(0, 120),
        socketDisconnectedAt: options.socketDisconnectedAt ? new Date(options.socketDisconnectedAt) : null,
        reconnectTurnKey: String(options.reconnectTurnKey || '').substring(0, 48),
        reconnectBudgetMs: Math.max(0, toSafeInt(options.reconnectBudgetMs, 0)),
        reconnectBudgetUsedMsAtStart: Math.max(0, toSafeInt(options.reconnectBudgetUsedMsAtStart, 0)),
        reconnectBudgetRemainingMsAtStart: Math.max(0, toSafeInt(options.reconnectBudgetRemainingMsAtStart, 0)),
        matchStartedAt: state.matchStartedAt ? new Date(state.matchStartedAt) : null,
        matchAgeMs: state.matchStartedAt ? Math.max(0, Date.now() - state.matchStartedAt) : 0,
        moveCount: Math.max(0, toSafeInt(state.moveCount, 0)),
        transport: getSocketTransport(socket),
        graceMs: Math.max(0, toSafeInt(graceMs, 0)),
        outcome: 'pending',
        clientOnlineAtDisconnect: typeof clientSnapshot.online === 'boolean' ? clientSnapshot.online : null,
        clientConnectionType: String(clientSnapshot.connectionType || '').substring(0, 32)
    };

    const write = DisconnectDiagnostic.updateOne(
        { eventId },
        { $setOnInsert: record },
        { upsert: true }
    ).catch((error) => console.warn('Dijagnostika prekida nije sačuvana:', error.message));
    disconnectDiagnosticWrites.set(eventId, write);
    write.finally(() => {
        if (disconnectDiagnosticWrites.get(eventId) === write) disconnectDiagnosticWrites.delete(eventId);
    });
    return eventId;
}

function updateDisconnectDiagnostic(eventId, fields = {}) {
    if (!MONGO_URI || !eventId || !fields || typeof fields !== 'object') return;
    const previousWrite = disconnectDiagnosticWrites.get(eventId) || Promise.resolve();
    const write = previousWrite
        .then(() => DisconnectDiagnostic.updateOne({ eventId }, { $set: fields }))
        .catch((error) => console.warn('Dijagnostika prekida nije dopunjena:', error.message));
    disconnectDiagnosticWrites.set(eventId, write);
    write.finally(() => {
        if (disconnectDiagnosticWrites.get(eventId) === write) disconnectDiagnosticWrites.delete(eventId);
    });
}

function confirmDisconnectDiagnostic(uid) {
    const ghost = uid ? ghostSessions[uid] : null;
    if (!ghost || ghost.diagnosticEventId) return ghost?.diagnosticEventId || '';

    if (ghost.diagnosticConfirmTimer) {
        clearTimeout(ghost.diagnosticConfirmTimer);
        ghost.diagnosticConfirmTimer = null;
    }
    const state = roomState[ghost.roomId];
    const socket = io.sockets.sockets.get(ghost.oldSocketId) || ghost.socketRef;
    if (!state || !socket) return '';

    ghost.diagnosticEventId = createDisconnectDiagnostic(
        socket,
        ghost.roomId,
        state,
        uid,
        ghost.source,
        ghost.socketReason,
        ghost.graceMs,
        {
            occurredAt: ghost.startedAt,
            clientSnapshot: ghost.clientSnapshot,
            subsequentSocketReason: ghost.subsequentSocketReason,
            socketDisconnectedAt: ghost.socketDisconnectedAt,
            reconnectTurnKey: ghost.reconnectTurnKey,
            reconnectBudgetMs: ghost.graceMs,
            reconnectBudgetUsedMsAtStart: ghost.reconnectBudgetUsedMsAtStart,
            reconnectBudgetRemainingMsAtStart: ghost.reconnectBudgetAllocatedMs
        }
    );
    return ghost.diagnosticEventId;
}

function resolveDisconnectDiagnostic(eventId, fields = {}) {
    if (eventId && fields.outcome && fields.outcome !== 'pending') {
        Object.values(ghostSessions).forEach(ghost => {
            if (ghost?.diagnosticEventId === eventId) ghost.diagnosticResolved = true;
        });
    }
    if (!MONGO_URI || !eventId) return;
    const update = {
        resolvedAt: new Date(),
        ...fields
    };
    const previousWrite = disconnectDiagnosticWrites.get(eventId) || Promise.resolve();
    const write = previousWrite
        .then(() => DisconnectDiagnostic.updateOne({ eventId }, { $set: update }))
        .catch((error) => console.warn('Dijagnostika prekida nije ažurirana:', error.message));
    disconnectDiagnosticWrites.set(eventId, write);
    write.finally(() => {
        if (disconnectDiagnosticWrites.get(eventId) === write) disconnectDiagnosticWrites.delete(eventId);
    });
}

function scheduleDisconnectGraceTimeout(uid, roomId, oldSocketId, delayMs) {
    const scheduledGhost = ghostSessions[uid];
    disconnectTimers[uid] = setTimeout(() => {
        if (ghostSessions[uid] !== scheduledGhost) return;
        handleDisconnectGraceTimeout(uid, roomId, oldSocketId)
            .catch((error) => {
                const state = roomState[roomId];
                if (state?.disconnectResolutionOwnerUid === uid) {
                    delete state.disconnectResolutionInProgress;
                    delete state.disconnectResolutionOwnerUid;
                }
                console.error(`Reconnect timeout obrada nije uspela za sobu ${roomId}:`, error);
                const currentGhost = ghostSessions[uid];
                if (currentGhost === scheduledGhost && currentGhost.roomId === roomId) {
                    scheduleDisconnectGraceTimeout(uid, roomId, oldSocketId, 1000);
                }
            });
    }, Math.max(1, toSafeInt(delayMs, 1)));

    if (disconnectTimers[uid] && typeof disconnectTimers[uid].unref === 'function') {
        disconnectTimers[uid].unref();
    }
}

async function handleDisconnectGraceTimeout(pid, activeRoomId, oldSocketId) {
    const ghost = ghostSessions[pid];
    if (!ghost || ghost.roomId !== activeRoomId || ghost.oldSocketId !== oldSocketId) {
        console.log(`ℹ️ Ignorišem zastareli reconnect timeout za ${pid}; sesija je već obnovljena ili promenjena.`);
        return;
    }

    const now = Date.now();
    const deadlineAt = toSafeInt(ghost.deadlineAt, toSafeInt(ghost.startedAt, now) + getDisconnectGraceMs(activeRoomId));
    if (now < deadlineAt) {
        scheduleDisconnectGraceTimeout(pid, activeRoomId, oldSocketId, deadlineAt - now);
        return;
    }
    ghost.deadlineExpiredAt = ghost.deadlineExpiredAt || now;
    confirmDisconnectDiagnostic(pid);

    const stateAfterGrace = roomState[activeRoomId];
    const mutualDisconnect = getMutualDisconnectGraceState(activeRoomId, stateAfterGrace);
    if (mutualDisconnect?.remainingMs > 0) {
        console.log(`ℹ️ Oba igrača su izgubila vezu u sobi ${activeRoomId}; čekam puni reconnect rok oba igrača.`);
        scheduleDisconnectGraceTimeout(pid, activeRoomId, oldSocketId, mutualDisconnect.remainingMs);
        return;
    }

    if (stateAfterGrace?.boardGate && !stateAfterGrace.gameFinished) {
        await closeUnstartedRoom(activeRoomId, stateAfterGrace);
        return;
    }
    if (stateAfterGrace && (stateAfterGrace.completionSettlementPromise || stateAfterGrace.technicalTimeoutInProgress || stateAfterGrace.disconnectResolutionInProgress || stateAfterGrace.menuExitInProgress)) {
        console.log(`ℹ️ Ignorišem paralelnu reconnect odluku u sobi ${activeRoomId}; konačni ishod se već obrađuje.`);
        return;
    }
    if (stateAfterGrace) {
        stateAfterGrace.disconnectResolutionInProgress = true;
        stateAfterGrace.disconnectResolutionOwnerUid = pid;
    }

    if (mutualDisconnect) {
        const matchId = String(stateAfterGrace?.matchId || '').substring(0, 128);
        const tournamentReplay = isTournamentRoomId(activeRoomId)
            ? await recordTournamentNetworkReplay(activeRoomId)
            : false;
        const resolutionReason = tournamentReplay
            ? 'tournament_mutual_disconnect_replay'
            : (mutualDisconnect.withinClassificationWindow ? 'mutual_disconnect' : 'overlapping_disconnect_deadlines');
        console.log(`⚖️ Obostrani prekid u sobi ${activeRoomId}. ${tournamentReplay ? 'Turnirski meč ostaje u kosturu za ponavljanje.' : 'Partija se završava bez rezultata i bez kazne.'}`);
        rememberEndedOnlineRoom(activeRoomId, resolutionReason, matchId);
        mutualDisconnect.entries.forEach(({ ghost: disconnectedGhost }) => {
            resolveDisconnectDiagnostic(disconnectedGhost.diagnosticEventId, {
                outcome: 'mutual_disconnect',
                matchId,
                resolutionReason,
                winnerConnectedAtResolution: false
            });
        });
        io.to(activeRoomId).emit('match_ended_without_penalty', {
            roomId: activeRoomId,
            matchId,
            reason: 'mutual_disconnect',
            tournamentReplay
        });
        cleanupOnlineRoom(activeRoomId);
        return;
    }

    console.log(`❌ Reconnect grace istekao za ${pid}. Partija se trajno prekida.`);
    let technicalResult = { winnerReward: 500, loserCoinPenalty: 500 };

    if (stateAfterGrace && stateAfterGrace.gameFinished) {
        console.log(`ℹ️ Reconnect timeout za ${pid} preskočen; soba ${activeRoomId} je već završena.`);
        resolveDisconnectDiagnostic(ghost.diagnosticEventId, { outcome: 'ended_without_penalty' });
        delete stateAfterGrace.disconnectResolutionInProgress;
        delete stateAfterGrace.disconnectResolutionOwnerUid;
        delete ghostSessions[pid];
        delete disconnectTimers[pid];
        return;
    }

    if (stateAfterGrace) {
        if (!stateAfterGrace.players.includes(ghost.oldSocketId)) {
            console.log(`ℹ️ Ignorišem reconnect timeout za ${pid}; stari socket više nije igrač u sobi ${activeRoomId}.`);
            resolveDisconnectDiagnostic(ghost.diagnosticEventId, { outcome: 'ended_without_penalty' });
            delete stateAfterGrace.disconnectResolutionInProgress;
            delete stateAfterGrace.disconnectResolutionOwnerUid;
            delete ghostSessions[pid];
            delete disconnectTimers[pid];
            resumeRoomAfterDisconnectGrace(activeRoomId);
            return;
        }

        const penaltyAmount = getDynamicPenalty(activeRoomId);
        const oppSocketId = stateAfterGrace.players.find(id => id !== ghost.oldSocketId);
        const winnerParticipant = getRoomParticipantMeta(stateAfterGrace, oppSocketId);
        const loserParticipant = getRoomParticipantMeta(stateAfterGrace, ghost.oldSocketId);
        const winnerUid = winnerParticipant.uid;
        const h2hKey = getH2HKeyForOpponent(winnerParticipant);
        const winnerSocket = io.sockets.sockets.get(oppSocketId);
        const winnerGhost = winnerUid ? ghostSessions[winnerUid] : null;
        const winnerConnectedAtResolution = !!(
            winnerSocket?.connected &&
            playerRooms[oppSocketId] === activeRoomId &&
            !(winnerGhost && winnerGhost.roomId === activeRoomId)
        );

        // Ne dodeljujemo tehničku pobedu igraču koji u trenutku odluke takođe
        // nije prisutan. Turnirski duel ostaje u kosturu kao bezbedan replay.
        if (!winnerConnectedAtResolution) {
            const matchId = String(stateAfterGrace.matchId || '').substring(0, 128);
            const tournamentReplay = isTournamentRoomId(activeRoomId)
                ? await recordTournamentNetworkReplay(activeRoomId)
                : false;
            const resolutionReason = tournamentReplay
                ? 'tournament_mutual_disconnect_replay'
                : 'opponent_not_connected_at_resolution';
            resolveDisconnectDiagnostic(ghost.diagnosticEventId, {
                outcome: 'mutual_disconnect',
                matchId,
                resolutionReason,
                winnerConnectedAtResolution: false
            });
            if (winnerGhost?.diagnosticEventId) {
                resolveDisconnectDiagnostic(winnerGhost.diagnosticEventId, {
                    outcome: 'mutual_disconnect',
                    matchId,
                    resolutionReason,
                    winnerConnectedAtResolution: false
                });
            }
            rememberEndedOnlineRoom(activeRoomId, resolutionReason, matchId);
            io.to(activeRoomId).emit('match_ended_without_penalty', {
                roomId: activeRoomId,
                matchId,
                reason: 'mutual_disconnect',
                tournamentReplay
            });
            cleanupOnlineRoom(activeRoomId);
            return;
        }

        technicalResult = await applyServerSideTechnicalResult(winnerUid, pid, penaltyAmount, h2hKey, {
            winnerOpponent: loserParticipant,
            loserOpponent: winnerParticipant,
            roomId: activeRoomId,
            reason: 'disconnect_grace_expired'
        });
        if (technicalResult.obsolete) return;
        if (technicalResult.conflict) return endConflictingOnlineRoom(activeRoomId);
        resolveDisconnectDiagnostic(ghost.diagnosticEventId, {
            outcome: 'technical_result',
            matchId: String(technicalResult.matchId || stateAfterGrace.matchId || '').substring(0, 128),
            resolutionReason: 'disconnect_grace_expired',
            winnerConnectedAtResolution
        });
        const bracketSettled = await applyTournamentTechnicalWinner(activeRoomId, winnerUid, 'disconnect_grace_expired');
        if (stateAfterGrace.tournamentAuditGame && !bracketSettled) {
            interruptAuditedTournamentRoom(activeRoomId, stateAfterGrace);
            return;
        }
    } else {
        console.log(`ℹ️ Igrač ${pid} je napustio završenu, solo ili lokalnu partiju. Bez kazne.`);
        resolveDisconnectDiagnostic(ghost.diagnosticEventId, { outcome: 'ended_without_penalty' });
    }

    const technicalWinnerSocketId = Array.isArray(stateAfterGrace?.players)
        ? stateAfterGrace.players.find(id => id !== ghost.oldSocketId)
        : '';
    const technicalWinner = stateAfterGrace && technicalWinnerSocketId
        ? getRoomParticipantMeta(stateAfterGrace, technicalWinnerSocketId)
        : null;
    const technicalLoser = stateAfterGrace
        ? getRoomParticipantMeta(stateAfterGrace, ghost.oldSocketId)
        : null;

    io.to(activeRoomId).emit('opponent_left', {
        roomId: activeRoomId,
        matchId: technicalResult.matchId || ensureRoomMatchId(activeRoomId, stateAfterGrace),
        winnerId: technicalWinnerSocketId || '',
        loserId: ghost.oldSocketId,
        duelType: getOnlineDuelType(activeRoomId),
        winnerName: technicalWinner?.name || 'Igrac',
        loserName: technicalLoser?.name || 'Igrac',
        reward: technicalResult.winnerReward,
        coinPenalty: technicalResult.loserCoinPenalty,
        serverApplied: technicalResult.serverApplied,
        leagueStatus: technicalResult.leagueStatus
    });

    cleanupOnlineRoom(activeRoomId);

    delete ghostSessions[pid];
    delete disconnectTimers[pid];
}

function beginReconnectGraceForSocket(socket, activeRoomId, source = 'disconnect', socketReason = '', data = {}) {
    if (!socket || !activeRoomId) return false;

    const pid = getSocketUid(socket.id) || socket.verifiedUid || socket.playerId;
    const activeRoomState = roomState[activeRoomId];
    if (!pid || !activeRoomState || activeRoomState.gameFinished) return false;
    if (activeRoomState.completionSettlementPromise || activeRoomState.technicalTimeoutInProgress || activeRoomState.disconnectResolutionInProgress || activeRoomState.menuExitInProgress) {
        console.log(`ℹ️ Ne pokrećem reconnect grace u sobi ${activeRoomId}; konačni ishod partije se već obrađuje.`);
        return false;
    }
    if (!Array.isArray(activeRoomState.players) || !activeRoomState.players.includes(socket.id)) return false;
    activeRoomState.boardGate?.ready.delete(socket.id);

    const existingGhost = ghostSessions[pid];
    if (existingGhost && existingGhost.roomId === activeRoomId) {
        if (source === 'app_backgrounded') {
            const existingSeq = Math.max(0, toSafeInt(existingGhost.clientSnapshot?.lifecycleSeq, 0));
            const incomingSnapshot = socket.clientConnectionDiagnosticSnapshot || {};
            const incomingSeq = Math.max(0, toSafeInt(incomingSnapshot.lifecycleSeq, 0));
            if (existingSeq && incomingSeq && incomingSeq < existingSeq) return true;
            existingGhost.clientSnapshot = { ...incomingSnapshot };
            existingGhost.nativeConfirmed = existingGhost.nativeConfirmed || data.nativeConfirmed === true;
        }
        if (source === 'disconnect') {
            existingGhost.subsequentSocketReason = String(socketReason || '').substring(0, 120);
            existingGhost.socketDisconnectedAt = Date.now();
            const eventId = confirmDisconnectDiagnostic(pid);
            updateDisconnectDiagnostic(eventId, {
                subsequentSocketReason: existingGhost.subsequentSocketReason,
                socketDisconnectedAt: new Date(existingGhost.socketDisconnectedAt)
            });
        }
        return true;
    }

    if (disconnectTimers[pid]) {
        clearTimeout(disconnectTimers[pid]);
        delete disconnectTimers[pid];
    }

    const graceMs = getDisconnectGraceMs(activeRoomId);
    const now = Date.now();
    const reconnectBudget = getReconnectTurnBudgetState(activeRoomId, activeRoomState, pid);
    const recentLifecycle = source === 'app_backgrounded' ? recentLifecycleGraceByUid.get(pid) : null;
    const shouldMergeLifecycleFlap = !!(
        recentLifecycle &&
        recentLifecycle.roomId === activeRoomId &&
        now - toSafeInt(recentLifecycle.recoveredAt, 0) <= LIFECYCLE_FLAP_MERGE_MS
    );
    const startedAt = shouldMergeLifecycleFlap ? toSafeInt(recentLifecycle.startedAt, now) : now;
    const budgetDeadlineAt = now + reconnectBudget.remainingMs;
    const deadlineAt = shouldMergeLifecycleFlap
        ? Math.min(toSafeInt(recentLifecycle.deadlineAt, budgetDeadlineAt), budgetDeadlineAt)
        : budgetDeadlineAt;
    const remainingMs = Math.max(1, deadlineAt - now);
    console.log(`⏳ Pokrećem reconnect grace od ${Math.ceil(remainingMs / 1000)}s za igrača: ${pid} (${source}${shouldMergeLifecycleFlap ? ', spojena lifecycle epizoda' : ''}; potez-budžet ${Math.ceil(reconnectBudget.remainingMs / 1000)}s)`);

    const ghost = {
        roomId: activeRoomId,
        oldSocketId: socket.id,
        source,
        socketReason: String(socketReason || '').substring(0, 120),
        startedAt,
        deadlineAt,
        graceMs,
        reconnectTurnKey: reconnectBudget.turnKey,
        reconnectBudgetUsedMsAtStart: reconnectBudget.usedMs,
        reconnectBudgetStartedAt: now,
        reconnectBudgetAllocatedMs: Math.min(reconnectBudget.remainingMs, remainingMs),
        diagnosticEventId: '',
        diagnosticResolved: false,
        diagnosticConfirmTimer: null,
        clientSnapshot: { ...(socket.clientConnectionDiagnosticSnapshot || {}) },
        nativeConfirmed: data.nativeConfirmed === true,
        subsequentSocketReason: '',
        socketDisconnectedAt: source === 'disconnect' ? now : null,
        socketRef: socket
    };
    ghostSessions[pid] = ghost;
    if (activeRoomState.tournamentAuditGame) {
        ghost.tournamentAuditGame = true;
        observeTournamentRoom(activeRoomId, 'reconnect_started', pid, now,
            { source, startedAt, deadlineAt, provisional: source === 'app_backgrounded' });
    }

    if (source === 'app_backgrounded') {
        ghost.diagnosticConfirmTimer = setTimeout(() => {
            if (ghostSessions[pid] === ghost) confirmDisconnectDiagnostic(pid);
        }, Math.min(LIFECYCLE_PROVISIONAL_MS, remainingMs));
        if (typeof ghost.diagnosticConfirmTimer.unref === 'function') ghost.diagnosticConfirmTimer.unref();
    } else {
        confirmDisconnectDiagnostic(pid);
    }

    pauseRoomForDisconnectGrace(activeRoomId);
    io.to(activeRoomId).emit('opponent_connection_lost', {
        roomId: activeRoomId,
        graceMs,
        remainingMs,
        deadlineAt,
        source,
        provisional: source === 'app_backgrounded',
        reconnectTurnKey: reconnectBudget.turnKey,
        reconnectBudgetRemainingMs: reconnectBudget.remainingMs
    });

    scheduleDisconnectGraceTimeout(pid, activeRoomId, socket.id, remainingMs);

    return true;
}

function rememberServerTechnicalResult(uid, resultType) {
    if (!uid || (resultType !== 'win' && resultType !== 'loss')) return;

    const marker = { resultType, at: Date.now() };
    recentServerTechnicalResults.set(uid, marker);

    const cleanupTimer = setTimeout(() => {
        const current = recentServerTechnicalResults.get(uid);
        if (current && current.at === marker.at) {
            recentServerTechnicalResults.delete(uid);
        }
    }, SERVER_TECHNICAL_SYNC_IGNORE_WINDOW_MS);
    if (cleanupTimer && typeof cleanupTimer.unref === 'function') cleanupTimer.unref();
}

function getRecentServerTechnicalResult(uid) {
    if (!uid) return null;

    const marker = recentServerTechnicalResults.get(uid);
    if (!marker) return null;

    if (Date.now() - marker.at > SERVER_TECHNICAL_SYNC_IGNORE_WINDOW_MS) {
        recentServerTechnicalResults.delete(uid);
        return null;
    }

    return marker;
}

// ==================================================================
// --- SERVERSKA KAZNA ZA RAGE QUIT / GUBITAK KONEKCIJE (SA H2H) ---
// ==================================================================
function calculateTechnicalCoinAmount(user) {
    const games = Math.max(0, toSafeInt(user?.games, 0));
    const totalScoreSum = Math.max(0, toSafeInt(user?.totalScoreSum, 0));
    const average = games > 0 ? Math.round(totalScoreSum / games) : 500;
    return Math.max(0, Math.min(2000, Number.isFinite(average) ? average : 500));
}

async function getTechnicalCoinAmount(playerId) {
    if (!process.env.MONGO_URI || !playerId) return 500;
    const user = await UserProfile.findOne({ firebaseUid: playerId }).select('games totalScoreSum').lean();
    return calculateTechnicalCoinAmount(user);
}

async function applyServerSidePenalty(playerId, penaltyAmount = 50, h2hKey = null, coinPenalty = 0, opponentMeta = null, syncExtra = {}) {
    if (!process.env.MONGO_URI || !playerId) return null;
    if (!profileWrites.owns(playerId)) return profileWrites.run(playerId,
        () => applyServerSidePenalty(playerId, penaltyAmount, h2hKey, coinPenalty, opponentMeta, syncExtra));
    try {
        const UserProfile = mongoose.model('UserProfile');
        const publicSyncExtra = { ...syncExtra };
        delete publicSyncExtra.periodDate;

        if (opponentMeta) {
            const user = await UserProfile.findOne({ firebaseUid: playerId });
            if (!user) return null;

            if (syncExtra.matchId && hasUserAppliedMatchResult(user, syncExtra.matchId)) {
                return user;
            }

            user.penaltyPoints = Math.max(0, toSafeInt(user.penaltyPoints, 0)) + penaltyAmount;
            user.games = Math.max(0, toSafeInt(user.games, 0)) + 1;
            user.losses = Math.max(0, toSafeInt(user.losses, 0)) + 1;
            user.currentWinStreak = 0;
            applyTechnicalDuelH2H(user, opponentMeta, 'loss');

            if (coinPenalty > 0) {
                changeDucats(user, -coinPenalty, MAX_BALANCE);
            }

            if (syncExtra.matchId) rememberUserAppliedMatchResult(user, syncExtra.matchId);
            await user.save();
            rememberServerTechnicalResult(playerId, 'loss');
            emitProfileSyncToUid(playerId, user, publicSyncExtra);
            console.log(`⚖️ SERVER KAZNA: Dodato ${penaltyAmount} kaznenih poena i resetovan H2H igraču ${playerId} protiv ${opponentMeta.uid || opponentMeta.name || h2hKey || 'nepoznatog'}.`);
            return user;
        }

        let updateInc = { penaltyPoints: penaltyAmount, games: 1, losses: 1 };
        let updateSet = { currentWinStreak: 0 };

        if (h2hKey) {
            updateInc[`h2hStats.${h2hKey}.losses`] = 1;
            updateSet[`h2hStats.${h2hKey}.currentWinStreak`] = 0;
        }

        const profileUpdate = {
            $inc: updateInc,
            $set: updateSet
        };
        if (syncExtra.matchId) profileUpdate.$addToSet = { recentMatchResultIds: syncExtra.matchId };

        const user = await UserProfile.findOneAndUpdate(
            { firebaseUid: playerId },
            profileUpdate,
            { new: true }
        );

        if (user && coinPenalty > 0) {
            changeDucats(user, -coinPenalty, MAX_BALANCE);
            await user.save();
        }

        if (user) rememberServerTechnicalResult(playerId, 'loss');
        emitProfileSyncToUid(playerId, user, publicSyncExtra);
        console.log(`⚖️ SERVER KAZNA: Dodato ${penaltyAmount} kaznenih poena i resetovan H2H igraču ${playerId} protiv ključa ${h2hKey || 'nepoznatog'}.`);
        return user;
    } catch (err) {
        console.error("Greška pri upisu server kazne:", err);
        return null;
    }
}

async function applyServerSideTechnicalResult(winnerId, loserId, penaltyAmount = 50, h2hKey = null, h2hContext = {}) {
    h2hContext.finishedAt ??= Date.now();
    if (!profileWrites.owns([winnerId, loserId])) {
        const room = roomState[h2hContext.roomId];
        for (let attempt = 0; ; attempt++) {
            if (attempt && roomState[h2hContext.roomId] !== room) return { obsolete: true };
            const result = await profileWrites.run([winnerId, loserId],
                () => applyServerSideTechnicalResult(winnerId, loserId, penaltyAmount, h2hKey, h2hContext));
            if (!result.storagePending) return result;
            if (!room || roomState[h2hContext.roomId] !== room) return { obsolete: true };
            if (!attempt) console.warn('Technical result awaiting durable storage:', h2hContext.roomId);
            await new Promise(resolve => setTimeout(resolve, Math.min(30000, 1000 * 2 ** Math.min(5, attempt))));
        }
    }
    const calculatedWinnerReward = await getTechnicalCoinAmount(winnerId);
    const calculatedLoserCoinPenalty = await getTechnicalCoinAmount(loserId);

    if (!process.env.MONGO_URI) {
        return {
            winnerReward: calculatedWinnerReward,
            loserCoinPenalty: calculatedLoserCoinPenalty,
            serverApplied: false
        };
    }

    const roomId = String(h2hContext.roomId || '');
    const room = roomId ? roomState[roomId] : null;
    const matchId = String(h2hContext.matchId || ensureRoomMatchId(roomId, room));
    const winnerMeta = h2hContext.loserOpponent || { uid: winnerId, name: 'Igrac' };
    const loserMeta = h2hContext.winnerOpponent || { uid: loserId, name: 'Igrac' };
    const ledgerWrite = await ensureMatchResult({
        matchId,
        roomId,
        mode: roomId ? getOnlineDuelType(roomId) : 'online',
        resultType: 'technical',
        reason: h2hContext.reason || 'technical',
        verification: 'server',
        participants: [
            { uid: winnerId, name: winnerMeta.name || 'Igrac', score: null, result: 'win', playerIndex: 0 },
            { uid: loserId, name: loserMeta.name || 'Igrac', score: null, result: 'loss', playerIndex: 1 }
        ],
        winnerUid: winnerId,
        loserUid: loserId,
        winnerReward: calculatedWinnerReward,
        loserCoinPenalty: calculatedLoserCoinPenalty,
        penaltyPoints: penaltyAmount,
        startedAt: room?.matchStartedAt || null,
        finishedAt: h2hContext.finishedAt
    });

    const storedResult = ledgerWrite.result;
    const winnerReward = ledgerWrite.created
        ? calculatedWinnerReward
        : Math.max(0, toSafeInt(storedResult?.winnerReward, calculatedWinnerReward));
    const loserCoinPenalty = ledgerWrite.created
        ? calculatedLoserCoinPenalty
        : Math.max(0, toSafeInt(storedResult?.loserCoinPenalty, calculatedLoserCoinPenalty));
    const appliedUids = new Set(Array.isArray(storedResult?.statsAppliedUids) ? storedResult.statsAppliedUids : []);

    if (!ledgerWrite.ok) {
        const expectedUids = [winnerId, loserId].filter(Boolean);
        return {
            matchId,
            winnerReward,
            loserCoinPenalty,
            serverApplied: expectedUids.length > 0 && expectedUids.every(uid => appliedUids.has(uid)),
            storagePending: !storedResult,
            conflict: ledgerWrite.reason === 'match_result_conflict'
        };
    }

    if (winnerId && !appliedUids.has(winnerId)) {
        try {
            const winner = await UserProfile.findOne({ firebaseUid: winnerId });
            if (winner) {
                if (hasUserAppliedMatchResult(winner, matchId)) {
                    await markMatchResultStatsApplied(matchId, winnerId);
                    appliedUids.add(winnerId);
                } else {
                    changeDucats(winner, winnerReward, MAX_BALANCE);
                    winner.games = Math.max(0, toSafeInt(winner.games, 0)) + 1;
                    winner.totalScoreSum = Math.max(0, toSafeInt(winner.totalScoreSum, 0)) + winnerReward;
                    winner.wins = Math.max(0, toSafeInt(winner.wins, 0)) + 1;
                    winner.currentWinStreak = Math.max(0, toSafeInt(winner.currentWinStreak, 0)) + 1;
                    winner.maxWinStreak = Math.max(
                        Math.max(0, toSafeInt(winner.maxWinStreak, 0)),
                        winner.currentWinStreak
                    );
                    const winnerOpponent = h2hContext.winnerOpponent || (loserId ? { uid: loserId, name: 'Nepoznat' } : null);
                    if (winnerOpponent) applyTechnicalDuelH2H(winner, winnerOpponent, 'win');
                    rememberUserAppliedMatchResult(winner, matchId);
                    await winner.save();
                    await markMatchResultStatsApplied(matchId, winnerId);
                    appliedUids.add(winnerId);
                    rememberServerTechnicalResult(winnerId, 'win');
                    emitProfileSyncToUid(winnerId, winner, {
                        serverTechnicalResult: 'win',
                        matchId
                    });
                }
            }
        } catch (err) {
            console.error(`Greška pri upisu tehničke pobede za ${winnerId}:`, err);
        }
    }

    if (loserId && !appliedUids.has(loserId)) {
        const loser = await applyServerSidePenalty(
            loserId,
            penaltyAmount,
            h2hKey,
            loserCoinPenalty,
            h2hContext.loserOpponent || null,
            { serverTechnicalResult: 'loss', matchId, periodDate: storedResult?.finishedAt }
        );
        if (loser) {
            await markMatchResultStatsApplied(matchId, loserId);
            appliedUids.add(loserId);
        }
    }

    const expectedUids = [winnerId, loserId].filter(Boolean);
    const serverApplied = expectedUids.length > 0 && expectedUids.every(uid => appliedUids.has(uid));
    if (!serverApplied) queueMatchResultReconciliation(1000);
    return {
        matchId,
        winnerReward,
        loserCoinPenalty,
        leagueStatus: storedResult?.leagueBooking?.status,
        serverApplied
    };
}

// --- POMOĆNA FUNKCIJA: DINAMIČKA KAZNA NA OSNOVU PROGRESA IGRE ---
function getDynamicPenalty(roomId) {
    const state = roomState[roomId];
    if (!state) return 50;

    const moves = state.moveCount || 0;
    const progress = (moves / 156) * 100;

    return progress < 80 ? 20 : 50;
}

// ==================================================================
// --- POMOĆNA FUNKCIJA ZA PRAZNU MATRICU (SECURITY FIX) ---
// ==================================================================
const KOLONE = ["Nadole", "Slobodna", "Sredina", "Nagore", "Ručno", "Najava"];
const REDOVI_IGRA = ["1", "2", "3", "4", "5", "6", "Max", "Min", "Triling", "Kenta", "Ful", "Poker", "Yamb"];

function createEmptyScores() {
    let scores = [];
    for (let i = 0; i < 2; i++) {
        let sheet = {};
        KOLONE.forEach(c => {
            sheet[c] = {}; 
            REDOVI_IGRA.forEach(r => sheet[c][r] = null); 
        });
        scores.push(sheet);
    }
    return scores;
}

function sumDice(values = []) {
    return values.reduce((total, value) => total + (Number(value) || 0), 0);
}

function normalizeDiceValues(values, allowZero = false) {
    if (!Array.isArray(values) || values.length !== 6) return null;
    const min = allowZero ? 0 : 1;
    const normalized = values.map(value => Number(value));
    if (normalized.some(value => !Number.isInteger(value) || value < min || value > 6)) return null;
    return normalized;
}

function normalizeHeldValues(values) {
    if (!Array.isArray(values) || values.length !== 6) return null;
    return values.map(Boolean);
}

function getBestDiceForRow(row, diceValues) {
    const dice = Array.isArray(diceValues) ? [...diceValues] : [];
    if (row === "Min") return dice.sort((a, b) => a - b).slice(0, 5);
    if (row === "Max") return dice.sort((a, b) => b - a).slice(0, 5);
    if (row === "Kenta") {
        const unique = [...new Set(dice)].sort((a, b) => a - b);
        if ([2, 3, 4, 5, 6].every(value => unique.includes(value))) return [2, 3, 4, 5, 6];
        if ([1, 2, 3, 4, 5].every(value => unique.includes(value))) return [1, 2, 3, 4, 5];
        return dice.sort((a, b) => b - a).slice(0, 5);
    }
    if (row === "Ful") {
        const counts = {};
        dice.forEach(value => { counts[value] = (counts[value] || 0) + 1; });
        const keys = Object.keys(counts).map(Number);
        if (keys.some(value => counts[value] >= 5)) return Array(5).fill(keys.find(value => counts[value] >= 5));
        const threes = keys.filter(value => counts[value] >= 3);
        const pairs = keys.filter(value => counts[value] >= 2);
        const candidates = [];
        threes.forEach(three => {
            pairs.forEach(pair => {
                if (three !== pair) candidates.push([...Array(3).fill(three), ...Array(2).fill(pair)]);
            });
        });
        if (candidates.length > 0) return candidates.sort((a, b) => sumDice(b) - sumDice(a))[0];
    }
    if (["1", "2", "3", "4", "5", "6"].includes(row)) {
        const target = parseInt(row, 10);
        const match = dice.filter(value => value === target);
        const rest = dice.filter(value => value !== target).sort((a, b) => b - a);
        return [...match, ...rest].slice(0, 5);
    }
    const counts = {};
    dice.forEach(value => { counts[value] = (counts[value] || 0) + 1; });
    dice.sort((a, b) => {
        if (counts[b] !== counts[a]) return counts[b] - counts[a];
        return b - a;
    });
    return dice.slice(0, 5);
}

function calculateMovePoints(row, diceValues, rollCount = 3) {
    const values = Array.isArray(diceValues) ? diceValues : [];
    const total = sumDice(values);
    if (["1", "2", "3", "4", "5", "6"].includes(row)) {
        const target = parseInt(row, 10);
        return values.filter(value => value === target).length * target;
    }
    if (row === "Max" || row === "Min") return total;
    if (row === "Triling") {
        const counts = {};
        values.forEach(value => { counts[value] = (counts[value] || 0) + 1; });
        if (Object.values(counts).some(count => count >= 3)) {
            return (3 * Number(Object.keys(counts).find(key => counts[key] >= 3))) + 20;
        }
        return 0;
    }
    if (row === "Kenta") {
        const unique = [...new Set(values)].sort((a, b) => a - b);
        const kentaOne = [1, 2, 3, 4, 5].every(value => unique.includes(value));
        const kentaTwo = [2, 3, 4, 5, 6].every(value => unique.includes(value));
        if (kentaOne || kentaTwo) {
            if (rollCount === 1) return 66;
            if (rollCount === 2) return 56;
            return 46;
        }
        return 0;
    }
    if (row === "Ful") {
        const counts = {};
        values.forEach(value => { counts[value] = (counts[value] || 0) + 1; });
        if (Object.values(counts).includes(5) || (Object.values(counts).includes(3) && Object.values(counts).includes(2))) {
            return total + 30;
        }
        return 0;
    }
    if (row === "Poker") {
        const counts = {};
        values.forEach(value => { counts[value] = (counts[value] || 0) + 1; });
        if (Object.values(counts).some(count => count >= 4)) {
            return (Number(Object.keys(counts).find(key => counts[key] >= 4)) * 4) + 40;
        }
        return 0;
    }
    if (row === "Yamb") {
        const counts = {};
        values.forEach(value => { counts[value] = (counts[value] || 0) + 1; });
        if (Object.values(counts).some(count => count >= 5)) {
            return (Number(Object.keys(counts).find(key => counts[key] >= 5)) * 5) + 50;
        }
        return 0;
    }
    return 0;
}

function calculateServerMovePoints(row, col, diceValues, rollCount) {
    if (col === "Ručno" && rollCount > 1) return 0;
    return calculateMovePoints(row, getBestDiceForRow(row, diceValues), rollCount);
}

function isValidColumnOrderForMove(row, col, sheet) {
    if (!sheet || !sheet[col]) return false;
    if (col === "Nadole") {
        const idx = REDOVI_IGRA.indexOf(row);
        if (idx > 0 && sheet["Nadole"][REDOVI_IGRA[idx - 1]] === null) return false;
    }
    if (col === "Nagore") {
        const idx = REDOVI_IGRA.indexOf(row);
        if (idx < REDOVI_IGRA.length - 1 && sheet["Nagore"][REDOVI_IGRA[idx + 1]] === null) return false;
    }
    if (col === "Sredina") {
        const up = ["Max", "6", "5", "4", "3", "2", "1"];
        const down = ["Min", "Triling", "Kenta", "Ful", "Poker", "Yamb"];
        if (up.includes(row)) {
            const idx = up.indexOf(row);
            if (idx === 0) return true;
            return sheet[col][up[idx - 1]] !== null;
        }
        if (down.includes(row)) {
            const idx = down.indexOf(row);
            if (idx === 0) return true;
            return sheet[col][down[idx - 1]] !== null;
        }
        return false;
    }
    return true;
}

function rollServerDice(previousValues, heldValues) {
    const previous = normalizeDiceValues(previousValues, true) || [0, 0, 0, 0, 0, 0];
    const held = normalizeHeldValues(heldValues) || [false, false, false, false, false, false];
    return previous.map((value, index) => {
        if (held[index] && value >= 1 && value <= 6) return value;
        return crypto.randomInt(1, 7);
    });
}

function getCompletedDuelCell(sheet, col, row) {
    const value = sheet && sheet[col] ? sheet[col][row] : null;
    if (value === null || value === undefined || value === '') return null;
    const num = Number(value);
    if (!Number.isFinite(num)) return null;
    return Math.max(0, Math.min(MAX_SCORE, Math.floor(num)));
}

function isCompletedDuelSheet(sheet) {
    return KOLONE.every(col => sheet && sheet[col] && REDOVI_IGRA.every(row => {
        return getCompletedDuelCell(sheet, col, row) !== null;
    }));
}

function calculateCompletedDuelMiddleScore(sheet, col) {
    const max = getCompletedDuelCell(sheet, col, 'Max') || 0;
    const min = getCompletedDuelCell(sheet, col, 'Min') || 0;
    const ones = getCompletedDuelCell(sheet, col, '1') || 0;
    if (min <= 0) return 0;
    const score = Math.max(0, (max - min) * ones);
    return score >= 60 ? score + 40 : score;
}

function calculateCompletedDuelTotal(sheet) {
    if (!isCompletedDuelSheet(sheet)) return null;

    return KOLONE.reduce((grandTotal, col) => {
        let top = ['1', '2', '3', '4', '5', '6']
            .reduce((total, row) => total + (getCompletedDuelCell(sheet, col, row) || 0), 0);
        if (top >= 60) top += 30;

        const middle = calculateCompletedDuelMiddleScore(sheet, col);
        const bottom = ['Triling', 'Kenta', 'Ful', 'Poker', 'Yamb']
            .reduce((total, row) => total + (getCompletedDuelCell(sheet, col, row) || 0), 0);

        return grandTotal + top + middle + bottom;
    }, 0);
}

function getDuelParticipantMeta(socketId, fallbackName = 'Igrac', fallbackUid = '') {
    const participantSocket = io.sockets.sockets.get(socketId);
    const stableUid = String(fallbackUid || '').trim();
    return {
        socketId,
        uid: registeredSockets[socketId] || participantSocket?.verifiedUid || participantSocket?.playerId || stableUid,
        name: sanitizeTournamentName(participantSocket?.playerName || fallbackName || 'Igrac'),
        photoUrl: String(participantSocket?.photoUrl || '').substring(0, 500)
    };
}

function getRoomParticipantMeta(state, socketId) {
    if (!state || !socketId) return getDuelParticipantMeta(socketId);

    const playerIndex = Array.isArray(state.players) ? state.players.indexOf(socketId) : -1;
    const fallbackName = playerIndex >= 0 && Array.isArray(state.playerNames) ? state.playerNames[playerIndex] : undefined;
    const fallbackUid = playerIndex >= 0 && Array.isArray(state.playerUids) ? state.playerUids[playerIndex] : '';

    return getDuelParticipantMeta(socketId, fallbackName, fallbackUid);
}

function getOnlineDuelType(roomId = '') {
    const id = String(roomId || '');
    if (id.startsWith('tourney_')) return 'tournament';
    if (id.startsWith('duel_')) return 'challenge';
    if (id.startsWith('yamb-')) return 'friend_invite';
    if (id.startsWith('room_')) return 'random';
    return 'online';
}

const MATCH_RESULT_MODES = new Set([
    'solo', 'hotseat', 'ai', 'random', 'friend_invite', 'challenge', 'tournament', 'online'
]);
const MATCH_PARTICIPANT_RESULTS = new Set(['win', 'loss', 'draw', 'solo']);

function createServerMatchId() {
    return `match_${crypto.randomUUID()}`;
}

function createClientMatchId(uid, clientResultId) {
    return `local_${crypto
        .createHash('sha256')
        .update(`${String(uid || '')}\u0000${String(clientResultId || '')}`)
        .digest('hex')}`;
}

function ensureRoomMatchId(roomId, state = null) {
    const targetState = state || (roomId ? roomState[roomId] : null);
    if (!targetState) return createServerMatchId();
    if (!targetState.matchId) targetState.matchId = createServerMatchId();
    if (!targetState.matchStartedAt) targetState.matchStartedAt = Date.now();
    return targetState.matchId;
}

function normalizeMatchResultMode(value, fallback = 'online') {
    const mode = String(value || '').trim().toLowerCase();
    return MATCH_RESULT_MODES.has(mode) ? mode : fallback;
}

function normalizeMatchParticipant(participant = {}, index = 0) {
    const rawScore = participant.score;
    const score = rawScore === null || rawScore === undefined
        ? null
        : Math.max(0, Math.min(MAX_SCORE, toSafeInt(rawScore, 0)));
    const result = MATCH_PARTICIPANT_RESULTS.has(participant.result) ? participant.result : 'loss';

    return {
        uid: String(participant.uid || '').trim().substring(0, 128),
        name: sanitizeTournamentName(participant.name || 'Nepoznat'),
        score,
        result,
        playerIndex: Number.isInteger(Number(participant.playerIndex))
            ? Math.max(0, Math.min(7, Number(participant.playerIndex)))
            : index
    };
}

function normalizeMatchResultPayload(payload = {}) {
    const participants = Array.isArray(payload.participants)
        ? payload.participants.slice(0, 8).map(normalizeMatchParticipant)
        : [];
    const resultType = payload.resultType === 'technical' ? 'technical' : 'regular';
    const verification = payload.verification === 'authenticated_client'
        ? 'authenticated_client'
        : 'server';

    return {
        matchId: String(payload.matchId || '').trim().substring(0, 128),
        roomId: String(payload.roomId || '').trim().substring(0, 180),
        clientResultId: String(payload.clientResultId || '').trim().substring(0, 128),
        gameSessionId: String(payload.gameSessionId || '').trim().substring(0, 80),
        mode: normalizeMatchResultMode(payload.mode),
        resultType,
        reason: String(payload.reason || '').trim().substring(0, 80),
        verification,
        economyEligible: payload.economyEligible === true,
        participants,
        winnerUid: String(payload.winnerUid || '').trim().substring(0, 128),
        loserUid: String(payload.loserUid || '').trim().substring(0, 128),
        isDraw: !!payload.isDraw,
        winnerReward: Math.max(0, toSafeInt(payload.winnerReward, 0)),
        loserCoinPenalty: Math.max(0, toSafeInt(payload.loserCoinPenalty, 0)),
        penaltyPoints: Math.max(0, toSafeInt(payload.penaltyPoints, 0)),
        statsAppliedUids: sanitizeIdArray(payload.statsAppliedUids, 8),
        startedAt: payload.startedAt ? new Date(payload.startedAt) : null,
        finishedAt: payload.finishedAt ? new Date(payload.finishedAt) : new Date(),
        createdAt: new Date(),
        updatedAt: new Date()
    };
}

function buildClientReportedMatchResult(uid, playerName, data = {}) {
    const clientResultId = String(data.clientResultId || '').trim();
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(clientResultId)) {
        return { ok: false, reason: 'invalid_match_id' };
    }

    const mode = normalizeMatchResultMode(data.mode, '');
    if (!['solo', 'hotseat', 'ai'].includes(mode)) {
        return { ok: false, reason: 'invalid_match_mode' };
    }

    const rawParticipants = Array.isArray(data.participants) ? data.participants.slice(0, 6) : [];
    if (rawParticipants.length === 0 || (mode === 'solo' && rawParticipants.length !== 1)) {
        return { ok: false, reason: 'invalid_match_participants' };
    }
    if (mode !== 'solo' && rawParticipants.length < 2) {
        return { ok: false, reason: 'invalid_match_participants' };
    }

    const playerIndex = Number(data.playerIndex);
    if (!Number.isInteger(playerIndex) || playerIndex < 0 || playerIndex >= rawParticipants.length) {
        return { ok: false, reason: 'invalid_player_index' };
    }

    const scores = [];
    for (const participant of rawParticipants) {
        const score = Number(participant?.score);
        if (!Number.isInteger(score) || score < 0 || score > MAX_SCORE) {
            return { ok: false, reason: 'score_out_of_range' };
        }
        scores.push(score);
    }

    const scoreSheets = Array.isArray(data.scoreSheets) ? data.scoreSheets.slice(0, 6) : [];
    if (scoreSheets.length !== rawParticipants.length) {
        return { ok: false, reason: 'missing_score_sheet' };
    }
    for (let index = 0; index < scoreSheets.length; index++) {
        const calculatedScore = calculateCompletedDuelTotal(scoreSheets[index]);
        if (calculatedScore === null || calculatedScore !== scores[index]) {
            return { ok: false, reason: 'score_sheet_mismatch' };
        }
    }

    const maxScore = Math.max(...scores);
    const winnerIndexes = scores
        .map((score, index) => ({ score, index }))
        .filter(entry => entry.score === maxScore)
        .map(entry => entry.index);
    const participants = rawParticipants.map((participant, index) => {
        let result = 'loss';
        if (mode === 'solo') result = 'solo';
        else if (winnerIndexes.includes(index)) result = winnerIndexes.length === 1 ? 'win' : 'draw';

        return {
            uid: index === playerIndex ? uid : '',
            name: index === playerIndex ? playerName : participant?.name,
            score: scores[index],
            result,
            playerIndex: index
        };
    });
    const uniqueWinnerIndex = winnerIndexes.length === 1 ? winnerIndexes[0] : -1;
    const selfResult = participants[playerIndex];
    const finishedAtMs = Number(data.finishedAt);
    const finishedAt = Number.isFinite(finishedAtMs) && finishedAtMs > 0 && finishedAtMs <= Date.now() + (5 * 60 * 1000)
        ? finishedAtMs
        : Date.now();

    return {
        ok: true,
        selfParticipant: selfResult,
        profileGamesAfter: Math.max(0, toSafeInt(data.profileGamesAfter, 0)),
        profileTotalScoreAfter: Math.max(0, toSafeInt(data.profileTotalScoreAfter, 0)),
        profileHighscoreAfter: Math.max(0, toSafeInt(data.profileHighscoreAfter, 0)),
        payload: {
            matchId: createClientMatchId(uid, clientResultId),
            roomId: '',
            clientResultId,
            mode,
            resultType: 'regular',
            reason: 'completed_local_game',
            verification: 'authenticated_client',
            participants,
            winnerUid: uniqueWinnerIndex === playerIndex ? uid : '',
            loserUid: selfResult.result === 'loss' ? uid : '',
            isDraw: winnerIndexes.length > 1,
            finishedAt
        }
    };
}

function getMatchResultIdentitySignature(payload = {}) {
    const normalized = normalizeMatchResultPayload(payload);
    return JSON.stringify({
        matchId: normalized.matchId,
        gameSessionId: normalized.gameSessionId,
        mode: normalized.mode,
        resultType: normalized.resultType,
        economyEligible: normalized.economyEligible,
        participants: normalized.participants.map(participant => ({
            uid: participant.uid,
            name: participant.uid ? '' : participant.name,
            score: participant.score,
            result: participant.result,
            playerIndex: participant.playerIndex
        }))
    });
}

async function ensureMatchResult(payload = {}) {
    if (!MONGO_URI) return { ok: false, reason: 'db_unavailable', created: false, result: null };

    const normalized = normalizeMatchResultPayload(payload);
    if (!normalized.matchId || normalized.participants.length === 0) {
        return { ok: false, reason: 'invalid_match_result', created: false, result: null };
    }

    try {
        if (normalized.gameSessionId) {
            const sessionResult = await MatchResult.findOne({ gameSessionId: normalized.gameSessionId });
            if (sessionResult && sessionResult.matchId !== normalized.matchId) {
                return { ok: false, reason: 'game_session_already_used', created: false, result: sessionResult };
            }
        }

        return await mongoose.connection.transaction(async session => {
            const writeResult = await MatchResult.updateOne(
                { matchId: normalized.matchId },
                { $setOnInsert: normalized },
                { upsert: true, session }
            );
            const result = await MatchResult.findOne({ matchId: normalized.matchId }).session(session);
            if (!result) return { ok: false, reason: 'match_result_not_found', created: false, result: null };

            const sameIdentity = getMatchResultIdentitySignature(result.toObject ? result.toObject() : result) ===
                getMatchResultIdentitySignature(normalized);
            if (!sameIdentity) {
                console.error(`MATCH RESULT CONFLICT: ${normalized.matchId} je ponovo poslat sa drugačijim ishodom.`);
                return { ok: false, reason: 'match_result_conflict', created: false, result };
            }

            await bookMatchLeague(result, session);
            return {
                ok: true,
                created: writeResult.upsertedCount === 1,
                result
            };
        }, { readPreference: 'primary', writeConcern: { w: 'majority' } });
    } catch (err) {
        if (err && err.code === 11000) {
            const result = await MatchResult.findOne(normalized.gameSessionId
                ? { $or: [{ matchId: normalized.matchId }, { gameSessionId: normalized.gameSessionId }] }
                : { matchId: normalized.matchId });
            if (result?.leagueBooking && getMatchResultIdentitySignature(result.toObject ? result.toObject() : result) === getMatchResultIdentitySignature(normalized)) {
                return { ok: true, created: false, result };
            }
            if (normalized.gameSessionId && result && result.matchId !== normalized.matchId && result.gameSessionId === normalized.gameSessionId) {
                return { ok: false, reason: 'game_session_already_used', created: false, result };
            }
        }
        console.error('Greška pri trajnom upisu rezultata partije:', err);
        return { ok: false, reason: err.code === 'league_profile_missing' ? 'profile_not_found' : 'server_error', created: false, result: null };
    }
}

async function recordMatchResultSubmissionDiagnostic(payload = {}) {
    if (!MONGO_URI || !payload.uid) return;

    try {
        await MatchResultSubmissionDiagnostic.create({
            occurredAt: new Date(),
            uid: String(payload.uid || '').trim().substring(0, 128),
            playerName: sanitizeTournamentName(payload.playerName || 'Nepoznat'),
            clientResultId: String(payload.clientResultId || '').trim().substring(0, 128),
            matchId: String(payload.matchId || '').trim().substring(0, 128),
            mode: normalizeMatchResultMode(payload.mode, ''),
            stage: String(payload.stage || '').trim().substring(0, 80),
            outcome: payload.ok ? 'accepted' : 'rejected',
            reason: String(payload.reason || '').trim().substring(0, 120),
            permanent: payload.permanent === true,
            duplicate: payload.duplicate === true,
            statsApplied: payload.statsApplied === true
        });
    } catch (err) {
        console.warn(`MATCH RESULT DIAGNOSTIC: Nije sacuvan trag za ${payload.uid}:`, err.message);
    }
}

async function markMatchResultStatsApplied(matchId, uid) {
    if (!MONGO_URI || !matchId || !uid) return false;
    const update = await MatchResult.updateOne(
        { matchId },
        {
            $addToSet: { statsAppliedUids: uid },
            $set: { updatedAt: new Date() }
        }
    );
    if (update.matchedCount !== 1) return false;
    if (PLAYER_REFERRALS_ENABLED) {
        await playerReferrals.wake(uid).catch(error => console.warn('[Referral] Retry required:', error.code || error.name));
    }

    const result = await MatchResult.findOne({ matchId }).select('participants statsAppliedUids');
    if (!result) return false;
    const expectedUids = Array.from(new Set((result.participants || [])
        .map(participant => String(participant.uid || '').trim())
        .filter(Boolean)));
    const appliedUids = new Set(Array.isArray(result.statsAppliedUids) ? result.statsAppliedUids : []);
    if (expectedUids.length > 0 && expectedUids.every(expectedUid => appliedUids.has(expectedUid))) {
        await MatchResult.updateOne(
            { matchId },
            { $set: { statsComplete: true, updatedAt: new Date() } }
        );
    }
    return true;
}

const RECENT_MATCH_RESULT_MEMORY = 200;

function hasUserAppliedMatchResult(user, matchId) {
    return !!user && !!matchId && Array.isArray(user.recentMatchResultIds) && user.recentMatchResultIds.includes(matchId);
}

function rememberUserAppliedMatchResult(user, matchId) {
    if (!user || !matchId) return;
    const ids = Array.isArray(user.recentMatchResultIds) ? user.recentMatchResultIds : [];
    user.recentMatchResultIds = [...ids.filter(id => id !== matchId), matchId].slice(-RECENT_MATCH_RESULT_MEMORY);
    user.markModified('recentMatchResultIds');
}

function getRecentPowerIndexGain(user, matchId) {
    const entry = Array.isArray(user?.recentPowerIndexDeltas)
        ? user.recentPowerIndexDeltas.find(item => item?.matchId === matchId) : null;
    return entry && Number.isFinite(Number(entry.gain)) ? Number(entry.gain) : null;
}

function rememberRecentPowerIndexGain(user, matchId, gain) {
    if (!user || !matchId || !Number.isFinite(gain)) return;
    const entries = Array.isArray(user.recentPowerIndexDeltas) ? user.recentPowerIndexDeltas : [];
    user.recentPowerIndexDeltas = [
        ...entries.filter(item => item?.matchId !== matchId),
        { matchId, gain }
    ].slice(-RECENT_MATCH_RESULT_MEMORY);
    user.markModified('recentPowerIndexDeltas');
}

function hasUserClaimedGameReward(user, matchId) {
    return !!user && !!matchId && Array.isArray(user.claimedGameRewardIds) && user.claimedGameRewardIds.includes(matchId);
}

async function findVerifiedMatchParticipant(uid, submittedMatchId, expectedScore = null, options = {}) {
    const matchRef = String(submittedMatchId || '').trim().substring(0, 128);
    if (!uid || !matchRef) return { ok: false, reason: 'match_result_required' };

    const result = await MatchResult.findOne({
        $or: [{ matchId: matchRef }, { clientResultId: matchRef }],
        economyEligible: true,
        participants: { $elemMatch: { uid } }
    });
    if (!result || result.resultType !== 'regular') {
        return { ok: false, reason: 'match_result_not_found' };
    }

    const participant = (result.participants || []).find(item => String(item?.uid || '').trim() === uid);
    const score = Math.max(0, Math.min(MAX_SCORE, toSafeInt(participant?.score, 0)));
    if (!participant || (score <= 0 && options.allowZeroScore !== true)) {
        return { ok: false, reason: 'match_result_not_found' };
    }
    if (expectedScore !== null && score !== expectedScore) return { ok: false, reason: 'score_mismatch' };

    return { ok: true, result, participant, score, matchId: result.matchId };
}

async function persistLeaderboardScoreRecord(options = {}) {
    if (!MONGO_URI) return { ok: false, reason: 'db_unavailable' };
    if (!leaderboardWrites.owns('scores')) return leaderboardWrites.run('scores', () => persistLeaderboardScoreRecord(options));

    const finalUid = String(options.uid || '').trim();
    const matchId = String(options.matchId || '').trim().substring(0, 128);
    const score = Math.max(0, Math.min(MAX_SCORE, toSafeInt(options.score, 0)));

    if (!finalUid || finalUid.startsWith('guest_') || finalUid.length < 20) {
        return { ok: false, reason: 'invalid_player' };
    }
    if (!matchId) return { ok: false, reason: 'match_result_required' };
    if (score <= 0 || score > MAX_SCORE) return { ok: false, reason: 'score_out_of_range' };

    let playerName = String(options.playerName || 'Nepoznat Igrač').trim().substring(0, MAX_NAME_LENGTH);
    if (!playerName) playerName = 'Nepoznat Igrač';
    const mode = String(options.mode || 'Online').trim().substring(0, 24) || 'Online';
    const photoUrl = String(options.photoUrl || '').substring(0, 500);
    const rawDate = options.date instanceof Date ? options.date : new Date(options.date || Date.now());
    const recordDate = Number.isFinite(rawDate.getTime()) ? rawDate : new Date();

    const existingScore = await Score.findOne({ playerId: finalUid, matchId });
    if (existingScore) {
        if (existingScore.mailboxRecordPending) queueRecordPush(publishLeaderboardMailboxRecord(existingScore), 'leaderboard_mailbox_retry');
        return { ok: true, duplicate: true, score: existingScore,
            recordAchievements: normalizeSoloRecordAchievements(existingScore.recordAchievements) };
    }

    const isLocalRecord = ['solo', 'hotseat'].includes(mode.toLowerCase());
    const isOnlineDuelRecord = ['random', 'online', 'friend_invite', 'challenge', 'tournament'].includes(mode.toLowerCase());
    const isRecordReward = isLocalRecord || isOnlineDuelRecord;
    const leaderboardRecordSnapshots = options.notifyRecords !== false
        ? await captureLeaderboardRecordSnapshots() : null;
    const recordAchievements = isRecordReward
        ? await freezeMatchRecordAchievements(finalUid, matchId, score)
        : [];
    const recordMail = options.notifyRecords === false ? null : leaderboardRecordNotice(leaderboardRecordSnapshots,
        { uid: finalUid, matchId, playerName, score, date: recordDate, createdAt: Date.now() },
        Object.fromEntries(LEADERBOARD_RECORD_PERIODS.map(period => [period, getLeaderboardPeriodStart(period)])));

    const savedScore = await Score.findOneAndUpdate(
        { playerId: finalUid, matchId },
        {
            $setOnInsert: {
                playerId: finalUid,
                uid: finalUid,
                matchId,
                playerName,
                score,
                mode,
                photoUrl,
                recordAchievements,
                ...(recordMail ? { mailboxRecordNotice: recordMail, mailboxRecordPending: true } : {}),
                date: recordDate
            }
        },
        { upsert: true, new: true }
    );
    if (savedScore.mailboxRecordPending) queueRecordPush(publishLeaderboardMailboxRecord(savedScore), 'leaderboard_mailbox');

    if (!options.silent) {
        console.log(`✅ USPESAN UPIS: ${playerName} (UID: ${finalUid}) -> ${score} (${mode})`);
    }

    if (leaderboardRecordSnapshots && options.notifyRecords !== false) {
        queueRecordPush(
            notifyBrokenLeaderboardRecords(leaderboardRecordSnapshots, {
                uid: finalUid,
                playerName,
                score,
                date: recordDate
            }),
            'leaderboard_record'
        );
    }

    return { ok: true, duplicate: false, score: savedScore,
        recordAchievements: normalizeSoloRecordAchievements(savedScore.recordAchievements) };
}

async function persistLeaderboardScoresForMatchResult(result, options = {}) {
    const source = result && result.toObject ? result.toObject() : result;
    if (
        !source ||
        !['server', 'authenticated_client'].includes(source.verification) ||
        source.resultType !== 'regular' ||
        source.economyEligible !== true
    ) {
        return 0;
    }

    const matchId = String(source.matchId || '').trim();
    if (!matchId || !Array.isArray(source.participants)) return 0;

    let insertedCount = 0;
    for (const participant of source.participants) {
        const leaderboardResult = await persistLeaderboardScoreRecord({
            uid: participant?.uid,
            playerName: participant?.name,
            score: participant?.score,
            mode: source.mode || 'online',
            matchId,
            date: source.finishedAt || source.createdAt || Date.now(),
            notifyRecords: options.notifyRecords === true,
            silent: options.silent === true
        });
        if (leaderboardResult.ok && !leaderboardResult.duplicate) insertedCount++;
    }

    return insertedCount;
}

function emitCompletedOnlineGame(roomId) {
    const state = roomState[roomId];
    if (!state || !Array.isArray(state.players) || state.players.length < 2) return false;
    if (state.completedGameFinishedEmitted) return false;
    if (!Array.isArray(state.allScores) || state.allScores.length < 2) return false;

    const totals = state.allScores.slice(0, 2).map(sheet => calculateCompletedDuelTotal(sheet));
    if (totals.some(score => score === null)) return false;
    state.completedGameFinishedEmitted = true;

    const stablePlayerUids = Array.isArray(state.playerUids) ? state.playerUids : [];
    const players = state.players.slice(0, 2).map((socketId, index) => {
        return getDuelParticipantMeta(socketId, state.playerNames?.[index], stablePlayerUids[index]).name;
    });
    const finalResults = players.map((name, index) => ({
        name,
        score: totals[index],
        uid: stablePlayerUids[index] || ''
    }));
    const winnerScore = Math.max(...totals);
    const winnerIndexes = totals
        .map((score, index) => ({ score, index }))
        .filter(item => item.score === winnerScore)
        .map(item => item.index);
    const isDraw = winnerIndexes.length !== 1;
    const winnerIndex = isDraw ? -1 : winnerIndexes[0];

    io.to(roomId).emit('online_game_finished', {
        matchId: ensureRoomMatchId(roomId, state),
        finishedAt: state.completedBoardsAt || Date.now(),
        roomId,
        duelType: getOnlineDuelType(roomId),
        players,
        finalResults,
        totals,
        isDraw,
        winnerIndex,
        winnerName: winnerIndex >= 0 ? players[winnerIndex] : '',
        winnerScore,
        serverStatsAppliedUids: Array.isArray(state.completedDuelStatsAppliedUids)
            ? [...state.completedDuelStatsAppliedUids]
            : [],
        allScores: state.allScores,
        currentPlayerIdx: state.turnIndex
    });
    return true;
}

function getH2HKeyForOpponent(opponent) {
    const uid = String(opponent?.uid || '').trim();
    if (uid && uid.length >= 20 && !uid.startsWith('guest_')) return uid;
    return sanitizeTournamentName(opponent?.name || 'Nepoznat').replace(/\./g, '_').replace(/\$/g, '_');
}

function isStableH2HUid(value, selfUid = '') {
    const uid = String(value || '').trim();
    return !!uid &&
        uid !== String(selfUid || '').trim() &&
        uid !== 'undefined' &&
        uid !== 'null' &&
        !uid.startsWith('guest_') &&
        uid.length >= 16 &&
        !/\s/.test(uid);
}

function normalizeH2HNameKey(value) {
    const raw = String(value || '').trim();
    if (!raw || raw === 'undefined' || raw === 'null' || raw === 'Nepoznat') return '';
    return sanitizeTournamentName(raw)
        .toLowerCase()
        .replace(/\./g, '_')
        .replace(/\$/g, '_')
        .replace(/\s+/g, '_');
}

function isGuestH2HName(value) {
    const key = normalizeH2HNameKey(value);
    return key === 'gost' ||
        key.startsWith('gost_') ||
        key === 'guest' ||
        key.startsWith('guest_');
}

function mergeH2HRecord(base = {}, incoming = {}, identity = {}, options = {}) {
    const baseTotal = toSafeInt(base.wins) + toSafeInt(base.losses) + toSafeInt(base.draws);
    const incomingTotal = toSafeInt(incoming.wins) + toSafeInt(incoming.losses) + toSafeInt(incoming.draws);
    const baseContainsIncoming = toSafeInt(base.wins) >= toSafeInt(incoming.wins) &&
        toSafeInt(base.losses) >= toSafeInt(incoming.losses) &&
        toSafeInt(base.draws) >= toSafeInt(incoming.draws) &&
        toSafeInt(base.gamesWithScore) >= toSafeInt(incoming.gamesWithScore) &&
        toSafeInt(base.myTotalScore) >= toSafeInt(incoming.myTotalScore);
    const incomingContainsBase = toSafeInt(incoming.wins) >= toSafeInt(base.wins) &&
        toSafeInt(incoming.losses) >= toSafeInt(base.losses) &&
        toSafeInt(incoming.draws) >= toSafeInt(base.draws) &&
        toSafeInt(incoming.gamesWithScore) >= toSafeInt(base.gamesWithScore) &&
        toSafeInt(incoming.myTotalScore) >= toSafeInt(base.myTotalScore);
    const combineCounts = !!options.combineCounts &&
        baseTotal > 0 &&
        incomingTotal > 0 &&
        !baseContainsIncoming &&
        !incomingContainsBase;
    const currentWinStreak = incomingTotal > baseTotal
        ? toSafeInt(incoming.currentWinStreak)
        : (baseTotal > incomingTotal
            ? toSafeInt(base.currentWinStreak)
            : Math.max(toSafeInt(base.currentWinStreak), toSafeInt(incoming.currentWinStreak)));
    const maxWinStreak = Math.max(
        toSafeInt(base.maxWinStreak),
        toSafeInt(incoming.maxWinStreak),
        currentWinStreak
    );

    return {
        ...base,
        ...incoming,
        name: identity.name || sanitizeTournamentName(incoming.name || base.name || 'Nepoznat'),
        uid: identity.uid || incoming.uid || base.uid || '',
        photo: incoming.photo && incoming.photo.length > 5 ? incoming.photo : (base.photo || ''),
        wins: combineCounts ? toSafeInt(base.wins) + toSafeInt(incoming.wins) : Math.max(toSafeInt(base.wins), toSafeInt(incoming.wins)),
        losses: combineCounts ? toSafeInt(base.losses) + toSafeInt(incoming.losses) : Math.max(toSafeInt(base.losses), toSafeInt(incoming.losses)),
        draws: combineCounts ? toSafeInt(base.draws) + toSafeInt(incoming.draws) : Math.max(toSafeInt(base.draws), toSafeInt(incoming.draws)),
        myTotalScore: combineCounts ? toSafeInt(base.myTotalScore) + toSafeInt(incoming.myTotalScore) : Math.max(toSafeInt(base.myTotalScore), toSafeInt(incoming.myTotalScore)),
        gamesWithScore: combineCounts ? toSafeInt(base.gamesWithScore) + toSafeInt(incoming.gamesWithScore) : Math.max(toSafeInt(base.gamesWithScore), toSafeInt(incoming.gamesWithScore)),
        myHighScore: Math.max(toSafeInt(base.myHighScore), toSafeInt(incoming.myHighScore)),
        maxWinMargin: Math.max(toSafeInt(base.maxWinMargin), toSafeInt(incoming.maxWinMargin)),
        maxLossMargin: Math.max(toSafeInt(base.maxLossMargin), toSafeInt(incoming.maxLossMargin)),
        currentWinStreak,
        maxWinStreak
    };
}

function normalizeH2HStatsForUser(h2hStats = {}, selfUid = '', selfName = '') {
    const normalized = {};
    if (!h2hStats || typeof h2hStats !== 'object') return normalized;

    const selfNameKey = normalizeH2HNameKey(selfName);

    for (const [rawKey, rawRecord] of Object.entries(h2hStats)) {
        if (!rawRecord || typeof rawRecord !== 'object') continue;
        const rawUid = String(rawRecord.uid || rawKey || '').trim();
        if (selfUid && rawUid === String(selfUid || '').trim()) continue;
        if (rawUid.startsWith('guest_')) continue;
        const rawName = String(rawRecord.name || (isStableH2HUid(rawKey, selfUid) ? '' : rawKey) || '').trim();
        if (!rawName || rawName === 'undefined' || rawName === 'null' || rawName === 'Nepoznat') continue;
        if (isGuestH2HName(rawName)) continue;
        const name = sanitizeTournamentName(rawName);
        const nameKey = normalizeH2HNameKey(name);
        if (!nameKey || name === 'Nepoznat' || name === 'undefined' || name === 'null') continue;

        let uid = isStableH2HUid(rawRecord.uid, selfUid) ? String(rawRecord.uid).trim() : '';
        if (!uid && isStableH2HUid(rawKey, selfUid)) uid = String(rawKey).trim();
        if (!uid && selfNameKey && nameKey === selfNameKey) continue;

        const identity = { key: uid || `name_${nameKey}`, name, uid };
        let targetKey = identity.key;

        for (const [existingKey, existingRecord] of Object.entries(normalized)) {
            if (existingKey === targetKey || !existingRecord) continue;
            const sameName = normalizeH2HNameKey(existingRecord.name) === nameKey;
            if (!sameName) continue;

            const existingUid = isStableH2HUid(existingRecord.uid, selfUid)
                ? String(existingRecord.uid).trim()
                : (isStableH2HUid(existingKey, selfUid) ? existingKey : '');
            if (uid && existingUid && uid !== existingUid) continue;
            if (uid || existingUid) {
                identity.uid = uid || existingUid;
                targetKey = identity.uid;
            }

            normalized[targetKey] = mergeH2HRecord(normalized[targetKey], existingRecord, identity, { combineCounts: true });
            delete normalized[existingKey];
        }

        normalized[targetKey] = mergeH2HRecord(normalized[targetKey], rawRecord, identity, { combineCounts: true });
    }

    return normalized;
}

function applyCompletedDuelH2H(user, opponent, resultType, myScore, opponentScore) {
    if (!user || !opponent) return;

    const h2hKey = getH2HKeyForOpponent(opponent);
    if (!h2hKey) return;

    const h2h = user.h2hStats && typeof user.h2hStats === 'object' ? { ...user.h2hStats } : {};
    const existing = h2h[h2hKey] && typeof h2h[h2hKey] === 'object' ? h2h[h2hKey] : {};
    const record = {
        ...existing,
        name: sanitizeTournamentName(existing.name || opponent.name || 'Nepoznat'),
        uid: opponent.uid || existing.uid || '',
        photo: opponent.photoUrl || existing.photo || '',
        wins: Math.max(0, toSafeInt(existing.wins, 0)),
        losses: Math.max(0, toSafeInt(existing.losses, 0)),
        draws: Math.max(0, toSafeInt(existing.draws, 0)),
        myTotalScore: Math.max(0, toSafeInt(existing.myTotalScore, 0)),
        gamesWithScore: Math.max(0, toSafeInt(existing.gamesWithScore, 0)),
        myHighScore: Math.max(0, toSafeInt(existing.myHighScore, 0)),
        maxWinMargin: Math.max(0, toSafeInt(existing.maxWinMargin, 0)),
        maxLossMargin: Math.max(0, toSafeInt(existing.maxLossMargin, 0)),
        currentWinStreak: Math.max(0, toSafeInt(existing.currentWinStreak, 0)),
        maxWinStreak: Math.max(0, toSafeInt(existing.maxWinStreak, 0))
    };

    if (resultType === 'win') {
        record.wins += 1;
        record.currentWinStreak += 1;
        record.maxWinStreak = Math.max(record.maxWinStreak, record.currentWinStreak);
        record.maxWinMargin = Math.max(record.maxWinMargin, Math.max(0, myScore - opponentScore));
    } else if (resultType === 'loss') {
        record.losses += 1;
        record.currentWinStreak = 0;
        record.maxLossMargin = Math.max(record.maxLossMargin, Math.max(0, opponentScore - myScore));
    } else if (resultType === 'draw') {
        record.draws += 1;
        record.currentWinStreak = 0;
    }

    record.myTotalScore += myScore;
    record.gamesWithScore += 1;
    record.myHighScore = Math.max(record.myHighScore, myScore);

    h2h[h2hKey] = record;
    user.set('h2hStats', h2h);
    user.markModified('h2hStats');
}

function applyTechnicalDuelH2H(user, opponent, resultType) {
    if (!user || !opponent) return;

    const h2hKey = getH2HKeyForOpponent(opponent);
    if (!h2hKey) return;

    const h2h = user.h2hStats && typeof user.h2hStats === 'object' ? { ...user.h2hStats } : {};
    const existing = h2h[h2hKey] && typeof h2h[h2hKey] === 'object' ? h2h[h2hKey] : {};
    const record = {
        ...existing,
        name: sanitizeTournamentName(existing.name || opponent.name || 'Nepoznat'),
        uid: opponent.uid || existing.uid || '',
        photo: opponent.photoUrl || existing.photo || '',
        wins: Math.max(0, toSafeInt(existing.wins, 0)),
        losses: Math.max(0, toSafeInt(existing.losses, 0)),
        draws: Math.max(0, toSafeInt(existing.draws, 0)),
        myTotalScore: Math.max(0, toSafeInt(existing.myTotalScore, 0)),
        gamesWithScore: Math.max(0, toSafeInt(existing.gamesWithScore, 0)),
        myHighScore: Math.max(0, toSafeInt(existing.myHighScore, 0)),
        maxWinMargin: Math.max(0, toSafeInt(existing.maxWinMargin, 0)),
        maxLossMargin: Math.max(0, toSafeInt(existing.maxLossMargin, 0)),
        currentWinStreak: Math.max(0, toSafeInt(existing.currentWinStreak, 0)),
        maxWinStreak: Math.max(0, toSafeInt(existing.maxWinStreak, 0))
    };

    if (resultType === 'win') {
        record.wins += 1;
        record.currentWinStreak += 1;
        record.maxWinStreak = Math.max(record.maxWinStreak, record.currentWinStreak);
    } else if (resultType === 'loss') {
        record.losses += 1;
        record.currentWinStreak = 0;
    } else if (resultType === 'draw') {
        record.draws += 1;
        record.currentWinStreak = 0;
    }

    h2h[h2hKey] = record;
    user.set('h2hStats', h2h);
    user.markModified('h2hStats');
}

function applyCompletedDuelProfileStats(user, resultType, score) {
    const safeScore = Math.max(0, Math.min(MAX_SCORE, toSafeInt(score, 0)));

    user.games = Math.max(0, toSafeInt(user.games, 0)) + 1;
    user.totalScoreSum = Math.max(0, toSafeInt(user.totalScoreSum, 0)) + safeScore;
    user.highscore = Math.max(Math.max(0, toSafeInt(user.highscore, 0)), safeScore);

    if (resultType === 'win') {
        user.wins = Math.max(0, toSafeInt(user.wins, 0)) + 1;
        user.currentWinStreak = Math.max(0, toSafeInt(user.currentWinStreak, 0)) + 1;
        user.maxWinStreak = Math.max(
            Math.max(0, toSafeInt(user.maxWinStreak, 0)),
            user.currentWinStreak
        );
    } else if (resultType === 'loss') {
        user.losses = Math.max(0, toSafeInt(user.losses, 0)) + 1;
        user.currentWinStreak = 0;
    } else if (resultType === 'draw') {
        user.currentWinStreak = 0;
    }
}

async function applyServerSideCompletedDuel(roomId, finisherSocketId = null) {
    if (!MONGO_URI || !roomId || !roomState[roomId]) return [];

    const state = roomState[roomId];
    if (!Array.isArray(state.players) || state.players.length !== 2) return [];
    if (finisherSocketId && !state.players.includes(finisherSocketId)) return [];
    if (!Array.isArray(state.allScores) || state.allScores.length < 2) return [];

    const totals = state.allScores.slice(0, 2).map(sheet => calculateCompletedDuelTotal(sheet));
    if (totals.some(score => score === null)) return [];

    const stablePlayerUids = Array.isArray(state.playerUids) ? state.playerUids : [];
    const participants = state.players.slice(0, 2).map((socketId, index) => ({
        ...getDuelParticipantMeta(socketId, state.playerNames?.[index], stablePlayerUids[index]),
        score: totals[index]
    }));

    if (participants.some(player => !player.uid || player.uid.startsWith('guest_'))) return [];
    state.completedBoardsAt ??= Date.now();
    const profileUids = participants.map(player => player.uid);
    if (!profileWrites.owns(profileUids)) return profileWrites.run(profileUids,
        () => applyServerSideCompletedDuel(roomId));

    const isDraw = participants[0].score === participants[1].score;
    const matchId = ensureRoomMatchId(roomId, state);
    const winner = isDraw
        ? null
        : (participants[0].score > participants[1].score ? participants[0] : participants[1]);
    const ledgerWrite = await ensureMatchResult({
        matchId,
        roomId,
        mode: getOnlineDuelType(roomId),
        resultType: 'regular',
        reason: 'completed_scores',
        verification: 'server',
        economyEligible: true,
        participants: participants.map((player, index) => ({
            uid: player.uid,
            name: player.name,
            score: player.score,
            result: isDraw ? 'draw' : (player.uid === winner.uid ? 'win' : 'loss'),
            playerIndex: index
        })),
        winnerUid: winner?.uid || '',
        loserUid: winner ? participants.find(player => player.uid !== winner.uid)?.uid || '' : '',
        isDraw,
        startedAt: state.matchStartedAt || null,
        finishedAt: state.completedBoardsAt
    });

    if (!ledgerWrite.ok) {
        if (ledgerWrite.reason === 'match_result_conflict') return null;
        throw new Error(ledgerWrite.reason || 'match_result_not_saved');
    }

    const appliedUids = new Set(Array.isArray(ledgerWrite.result.statsAppliedUids)
        ? ledgerWrite.result.statsAppliedUids
        : []);
    state.completedDuelStatsAppliedUids = participants
        .map(player => player.uid)
        .filter(uid => appliedUids.has(uid));

    for (const player of participants) {
        try {
            const leaderboardResult = await persistLeaderboardScoreRecord({
                uid: player.uid,
                playerName: player.name,
                score: player.score,
                mode: getOnlineDuelType(roomId),
                photoUrl: player.photoUrl || '',
                matchId,
                date: ledgerWrite.result?.finishedAt || Date.now()
            });
            if (!leaderboardResult.ok) {
                console.warn(`⚠️ TOP LISTA: Online duel skor nije upisan za ${player.uid}: ${leaderboardResult.reason || 'unknown'}`);
            }
        } catch (err) {
            console.error(`Greska pri upisu online duela u top listu za ${player.uid}:`, err);
        }
    }

    for (let i = 0; i < participants.length; i++) {
        const player = participants[i];
        const opponent = participants[i === 0 ? 1 : 0];
        const resultType = isDraw ? 'draw' : (player.score > opponent.score ? 'win' : 'loss');

        if (appliedUids.has(player.uid)) continue;

        try {
            const user = await UserProfile.findOne({ firebaseUid: player.uid });

            if (!user) continue;

            if (hasUserAppliedMatchResult(user, matchId)) {
                await markMatchResultStatsApplied(matchId, player.uid);
                appliedUids.add(player.uid);
                state.completedDuelStatsAppliedUids.push(player.uid);
                continue;
            }

            const powerIndexBefore = powerIndexBeforeLeagueBooking(user, ledgerWrite.result);
            applyCompletedDuelProfileStats(user, resultType, player.score);
            applyCompletedDuelH2H(user, opponent, resultType, player.score, opponent.score);
            const powerIndexGain = powerIndexCore.calculatePowerIndex(user) - powerIndexBefore;
            rememberRecentPowerIndexGain(user, matchId, powerIndexGain);
            rememberUserAppliedMatchResult(user, matchId);
            await user.save();
            await markMatchResultStatsApplied(matchId, player.uid);
            appliedUids.add(player.uid);
            state.completedDuelStatsAppliedUids.push(player.uid);
            emitProfileSyncToUid(player.uid, user, {
                duelResult: {
                    matchId,
                    roomId,
                    resultType,
                    score: player.score,
                    opponentScore: opponent.score
                }
            });
        } catch (err) {
            console.error(`Greska pri serverskom upisu regularnog online duela za ${player.uid}:`, err);
        }
    }

    state.completedDuelStatsApplied = state.completedDuelStatsAppliedUids.length === participants.length;
    if (!state.completedDuelStatsApplied) queueMatchResultReconciliation(1000);
    console.log(`SERVER DUEL RESULT: Upisan regularan online rezultat za sobu ${roomId}: ${participants[0].score}-${participants[1].score}.`);
    return [...state.completedDuelStatsAppliedUids];
}

function hasCompletedOnlineDuelScores(state) {
    return Array.isArray(state?.players) &&
        state.players.length >= 2 &&
        Array.isArray(state.allScores) &&
        state.allScores.length >= 2 &&
        state.allScores.slice(0, 2).every(sheet => calculateCompletedDuelTotal(sheet) !== null);
}

function endConflictingOnlineRoom(roomId) {
    const state = roomState[roomId];
    if (!state) return false;
    queueMatchResultReconciliation(1000);
    io.to(roomId).emit('force_cancel_online', { roomId, matchId: state.matchId, reason: 'match_result_conflict' });
    cleanupOnlineRoom(roomId);
    return false;
}

async function settleCompletedOnlineRoom(roomId, finisherSocketId = null) {
    const state = roomId ? roomState[roomId] : null;
    if (!state || state.gameFinished || !hasCompletedOnlineDuelScores(state)) return false;
    if (finisherSocketId && !state.players.includes(finisherSocketId)) return false;

    if (state.completionSettlementPromise) {
        return state.completionSettlementPromise;
    }
    if (state.technicalTimeoutInProgress || state.disconnectResolutionInProgress || state.menuExitInProgress) {
        console.log(`ℹ️ Ne upisujem paralelni regularni ishod u sobi ${roomId}; konačni ishod se već obrađuje.`);
        return false;
    }

    const settlementPromise = (async () => {
        for (let attempt = 0; ; attempt++) {
            try {
                if (await applyServerSideCompletedDuel(roomId) === null) return endConflictingOnlineRoom(roomId);
                break;
            } catch (error) {
                if (attempt === 0) console.error('Online result awaiting durable storage:', roomId, error.message);
                await new Promise(resolve => setTimeout(resolve, Math.min(30000, 1000 * 2 ** Math.min(5, attempt))));
                if (roomState[roomId] !== state || state.gameFinished) return false;
            }
        }
        if (state.tournamentAuditGame) {
            const settled = await settleAuditedTournamentGame(state.tournamentAuditGame);
            if (!settled) {
                interruptAuditedTournamentRoom(roomId, state);
                return false;
            }
            emitCompletedOnlineGame(roomId);
            markOnlineRoomGameFinished(roomId);
            return true;
        }
        emitCompletedOnlineGame(roomId);
        await applyTournamentCompletedDuelResult(roomId);
        await recordTournamentDrawReplay(roomId);
        markOnlineRoomGameFinished(roomId);
        return true;
    })();

    state.completionSettlementPromise = settlementPromise;
    try {
        return await settlementPromise;
    } finally {
        if (state.completionSettlementPromise === settlementPromise) {
            delete state.completionSettlementPromise;
        }
    }
}

// ==================================================================
// --- SERVER-SIDE TURN TIMER I STATE LOGIC (AUTORITATIVNI TAJMER) ---
// ==================================================================
const TURN_TIME_LIMIT = 90000;
const GRACE_PERIOD = 3000;
const TOTAL_TIMEOUT = TURN_TIME_LIMIT + GRACE_PERIOD;
const TURN_TIMEOUT_WATCHDOG_MS = 5000;
const FINISHED_ROOM_CLEANUP_MS = 5 * 60 * 1000;

const roomTimers = {};
const roomState = {};
const duelChat = createDuelChat({
    getRoom: socket => {
        const id = playerRooms[socket.id];
        return id ? { id, state: roomState[id] } : null;
    },
    getSocket: id => io.sockets.sockets.get(id),
    checkPosting: async uid => {
        if (!MONGO_URI) return '';
        const profile = await UserProfile.findOne({ firebaseUid: uid }).select('chatBanUntil chatBanPermanent').lean();
        return profile?.chatBanPermanent || Number(profile?.chatBanUntil) > Date.now() ? 'err_chat_suspended' : '';
    },
    filterText: text => cenzurisiPoruku(text),
    saveReport: async data => {
        if (!MONGO_URI) throw new Error('chat_report_store_unavailable');
        await mongoose.model('GlobalChatReport').create(data);
        notifyChatUid(GLOBAL_CHAT_OWNER_UID, 'global_chat_moderation_changed', { kind: 'report' });
    }
});
const finishedRoomCleanupTimers = {};

// A match can exist while Android is still opening its board. Presence alone
// cannot distinguish that transition from an interactive first turn.
const BOARD_START_WINDOW_MS = 120000;

function prepareOnlineFirstTurn(roomId) {
    const state = roomState[roomId];
    const matchId = state.matchId;
    if (!state.players.every(id => io.sockets.sockets.get(id)?.handshake.auth?.boardReady === 1)) {
        startTurnTimer(roomId);
        return { matchId, boardPending: false };
    }
    const now = Date.now();
    const gate = { ready: new Set(), deadline: now + BOARD_START_WINDOW_MS, nextSyncAt: now + 10000 };
    state.boardGate = gate;
    gate.timer = setInterval(() => {
        if (roomState[roomId] !== state || state.boardGate !== gate || state.gameFinished) {
            clearInterval(gate.timer);
            return;
        }
        if (hasActiveDisconnectGraceForRoom(roomId)) return;
        if (Date.now() >= gate.deadline) {
            void closeUnstartedRoom(roomId, state);
            return;
        }
        const syncDue = Date.now() >= gate.nextSyncAt;
        if (syncDue) gate.nextSyncAt = Date.now() + 30000;
        for (const id of state.players) {
            if (gate.ready.has(id)) continue;
            if (syncDue) emitAuthoritativeRoomState(io.sockets.sockets.get(id), roomId);
            io.to(id).emit('board_ready_check', { roomId, matchId });
        }
    }, 1000);
    gate.timer.unref();
    return { matchId, boardPending: true };
}

async function closeUnstartedRoom(roomId, state) {
    if (roomState[roomId] !== state || !state.boardGate || state.gameFinished ||
        state.disconnectResolutionInProgress || state.menuExitInProgress || state.completionSettlementPromise) return;
    state.disconnectResolutionInProgress = true;
    clearInterval(state.boardGate.timer);
    const reason = 'board_ready_timeout';
    let tournamentReplay = false;
    if (isTournamentRoomId(roomId)) {
        try {
            tournamentReplay = await recordTournamentNetworkReplay(roomId, reason);
        } catch (error) {
            console.error('[Board readiness] Could not schedule replay', state.matchId, error.name);
        }
        if (!tournamentReplay) {
            interruptAuditedTournamentRoom(roomId, state);
            return;
        }
    }
    rememberEndedOnlineRoom(roomId, reason, state.matchId);
    for (const uid of state.playerUids || []) {
        const ghost = ghostSessions[uid];
        if (ghost?.roomId === roomId && ghost.diagnosticEventId && !ghost.diagnosticResolved) {
            resolveDisconnectDiagnostic(ghost.diagnosticEventId, {
                outcome: 'ended_without_penalty', matchId: state.matchId, resolutionReason: reason
            });
            ghost.diagnosticResolved = true;
        }
    }
    io.to(roomId).emit('match_ended_without_penalty', { roomId, matchId: state.matchId, reason, tournamentReplay });
    cleanupOnlineRoom(roomId);
}

function acceptOnlineBoardReady(socket, data) {
    const roomId = playerRooms[socket.id];
    const state = roomState[roomId];
    const gate = state?.boardGate;
    if (!gate || state.gameFinished || state.menuExitInProgress || state.disconnectResolutionInProgress ||
        roomId !== data?.roomId || state.matchId !== data.matchId || !state.players.includes(socket.id) ||
        hasActiveDisconnectGraceForRoom(roomId)) return;
    if (Date.now() >= gate.deadline) {
        void closeUnstartedRoom(roomId, state);
        return;
    }
    if (!gate.ready.has(socket.id)) {
        gate.ready.add(socket.id);
        if (state.tournamentAuditGame) observeTournamentRoom(roomId, 'board_ready', getSocketUid(socket.id), Date.now());
    }
    if (!state.players.every(id => gate.ready.has(id) && io.sockets.sockets.get(id)?.connected)) return;
    clearInterval(gate.timer);
    delete state.boardGate;
    startTurnTimer(roomId);
    for (const id of state.players) emitAuthoritativeRoomState(io.sockets.sockets.get(id), roomId);
}

function startTurnTimer(roomId, durationMs = TOTAL_TIMEOUT) {
    const state = roomState[roomId];
    if (!state || state.gameFinished || state.boardGate) return;

    clearFinishedRoomCleanup(roomId);

    stopTurnTimer(roomId);

    const safeDurationMs = Math.max(1000, Math.min(TOTAL_TIMEOUT, toSafeInt(durationMs, TOTAL_TIMEOUT)));
    state.turnStartTime = Date.now();
    state.turnTimeoutMs = safeDurationMs;
    state.turnClientTimeLimitMs = Math.max(1000, safeDurationMs - GRACE_PERIOD);
    if (!state.playerPresenceAt || typeof state.playerPresenceAt !== 'object') {
        state.playerPresenceAt = {};
    }
    if (Array.isArray(state.players)) {
        state.players.forEach(socketId => {
            if (!state.playerPresenceAt[socketId]) {
                state.playerPresenceAt[socketId] = state.turnStartTime;
            }
            const participant = getRoomParticipantMeta(state, socketId);
            if (participant?.uid && !state.playerPresenceAt[`uid:${participant.uid}`]) {
                state.playerPresenceAt[`uid:${participant.uid}`] = state.turnStartTime;
            }
        });
    }
    state.turnTimerToken = (Math.max(0, toSafeInt(state.turnTimerToken, 0)) + 1);
    const timerToken = state.turnTimerToken;

    roomTimers[roomId] = setTimeout(() => {
        delete roomTimers[roomId];
        handleTechnicalTimeout(roomId, null, timerToken);
    }, safeDurationMs);
}

function stopTurnTimer(roomId) {
    if (roomTimers[roomId]) {
        clearTimeout(roomTimers[roomId]);
        delete roomTimers[roomId];
    }
}

function clearFinishedRoomCleanup(roomId) {
    if (finishedRoomCleanupTimers[roomId]) {
        clearTimeout(finishedRoomCleanupTimers[roomId]);
        delete finishedRoomCleanupTimers[roomId];
    }
}

function scheduleFinishedRoomCleanup(roomId) {
    clearFinishedRoomCleanup(roomId);
    finishedRoomCleanupTimers[roomId] = setTimeout(() => {
        const state = roomState[roomId];
        if (state && state.gameFinished) {
            cleanupOnlineRoom(roomId);
        }
    }, FINISHED_ROOM_CLEANUP_MS);
}

function markOnlineRoomGameFinished(roomId) {
    const state = roomState[roomId];
    if (!state) return false;

    if (state.boardGate) clearInterval(state.boardGate.timer);
    state.gameFinished = true;
    state.finishedAt = Date.now();
    stopTurnTimer(roomId);
    clearDisconnectGraceForRoom(roomId);
    scheduleFinishedRoomCleanup(roomId);
    notifyOnlinePlayersStatusChanged();
    return true;
}

function cleanupOnlineRoom(roomId) {
    if (!roomId) return;

    clearFinishedRoomCleanup(roomId);
    clearDisconnectGraceForRoom(roomId);

    const state = roomState[roomId];
    if (state?.boardGate) clearInterval(state.boardGate.timer);
    if (state && Array.isArray(state.players)) {
        state.players.forEach(socketId => {
            if (playerRooms[socketId] === roomId) {
                delete playerRooms[socketId];
            }
        });
    }

    Object.keys(playerRooms).forEach(socketId => {
        if (playerRooms[socketId] === roomId) {
            delete playerRooms[socketId];
        }
    });

    stopTurnTimer(roomId);
    delete roomState[roomId];
    if (privateRooms[roomId]) delete privateRooms[roomId];
    notifyOnlinePlayersStatusChanged();

    const clients = io.sockets.adapter.rooms.get(roomId);
    if (clients) {
        Array.from(clients).forEach(socketId => {
            const clientSocket = io.sockets.sockets.get(socketId);
            if (!clientSocket) return;

            if (clientSocket.spectatingRoom === roomId) {
                clientSocket.isSpectator = false;
                clientSocket.spectatingRoom = null;
            }

            clientSocket.leave(roomId);
        });
    }
}

async function handleTechnicalTimeout(roomId, inactivePlayerSocketId = null, expectedTimerToken = null) {
    const state = roomState[roomId];
    if (!state) return;
    if (state.gameFinished || state.boardGate) return;
    if (state.completionSettlementPromise || state.disconnectResolutionInProgress || state.menuExitInProgress) {
        console.log(`ℹ️ Ignorišem paralelni timeout u sobi ${roomId}; konačni ishod se već obrađuje.`);
        return;
    }
    if (hasActiveDisconnectGraceForRoom(roomId)) {
        console.log(`ℹ️ Ignorišem timeout u sobi ${roomId}; aktivan je reconnect grace.`);
        return;
    }

    if (expectedTimerToken !== null && state.turnTimerToken !== expectedTimerToken) {
        console.log(`ℹ️ Ignorišem zastareli timeout u sobi ${roomId}; token ${expectedTimerToken} više nije aktivan.`);
        return;
    }

    if (state.technicalTimeoutInProgress) return;

    const currentTurnSocketId = state.players[state.turnIndex];
    const timedOutSocketId = inactivePlayerSocketId || currentTurnSocketId;

    if (!timedOutSocketId || currentTurnSocketId !== timedOutSocketId) {
        console.log(`ℹ️ Ignorišem timeout u sobi ${roomId}; aktivni socket je ${currentTurnSocketId}, zahtev je za ${timedOutSocketId}.`);
        return;
    }

    if (hasStaleTournamentPresence(roomId, timedOutSocketId)) {
        const timedOutSocket = io.sockets.sockets.get(timedOutSocketId);
        if (timedOutSocket && beginReconnectGraceForSocket(timedOutSocket, roomId, 'presence_stale_timeout')) {
            console.log(`ℹ️ TURNIR: Timeout pretvoren u reconnect grace za ${timedOutSocketId}; foreground heartbeat je zastareo.`);
            return;
        }
    }

    state.technicalTimeoutInProgress = true;

    const winnerSocketId = state.players.find(id => id !== timedOutSocketId);

    if (winnerSocketId) {
        const winnerParticipant = getRoomParticipantMeta(state, winnerSocketId);
        const inactiveParticipant = getRoomParticipantMeta(state, timedOutSocketId);
        const inactiveUid = inactiveParticipant.uid;
        const winnerUid = winnerParticipant.uid;
        const penaltyAmount = getDynamicPenalty(roomId);

        const h2hKey = getH2HKeyForOpponent(winnerParticipant);
        const technicalResult = await applyServerSideTechnicalResult(winnerUid, inactiveUid, penaltyAmount, h2hKey, {
            winnerOpponent: inactiveParticipant,
            loserOpponent: winnerParticipant,
            roomId,
            reason: 'turn_timeout'
        });
        if (technicalResult.obsolete) return;
        if (technicalResult.conflict) return endConflictingOnlineRoom(roomId);
        const bracketSettled = await applyTournamentTechnicalWinner(roomId, winnerUid, 'turn_timeout');
        if (state.tournamentAuditGame && !bracketSettled) {
            interruptAuditedTournamentRoom(roomId, state);
            return;
        }

        console.log(`⏱️ TIMEOUT: Isteklo vreme u sobi ${roomId}. Pobednik je ${winnerSocketId} (Tehnička pobeda)`);

        io.to(roomId).emit('game_over_timeout', {
            roomId,
            matchId: technicalResult.matchId || ensureRoomMatchId(roomId, state),
            winnerId: winnerSocketId,
            loserId: timedOutSocketId,
            duelType: getOnlineDuelType(roomId),
            winnerName: winnerParticipant.name,
            loserName: inactiveParticipant.name,
            winnerReward: technicalResult.winnerReward,
            coinPenalty: technicalResult.loserCoinPenalty,
            serverApplied: technicalResult.serverApplied,
            leagueStatus: technicalResult.leagueStatus,
            penalty: penaltyAmount,
            message: 'Protivniku je isteklo vreme! Tehnička pobeda.'
        });
    }

    cleanupOnlineRoom(roomId);
}

function sweepTurnTimeouts() {
    const now = Date.now();

    for (const [roomId, state] of Object.entries(roomState)) {
        if (!state || state.gameFinished || state.technicalTimeoutInProgress) continue;
        if (hasActiveDisconnectGraceForRoom(roomId)) continue;
        if (!Array.isArray(state.players) || state.players.length < 2) continue;
        if (!state.turnStartTime) continue;

        const turnTimeoutMs = Math.max(1000, toSafeInt(state.turnTimeoutMs, TOTAL_TIMEOUT));
        const elapsed = now - state.turnStartTime;
        if (elapsed < turnTimeoutMs) continue;

        const currentTurnSocketId = state.players[state.turnIndex];
        const timerToken = state.turnTimerToken !== undefined ? state.turnTimerToken : null;
        console.log(`🛡️ WATCHDOG: Soba ${roomId} je prešla limit (${elapsed}ms/${turnTimeoutMs}ms). Pokrećem tehničku pobedu.`);
        handleTechnicalTimeout(roomId, currentTurnSocketId, timerToken);
    }
}

setInterval(sweepTurnTimeouts, TURN_TIMEOUT_WATCHDOG_MS);
// ==================================================================

function seatLegacyTournamentPlayer(state, player) {
    if (!assignPlayerToRandomTournamentSlot(player, state)) throw new Error('tournament_bracket_full');
    state.players.push(player);
    if (state.players.length < 8) return;

    state.status = 'active';
    const registrationSlots = state.bracket.qf
        .flatMap(match => match ? [match.p1, match.p2] : [null, null])
        .filter(Boolean);
    const slotIds = new Set(registrationSlots.map(player => player.id));
    const hasRandomRegistrationBracket = (
        registrationSlots.length === 8 &&
        slotIds.size === 8 &&
        state.players.every(player => slotIds.has(player.id))
    );

    const qfPlayers = hasRandomRegistrationBracket
        ? registrationSlots
        : shuffleTournamentPlayers(state.players);

    state.bracket = {
        qf: [
            createTournamentMatch(qfPlayers[0], qfPlayers[1]),
            createTournamentMatch(qfPlayers[2], qfPlayers[3]),
            createTournamentMatch(qfPlayers[4], qfPlayers[5]),
            createTournamentMatch(qfPlayers[6], qfPlayers[7])
        ],
        sf: [null, null],
        f: [null]
    };
}

function createTournamentMatch(p1 = null, p2 = null) {
    return {
        p1,
        p2,
        winnerId: null,
        resultType: null,
        p1Score: null,
        p2Score: null,
        scoreLabel: '',
        resultRecordedAt: null,
        time: null,
        proposedTime: null,
        proposedById: null,
        timeAccepted: false,
        rematchRequired: false,
        drawCount: 0,
        lastDrawScoreLabel: '',
        lastDrawAt: null,
        lastDrawRoomId: '',
        lastDrawMatchId: ''
    };
}

function createEmptyTournamentBracket() {
    return { qf: [null, null, null, null], sf: [null, null], f: [null] };
}

let tournamentSchedulingRuntime = null;
const authorizedTournamentRooms = new Map();
const pendingAuditedTournamentGames = new Map();
const tournamentAuditObservations = new Map();
let tournamentAuditStore;
let tournamentAuditFlushing = false;
const tournamentAttendanceRunId = crypto.randomUUID();
const tournamentAttendanceCoverage = tournamentAdjudication.createCoverage();
let tournamentAttendanceWrites = 0;
let tournamentAdjudicationBusy = false;

function tournamentDecisionOptions(now = Date.now()) {
    return { now, createId: () => crypto.randomUUID(), createMatch: createTournamentMatch,
        resetDelayMs: TOURNEY_FINISHED_RESET_DELAY_MS };
}

async function recordTournamentAppointmentPresence(socket, data, uid) {
    const at = Date.now();
    if (!data || !tournamentStateInitialized || !tournamentAdjudicationCore.isManaged(tournamentState)
        || tournamentState.status !== 'active' || data.cycleId !== tournamentState.registrationCycleId
        || !Number.isInteger(data.index) || !socket.connected || mongoose.connection.readyState !== 1
        || (tournamentState.reliabilityPolicyVersion && !tournamentReliability.accepts(tournamentState, data))) return false;
    const match = getTournamentMatch(data.round, data.index)?.match;
    const window = tournamentAdjudicationCore.windowFor(match);
    if (!window || !isTournamentParticipant(match, uid) || data.scheduleId !== match.scheduling.id
        || data.acceptedId !== match.scheduling.accepted.id || at < window.opens || at > window.closes
        || isPlayerBusyForInvite(socket.id, uid, { ignoreClientBusy: true })
        || getTournamentSchedulingRuntime().isLocked(data.round, data.index)) return false;
    const key = [data.cycleId, data.scheduleId, data.acceptedId, uid].join(':');
    if (socket.tournamentAttendance?.key !== key) {
        if (data.begin !== true || socket.tournamentAttendance?.writing) return false;
        socket.tournamentAttendance = { key, id: crypto.randomUUID() };
    }
    const session = socket.tournamentAttendance;
    if (session.writing) return false;
    if (at - (session.lastAt || 0) < tournamentAdjudicationCore.PING_MS - 2000) return true;
    session.writing = true;
    tournamentAttendanceWrites += 1;
    try {
        const row = tournamentAudit.event(tournamentState, data.round, data.index, match, 'appointment_presence',
            [session.id, at], at, { actorUid: uid, details: { acceptedId: data.acceptedId, runId: tournamentAttendanceRunId,
                sessionId: session.id } });
        if (!row) return false;
        await getTournamentAuditStore().observe(row);
        session.lastAt = at;
        return true;
    } catch (error) {
        tournamentAttendanceCoverage.invalidate();
        console.error('[Tournament attendance] Write failed:', error.code || error.name);
        return false;
    } finally {
        tournamentAttendanceWrites -= 1;
        session.writing = false;
    }
}

async function reviewTournamentDeadlines() {
    if (tournamentAdjudicationBusy) return;
    if (!tournamentStateInitialized || !tournamentAdjudicationCore.isManaged(tournamentState)
        || mongoose.connection.readyState !== 1) {
        tournamentAttendanceCoverage.invalidate();
        return;
    }
    tournamentAdjudicationBusy = true;
    try {
        const cycleId = tournamentState.registrationCycleId;
        const store = getTournamentAuditStore();
        if (!await store.probe(cycleId) || cycleId !== tournamentState.registrationCycleId) {
            tournamentAttendanceCoverage.invalidate();
            return;
        }
        if (tournamentAttendanceWrites || tournamentAuditObservations.size) return;
        tournamentAttendanceCoverage.sample(Date.now());
        if (tournamentState.status !== 'active') return;
        for (const round of ['qf', 'sf', 'f']) {
            for (const [index, candidate] of tournamentState.bracket[round].entries()) {
                if (!candidate?.scheduling || tournamentAdjudicationCore.terminal(candidate) || isTournamentMatchInPlay(round, index)) continue;
                const window = tournamentAdjudicationCore.windowFor(candidate);
                const at = Date.now();
                if (at < candidate.scheduling.deadlineAt && (!window || at < window.closes)) continue;
                const plan = await getTournamentSchedulingRuntime().transition(async state => {
                    const match = state.bracket?.[round]?.[index];
                    if (state.registrationCycleId !== cycleId || state.status !== 'active' || match !== candidate) return null;
                    const rows = await store.evidence(cycleId, round, index);
                    const canCommit = () => !isTournamentMatchInPlay(round, index) && !tournamentAttendanceWrites
                        && tournamentAuditObservations.size === 0 && mongoose.connection.readyState === 1;
                    if (!canCommit()) return null;
                    const now = Date.now();
                    const decision = tournamentAdjudication.evaluate(match, rows, now, tournamentAttendanceCoverage, tournamentAttendanceRunId);
                    if (!decision) return null;
                    return { ...tournamentAdjudication.planDecision(state, round, index, match, decision, tournamentDecisionOptions(now)), canCommit };
                });
                if (!plan) continue;
                emitTournamentStateUpdate();
                for (const { uid } of plan.mail || []) notifyPlayerMailbox(uid);
                for (const uid of plan.incident?.inactiveUids || []) {
                    const socket = io.sockets.sockets.get(onlinePlayers[uid]);
                    if (socket && getVerifiedUid(socket) === uid) void emitTournamentReliabilityStatus(socket).catch(() => {});
                }
                for (const uid of new Set(plan.refunds || [])) {
                    const user = await UserProfile.findOne({ firebaseUid: uid }).lean();
                    if (user) emitProfileSyncToUid(uid, user);
                }
                if (tournamentState.status === 'finished') {
                    await settleAuditedTournamentFinal();
                    if (!tournamentAutoResetTimer) scheduleTournamentAutoReset();
                    return;
                }
            }
        }
    } catch (error) {
        tournamentAttendanceCoverage.invalidate();
        console.error('[Tournament adjudication] Review deferred:', error.code || error.name);
    } finally { tournamentAdjudicationBusy = false; }
}

const tournamentAdjudicationTimer = setInterval(() => { void reviewTournamentDeadlines(); }, 15000);
tournamentAdjudicationTimer.unref();

function getTournamentAuditStore() {
    return tournamentAuditStore ||= tournamentAudit.createStore({ connection: mongoose.connection,
        guardWrite: values => accountDeletion.guardWrite(values), profileWrites });
}

function queueTournamentAuditObservation(event) {
    if (!event || tournamentAuditObservations.has(event._id)) return;
    if (tournamentAuditObservations.size >= 512) {
        console.warn('[Tournament audit] Observation queue is full; missing observations are not absence evidence.');
        return;
    }
    tournamentAuditObservations.set(event._id, event);
    void flushTournamentAuditObservations();
}

async function flushTournamentAuditObservations() {
    if (tournamentAuditFlushing || mongoose.connection.readyState !== 1) return;
    tournamentAuditFlushing = true;
    try {
        for (const [id, event] of tournamentAuditObservations) {
            try { await getTournamentAuditStore().observe(event); }
            catch (error) {
                if (error.code !== 'account_deleted') throw error;
            }
            tournamentAuditObservations.delete(id);
        }
    } catch (error) {
        console.error('[Tournament audit] Observations will retry:', error.code || error.name);
    } finally { tournamentAuditFlushing = false; }
}

function observeTournamentRoom(roomId, kind, uid, at, details = {}) {
    const room = roomState[roomId];
    const receipt = room?.tournamentAuditGame;
    if (!receipt || !receipt.participantUids.includes(uid)) return;
    const match = getTournamentMatch(receipt.round, receipt.index)?.match;
    if (match?.scheduling?.id !== receipt.scheduleId) return;
    if (kind === 'presence_observed') {
        const buckets = room.auditPresenceBuckets ||= Object.create(null);
        const bucket = Math.floor(at / 30000);
        if (buckets[uid] === bucket) return;
        buckets[uid] = bucket;
    }
    queueTournamentAuditObservation(tournamentAudit.event(tournamentState, receipt.round, receipt.index, match, kind,
        [receipt.matchId, uid, kind === 'presence_observed' ? Math.floor(at / 30000) : at], at,
        { actorUid: uid, roomId, matchId: receipt.matchId, details }));
}

function observeTournamentInvite(invite, kind, actorUid, at = Date.now()) {
    const match = getTournamentMatch(invite.round, invite.index)?.match;
    if (match?.scheduling?.id !== invite.scheduleId || invite.cycleId !== tournamentState.registrationCycleId) return;
    queueTournamentAuditObservation(tournamentAudit.event(tournamentState, invite.round, invite.index, match,
        kind, kind === 'room_arrival' ? [invite.matchRoomId, actorUid] : invite.matchRoomId, at, { actorUid, roomId: invite.matchRoomId,
            details: { acceptedId: invite.acceptedId, scheduledAt: match.scheduling.accepted?.at, expiresAt: invite.expiresAt } }));
}

async function persistAuditedTournamentGame(roomId, room, stillValid) {
    const info = parseTournamentRoomId(roomId);
    const match = info && getTournamentMatch(info.round, info.index)?.match;
    if (!match || match.scheduling?.id !== room.tournamentScheduleId || !stillValid()) return false;
    const receipt = tournamentAudit.event(tournamentState, info.round, info.index, match, 'game_started', room.matchId,
        room.matchStartedAt, { roomId, matchId: room.matchId, open: true,
            details: { acceptedId: match.scheduling.accepted?.id || null, scheduledAt: match.scheduling.accepted?.at || null } });
    pendingAuditedTournamentGames.set(receipt.matchId, { ...receipt, starting: true });
    try {
        await getTournamentAuditStore().observe(receipt);
        if (!stillValid()) {
            await getTournamentAuditStore().closeUnplayed(receipt, 'game_start_aborted', Date.now());
            pendingAuditedTournamentGames.delete(receipt.matchId);
            return false;
        }
        room.tournamentAuditGame = receipt;
        return true;
    } catch (error) {
        // An ambiguous commit is reconciled from MongoDB, never guessed from memory.
        console.error('[Tournament audit] Game receipt failed:', error.code || error.name);
        return false;
    } finally {
        if (pendingAuditedTournamentGames.has(receipt.matchId)) pendingAuditedTournamentGames.set(receipt.matchId, receipt);
    }
}

async function resolveAuditedTournamentGame(receipt, { allowReplay = false, reason = 'server_interruption', winnerId, expectedType } = {}) {
    const store = getTournamentAuditStore();
    const plan = await getTournamentSchedulingRuntime().transition(async state => {
        const ledger = receipt.kind === 'game_started' ? await store.ledger(receipt.matchId) : null;
        let outcome = tournamentAudit.fromLedger(receipt, ledger, MAX_SCORE);
        if (outcome === false || (outcome && ((winnerId && winnerId !== outcome.winnerId)
            || (expectedType && expectedType !== outcome.resultType)))) {
            const match = state.bracket?.[receipt.round]?.[receipt.index];
            if (match?.scheduling?.id === receipt.scheduleId) await store.observe(tournamentAudit.event(state,
                receipt.round, receipt.index, match, 'recovery_conflict', receipt.matchId, Date.now(),
                { roomId: receipt.roomId, matchId: receipt.matchId }));
            return null;
        }
        if (!outcome && reason === 'account_deleted' && winnerId) {
            outcome = { kind: 'result_recorded', at: Date.now(), winnerId, resultType: 'technical', reason,
                p1Score: Number(receipt.participantUids[0] === winnerId), p2Score: Number(receipt.participantUids[1] === winnerId) };
        }
        if (!outcome && allowReplay) outcome = { kind: 'game_interrupted', at: Date.now(), reason };
        if (!outcome) return null;
        const options = tournamentDecisionOptions();
        const next = tournamentAudit.planResolution(state, receipt, outcome, options);
        if (next) next.scheduleId = receipt.scheduleId;
        if (next && tournamentAdjudicationCore.isManaged(state)) {
            next.refunds = [];
            tournamentAdjudication.cascade(state, next, options);
        }
        return next;
    });
    if (!plan) {
        const match = tournamentState.bracket?.[receipt.round]?.[receipt.index];
        return tournamentState.registrationCycleId === receipt.cycleId && match?.lastResolvedGameId === receipt.matchId
            && (!winnerId || match.winnerId === winnerId) && (!expectedType || match.resultType === expectedType);
    }
    pendingAuditedTournamentGames.delete(receipt.matchId);
    if (tournamentStateInitialized) emitTournamentStateUpdate();
    if (tournamentState.status === 'finished') {
        try { await settleAuditedTournamentFinal(); }
        catch (error) { console.error('[Tournament audit] Final awards will retry:', error.code || error.name); }
        if (!tournamentAutoResetTimer) scheduleTournamentAutoReset();
    }
    for (const uid of new Set(plan.refunds || [])) {
        const profile = await UserProfile.findOne({ firebaseUid: uid }).lean().catch(() => null);
        if (profile) emitProfileSyncToUid(uid, profile);
    }
    if (ACCOUNT_DELETION_ENABLED && plan.result) queueMicrotask(() => {
        settleDeletedTournamentParticipants().catch(() => console.error('[Account deletion] Tournament settlement needs retry.'));
    });
    return true;
}

async function settleAuditedTournamentGame(receipt, options) {
    try { return await resolveAuditedTournamentGame(receipt, options); }
    catch (error) {
        console.error('[Tournament audit] Outcome deferred:', error.code || error.name);
        return false;
    }
}

function interruptAuditedTournamentRoom(roomId, state) {
    io.to(roomId).emit('force_cancel_online', { roomId, matchId: state.matchId, reason: 'tournament_server_interruption', tournamentReplay: true });
    cleanupOnlineRoom(roomId);
}

async function settleAuditedTournamentFinal() {
    const plan = await getTournamentSchedulingRuntime().transition(async state => {
        const match = state.bracket?.f?.[0];
        if (!state.auditPolicyVersion || state.status !== 'finished' || !match?.winnerId || match.prizesAwarded) return null;
        const winner = getTournamentPlayer(match, match.winnerId);
        const runnerUp = getTournamentOpponent(match, match.winnerId);
        if (!winner || !runnerUp) throw new Error('tournament_final_players_missing');
        const awards = [
            { uid: winner.id, role: 'winner', amount: TOURNEY_WINNER_REWARD },
            { uid: runnerUp.id, role: 'runnerup', amount: TOURNEY_RUNNER_UP_REWARD }
        ].filter(award => !award.uid.startsWith('deleted_')).map(award => ({
            ...award, notice: buildTournamentPrizeNotice(state, match, award.role, award.amount)
        }));
        const record = winner.id.startsWith('deleted_') ? null : await buildTournamentChampionshipRecord(match, winner);
        if (record) {
            record.wonAt = new Date(state.finishedAt);
            record.tournamentCycleId = state.registrationCycleId;
        }
        const next = { ...match, prizesAwarded: true, statsRecorded: true, prizeAwards: { [winner.id]: true, [runnerUp.id]: true } };
        return { round: 'f', index: 0, scheduleId: match.scheduling.id, winnerId: match.winnerId,
            updates: { 'bracket.f.0': next }, final: { awards, record, maxBalance: MAX_BALANCE },
            events: [tournamentAudit.event(state, 'f', 0, match, 'final_settled', match.scheduling.id, Date.now(), {
                details: { winnerId: match.winnerId }
            })] };
    });
    if (!plan) return;
    if (plan.final.record) io.emit('player_mailbox_official_changed');
    scheduleTournamentAutoReset();
    for (const award of plan.final.awards) {
        const profile = await UserProfile.findOne({ firebaseUid: award.uid }).lean();
        if (profile) {
            emitProfileSyncToUid(award.uid, profile);
            emitTournamentPrizeToUid(award.uid, { ...award.notice,
                balance: profile.balance, tournamentWins: profile.tournamentWins });
            notifyPlayerMailbox(award.uid);
        }
    }
    if (tournamentStateInitialized) {
        emitTournamentStateUpdate();
        io.emit('tourney_stats_data', await buildTourneyStatsPayload());
    }
}

async function recoverAuditedTournamentGames() {
    if (!tournamentAudit.isManaged(tournamentState)) return;
    const store = getTournamentAuditStore();
    const rows = await store.openGames(tournamentState.registrationCycleId);
    const openIds = new Set(rows.map(row => row.matchId));
    for (const [id, receipt] of pendingAuditedTournamentGames) {
        if (!openIds.has(id) && !roomState[receipt.roomId]?.tournamentAuditGame && !receipt.starting) pendingAuditedTournamentGames.delete(id);
    }
    for (const receipt of rows) {
        if (pendingAuditedTournamentGames.get(receipt.matchId)?.starting) continue;
        const live = roomState[receipt.roomId];
        if (live?.matchId === receipt.matchId && !live.gameFinished) continue;
        pendingAuditedTournamentGames.set(receipt.matchId, receipt);
        const match = getTournamentMatch(receipt.round, receipt.index)?.match;
        if (match?.winnerId || match?.scheduling?.id !== receipt.scheduleId) {
            await store.closeUnplayed(receipt, 'game_superseded', Date.now());
            pendingAuditedTournamentGames.delete(receipt.matchId);
            continue;
        }
        await resolveAuditedTournamentGame(receipt, { allowReplay: true });
    }
}

function isTournamentMatchInPlay(round, index) {
    const belongs = roomId => {
        const info = parseTournamentRoomId(roomId);
        return info?.round === round && info.index === index;
    };
    return Object.entries(roomState).some(([roomId, state]) => belongs(roomId) && state && !state.gameFinished)
        || (tournamentState.auditPolicyVersion && [...pendingAuditedTournamentGames.values()].some(receipt =>
            receipt.cycleId === tournamentState.registrationCycleId && receipt.round === round && receipt.index === index))
        || Object.keys(privateRooms).some(belongs)
        || Object.values(pendingTournamentDuelInvites).some(invite => invite.round === round && invite.index === index)
        || [...authorizedTournamentRooms.entries()].some(([roomId, ticket]) => belongs(roomId) && ticket.expiresAt > Date.now());
}

function getTournamentSchedulingRuntime() {
    if (!tournamentSchedulingRuntime) tournamentSchedulingRuntime = createTournamentSchedulingRuntime({
        getState: () => tournamentState, createId: () => crypto.randomUUID(), isBusy: isTournamentMatchInPlay,
        persistState: async (snapshot, revision) => {
            if (!MONGO_URI || mongoose.connection.readyState !== 1) throw new Error('tournament_database_unavailable');
            const saved = await mongoose.model('TournamentState').updateOne({
                registrationCycleId: snapshot.registrationCycleId, readinessRevision: revision
            }, { $set: snapshot }, { writeConcern: { w: 'majority' } });
            if (saved.matchedCount !== 1) throw new Error('tournament_scheduling_revision_conflict');
        },
        persistMatch: async (state, input, match, revision, command) => {
            if (!MONGO_URI || mongoose.connection.readyState !== 1) throw new Error('tournament_database_unavailable');
            const prefix = `bracket.${input.round}.${input.index}`;
            const values = {};
            for (const key of ['scheduling', 'time', 'timeAccepted', 'proposedTime', 'proposedById']) {
                values[prefix + '.' + key] = match[key];
            }
            if (command === 'accept') values[prefix + '.pushRemindersSent'] = {};
            values.readinessRevision = revision + 1;
            const filter = {
                registrationCycleId: state.registrationCycleId, status: 'active', readinessRevision: revision,
                [prefix + '.winnerId']: null, [prefix + '.scheduling.id']: input.scheduleId,
                [prefix + '.scheduling.revision']: input.revision
            };
            if (state.auditPolicyVersion) {
                await getTournamentAuditStore().commitState(filter, values, { guardUids: state.players.map(player => player.id),
                    events: [tournamentAudit.scheduleEvent(state, input, match, command)] });
                return;
            }
            const saved = await mongoose.model('TournamentState').updateOne(filter, { $set: values }, { writeConcern: { w: 'majority' } });
            if (saved.matchedCount !== 1) throw new Error('tournament_scheduling_revision_conflict');
        },
        persistTransition: (state, plan, revision) => {
            const prefix = `bracket.${plan.round}.${plan.index}`;
            return getTournamentAuditStore().commitState({ registrationCycleId: state.registrationCycleId,
                readinessRevision: revision, status: plan.final ? 'finished' : 'active', [prefix + '.winnerId']: plan.winnerId || null,
                ...(plan.final ? { [prefix + '.prizesAwarded']: { $ne: true } } : {}),
                [prefix + '.scheduling.id']: plan.scheduleId }, { ...plan.updates, readinessRevision: revision + 1 },
            { ...plan, refundMaxBalance: MAX_BALANCE, guardUids: state.players.map(player => player.id) });
        }
    });
    return tournamentSchedulingRuntime;
}

async function handleTournamentScheduling(socket, command, data, uid) {
    let result;
    try {
        if (!tournamentStateInitialized) throw new Error('tournament_not_loaded');
        if (!data || !isTournamentSchedulingUnlocked()) {
            socket.emit('tourney_schedule_result', { ok: false, reason: 'tourney_schedule_stale' });
            return;
        }
        if (tournamentState.reliabilityPolicyVersion && !tournamentReliability.accepts(tournamentState, data)) {
            socket.emit('tourney_schedule_result', { ok: false, reason: 'tourney_client_update_required' });
            return;
        }
        result = await getTournamentSchedulingRuntime().execute(command, {
            uid, cycleId: data.cycleId, round: data.round, index: data.index,
            scheduleId: data.scheduleId, revision: data.revision,
            proposedTime: data.proposedTime, proposalId: data.proposalId
        });
        if (result.ok) {
            emitTournamentStateUpdate();
            if (!tournamentState.notificationPolicyVersion) {
                const appointment = result.match.scheduling[command === 'propose' ? 'pending' : 'accepted'];
                const notify = () => {
                    const match = getTournamentMatch(result.round, result.index)?.match;
                    if (match !== result.match || match.winnerId || Date.now() >= match.scheduling.deadlineAt) return;
                    if (command === 'propose') {
                        if (match.scheduling.pending?.id !== appointment.id || Date.now() >= appointment.replyDueAt) return;
                        return notifyTournamentTimeProposed(match, result.round, result.index, uid);
                    }
                    if (match.scheduling.accepted?.id === appointment.id) return notifyTournamentTimeAccepted(match, result.round, result.index);
                };
                queueTournamentPush(notify, 'managed_time_' + command);
            }
        }
    } catch (err) {
        console.error('[Tournament scheduling] Durable action failed:', err.message);
        if (tournamentState.adjudicationPolicyVersion) tournamentAttendanceCoverage.invalidate();
        result = { ok: false, reason: 'err_server_conn' };
    }
    socket.emit('tourney_schedule_result', { ok: result.ok, reason: result.reason });
    socket.emit('tourney_state_update', { ...tournamentState, serverTime: Date.now() });
}

function canStartManagedTournamentMatch(match, round, index) {
    return tournamentStateInitialized && tournamentState.status === 'active'
        && tournamentSchedulingCore.canStart(match, Date.now())
        && !getTournamentSchedulingRuntime().isLocked(round, index);
}

function authorizeManagedTournamentJoin(socket, roomId) {
    const info = parseTournamentRoomId(roomId);
    if (!info) return true;
    if (!tournamentStateInitialized) return false;
    const match = getTournamentMatch(info.round, info.index)?.match;
    if (!match) return false;
    if (!tournamentSchedulingCore.isManaged(tournamentState)) return true;
    const uid = getVerifiedUid(socket);
    const ticket = authorizedTournamentRooms.get(roomId);
    return Boolean(uid && ticket && ticket.expiresAt > Date.now() && ticket.seats.some(seat => seat.uid === uid && seat.socketId === socket.id)
        && ticket.cycleId === tournamentState.registrationCycleId && match
        && ticket.seats.every(seat => isTournamentParticipant(match, seat.uid))
        && match.scheduling?.id === ticket.scheduleId && match.scheduling.accepted?.id === ticket.acceptedId
        && canStartManagedTournamentMatch(match, info.round, info.index) && !roomState[roomId]);
}

function isCurrentTournamentRoomAttempt(roomId, match) {
    return Boolean(match.scheduling?.id && roomState[roomId]?.tournamentScheduleId === match.scheduling.id);
}

function openNextTournamentScheduling(round, index) {
    if (!tournamentSchedulingCore.isManaged(tournamentState)) return;
    const nextRound = round === 'qf' ? 'sf' : round === 'sf' ? 'f' : null;
    if (!nextRound) return;
    const match = tournamentState.bracket[nextRound][Math.floor(index / 2)];
    if (match?.p1 && match.p2 && !match.scheduling) {
        tournamentSchedulingCore.open(match, nextRound, Date.now(), crypto.randomUUID());
    }
}

function reopenTournamentScheduling(match, round) {
    if (tournamentSchedulingCore.isManaged(tournamentState)) {
        tournamentSchedulingCore.open(match, round, Date.now(), crypto.randomUUID());
        match.pushRemindersSent = {};
    }
}

let tournamentReadinessStore = null;
let tournamentMailWarnings = null;

function getTournamentMailWarnings() {
    return tournamentMailWarnings ||= createTournamentMailWarnings({ profiles: UserProfile, entries: PlayerMailboxEntry,
        loadState: cycleId => mongoose.connection.db.collection('tournamentstates').findOne({ registrationCycleId: cycleId }),
        getRuntimeState: () => tournamentState,
        isMatchInPlay: (round, index, scheduleId) => tournamentState.bracket?.[round]?.[index]?.scheduling?.id === scheduleId
            && isTournamentMatchInPlay(round, index), notify: notifyPlayerMailbox });
}
let tournamentReadinessService = null;
let tournamentReadinessQueue = Promise.resolve();
let tournamentReadinessWorkerBusy = false;

function getTournamentReadinessStore() {
    if (!tournamentReadinessStore) {
        tournamentReadinessStore = createTournamentReadinessStore({
            connection: mongoose.connection,
            profileWrites,
            guardWrite: values => accountDeletion.guardWrite(values),
            maxBalance: MAX_BALANCE,
            getRuntimeState: () => tournamentState,
            isMatchInPlay: (round, index, scheduleId) => tournamentState.bracket?.[round]?.[index]?.scheduling?.id === scheduleId
                && isTournamentMatchInPlay(round, index)
        });
    }
    return tournamentReadinessStore;
}

function runTournamentReadinessCommand(command, input) {
    const run = async () => {
        if (!MONGO_URI || mongoose.connection.readyState !== 1) {
            return { ok: false, reason: 'err_server_conn' };
        }
        await Promise.all([mongoose.model('TournamentEntry').init(), mongoose.model('TournamentNotice').init()]);
        if (tournamentState.auditPolicyVersion) await mongoose.model('TournamentMatchAudit').init();
        if (tournamentState.reliabilityPolicyVersion) await mongoose.model('TournamentReliability').init();
        if (!tournamentReadinessService) {
            tournamentReadinessService = createTournamentReadinessService({
                store: getTournamentReadinessStore(), createId: () => crypto.randomUUID(),
                createMatch: createTournamentMatch, shuffle: shuffleTournamentPlayers, entryFee: TOURNEY_ENTRY_FEE
            });
        }
        const result = await tournamentReadinessService.execute(command, input);
        if (result.changed) {
            tournamentState = result.state;
            emitTournamentStateUpdate();
            const users = new Map(result.users.map(user => [user.firebaseUid, user]));
            for (const [uid, user] of users) emitProfileSyncToUid(uid, user);
            if (result.started && !result.state.notificationPolicyVersion) {
                queueTournamentPush(() => notifyTournamentStarted(), 'readiness_started', { retry: true });
            }
        }
        return result;
    };
    const task = tournamentReadinessQueue.then(run);
    tournamentReadinessQueue = task.catch(() => {});
    return task;
}

function buildTournamentReadinessPush(notice) {
    const deadlineSr = notice.deadlineAt
        ? new Date(notice.deadlineAt).toLocaleString('sr-RS', {
            timeZone: 'Europe/Belgrade', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit'
        }) : '';
    const deadlineEn = notice.deadlineAt
        ? new Date(notice.deadlineAt).toLocaleString('en-GB', {
            timeZone: 'Europe/Belgrade', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit'
        }) : '';
    const pending = ['readiness_requested', 'readiness_halfway', 'readiness_last_call'].includes(notice.kind);
    const explanationSr = tournamentReadinessCore.refundExplanation(notice, 'sr');
    const explanationEn = tournamentReadinessCore.refundExplanation(notice, 'en');
    return {
        category: 'tournament', scope: 'tournament', type: 'tournament_' + notice.kind,
        tag: 'tournament_' + notice.kind + '_' + notice.entryId,
        expiresAt: Math.min(pending && Number.isFinite(notice.deadlineAt) ? notice.deadlineAt : Infinity,
            tournamentReadinessCore.windowAt(Date.now()).end),
        ...buildLocalizedPushContent(
            pending ? 'Potvrdi učešće u turniru' : 'Kotizacija za turnir se vraća',
            pending
                ? `Potvrdi spremnost do ${deadlineSr} (Beograd). Bez potvrde mesto se oslobađa uz pun povraćaj kotizacije.`
                : explanationSr ? explanationSr + ' Povraćaj kotizacije je evidentiran.'
                    : 'Prijava je zatvorena bez kazne. Povraćaj kotizacije je evidentiran; detalji su u turniru.',
            pending ? 'Confirm tournament participation' : 'Tournament entry fee refund',
            pending
                ? `Confirm readiness by ${deadlineEn} (Belgrade time). Without confirmation, your spot is released and the entry fee refunded.`
                : explanationEn ? explanationEn + ' Your entry fee refund is recorded.'
                    : 'Your entry was closed without a penalty. The entry fee refund is recorded; open the tournament for details.'
        ),
        data: { tab: 'info', entryId: notice.entryId, cycleId: notice.cycleId, deadlineAt: notice.deadlineAt || '',
            noticeId: notice.noticeId, recipientUid: notice.recipientUid, kind: notice.kind }
    };
}

function buildTournamentMatchPush(notice) {
    const sr = tournamentNotificationsCore.copy(notice, 'sr');
    const en = tournamentNotificationsCore.copy(notice, 'en');
    const nightAllowed = ['match_reminder_30', 'match_reminder_5'].includes(notice.kind)
        && tournamentNotificationsCore.inQuietHours(notice.scheduledAt);
    return {
        category: 'tournament', scope: 'tournament', type: 'tournament_' + notice.kind,
        tag: notice.noticeId, nightAllowed,
        expiresAt: nightAllowed ? notice.expiresAt : Math.min(notice.expiresAt, tournamentReadinessCore.windowAt(Date.now()).end),
        isCurrent: () => tournamentNotificationsCore.isCurrent(tournamentState, notice, Date.now())
            && (['match_result', 'match_review'].includes(notice.kind) || !isTournamentMatchInPlay(notice.round, notice.index)),
        ...buildLocalizedPushContent(sr.title, sr.body, en.title, en.body),
        data: { tab: 'bracket', round: notice.round, index: notice.index, cycleId: notice.cycleId,
            scheduleId: notice.scheduleId, noticeId: notice.noticeId, recipientUid: notice.recipientUid,
            kind: notice.kind, referenceId: notice.referenceId, expiresAt: notice.expiresAt }
    };
}

function buildTournamentReliabilityPush(notice) {
    const sr = tournamentReliability.copy(notice, 'sr');
    const en = tournamentReliability.copy(notice, 'en');
    return { category: 'tournament', scope: 'tournament', type: 'tournament_' + notice.kind, tag: notice.noticeId,
        expiresAt: tournamentReadinessCore.windowAt(Date.now()).end,
        ...buildLocalizedPushContent(sr.title, sr.body, en.title, en.body),
        data: { tab: 'info', noticeId: notice.noticeId, recipientUid: notice.recipientUid, kind: notice.kind } };
}

async function emitTournamentReliabilityStatus(socket) {
    const uid = getVerifiedUid(socket);
    if (!uid || !tournamentStateInitialized || !tournamentReliability.isManaged(tournamentState) || mongoose.connection.readyState !== 1) return;
    const { registrationCycleId: cycleId, tournamentNumber } = tournamentState;
    const status = await getTournamentReadinessStore().reliabilityStatus(uid, tournamentNumber);
    if (getVerifiedUid(socket) === uid && tournamentState.registrationCycleId === cycleId) {
        socket.emit('tourney_reliability_status', { ...status, recipientUid: uid, cycleId, tournamentNumber });
    }
}

function emitPrivateTournamentNotice(notice) {
    const uid = notice.recipientUid;
    const socket = io.sockets.sockets.get(onlinePlayers[uid]);
    if (socket && getVerifiedUid(socket) === uid && (!tournamentReliability.isNotice(notice)
        || socket.tournamentClientProtocol === tournamentReliability.CLIENT_PROTOCOL)) socket.emit('tourney_notice', notice);
}

async function queueManagedTournamentDuelNotice(round, index, uid) {
    if (!MONGO_URI || mongoose.connection.readyState !== 1) return;
    const rows = tournamentNotificationsCore.duelRequest(tournamentState, round, index, uid, Date.now());
    for (const notice of await getTournamentReadinessStore().saveMatchNotices(rows)) emitPrivateTournamentNotice(notice);
}

async function emitTournamentReadinessNotices(socket) {
    const uid = getVerifiedUid(socket);
    if (!uid || !MONGO_URI || mongoose.connection.readyState !== 1) return;
    const notices = await getTournamentReadinessStore().getNotices(uid);
    const supported = socket.tournamentClientProtocol === tournamentReliability.CLIENT_PROTOCOL
        ? notices : notices.filter(notice => !tournamentReliability.isNotice(notice));
    if (supported.length && getVerifiedUid(socket) === uid) socket.emit('tourney_notices', supported);
}

async function checkTournamentReadiness() {
    if (tournamentReadinessWorkerBusy || !tournamentStateInitialized || !MONGO_URI || mongoose.connection.readyState !== 1) return;
    tournamentReadinessWorkerBusy = true;
    try {
        if (tournamentReadinessCore.isPrestart(tournamentState) && tournamentState.readiness) {
            await runTournamentReadinessCommand('tick', { cycleId: tournamentState.registrationCycleId });
        }
        const store = getTournamentReadinessStore();
        if (tournamentState.auditPolicyVersion) {
            await recoverAuditedTournamentGames();
            await flushTournamentAuditObservations();
            if (tournamentState.status === 'finished') {
                await settleAuditedTournamentFinal();
                if (!tournamentAutoResetTimer) scheduleTournamentAutoReset();
            }
        }
        if (tournamentNotificationsCore.isManaged(tournamentState)) {
            for (const notice of await store.syncMatchNotices(tournamentState.registrationCycleId)) emitPrivateTournamentNotice(notice);
            try { await getTournamentMailWarnings().sync(tournamentState.registrationCycleId); }
            catch (error) { console.warn('[Tournament mailbox warnings] Retry required:', error.code || error.name); }
        }
        await store.deliver(async (uid, notice) => {
            if (tournamentNotificationsCore.isMatchNotice(notice)) return sendPushToUids([uid], buildTournamentMatchPush(notice));
            emitPrivateTournamentNotice(notice);
            if (tournamentReliability.isNotice(notice)) return sendPushToUids([uid], buildTournamentReliabilityPush(notice));
            return sendPushToUids([uid], buildTournamentReadinessPush(notice));
        });
        for (const user of await store.settleRefunds()) emitProfileSyncToUid(user.firebaseUid, user);
    } catch (error) {
        console.error('Tournament readiness check failed:', error.code || error.name || 'unknown');
    } finally { tournamentReadinessWorkerBusy = false; }
}

const tournamentReadinessInterval = setInterval(() => {
    checkTournamentReadiness().catch(() => {});
}, 15000);
if (tournamentReadinessInterval.unref) tournamentReadinessInterval.unref();

function ensureTournamentPushFlags() {
    if (!tournamentState.pushFlags || typeof tournamentState.pushFlags !== 'object') {
        tournamentState.pushFlags = {};
    }
    return tournamentState.pushFlags;
}

function markTournamentPushFlag(flagName) {
    const flags = ensureTournamentPushFlags();
    if (flags[flagName]) return false;
    flags[flagName] = Date.now();
    return true;
}

function clearTournamentPushFlag(flagName, expectedValue) {
    const flags = ensureTournamentPushFlags();
    if (flags[flagName] !== expectedValue) return false;
    delete flags[flagName];
    return true;
}

async function sendTournamentPushOnce(flagName, sendTask) {
    if (!markTournamentPushFlag(flagName)) return { ok: true, skipped: true };

    const flagValue = ensureTournamentPushFlags()[flagName];
    await saveTournamentToDb();

    try {
        const result = await sendTask();
        if (!result?.ok && clearTournamentPushFlag(flagName, flagValue)) {
            await saveTournamentToDb();
        }
        return result;
    } catch (error) {
        if (clearTournamentPushFlag(flagName, flagValue)) {
            await saveTournamentToDb();
        }
        throw error;
    }
}

function getTournamentParticipantUids() {
    return (tournamentState.players || [])
        .map(player => String(player?.id || '').trim())
        .filter(Boolean);
}

function hasFullTournamentRoster() {
    return Array.isArray(tournamentState.players) && tournamentState.players.length === 8;
}

function isTournamentSchedulingUnlocked() {
    return tournamentState.status === 'active' && hasFullTournamentRoster();
}

function getTournamentMatchParticipantUids(match) {
    return [match?.p1?.id, match?.p2?.id]
        .map(uid => String(uid || '').trim())
        .filter(Boolean);
}

function getTournamentRoundLabel(round, language = 'sr') {
    if (language === 'en') {
        if (round === 'qf') return 'Quarterfinal';
        if (round === 'sf') return 'Semifinal';
        if (round === 'f') return 'Final';
        return 'Tournament match';
    }
    if (round === 'qf') return 'četvrtfinale';
    if (round === 'sf') return 'polufinale';
    if (round === 'f') return 'finale';
    return 'turnirski meč';
}

const TOURNAMENT_LOCAL_DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?$/;

function parseTournamentTimeMs(value) {
    const raw = String(value || '').trim();
    if (!raw) return NaN;

    const localMatch = raw.match(TOURNAMENT_LOCAL_DATETIME_RE);
    if (localMatch) {
        const year = Number(localMatch[1]);
        const month = Number(localMatch[2]);
        const day = Number(localMatch[3]);
        const hour = Number(localMatch[4]);
        const minute = Number(localMatch[5]);
        const second = Number(localMatch[6] || 0);
        const localDate = new Date(Date.UTC(year, month - 1, day, hour, minute, second));

        if (
            localDate.getUTCFullYear() !== year ||
            localDate.getUTCMonth() + 1 !== month ||
            localDate.getUTCDate() !== day ||
            localDate.getUTCHours() !== hour ||
            localDate.getUTCMinutes() !== minute ||
            localDate.getUTCSeconds() !== second
        ) {
            return NaN;
        }

        return zonedLocalDateTimeToUtc(year, month, day, hour, minute, second, LEADERBOARD_TIME_ZONE).getTime();
    }

    return Date.parse(raw);
}

function formatTournamentPushTime(value, language = 'sr') {
    const timestamp = parseTournamentTimeMs(value);
    if (!Number.isFinite(timestamp)) return language === 'en' ? 'the scheduled time' : 'zakazano vreme';
    const date = new Date(timestamp);

    try {
        return date.toLocaleString(language === 'en' ? 'en-GB' : 'sr-RS', {
            timeZone: 'Europe/Belgrade',
            day: '2-digit',
            month: '2-digit',
            hour: '2-digit',
            minute: '2-digit'
        });
    } catch (_err) {
        return date.toISOString();
    }
}

function buildLocalizedPushContent(srTitle, srBody, enTitle, enBody) {
    return {
        title: srTitle,
        body: srBody,
        localizations: {
            sr: { title: srTitle, body: srBody },
            en: { title: enTitle, body: enBody }
        }
    };
}

const TOURNAMENT_PUSH_RETRY_DELAYS_MS = [2000, 10000];
const RETRYABLE_TOURNAMENT_PUSH_REASONS = new Set([
    'push_unavailable',
    'firebase_messaging_unavailable',
    'push_send_failed'
]);

function waitForTournamentPushRetry(delayMs) {
    return new Promise(resolve => {
        const timer = setTimeout(resolve, delayMs);
        if (timer && typeof timer.unref === 'function') timer.unref();
    });
}

function queueTournamentPush(task, label, options = {}) {
    const run = async () => {
        const retryDelays = options.retry ? TOURNAMENT_PUSH_RETRY_DELAYS_MS : [];
        for (let attempt = 0; attempt <= retryDelays.length; attempt += 1) {
            try {
                const result = await task();
                if (result?.ok || !RETRYABLE_TOURNAMENT_PUSH_REASONS.has(result?.reason)) return;

                if (attempt === retryDelays.length) {
                    console.error(`Greška pri turnirskoj push notifikaciji (${label}): ${result.reason}`);
                    return;
                }
            } catch (error) {
                if (attempt === retryDelays.length) {
                    console.error(`Greška pri turnirskoj push notifikaciji (${label}):`, error);
                    return;
                }
            }

            await waitForTournamentPushRetry(retryDelays[attempt]);
        }
    };

    run().catch(error => {
        console.error(`Greška pri turnirskoj push notifikaciji (${label}):`, error);
    });
}

async function sendPushToTournamentAudienceExcluding(excludedUids = [], baseMessage = {}) {
    if (!MONGO_URI || !firebaseMessaging) return { ok: false, reason: 'push_unavailable' };

    const excluded = Array.from(new Set(excludedUids.map(uid => String(uid || '').trim()).filter(Boolean)));
    const query = {
        enabled: true,
        lastSeenAt: { $gte: Date.now() - PUSH_TOKEN_STALE_MS },
        'categories.tournament': { $ne: false }
    };
    if (excluded.length > 0) query.uid = { $nin: excluded };

    const uids = await PushToken.distinct('uid', query);
    return sendPushToUids(uids, {
        category: 'tournament',
        scope: 'tournament',
        ...baseMessage
    });
}

async function notifyTournamentOneSpotLeft() {
    if (tournamentState.status !== 'registration') return { ok: false, reason: 'not_registration' };
    if ((tournamentState.players || []).length !== 7) return { ok: false, reason: 'not_one_spot_left' };

    return sendTournamentPushOnce('oneSpotLeft', () =>
        sendPushToTournamentAudienceExcluding(getTournamentParticipantUids(), {
            type: 'tournament_one_spot_left',
            tag: 'tournament_one_spot_left',
            ...buildLocalizedPushContent(
                'Turnir se puni',
                'Ostalo je još jedno mesto za turnir. Uđi u igru i prijavi se.',
                'Tournament is almost full',
                'Only one tournament spot remains. Open the game and register.'
            ),
            data: { status: 'registration' }
        })
    );
}

async function notifyTournamentStarted() {
    const participantUids = getTournamentParticipantUids();
    if (participantUids.length === 0) return { ok: false, reason: 'no_participants' };

    return sendTournamentPushOnce('started', () =>
        sendPushToUids(participantUids, {
            category: 'tournament',
            scope: 'tournament',
            type: 'tournament_started',
            tag: 'tournament_started',
            ...buildLocalizedPushContent(
                'Turnir počinje',
                'Kostur je spreman. Pogledaj protivnika i zakaži svoj meč.',
                'Tournament started',
                'The bracket is ready. Check your opponent and schedule your match.'
            ),
            data: { status: 'active' }
        })
    );
}

async function notifyTournamentTimeProposed(match, round, index, proposerUid) {
    const opponent = getTournamentOpponent(match, proposerUid);
    if (!opponent?.id) return { ok: false, reason: 'no_opponent' };

    const proposer = getTournamentPlayer(match, proposerUid);
    const proposerName = sanitizeTournamentName(proposer?.name || 'Protivnik');
    const timeText = formatTournamentPushTime(match.proposedTime);
    const timeTextEn = formatTournamentPushTime(match.proposedTime, 'en');
    return sendPushToUids([opponent.id], {
        category: 'tournament',
        scope: 'tournament',
        type: 'tournament_time_proposed',
        tag: `tournament_time_${round}_${index}`,
        ...buildLocalizedPushContent(
            'Predložen termin meča',
            `${proposerName} predlaže ${timeText}.`,
            'Match time proposed',
            `${proposerName} proposes ${timeTextEn}.`
        ),
        data: { round, index, matchIndex: index, proposedTime: match.proposedTime || '' }
    });
}

async function notifyTournamentTimeAccepted(match, round, index) {
    const uids = getTournamentMatchParticipantUids(match);
    if (uids.length === 0) return { ok: false, reason: 'no_participants' };

    const timeText = formatTournamentPushTime(match.time || match.proposedTime);
    const timeTextEn = formatTournamentPushTime(match.time || match.proposedTime, 'en');
    return sendPushToUids(uids, {
        category: 'tournament',
        scope: 'tournament',
        type: 'tournament_time_accepted',
        tag: `tournament_time_${round}_${index}`,
        ...buildLocalizedPushContent(
            'Termin je potvrđen',
            `Turnirski meč je zakazan za ${timeText}.`,
            'Match time confirmed',
            `The tournament match is scheduled for ${timeTextEn}.`
        ),
        data: { round, index, matchIndex: index, time: match.time || '' }
    });
}

function getTournamentFinalistNames(match) {
    return {
        p1Name: sanitizeTournamentName(match?.p1?.name || 'Igrac'),
        p2Name: sanitizeTournamentName(match?.p2?.name || 'Igrac')
    };
}

async function notifyTournamentFinalScheduled(match, round, index) {
    if (round !== 'f') return { ok: false, reason: 'not_final' };
    if (!match?.p1?.id || !match?.p2?.id) return { ok: false, reason: 'missing_finalists' };
    if (!match.timeAccepted || !(match.time || match.proposedTime)) return { ok: false, reason: 'final_not_scheduled' };

    const scheduledTime = String(match.time || match.proposedTime || '');
    if (match.finalSchedulePushTime === scheduledTime) return { ok: true, skipped: true };
    match.finalSchedulePushTime = scheduledTime;

    const { p1Name, p2Name } = getTournamentFinalistNames(match);
    const timeText = formatTournamentPushTime(scheduledTime);
    const timeTextEn = formatTournamentPushTime(scheduledTime, 'en');
    const tagSuffix = scheduledTime.replace(/[^a-z0-9]/gi, '_').substring(0, 40) || 'time';

    await saveTournamentToDb();

    try {
        const result = await sendPushToTournamentAudienceExcluding([], {
            type: 'tournament_final_scheduled',
            tag: `tournament_final_scheduled_${tagSuffix}`,
            ...buildLocalizedPushContent(
                'Finale turnira je zakazano',
                `U finalu turnira su ${p1Name} i ${p2Name}. Gledajte zakazan meč u ${timeText}.`,
                'Tournament final scheduled',
                `${p1Name} and ${p2Name} are in the tournament final. Watch the scheduled match at ${timeTextEn}.`
            ),
            data: {
                round,
                index,
                matchIndex: index,
                time: scheduledTime,
                p1Name,
                p2Name
            }
        });

        if (!result?.ok && match.finalSchedulePushTime === scheduledTime) {
            match.finalSchedulePushTime = '';
            await saveTournamentToDb();
        }
        return result;
    } catch (error) {
        if (match.finalSchedulePushTime === scheduledTime) {
            match.finalSchedulePushTime = '';
            await saveTournamentToDb();
        }
        throw error;
    }
}

async function notifyTournamentChampion(match, winnerObj) {
    if (tournamentNotificationsCore.isManaged(tournamentState)) return { ok: true, skipped: true };
    if (!match?.winnerId || !winnerObj?.id) return { ok: false, reason: 'missing_winner' };
    if (match.winnerId !== winnerObj.id) return { ok: false, reason: 'winner_mismatch' };

    const winnerName = sanitizeTournamentName(winnerObj.name || 'Igrac');
    const runnerUp = getTournamentOpponent(match, winnerObj.id);
    const runnerName = runnerUp ? sanitizeTournamentName(runnerUp.name || 'Finalista') : 'finaliste';
    const scoreText = match.scoreLabel ? ` Rezultat: ${match.scoreLabel}.` : '';
    const scoreTextEn = match.scoreLabel ? ` Score: ${match.scoreLabel}.` : '';

    return sendTournamentPushOnce(`champion:${winnerObj.id}`, () =>
        sendPushToTournamentAudienceExcluding([], {
            type: 'tournament_champion_announced',
            tag: `tournament_champion_${String(winnerObj.id).substring(0, 40)}`,
            ...buildLocalizedPushContent(
                `Osvajač turnira je ${winnerName}`,
                `${winnerName} je osvojio turnir posle finala protiv ${runnerName}.${scoreText}`,
                `${winnerName} wins the tournament`,
                `${winnerName} won the tournament after the final against ${runnerName}.${scoreTextEn}`
            ),
            data: {
                round: 'f',
                index: 0,
                matchIndex: 0,
                winnerUid: winnerObj.id,
                winnerName,
                runnerName,
                score: match.scoreLabel || ''
            }
        })
    );
}

async function notifyTournamentDuelRequested(match, round, index, starterUid) {
    const opponent = getTournamentOpponent(match, starterUid);
    if (!opponent?.id) return { ok: false, reason: 'no_opponent' };

    const starter = getTournamentPlayer(match, starterUid);
    const starterName = sanitizeTournamentName(starter?.name || 'Protivnik');
    return sendPushToUids([opponent.id], {
        category: 'tournament',
        scope: 'tournament',
        type: 'tournament_duel_requested',
        tag: `tournament_duel_${round}_${index}`,
        ...buildLocalizedPushContent(
            'Protivnik pokreće meč',
            `${starterName} je spreman za turnirski meč.`,
            'Opponent is starting the match',
            `${starterName} is ready for the tournament match.`
        ),
        data: { round, index, matchIndex: index }
    });
}

const TOURNAMENT_REMINDER_WINDOWS = [
    { key: 'reminder30', beforeMs: 30 * 60 * 1000, minDiffMs: 5 * 60 * 1000, minutes: 30 },
    { key: 'reminder5', beforeMs: 5 * 60 * 1000, minDiffMs: -2 * 60 * 1000, minutes: 5 }
];

const TOURNAMENT_ATTENTION_REMINDER_SLOTS = [
    { key: 'morning', hour: 10, minute: 0 },
    { key: 'evening', hour: 19, minute: 0 }
];
const TOURNAMENT_OVERDUE_MATCH_MS = 24 * 60 * 60 * 1000;

function getTournamentAttentionReminderSlot(now = new Date()) {
    const parts = getTimeZoneParts(now, LEADERBOARD_TIME_ZONE);
    const currentMinutes = (Number(parts.hour) * 60) + Number(parts.minute);
    const activeSlot = TOURNAMENT_ATTENTION_REMINDER_SLOTS
        .filter(slot => currentMinutes >= ((slot.hour * 60) + slot.minute))
        .pop();

    if (!activeSlot) return null;

    const dateKey = `${parts.year}-${padDatePart(parts.month)}-${padDatePart(parts.day)}`;
    return {
        ...activeSlot,
        dateKey,
        reminderKey: `attention_${dateKey}_${activeSlot.key}`
    };
}

function getTournamentAttentionReminderState(match, now) {
    if (!match || tournamentAdjudicationCore.terminal(match) || !match.p1?.id || !match.p2?.id) return null;
    if (match.scheduling && now >= match.scheduling.deadlineAt) return null;

    const scheduledAt = match.timeAccepted ? parseTournamentTimeMs(match.time) : NaN;
    if (Number.isFinite(scheduledAt)) {
        if (now - scheduledAt < TOURNAMENT_OVERDUE_MATCH_MS) return null;
        return { kind: 'overdue', scheduledTime: match.time };
    }

    const pendingTime = match.scheduling && (!match.scheduling.pending || now >= match.scheduling.pending.replyDueAt)
        ? '' : match.proposedTime || '';
    return { kind: pendingTime ? 'proposal_pending' : 'unscheduled', proposedTime: pendingTime };
}

function buildTournamentAttentionReminderPayload(round, index, slot, attentionState) {
    const roundSr = getTournamentRoundLabel(round);
    const roundEn = getTournamentRoundLabel(round, 'en');

    if (attentionState.kind === 'overdue') {
        const timeSr = formatTournamentPushTime(attentionState.scheduledTime);
        const timeEn = formatTournamentPushTime(attentionState.scheduledTime, 'en');
        return {
            category: 'tournament',
            scope: 'tournament',
            type: 'tournament_match_overdue_reminder',
            tag: `tournament_attention_${round}_${index}_${slot.dateKey}_${slot.key}`,
            ...buildLocalizedPushContent(
                'Zakazan turnirski meč čeka odigravanje',
                `${roundSr} je zakazan za ${timeSr}. Prošlo je više od 24 sata - odigrajte meč ili dogovorite novi termin.`,
                'Scheduled tournament match needs to be played',
                `Your ${roundEn.toLowerCase()} was scheduled for ${timeEn}. More than 24 hours have passed - play the match or agree on a new time.`
            ),
            data: {
                round,
                index,
                matchIndex: index,
                reminder: slot.key,
                attention: attentionState.kind,
                time: attentionState.scheduledTime || ''
            }
        };
    }

    const pendingProposal = attentionState.kind === 'proposal_pending';
    return {
        category: 'tournament',
        scope: 'tournament',
        type: 'tournament_schedule_reminder',
        tag: `tournament_attention_${round}_${index}_${slot.dateKey}_${slot.key}`,
        ...buildLocalizedPushContent(
            pendingProposal ? 'Turnirski meč čeka potvrdu termina' : 'Turnirski meč čeka zakazivanje',
            pendingProposal
                ? `${roundSr} ima predložen termin. Otvorite turnir i prihvatite predlog ili zakažite novi termin.`
                : `${roundSr} nema potvrđen termin. Otvorite turnir i dogovorite termin sa protivnikom.`,
            pendingProposal ? 'Tournament match time needs confirmation' : 'Tournament match needs scheduling',
            pendingProposal
                ? `Your ${roundEn.toLowerCase()} has a proposed time. Open the tournament and accept it or schedule a new time.`
                : `Your ${roundEn.toLowerCase()} has no confirmed time. Open the tournament and agree on a time with your opponent.`
        ),
        data: {
            round,
            index,
            matchIndex: index,
            reminder: slot.key,
            attention: attentionState.kind,
            proposedTime: attentionState.proposedTime || ''
        }
    };
}

async function sendTournamentAttentionReminder(match, round, index, slot, now) {
    const attentionState = getTournamentAttentionReminderState(match, now);
    if (!attentionState) return;
    const scheduleRevision = match.scheduling;

    const participantUids = Array.from(new Set(getTournamentMatchParticipantUids(match)));
    if (participantUids.length !== 2) return;

    const existingDeliveries = match.pushRemindersSent?.[slot.reminderKey];
    const deliveredByUid = existingDeliveries && typeof existingDeliveries === 'object' && !Array.isArray(existingDeliveries)
        ? existingDeliveries
        : {};
    const pendingUids = participantUids.filter(uid => !deliveredByUid[uid]);
    if (pendingUids.length === 0) return;

    const activeTokenDocs = await getPushTokenDocsForUids(pendingUids, 'tournament');
    if (scheduleRevision && (match.scheduling !== scheduleRevision || match.winnerId)) return;
    const recipientUids = Array.from(new Set(activeTokenDocs.map(token => String(token.uid || '').trim()).filter(Boolean)));
    if (recipientUids.length === 0) return;

    if (!match.pushRemindersSent || typeof match.pushRemindersSent !== 'object') {
        match.pushRemindersSent = {};
    }
    match.pushRemindersSent[slot.reminderKey] = deliveredByUid;

    // Persist reservations first so a restart cannot create a duplicate notification for the same player and slot.
    const reservationAt = Date.now();
    recipientUids.forEach(uid => {
        deliveredByUid[uid] = reservationAt;
    });
    await saveTournamentToDb();
    if (scheduleRevision && (match.scheduling !== scheduleRevision || match.winnerId || Date.now() >= scheduleRevision.deadlineAt)) return;

    const payload = buildTournamentAttentionReminderPayload(round, index, slot, attentionState);
    const results = await Promise.all(recipientUids.map(async uid => {
        try {
            return { uid, result: await sendPushToUids([uid], payload) };
        } catch (error) {
            return { uid, result: { ok: false, reason: error?.message || 'push_send_failed' } };
        }
    }));

    let changed = false;
    results.forEach(({ uid, result }) => {
        const sent = Math.max(0, toSafeInt(result?.sent, 0));
        if (result?.ok && sent > 0) return;

        if (deliveredByUid[uid] === reservationAt) {
            delete deliveredByUid[uid];
            changed = true;
        }
        if (!result?.ok) {
            console.warn(`⚠️ Dnevni turnirski podsetnik nije poslat (${round}/${index}/${slot.key}/${uid}): ${result?.reason || 'push_send_failed'}`);
        }
    });

    if (changed) await saveTournamentToDb();
}

async function checkUpcomingTournamentMatchReminders(now) {
    if (tournamentState.status !== 'active' || !tournamentState.bracket) return;

    const jobs = [];

    ['qf', 'sf', 'f'].forEach(round => {
        const matches = tournamentState.bracket[round];
        if (!Array.isArray(matches)) return;

        matches.forEach((match, index) => {
            if (!match || tournamentAdjudicationCore.terminal(match) || !match.timeAccepted || !match.time) return;
            if (match.scheduling && now >= match.scheduling.deadlineAt) return;

            const matchTime = parseTournamentTimeMs(match.time);
            if (!Number.isFinite(matchTime)) return;

            const diff = matchTime - now;
            if (diff < -2 * 60 * 1000) return;

            if (!match.pushRemindersSent || typeof match.pushRemindersSent !== 'object') {
                match.pushRemindersSent = {};
            }

            TOURNAMENT_REMINDER_WINDOWS.forEach(windowInfo => {
                if (match.pushRemindersSent[windowInfo.key]) return;
                if (diff > windowInfo.beforeMs) return;
                if (diff <= windowInfo.minDiffMs) return;

                jobs.push({
                    match,
                    round,
                    index,
                    windowInfo,
                    acceptedId: match.scheduling?.accepted?.id,
                    promise: sendPushToUids(getTournamentMatchParticipantUids(match), {
                        category: 'tournament',
                        scope: 'tournament',
                        type: 'tournament_match_reminder',
                        tag: `tournament_reminder_${round}_${index}_${windowInfo.key}`,
                        ...buildLocalizedPushContent(
                            'Podsetnik za turnirski meč',
                            `${getTournamentRoundLabel(round)} počinje za ${windowInfo.minutes} minuta.`,
                            'Tournament match reminder',
                            `${getTournamentRoundLabel(round, 'en')} starts in ${windowInfo.minutes} minutes.`
                        ),
                        data: { round, index, matchIndex: index, time: match.time || '', reminder: windowInfo.key }
                    })
                });
            });
        });
    });

    if (jobs.length === 0) return;

    const results = await Promise.all(jobs.map(async job => {
        try {
            return { ...job, result: await job.promise };
        } catch (error) {
            return { ...job, result: { ok: false, reason: error?.message || 'push_send_failed' } };
        }
    }));

    let changed = false;
    results.forEach(({ match, round, index, windowInfo, acceptedId, result }) => {
        if (acceptedId && match.scheduling?.accepted?.id !== acceptedId) return;
        const sent = Math.max(0, toSafeInt(result?.sent, 0));
        if (result?.ok && sent > 0) {
            match.pushRemindersSent[windowInfo.key] = Date.now();
            changed = true;
            return;
        }

        console.warn(
            `⚠️ Turnirski podsetnik nije označen kao poslat (${round}/${index}/${windowInfo.key}): ${result?.reason || 'sent_0'}, sent=${sent}`
        );
    });

    if (changed) await saveTournamentToDb();
}

async function checkTournamentAttentionReminders(now, slot) {
    if (!slot || tournamentState.status !== 'active' || !tournamentState.bracket) return;

    for (const round of ['qf', 'sf', 'f']) {
        const matches = tournamentState.bracket[round];
        if (!Array.isArray(matches)) continue;

        for (let index = 0; index < matches.length; index += 1) {
            try {
                await sendTournamentAttentionReminder(matches[index], round, index, slot, now);
            } catch (error) {
                console.error(`Greška pri dnevnom turnirskom podsetniku (${round}/${index}/${slot.key}):`, error);
            }
        }
    }
}

let tournamentReminderCheckInProgress = false;
async function checkTournamentMatchReminders() {
    if (tournamentReminderCheckInProgress) return;
    tournamentReminderCheckInProgress = true;

    try {
        if (tournamentState.status !== 'active' || !tournamentState.bracket || tournamentNotificationsCore.isManaged(tournamentState)) return;

        const now = Date.now();
        await checkUpcomingTournamentMatchReminders(now);

        const slot = getTournamentAttentionReminderSlot(new Date(now));
        if (slot) await checkTournamentAttentionReminders(now, slot);
    } finally {
        tournamentReminderCheckInProgress = false;
    }
}

const tournamentReminderInterval = setInterval(() => {
    checkTournamentMatchReminders().catch(err => {
        console.error('Greška pri proveri turnirskih podsetnika:', err);
    });
}, 60 * 1000);
if (tournamentReminderInterval && typeof tournamentReminderInterval.unref === 'function') {
    tournamentReminderInterval.unref();
}

function shuffleTournamentPlayers(players) {
    const shuffled = [...players];
    for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    return shuffled;
}

function ensureTournamentRegistrationBracket(state) {
    if (!state.bracket || typeof state.bracket !== 'object') {
        state.bracket = createEmptyTournamentBracket();
    }

    if (!Array.isArray(state.bracket.qf)) {
        state.bracket.qf = [null, null, null, null];
    } else {
        state.bracket.qf = state.bracket.qf.slice(0, 4);
        while (state.bracket.qf.length < 4) state.bracket.qf.push(null);
    }

    if (!Array.isArray(state.bracket.sf)) state.bracket.sf = [null, null];
    if (!Array.isArray(state.bracket.f)) state.bracket.f = [null];
}

function assignPlayerToRandomTournamentSlot(player, state) {
    ensureTournamentRegistrationBracket(state);

    for (const match of state.bracket.qf) {
        if (!match) continue;
        if ((match.p1 && match.p1.id === player.id) || (match.p2 && match.p2.id === player.id)) {
            return true;
        }
    }

    const emptySlots = [];
    for (let matchIndex = 0; matchIndex < 4; matchIndex++) {
        const match = state.bracket.qf[matchIndex];
        if (!match) {
            emptySlots.push({ matchIndex, position: 'p1' }, { matchIndex, position: 'p2' });
            continue;
        }
        if (!match.p1) emptySlots.push({ matchIndex, position: 'p1' });
        if (!match.p2) emptySlots.push({ matchIndex, position: 'p2' });
    }

    if (emptySlots.length === 0) return false;

    const slot = emptySlots[Math.floor(Math.random() * emptySlots.length)];
    if (!state.bracket.qf[slot.matchIndex]) {
        state.bracket.qf[slot.matchIndex] = createTournamentMatch();
    }
    state.bracket.qf[slot.matchIndex][slot.position] = player;
    return true;
}

function removePlayerFromTournamentBracket(uid, state = tournamentState) {
    if (!uid || !state.bracket) return;

    ['qf', 'sf', 'f'].forEach(round => {
        const matches = state.bracket[round];
        if (!Array.isArray(matches)) return;

        matches.forEach((match, index) => {
            if (!match) return;
            if (match.p1 && match.p1.id === uid) match.p1 = null;
            if (match.p2 && match.p2.id === uid) match.p2 = null;
            if (!match.p1 && !match.p2 && round === 'qf') matches[index] = null;
        });
    });
}

function advanceTournamentBracket(round, index, winnerObj) {
    if (round === 'qf') {
        const sfIndex = Math.floor(index / 2);
        if (!tournamentState.bracket.sf[sfIndex]) {
            tournamentState.bracket.sf[sfIndex] = createTournamentMatch();
        }
        if (index % 2 === 0) tournamentState.bracket.sf[sfIndex].p1 = winnerObj;
        else tournamentState.bracket.sf[sfIndex].p2 = winnerObj;
    }
    else if (round === 'sf') {
        if (!tournamentState.bracket.f[0]) {
            tournamentState.bracket.f[0] = createTournamentMatch();
        }
        if (index % 2 === 0) tournamentState.bracket.f[0].p1 = winnerObj;
        else tournamentState.bracket.f[0].p2 = winnerObj;
    }
    else if (round === 'f') {
        markTournamentFinishedForReset();
    }
    if (tournamentState.schedulingPolicyVersion) openNextTournamentScheduling(round, index);
    saveTournamentToDb();
    scheduleTournamentAutoReset();
    if (ACCOUNT_DELETION_ENABLED) queueMicrotask(() => {
        settleDeletedTournamentParticipants().catch(() => console.error('[Account deletion] Tournament settlement needs retry.'));
    });
}

// ==================================================================
// TURNIR: SERVER-SIDE VALIDACIJA I AUTORIZACIJA
// ==================================================================
const TOURNEY_ADMIN_UIDS = new Set(
    (process.env.TOURNEY_ADMIN_UIDS || process.env.TOURNEY_ADMIN_UID || '')
        .split(',')
        .map(uid => uid.trim())
        .filter(Boolean)
);

const TOURNEY_ROUNDS = new Set(['qf', 'sf', 'f']);

function getVerifiedUid(socket) {
    return (typeof socket.verifiedUid === 'string' && socket.verifiedUid.length >= 20)
        ? socket.verifiedUid
        : null;
}

function rejectTournamentAction(socket, reason = 'err_invalid_room') {
    socket.emit('error_msg', reason);
    return false;
}

function requireTournamentAuth(socket) {
    const uid = getVerifiedUid(socket);
    if (!uid) {
        socket.emit('auth_required', { ok: false, reason: 'firebase_token_required' });
        rejectTournamentAction(socket, 'auth_required');
        return null;
    }
    return uid;
}

function isTournamentAdmin(socket) {
    const uid = getVerifiedUid(socket);
    return Boolean(uid && TOURNEY_ADMIN_UIDS.has(uid));
}

function sanitizeTournamentName(name) {
    let safeName = String(name || '').trim().substring(0, MAX_NAME_LENGTH);
    if (!safeName || sadrziPsovku(safeName)) {
        safeName = "Igrač_" + Math.floor(1000 + Math.random() * 9000);
    }
    return safeName;
}

function sanitizeTournamentPhotoUrl(value) {
    const raw = String(value || '').trim().substring(0, 500);
    if (!raw) return '';

    try {
        const parsed = new URL(raw);
        return ['http:', 'https:'].includes(parsed.protocol) ? parsed.href : '';
    } catch (err) {
        return '';
    }
}

function sanitizeTournamentPi(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return '0';
    return String(Math.max(0, Math.min(999999, Math.round(num))));
}

async function calculateTournamentPi(uid, fallbackPi = 0) {
    if (!MONGO_URI || !uid) return sanitizeTournamentPi(fallbackPi);

    try {
        const user = await UserProfile.findOne({ firebaseUid: uid }).lean();
        if (!user) return sanitizeTournamentPi(fallbackPi);
        return sanitizeTournamentPi(powerIndexCore.calculatePowerIndex(user));
    } catch (err) {
        console.error("Greška pri server-side računanju turnirskog PI:", err);
        return sanitizeTournamentPi(fallbackPi);
    }
}

async function getVerifiedTournamentWins(uid) {
    if (!MONGO_URI || !uid) return 0;
    const stats = await TourneyStats.findOne({ playerId: uid }).select('wins').lean();
    return Math.max(0, toSafeInt(stats?.wins, 0));
}

function getTournamentMatch(round, index) {
    if (!TOURNEY_ROUNDS.has(round)) return null;

    const matchIndex = Number(index);
    if (!Number.isInteger(matchIndex) || matchIndex < 0) return null;

    const matches = tournamentState.bracket && tournamentState.bracket[round];
    if (!Array.isArray(matches) || matchIndex >= matches.length) return null;

    const match = matches[matchIndex];
    if (!match || !match.p1 || !match.p2) return null;
    if (['double_dq', 'void', 'empty'].includes(match.review?.kind)) return null;

    return { match, index: matchIndex };
}

function isTournamentParticipant(match, uid) {
    return Boolean(match && uid && (
        (match.p1 && match.p1.id === uid) ||
        (match.p2 && match.p2.id === uid)
    ));
}

function getTournamentPlayer(match, uid) {
    if (!match || !uid) return null;
    if (match.p1 && match.p1.id === uid) return match.p1;
    if (match.p2 && match.p2.id === uid) return match.p2;
    return null;
}

function getTournamentOpponent(match, uid) {
    if (!match || !uid) return null;
    if (match.p1 && match.p1.id === uid) return match.p2;
    if (match.p2 && match.p2.id === uid) return match.p1;
    return null;
}

function parseTournamentRoomId(roomId) {
    const match = String(roomId || '').match(/^tourney_(qf|sf|f)_(\d+)_/);
    if (!match) return null;
    return { round: match[1], index: Number(match[2]) };
}

function sanitizeTournamentMatchScore(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return null;
    return Math.max(0, Math.min(MAX_SCORE, Math.floor(num)));
}

function resolveTournamentReplayState(match) {
    if (!match) return;
    if (match.rematchRequired) {
        match.rematchResolvedAt = Date.now();
    }
    match.rematchRequired = false;
    delete match.replayReason;
}

function setTournamentMatchResult(match, resultType, p1Score, p2Score, options = {}) {
    if (!match) return false;

    const safeP1Score = sanitizeTournamentMatchScore(p1Score);
    const safeP2Score = sanitizeTournamentMatchScore(p2Score);
    if (safeP1Score === null || safeP2Score === null) return false;

    const isTechnical = resultType === 'technical';
    match.resultType = isTechnical ? 'technical' : 'regular';
    match.p1Score = safeP1Score;
    match.p2Score = safeP2Score;
    match.scoreLabel = `${safeP1Score}-${safeP2Score}${isTechnical ? ' TP' : ''}`;
    match.resultRecordedAt = Date.now();
    resolveTournamentReplayState(match);

    if (isTechnical) {
        match.technicalWinReason = String(options.reason || 'technical').substring(0, 60);
        match.technicalWinAt = Date.now();
    } else {
        delete match.technicalWinReason;
        delete match.technicalWinAt;
    }

    return true;
}

function getTournamentRoomMatchScores(roomId, match) {
    const state = roomState[roomId];
    if (!state || !match || !match.p1 || !match.p2) return null;
    if (!Array.isArray(state.players) || state.players.length < 2) return null;
    if (!Array.isArray(state.allScores) || state.allScores.length < 2) return null;

    const totals = state.allScores.slice(0, 2).map(sheet => calculateCompletedDuelTotal(sheet));
    if (totals.some(score => score === null)) return null;

    const stablePlayerUids = Array.isArray(state.playerUids) ? state.playerUids : [];
    const scoreByUid = new Map();

    state.players.slice(0, 2).forEach((socketId, index) => {
        const participant = getDuelParticipantMeta(socketId, state.playerNames?.[index], stablePlayerUids[index]);
        const uid = String(participant.uid || stablePlayerUids[index] || '').trim();
        if (uid) scoreByUid.set(uid, totals[index]);
    });

    if (!scoreByUid.has(match.p1.id) || !scoreByUid.has(match.p2.id)) return null;

    return {
        p1Score: scoreByUid.get(match.p1.id),
        p2Score: scoreByUid.get(match.p2.id)
    };
}

async function recordTournamentDrawReplay(roomId) {
    if (tournamentState.auditPolicyVersion && roomState[roomId]?.tournamentAuditGame) return settleAuditedTournamentGame(roomState[roomId].tournamentAuditGame);
    const roomInfo = parseTournamentRoomId(roomId);
    if (!roomInfo) return false;

    const matchInfo = getTournamentMatch(roomInfo.round, roomInfo.index);
    if (!matchInfo) return false;

    const { match } = matchInfo;
    if (!match || match.winnerId) return false;
    if (tournamentState.schedulingPolicyVersion && !isCurrentTournamentRoomAttempt(roomId, match)) return false;

    const regularScores = getTournamentRoomMatchScores(roomId, match);
    if (!regularScores || regularScores.p1Score !== regularScores.p2Score) return false;

    const drawMatchId = String(roomState[roomId]?.matchId || '');
    if (!drawMatchId || match.lastDrawMatchId === drawMatchId) return false;

    const scoreLabel = `${regularScores.p1Score}-${regularScores.p2Score}`;
    match.rematchRequired = true;
    match.drawCount = Math.max(0, toSafeInt(match.drawCount)) + 1;
    match.lastDrawScoreLabel = scoreLabel;
    match.lastDrawAt = Date.now();
    match.lastDrawRoomId = roomId;
    match.lastDrawMatchId = drawMatchId;
    if (tournamentState.schedulingPolicyVersion) reopenTournamentScheduling(match, roomInfo.round);

    await saveTournamentToDb();
    if (tournamentState.schedulingPolicyVersion) emitTournamentStateUpdate();
    else io.emit('tourney_state_update', tournamentState);
    return true;
}

function isTournamentDrawRematchAllowed(roomId, state) {
    if (tournamentState.status !== 'active' || !state?.gameFinished) return false;
    const roomInfo = parseTournamentRoomId(roomId);
    const match = roomInfo && getTournamentMatch(roomInfo.round, roomInfo.index)?.match;
    if (!match || match.winnerId || match.rematchRequired !== true || match.lastDrawRoomId !== roomId) return false;
    if (match.lastDrawMatchId && match.lastDrawMatchId !== state.matchId) return false;
    if (tournamentState.schedulingPolicyVersion && (!match.scheduling || Date.now() >= match.scheduling.deadlineAt
        || getTournamentSchedulingRuntime().isLocked(roomInfo.round, roomInfo.index)
        || isTournamentMatchInPlay(roomInfo.round, roomInfo.index))) return false;
    const scores = getTournamentRoomMatchScores(roomId, match);
    return !!scores && scores.p1Score === scores.p2Score;
}

async function recordTournamentNetworkReplay(roomId, reason = 'mutual_disconnect') {
    if (tournamentState.auditPolicyVersion && roomState[roomId]?.tournamentAuditGame) return settleAuditedTournamentGame(roomState[roomId].tournamentAuditGame,
        { allowReplay: true, reason });
    const roomInfo = parseTournamentRoomId(roomId);
    if (!roomInfo) return false;

    const matchInfo = getTournamentMatch(roomInfo.round, roomInfo.index);
    if (!matchInfo) return false;

    const { match } = matchInfo;
    if (!match || match.winnerId) return false;
    if (match.lastNetworkReplayRoomId === roomId) return true;
    if (tournamentState.schedulingPolicyVersion && !isCurrentTournamentRoomAttempt(roomId, match)) return false;

    match.rematchRequired = true;
    match.replayReason = reason;
    match.networkReplayCount = Math.max(0, toSafeInt(match.networkReplayCount, 0)) + 1;
    match.lastNetworkReplayAt = Date.now();
    match.lastNetworkReplayRoomId = roomId;
    if (tournamentState.schedulingPolicyVersion) reopenTournamentScheduling(match, roomInfo.round);

    await saveTournamentToDb();
    if (tournamentState.schedulingPolicyVersion) emitTournamentStateUpdate();
    else io.emit('tourney_state_update', tournamentState);
    return true;
}

async function applyTournamentTechnicalWinner(roomId, winnerUid, reason = 'technical') {
    const roomInfo = parseTournamentRoomId(roomId);
    if (!roomInfo || !winnerUid) return false;

    const matchInfo = getTournamentMatch(roomInfo.round, roomInfo.index);
    if (!matchInfo) return false;

    const { match, index } = matchInfo;
    if (!match || match.winnerId || !isTournamentParticipant(match, winnerUid)) return false;
    if (tournamentState.schedulingPolicyVersion && reason !== 'account_deleted' && !isCurrentTournamentRoomAttempt(roomId, match)) return false;

    if (tournamentState.auditPolicyVersion) {
        const receipt = roomState[roomId]?.tournamentAuditGame || (reason === 'account_deleted'
            ? tournamentAudit.event(tournamentState, roomInfo.round, index, match, 'administrative_resolution',
                roomId, Date.now(), { roomId, matchId: match.scheduling.id }) : null);
        return receipt ? settleAuditedTournamentGame(receipt, { reason, winnerId: winnerUid, expectedType: 'technical' }) : false;
    }

    match.winnerId = winnerUid;
    const p1Score = match.p1.id === winnerUid ? 1 : 0;
    const p2Score = match.p2.id === winnerUid ? 1 : 0;
    setTournamentMatchResult(match, 'technical', p1Score, p2Score, { reason });

    const winnerObj = match.p1.id === winnerUid ? match.p1 : match.p2;
    advanceTournamentBracket(roomInfo.round, index, winnerObj);
    if (tournamentState.schedulingPolicyVersion) emitTournamentStateUpdate();
    else io.emit('tourney_state_update', tournamentState);

    if (roomInfo.round === 'f') {
        try {
            await settleTournamentFinalPrizes(match, winnerObj);
            if (match.prizesAwarded) {
                await recordTournamentChampion(match, winnerObj);
                queueTournamentPush(() => notifyTournamentChampion(match, winnerObj), 'champion_announced', { retry: true });
            }
        } catch (err) {
            console.error("Greška pri tehničkom upisu finala turnira:", err);
        }
    }

    return true;
}

async function applyTournamentCompletedDuelResult(roomId) {
    if (tournamentState.auditPolicyVersion && roomState[roomId]?.tournamentAuditGame) return settleAuditedTournamentGame(roomState[roomId].tournamentAuditGame);
    const roomInfo = parseTournamentRoomId(roomId);
    if (!roomInfo) return false;

    const matchInfo = getTournamentMatch(roomInfo.round, roomInfo.index);
    if (!matchInfo) return false;

    const { match, index } = matchInfo;
    if (!match || match.winnerId) return false;
    if (tournamentState.schedulingPolicyVersion && !isCurrentTournamentRoomAttempt(roomId, match)) return false;

    const regularScores = getTournamentRoomMatchScores(roomId, match);
    if (!regularScores) return false;
    if (regularScores.p1Score === regularScores.p2Score) return false;

    const winnerId = regularScores.p1Score > regularScores.p2Score ? match.p1.id : match.p2.id;
    if (!setTournamentMatchResult(match, 'regular', regularScores.p1Score, regularScores.p2Score)) {
        return false;
    }

    match.lastResolvedGameId = roomState[roomId]?.matchId || '';
    match.winnerId = winnerId;
    const winnerObj = match.p1.id === winnerId ? match.p1 : match.p2;
    advanceTournamentBracket(roomInfo.round, index, winnerObj);
    if (tournamentState.schedulingPolicyVersion) emitTournamentStateUpdate();
    else io.emit('tourney_state_update', tournamentState);

    if (roomInfo.round === 'f') {
        try {
            await settleTournamentFinalPrizes(match, winnerObj);
            if (match.prizesAwarded) {
                await recordTournamentChampion(match, winnerObj);
                queueTournamentPush(() => notifyTournamentChampion(match, winnerObj), 'champion_announced', { retry: true });
            }
        } catch (err) {
            console.error("Greška pri automatskom upisu finala turnira:", err);
        }
    }

    return true;
}

function normalizeTournamentTime(value) {
    const raw = String(value || '').trim().substring(0, 40);
    const parsedTime = parseTournamentTimeMs(raw);
    if (!raw || !Number.isFinite(parsedTime)) return null;

    const now = Date.now();
    const maxFuture = now + (90 * 24 * 60 * 60 * 1000);
    if (parsedTime < now - (60 * 60 * 1000) || parsedTime > maxFuture) return null;

    return new Date(parsedTime).toISOString();
}

function buildProfileSyncPayload(user) {
    const todayKey = getDailyChallengeDayKey();
    const legacyTodayKey = getLegacyDailyDayKey();
    return {
        recipientUid: user.firebaseUid,
        statsAuthoritative: true,
        h2hAuthoritative: true,
        wins: Math.max(0, toSafeInt(user.wins)),
        losses: Math.max(0, toSafeInt(user.losses)),
        games: Math.max(0, toSafeInt(user.games)),
        highscore: Math.max(0, toSafeInt(user.highscore)),
        totalScoreSum: Math.max(0, toSafeInt(user.totalScoreSum)),
        ...walletState(user, MAX_BALANCE),
        undoTokens: Math.max(0, Math.min(MAX_UNDO_TOKENS, toSafeInt(user.undoTokens))),
        currentWinStreak: Math.max(0, toSafeInt(user.currentWinStreak)),
        maxWinStreak: Math.max(0, toSafeInt(user.maxWinStreak)),
        tournamentWins: Math.max(0, toSafeInt(user.tournamentWins)),
        activeSkin: user.activeSkin,
        activeTheme: user.activeTheme,
        activeEffect: user.activeEffect,
        unlockedTrophies: Array.isArray(user.unlockedTrophies) ? user.unlockedTrophies : [],
        unlockedSkins: Array.isArray(user.unlockedSkins) ? user.unlockedSkins : [],
        unlockedEffects: Array.isArray(user.unlockedEffects) ? user.unlockedEffects : [],
        yamb_unlocked: Array.isArray(user.yamb_unlocked) ? user.yamb_unlocked : [],
        unlockedThemes: filterIdsByCategory(user.yamb_unlocked, THEME_UNLOCK_IDS),
        shopDiscounts: normalizeShopDiscounts(user.shopDiscounts),
        shopAdUnlocks: normalizeShopAdUnlocks(user.shopAdUnlocks),
        lastDaily: normalizeDailyKeyForSync(user.lastDaily, todayKey, legacyTodayKey),
        lastDailyRewardClaimed: normalizeDailyKeyForSync(user.lastDailyRewardClaimed, todayKey, legacyTodayKey),
        soundEnabled: coerceBooleanSetting(user.soundEnabled) ?? true,
        vibrationEnabled: coerceBooleanSetting(user.vibrationEnabled) ?? true,
        musicEnabled: coerceBooleanSetting(user.musicEnabled) ?? true,
        musicVolume: normalizeMusicVolume(user.musicVolume, 0.4),
        language: normalizeLanguageSetting(user.language, 'sr'),
        penaltyPoints: Math.max(0, toSafeInt(user.penaltyPoints)),
        h2hStats: normalizeH2HStatsForUser(user.h2hStats || {}, user.firebaseUid, user.playerName),
        leagueData: normalizeUserLeagueDataForCurrentPeriod(user)
    };
}

function buildH2HRecordSummary(h2hStats = {}, selfUid = '', selfName = '') {
    const summary = { wins: 0, losses: 0, draws: 0, games: 0 };
    if (!h2hStats || typeof h2hStats !== 'object') return summary;
    const sourceH2H = (selfUid || selfName)
        ? normalizeH2HStatsForUser(h2hStats, selfUid, selfName)
        : h2hStats;

    Object.values(sourceH2H).forEach(record => {
        if (!record || typeof record !== 'object') return;
        const uid = String(record.uid || '').trim();
        if (uid.startsWith('guest_')) return;
        const name = String(record.name || '').trim();
        if (!name || name === 'undefined' || name === 'null' || name === 'Nepoznat') return;
        if (isGuestH2HName(name)) return;

        const wins = Math.max(0, toSafeInt(record.wins, 0));
        const losses = Math.max(0, toSafeInt(record.losses, 0));
        const draws = Math.max(0, toSafeInt(record.draws, 0));
        summary.wins += wins;
        summary.losses += losses;
        summary.draws += draws;
    });

    summary.games = summary.wins + summary.losses + summary.draws;
    return summary;
}

function emitProfileSync(socket, user, extra = {}) {
    if (!socket || !user) return;
    socket.emit('sync_local_stats', { ...buildProfileSyncPayload(user), ...extra });
}

function emitProfileSyncToUid(uid, user, extra = {}) {
    const socketId = uid ? onlinePlayers[uid] : null;
    if (!socketId || !user) return;
    io.to(socketId).emit('sync_local_stats', { ...buildProfileSyncPayload(user), ...extra });
}

function buildTournamentPrizeNotice(state, match, role, reward) {
    const id = crypto.createHash('sha256').update(JSON.stringify([
        state.registrationCycleId || '', state.tournamentNumber, match.winnerId, match.resultRecordedAt
    ])).digest('hex');
    return { id, matchId: match.resultType === 'regular' ? String(match.lastResolvedGameId || '') : '', role, reward };
}

function emitTournamentPrizeToUid(uid, payload) {
    const socket = io.sockets.sockets.get(onlinePlayers[uid]);
    if (socket && getVerifiedUid(socket) === uid) socket.emit('tourney_prize_awarded', { ...payload, recipientUid: uid });
}

function notifyPlayerMailbox(uid) {
    notifyChatUid(uid, 'player_mailbox_changed', { recipientUid: uid });
    queueRecordPush(mailboxStore.migrate(uid), 'mailbox_history');
}

async function emitPendingTournamentPrizes(socket) {
    const uid = getVerifiedUid(socket);
    if (!uid || !MONGO_URI) return;
    const user = await UserProfile.findOne({ firebaseUid: uid }).select('pendingTournamentPrizes').lean();
    if (socket.connected && getVerifiedUid(socket) === uid && user?.pendingTournamentPrizes?.length) {
        socket.emit('tourney_pending_prizes', { recipientUid: uid, prizes: user.pendingTournamentPrizes });
    }
}

async function applyTournamentPrize(uid, notice) {
    if (!uid) return { ok: false };
    if (!profileWrites.owns(uid)) return profileWrites.run(uid, () => applyTournamentPrize(uid, notice));

    if (!MONGO_URI) {
        emitTournamentPrizeToUid(uid, notice);
        return { ok: true, user: null };
    }

    const previous = await UserProfile.findOne({ firebaseUid: uid }).select('balance pendingDucats tournamentWins lastTournamentPrizeId').lean();
    if (!previous) return { ok: false };
    if (previous.lastTournamentPrizeId === notice.id) return { ok: true, user: previous };
    const user = await UserProfile.findOneAndUpdate({ firebaseUid: uid, lastTournamentPrizeId: { $ne: notice.id } }, {
        $set: { ...walletState(changeDucats(previous, notice.reward, MAX_BALANCE), MAX_BALANCE), lastTournamentPrizeId: notice.id },
        ...(notice.role === 'winner' ? { $inc: { tournamentWins: 1 } } : {}),
        $push: { pendingTournamentPrizes: notice,
            playerMailbox: appendMail(createMail(notice.role === 'winner' ? 'tournament_winner' : 'tournament_finalist',
                { reward: notice.reward }, `tournament:${notice.id}`)) }
    }, { new: true, writeConcern: { w: 'majority' } });
    if (!user) return { ok: false };

    emitProfileSyncToUid(uid, user);
    emitTournamentPrizeToUid(uid, {
        ...notice,
        balance: user.balance,
        tournamentWins: user.tournamentWins
    });
    notifyPlayerMailbox(uid);

    return { ok: true, user };
}

function sanitizeTournamentHistoryText(value, maxLength = 120) {
    return String(value || '').trim().substring(0, maxLength);
}

function sanitizeTournamentHistoryPlayer(player) {
    if (!player || !player.id) return null;
    return {
        id: sanitizeTournamentHistoryText(player.id, 160),
        name: sanitizeTournamentName(player.name || 'Igrac'),
        photoUrl: sanitizeTournamentHistoryText(player.photoUrl || '', 500),
        pi: sanitizeTournamentHistoryText(player.pi || player.powerIndex || '', 20),
        participationRulesVersion: sanitizeTournamentHistoryText(player.participationRulesVersion || '', 40),
        participationRulesAcceptedAt: Number.isFinite(Number(player.participationRulesAcceptedAt))
            ? Math.max(0, Math.floor(Number(player.participationRulesAcceptedAt)))
            : null
    };
}

function sanitizeTournamentHistoryScore(value) {
    if (typeof value !== 'number' && !(typeof value === 'string' && value.trim())) return null;
    const score = Number(value);
    return Number.isFinite(score) ? Math.max(0, Math.floor(score)) : null;
}

function sanitizeTournamentHistoryMatch(match) {
    const kind = match?.review?.kind;
    const hasDecision = ['technical', 'double_dq', 'void', 'bye', 'empty'].includes(kind);
    if (!match || (!match.p1 && !match.p2 && !hasDecision)) return null;
    const resultType = match.resultType === 'technical' ? 'technical' : (match.resultType === 'regular' ? 'regular' : '');
    const drawCount = Number.isFinite(Number(match.drawCount)) ? Math.max(0, Math.floor(Number(match.drawCount))) : 0;
    return {
        p1: sanitizeTournamentHistoryPlayer(match.p1),
        p2: sanitizeTournamentHistoryPlayer(match.p2),
        winnerId: sanitizeTournamentHistoryText(match.winnerId || '', 160),
        resultType,
        scoreLabel: sanitizeTournamentHistoryText(match.scoreLabel || '', 40),
        p1Score: sanitizeTournamentHistoryScore(match.p1Score),
        p2Score: sanitizeTournamentHistoryScore(match.p2Score),
        ...(hasDecision ? { review: { kind } } : {}),
        technicalWinReason: sanitizeTournamentHistoryText(match.technicalWinReason || '', 60),
        drawCount,
        lastDrawScoreLabel: sanitizeTournamentHistoryText(match.lastDrawScoreLabel || '', 40)
    };
}

function sanitizeTournamentHistoryBracket(bracket) {
    const safeRound = (round, size) => {
        const matches = Array.isArray(bracket && bracket[round]) ? bracket[round] : [];
        return Array(size).fill(null).map((_, index) => sanitizeTournamentHistoryMatch(matches[index]));
    };
    return {
        qf: safeRound('qf', 4),
        sf: safeRound('sf', 2),
        f: safeRound('f', 1)
    };
}

async function buildTournamentChampionshipRecord(match, winnerObj) {
    const runnerUpObj = getTournamentOpponent(match, winnerObj.id);
    const wonAt = new Date();
    return {
        tournamentNumber: safeTournamentNumber(tournamentState.tournamentNumber),
        wonAt,
        winnerId: sanitizeTournamentHistoryText(winnerObj.id, 160),
        winnerName: sanitizeTournamentName(winnerObj.name || 'Igrac'),
        winnerPhotoUrl: sanitizeTournamentHistoryText(winnerObj.photoUrl || '', 500),
        runnerUpId: sanitizeTournamentHistoryText(runnerUpObj?.id || '', 160),
        runnerUpName: runnerUpObj?.name ? sanitizeTournamentName(runnerUpObj.name) : '',
        scoreLabel: sanitizeTournamentHistoryText(match.scoreLabel || '', 40),
        resultType: match.resultType === 'technical' ? 'technical' : 'regular',
        bracket: sanitizeTournamentHistoryBracket(tournamentState.bracket)
    };
}

async function awardTournamentFinalPrizes(match, winnerObj) {
    if (!match || !winnerObj || !winnerObj.id) return;

    const runnerUpObj = getTournamentOpponent(match, winnerObj.id);
    if (!match.prizeAwards || typeof match.prizeAwards !== 'object') {
        match.prizeAwards = {};
    }

    if (!match.prizeAwards[winnerObj.id]) {
        const notice = buildTournamentPrizeNotice(tournamentState, match, 'winner', TOURNEY_WINNER_REWARD);
        const prizeResult = await applyTournamentPrize(winnerObj.id, notice);
        if (!prizeResult.ok) throw new Error('winner_prize_not_applied');
        match.prizeAwards[winnerObj.id] = true;
        saveTournamentToDb();
    }

    if (runnerUpObj && runnerUpObj.id && !match.prizeAwards[runnerUpObj.id]) {
        const notice = buildTournamentPrizeNotice(tournamentState, match, 'runnerup', TOURNEY_RUNNER_UP_REWARD);
        const prizeResult = await applyTournamentPrize(runnerUpObj.id, notice);
        if (!prizeResult.ok) throw new Error('runnerup_prize_not_applied');
        match.prizeAwards[runnerUpObj.id] = true;
        saveTournamentToDb();
    }

    match.prizesAwarded = Boolean(
        match.prizeAwards[winnerObj.id] &&
        (!runnerUpObj || !runnerUpObj.id || match.prizeAwards[runnerUpObj.id])
    );
}

async function settleTournamentFinalPrizes(match, winnerObj) {
    if (tournamentState.auditPolicyVersion) return settleAuditedTournamentFinal();
    if (!match || !winnerObj || match.prizesAwarded || match.prizeAwardInProgress) return;

    match.prizeAwardInProgress = true;
    try {
        await awardTournamentFinalPrizes(match, winnerObj);
    } finally {
        delete match.prizeAwardInProgress;
        saveTournamentToDb();
    }
}

async function recordTournamentChampion(match, winnerObj) {
    if (tournamentState.auditPolicyVersion) return;
    if (!match || !winnerObj || match.statsRecordInProgress) return;
    if (match.statsRecorded && MONGO_URI) {
        await publishMailboxChampion(tournamentChampionNotice({ tournamentNumber: safeTournamentNumber(tournamentState.tournamentNumber),
            tournamentCycleId: tournamentState.registrationCycleId, winnerId: winnerObj.id, winnerName: winnerObj.name,
            wonAt: match.resultRecordedAt || tournamentState.finishedAt }));
        return;
    }

    if (!MONGO_URI) {
        match.statsRecorded = true;
        saveTournamentToDb();
        return;
    }

    match.statsRecordInProgress = true;

    try {
        const championshipRecord = await buildTournamentChampionshipRecord(match, winnerObj);
        await TourneyStats.findOneAndUpdate(
            { playerId: winnerObj.id },
            {
                $set: {
                    playerName: winnerObj.name,
                    photoUrl: winnerObj.photoUrl || '',
                    lastWinDate: championshipRecord.wonAt
                },
                $inc: { wins: 1 },
                $push: {
                    championships: {
                        $each: [championshipRecord],
                        $position: 0
                    }
                }
            },
            { upsert: true, new: true }
        );

        match.statsRecorded = true;

        await publishMailboxChampion(tournamentChampionNotice({ ...championshipRecord, wonAt: match.resultRecordedAt || tournamentState.finishedAt, tournamentCycleId: tournamentState.registrationCycleId }));

        const stats = await buildTourneyStatsPayload();
        io.emit('tourney_stats_data', stats);
    } finally {
        delete match.statsRecordInProgress;
        saveTournamentToDb();
    }
}

function hasChampionshipRecordForFinal(championships, record) {
    if (!record || !Array.isArray(championships)) return false;
    return championships.some(item => {
        if (!item || typeof item !== 'object') return false;
        const itemNumber = Number(item.tournamentNumber);
        const recordNumber = Number(record.tournamentNumber);
        if (Number.isFinite(itemNumber) && Number.isFinite(recordNumber)) {
            return Math.floor(itemNumber) === Math.floor(recordNumber);
        }
        return item.winnerId === record.winnerId &&
            item.runnerUpId === record.runnerUpId &&
            String(item.scoreLabel || '') === String(record.scoreLabel || '');
    });
}

function buildCurrentFinishedChampionshipFallback(statsItem) {
    const finalMatch = tournamentState?.bracket?.f?.[0];
    if (tournamentState.status !== 'finished' || !finalMatch?.winnerId || !statsItem?.playerId) return null;
    if (finalMatch.winnerId !== statsItem.playerId) return null;

    const winnerObj = finalMatch.p1?.id === finalMatch.winnerId ? finalMatch.p1 : finalMatch.p2;
    if (!winnerObj) return null;

    const runnerUpObj = getTournamentOpponent(finalMatch, winnerObj.id);
    const tournamentNumber = safeTournamentNumber(tournamentState.tournamentNumber);
    return {
        tournamentNumber,
        wonAt: statsItem.lastWinDate || new Date(),
        winnerId: sanitizeTournamentHistoryText(winnerObj.id, 160),
        winnerName: sanitizeTournamentName(winnerObj.name || statsItem.playerName || 'Igrac'),
        winnerPhotoUrl: sanitizeTournamentHistoryText(winnerObj.photoUrl || statsItem.photoUrl || '', 500),
        runnerUpId: sanitizeTournamentHistoryText(runnerUpObj?.id || '', 160),
        runnerUpName: runnerUpObj?.name ? sanitizeTournamentName(runnerUpObj.name) : '',
        scoreLabel: sanitizeTournamentHistoryText(finalMatch.scoreLabel || '', 40),
        resultType: finalMatch.resultType === 'technical' ? 'technical' : 'regular',
        bracket: sanitizeTournamentHistoryBracket(tournamentState.bracket),
        currentStateFallback: true
    };
}

function getCurrentFinishedChampionStatsFallback() {
    const finalMatch = tournamentState?.bracket?.f?.[0];
    if (tournamentState.status !== 'finished' || !finalMatch?.winnerId) return null;

    const winnerObj = finalMatch.p1?.id === finalMatch.winnerId ? finalMatch.p1 : finalMatch.p2;
    if (!winnerObj?.id) return null;

    const statsItem = {
        playerId: winnerObj.id,
        playerName: winnerObj.name || 'Igrac',
        photoUrl: winnerObj.photoUrl || '',
        wins: 1,
        lastWinDate: tournamentState.finishedAt || finalMatch.resultRecordedAt || Date.now(),
        championships: []
    };
    const fallbackRecord = buildCurrentFinishedChampionshipFallback(statsItem);
    if (fallbackRecord) statsItem.championships = [fallbackRecord];
    return statsItem;
}

async function persistCurrentFinishedTournamentHistoryIfNeeded() {
    if (!MONGO_URI || tournamentState.status !== 'finished') return;
    if (tournamentState.auditPolicyVersion) return settleAuditedTournamentFinal();

    const finalMatch = tournamentState?.bracket?.f?.[0];
    if (!finalMatch?.winnerId) return;

    const winnerObj = finalMatch.p1?.id === finalMatch.winnerId ? finalMatch.p1 : finalMatch.p2;
    if (!winnerObj?.id) return;

    let statsItem = await TourneyStats.findOne({ playerId: winnerObj.id }).lean();
    if (!statsItem) {
        statsItem = {
            playerId: winnerObj.id,
            playerName: winnerObj.name || 'Igrac',
            photoUrl: winnerObj.photoUrl || '',
            wins: 1,
            lastWinDate: tournamentState.finishedAt || finalMatch.resultRecordedAt || Date.now(),
            championships: []
        };
    }

    const fallbackRecord = buildCurrentFinishedChampionshipFallback(statsItem);
    if (!fallbackRecord) return;

    const existingChampionships = Array.isArray(statsItem.championships) ? statsItem.championships : [];
    if (hasChampionshipRecordForFinal(existingChampionships, fallbackRecord)) return;

    await TourneyStats.findOneAndUpdate(
        { playerId: winnerObj.id },
        {
            $set: {
                playerName: winnerObj.name || statsItem.playerName || 'Igrac',
                photoUrl: winnerObj.photoUrl || statsItem.photoUrl || '',
                lastWinDate: fallbackRecord.wonAt
            },
            $max: { wins: 1 },
            $push: {
                championships: {
                    $each: [fallbackRecord],
                    $position: 0
                }
            }
        },
        { upsert: true, new: true }
    );
}

async function buildTourneyStatsPayload() {
    const stats = await TourneyStats.find().sort({ wins: -1, lastWinDate: -1 }).lean();
    const currentChampionFallback = getCurrentFinishedChampionStatsFallback();
    if (currentChampionFallback && !stats.some(item => item.playerId === currentChampionFallback.playerId)) {
        const storedCurrentChampion = await TourneyStats.findOne({ playerId: currentChampionFallback.playerId }).lean();
        stats.push(storedCurrentChampion || currentChampionFallback);
    }

    const ids = stats.map(item => item.playerId).filter(Boolean);
    const users = ids.length
        ? await UserProfile.find({ firebaseUid: { $in: ids } }).select('firebaseUid playerName photoUrl').lean()
        : [];
    const usersByUid = new Map(users.map(user => [user.firebaseUid, user]));

    return stats.map(item => {
        const user = usersByUid.get(item.playerId) || {};
        const championships = Array.isArray(item.championships)
            ? item.championships.filter(history => history && typeof history === 'object')
            : [];
        const payload = {
            ...item,
            playerName: item.playerName || user.playerName || 'Igrac',
            photoUrl: item.photoUrl || user.photoUrl || '',
            championships
        };

        const currentFallback = buildCurrentFinishedChampionshipFallback(payload);
        if (currentFallback && !hasChampionshipRecordForFinal(championships, currentFallback)) {
            payload.championships = [currentFallback, ...championships];
            payload.photoUrl = payload.photoUrl || currentFallback.winnerPhotoUrl || '';
        }

        return payload;
    });
}

// ==================================================================
// LOGIKA ZA PRAVILNO BROJANJE ONLINE IGRAČA
// ==================================================================
const activeConnections = new Map();

const YAMB_MONITOR_TOKEN = String(process.env.YAMB_MONITOR_TOKEN || '').trim();
const monitorRuntimeMetrics = {
    dayKey: '',
    disconnectsToday: 0
};
const MONITOR_THEMES = new Set(['dark', 'light', 'medium', 'winter', 'neon', 'amethyst', 'easter', 'desert', 'moon', 'severna']);
const MONITOR_ROOMS = new Set(['daily', 'leaderboard', 'statistics', 'settings', 'rules', 'treasury', 'tournament', 'solo', 'hotseat', 'opponent', 'invite', 'globalChat', 'onlinePlayers', 'economy']);

function normalizeMonitorTheme(value) {
    const theme = String(value || '').trim().toLowerCase();
    return MONITOR_THEMES.has(theme) ? theme : 'dark';
}

function monitorActivityId(uid) {
    const secret = String(process.env.MONITOR_ACTIVITY_HASH_SECRET || YAMB_MONITOR_TOKEN || 'yamb-monitor-activity').trim();
    return crypto.createHash('sha256').update(`${secret}\u0000${String(uid || '')}`).digest('hex');
}

function touchMonitorActivity(uid, theme = 'dark') {
    if (!MONGO_URI || !uid) return;
    const now = new Date();
    const dayKey = getBelgradeDayKey(now);
    const anonId = monitorActivityId(uid);
    const safeTheme = normalizeMonitorTheme(theme);
    ServerMonitorActivity.updateOne(
        { anonId },
        { $set: { lastSeenAt: now, lastDayKey: dayKey, updatedAt: now } },
        { upsert: true }
    ).catch(error => console.warn('Monitor aktivnost nije sačuvana:', error.message));
    ServerMonitorDailyActivity.updateOne(
        { dayKey, anonId },
        { $set: { lastSeenAt: now, theme: safeTheme }, $setOnInsert: { firstSeenAt: now } },
        { upsert: true }
    ).catch(error => console.warn('Monitor dnevna aktivnost nije sačuvana:', error.message));
}

function updateMonitorDaily(delta = {}, extra = {}) {
    if (!MONGO_URI) return;
    const dayKey = resetMonitorRuntimeDayIfNeeded();
    const inc = {};
    Object.entries(delta).forEach(([key, value]) => {
        const safe = Number(value);
        if (Number.isFinite(safe) && safe !== 0) inc[key] = safe;
    });
    const update = { $set: { updatedAt: new Date(), ...extra } };
    if (Object.keys(inc).length > 0) update.$inc = inc;
    ServerMonitorDaily.updateOne({ dayKey }, update, { upsert: true })
        .catch(error => console.warn('Monitor dnevne metrike nisu sačuvane:', error.message));
}

function recordMonitorWait(startedAt) {
    const elapsed = Math.max(0, Math.min(60 * 60 * 1000, Date.now() - Number(startedAt || Date.now())));
    updateMonitorDaily({ matchmakingWaitTotalMs: elapsed, matchmakingWaitSamples: 1 });
}

function recordMonitorRoomVisit(socket, roomId) {
    const room = String(roomId || '');
    if (!MONITOR_ROOMS.has(room)) return;
    const now = Date.now();
    if (socket.monitorLastRoomVisit === room && now - Number(socket.monitorLastRoomVisitAt || 0) < 15000) return;
    socket.monitorLastRoomVisit = room;
    socket.monitorLastRoomVisitAt = now;
    touchMonitorActivity(getVerifiedUid(socket), socket.activeTheme);
    updateMonitorDaily({ [`roomVisits.${room}`]: 1 });
}

function recordMonitorAdOutcome(outcome) {
    if (outcome === 'success') updateMonitorDaily({ adRewardsGranted: 1 });
    if (outcome === 'error') updateMonitorDaily({ adRewardErrors: 1 });
}

function getBelgradeDateParts(date = new Date()) {
    const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Europe/Belgrade',
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit',
        hourCycle: 'h23'
    }).formatToParts(date).reduce((result, part) => {
        if (part.type !== 'literal') result[part.type] = Number(part.value);
        return result;
    }, {});
    return parts;
}

function getBelgradeDayKey(date = new Date()) {
    const parts = getBelgradeDateParts(date);
    return `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
}

function getBelgradeTimeZoneOffset(date) {
    const parts = getBelgradeDateParts(date);
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) - date.getTime();
}

function getBelgradeDayRange(date = new Date()) {
    const parts = getBelgradeDateParts(date);
    const currentMidnightUtc = Date.UTC(parts.year, parts.month - 1, parts.day);
    const nextMidnightUtc = currentMidnightUtc + (24 * 60 * 60 * 1000);
    // Ponoć koristi pomeraj pre DST prelaza (koji je u Beogradu kasnije tokom noći).
    const start = new Date(currentMidnightUtc - getBelgradeTimeZoneOffset(new Date(currentMidnightUtc)));
    const end = new Date(nextMidnightUtc - getBelgradeTimeZoneOffset(new Date(nextMidnightUtc)));
    return { start, end };
}

function resetMonitorRuntimeDayIfNeeded() {
    const dayKey = getBelgradeDayKey();
    if (monitorRuntimeMetrics.dayKey === dayKey) return dayKey;
    monitorRuntimeMetrics.dayKey = dayKey;
    monitorRuntimeMetrics.disconnectsToday = 0;
    return dayKey;
}

function getOnlineThemeUsage() {
    const activeUsers = new Map();
    io.sockets.sockets.forEach((clientSocket, id) => {
        if (!clientSocket.playerName) return;
        const key = getPublicPlayerUid(clientSocket, id) || id;
        activeUsers.set(key, normalizeMonitorTheme(clientSocket.activeTheme));
    });
    const counts = {};
    activeUsers.forEach(theme => { counts[theme] = (counts[theme] || 0) + 1; });
    const total = activeUsers.size;
    return Object.entries(counts)
        .map(([theme, count]) => ({ theme, count, percent: total ? Math.round((count / total) * 100) : 0 }))
        .sort((a, b) => b.count - a.count || a.theme.localeCompare(b.theme));
}

function getUniqueOnlinePlayersCount() {
    const uniqueKeys = new Set();
    io.sockets.sockets.forEach((clientSocket, id) => {
        if (!clientSocket.playerName) return;
        uniqueKeys.add(getPublicPlayerUid(clientSocket, id) || id);
    });
    return uniqueKeys.size;
}

function getRealtimeMonitorSnapshot() {
    const activeStates = Object.values(roomState).filter(state => state && !state.gameFinished && Array.isArray(state.players));
    const playersInGame = new Set();
    activeStates.forEach(state => state.players.forEach(socketId => playersInGame.add(socketId)));
    const waitingPrivate = Object.values(privateRooms).filter(room => room && room.p1 && !room.p2).length;
    return {
        online: getUniqueOnlinePlayersCount(),
        playersInGame: playersInGame.size,
        activeDuels: activeStates.length,
        waitingForOpponent: (waitingPlayer ? 1 : 0) + waitingPrivate,
        disconnectsToday: monitorRuntimeMetrics.disconnectsToday
    };
}

function isMonitorRequestAuthorized(req) {
    if (!YAMB_MONITOR_TOKEN) return false;
    const received = String(req.get('x-yamb-monitor-token') || '');
    if (!received || received.length !== YAMB_MONITOR_TOKEN.length) return false;
    return crypto.timingSafeEqual(Buffer.from(received), Buffer.from(YAMB_MONITOR_TOKEN));
}

function updateDailyMonitorPeak(onlineCount) {
    if (!MONGO_URI || !Number.isFinite(onlineCount)) return;
    const dayKey = resetMonitorRuntimeDayIfNeeded();
    ServerMonitorDaily.updateOne(
        { dayKey },
        { $max: { peakOnline: Math.max(0, onlineCount) }, $set: { updatedAt: new Date() } },
        { upsert: true }
    ).catch(error => console.warn('Monitor peak nije sačuvan:', error.message));
}

function getDisconnectIncidentKey(item = {}) {
    const eventId = String(item.eventId || 'unknown');
    const matchRef = String(item.matchId || item.roomId || eventId);
    if (item.outcome === 'mutual_disconnect') return `mutual:${matchRef}`;
    const lifecycleEpisodeId = String(item.clientLifecycleEpisodeId || '');
    if (lifecycleEpisodeId) {
        return `lifecycle:${matchRef}:${String(item.playerName || 'unknown')}:${lifecycleEpisodeId}`;
    }
    return `event:${eventId}`;
}

require('./lib/monitor-report').mountMonitorReport(app, {
    isAuthorized: isMonitorRequestAuthorized,
    hasToken: Boolean(YAMB_MONITOR_TOKEN),
    hasDatabase: Boolean(MONGO_URI),
    getBelgradeDayKey,
    getBelgradeDayRange,
    ServerMonitorDaily,
    ServerMonitorDailyActivity,
    MatchResult,
    AdMobRewardVerification,
    normalizeMonitorTheme
});

app.get('/api/monitor/status', async (req, res) => {
    if (!isMonitorRequestAuthorized(req)) {
        return res.status(YAMB_MONITOR_TOKEN ? 401 : 503).json({ ok: false, reason: YAMB_MONITOR_TOKEN ? 'unauthorized' : 'monitor_not_configured' });
    }

    resetMonitorRuntimeDayIfNeeded();
    const realtime = getRealtimeMonitorSnapshot();
    const { start, end } = getBelgradeDayRange();
    const dayKey = monitorRuntimeMetrics.dayKey;
    try {
        const now = new Date();
        const since24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);
        const disconnectWindowStart = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
        const currentLeague = getServerQuarterInfo();
        const sevenDayKeys = Array.from({ length: 7 }, (_, index) => getBelgradeDayKey(new Date(now.getTime() - index * 24 * 60 * 60 * 1000)));
        const [modeRows, dailyRecord, recentDaily, activeToday, activeLast24h, dailyThemeRows, leaguePlayers, adGrantedToday, adPendingToday, recentDisconnects, disconnectOutcomeRows] = await Promise.all([
            MONGO_URI ? MatchResult.aggregate([
                { $match: { finishedAt: { $gte: start, $lt: end } } },
                { $group: { _id: '$mode', count: { $sum: 1 } } }
            ]) : Promise.resolve([]),
            MONGO_URI ? ServerMonitorDaily.findOne({ dayKey }).lean() : Promise.resolve(null),
            MONGO_URI ? ServerMonitorDaily.find({ dayKey: { $in: sevenDayKeys } }).lean() : Promise.resolve([]),
            MONGO_URI ? ServerMonitorDailyActivity.countDocuments({ dayKey }) : Promise.resolve(null),
            MONGO_URI ? ServerMonitorActivity.countDocuments({ lastSeenAt: { $gte: since24h } }) : Promise.resolve(null),
            MONGO_URI ? ServerMonitorDailyActivity.aggregate([
                { $match: { dayKey } },
                { $group: { _id: '$theme', count: { $sum: 1 } } }
            ]) : Promise.resolve([]),
            MONGO_URI ? LeagueScore.distinct('playerId', { year: currentLeague.year, quarter: currentLeague.quarter }).then(rows => rows.length) : Promise.resolve(null),
            MONGO_URI ? AdMobRewardVerification.countDocuments({ claimedAt: { $gte: start, $lt: end } }) : Promise.resolve(null),
            MONGO_URI ? AdMobRewardVerification.countDocuments({ receivedAt: { $gte: start, $lt: end }, claimedAt: null }) : Promise.resolve(null),
            MONGO_URI ? DisconnectDiagnostic.find({ occurredAt: { $gte: disconnectWindowStart } })
                .sort({ occurredAt: -1 })
                .limit(20)
                .lean() : Promise.resolve([]),
            MONGO_URI ? DisconnectDiagnostic.aggregate([
                { $match: { occurredAt: { $gte: disconnectWindowStart } } },
                { $sort: { occurredAt: -1 } },
                { $project: {
                    outcome: 1,
                    reconnectDurationMs: 1,
                    incidentKey: {
                        $switch: {
                            branches: [
                                {
                                    case: { $eq: ['$outcome', 'mutual_disconnect'] },
                                    then: { $concat: ['mutual:', { $cond: [
                                        { $ne: [{ $ifNull: ['$matchId', ''] }, ''] },
                                        '$matchId',
                                        { $cond: [
                                            { $ne: [{ $ifNull: ['$roomId', ''] }, ''] },
                                            '$roomId',
                                            '$eventId'
                                        ] }
                                    ] }] }
                                },
                                {
                                    case: { $ne: [{ $ifNull: ['$clientLifecycleEpisodeId', ''] }, ''] },
                                    then: { $concat: [
                                        'lifecycle:',
                                        { $cond: [
                                            { $ne: [{ $ifNull: ['$matchId', ''] }, ''] },
                                            '$matchId',
                                            { $cond: [
                                                { $ne: [{ $ifNull: ['$roomId', ''] }, ''] },
                                                '$roomId',
                                                '$eventId'
                                            ] }
                                        ] }, ':',
                                        { $ifNull: ['$playerName', 'unknown'] }, ':',
                                        '$clientLifecycleEpisodeId'
                                    ] }
                                }
                            ],
                            default: { $concat: ['event:', '$eventId'] }
                        }
                    }
                } },
                { $group: {
                    _id: '$incidentKey',
                    outcome: { $first: '$outcome' },
                    reconnectDurationMs: { $max: '$reconnectDurationMs' }
                } },
                { $group: {
                    _id: '$outcome',
                    count: { $sum: 1 },
                    recoveredCount: { $sum: { $cond: [{ $eq: ['$outcome', 'recovered'] }, 1, 0] } },
                    recoveredDurationTotalMs: { $sum: { $cond: [
                        { $eq: ['$outcome', 'recovered'] },
                        { $ifNull: ['$reconnectDurationMs', 0] },
                        0
                    ] } }
                } }
            ]) : Promise.resolve([])
        ]);
        const completedByMode = { solo: 0, hotseat: 0, random: 0, friend: 0 };
        const recentDisconnectMatchIds = [...new Set(recentDisconnects.map(item => String(item.matchId || '')).filter(Boolean))];
        const recentDisconnectMatchResults = MONGO_URI && recentDisconnectMatchIds.length
            ? await MatchResult.find({ matchId: { $in: recentDisconnectMatchIds } })
                .select('matchId resultType reason finishedAt')
                .lean()
            : [];
        const disconnectMatchResultById = new Map(
            recentDisconnectMatchResults.map(item => [String(item.matchId || ''), item])
        );
        const disconnectDiagnosticSummary = {
            periodDays: 7,
            total: 0,
            pending: 0,
            recovered: 0,
            technicalResult: 0,
            endedWithoutPenalty: 0,
            mutualDisconnect: 0,
            averageRecoveryMs: null
        };
        let recoveredDurationTotalMs = 0;
        let recoveredDurationSamples = 0;
        disconnectOutcomeRows.forEach(row => {
            const count = Math.max(0, Number(row?.count) || 0);
            disconnectDiagnosticSummary.total += count;
            if (row?._id === 'pending') disconnectDiagnosticSummary.pending += count;
            else if (row?._id === 'recovered') disconnectDiagnosticSummary.recovered += count;
            else if (row?._id === 'technical_result') disconnectDiagnosticSummary.technicalResult += count;
            else if (row?._id === 'ended_without_penalty') disconnectDiagnosticSummary.endedWithoutPenalty += count;
            else if (row?._id === 'mutual_disconnect') disconnectDiagnosticSummary.mutualDisconnect += count;
            recoveredDurationTotalMs += Math.max(0, Number(row?.recoveredDurationTotalMs) || 0);
            recoveredDurationSamples += Math.max(0, Number(row?.recoveredCount) || 0);
        });
        if (recoveredDurationSamples) {
            disconnectDiagnosticSummary.averageRecoveryMs = Math.round(recoveredDurationTotalMs / recoveredDurationSamples);
        }
        modeRows.forEach(row => {
            const mode = String(row?._id || '');
            const count = Math.max(0, Number(row?.count) || 0);
            if (mode === 'solo') completedByMode.solo += count;
            else if (mode === 'hotseat') completedByMode.hotseat += count;
            else if (mode === 'random') completedByMode.random += count;
            else if (['friend_invite', 'challenge'].includes(mode)) completedByMode.friend += count;
        });
        const completedToday = modeRows.reduce((sum, row) => sum + Math.max(0, Number(row?.count) || 0), 0);
        const roomVisits = Object.entries(dailyRecord?.roomVisits || {})
            .map(([room, visits]) => ({ room, visits: Math.max(0, Number(visits) || 0) }))
            .sort((a, b) => b.visits - a.visits || a.room.localeCompare(b.room))
            .slice(0, 5);
        const waitSamples = Math.max(0, Number(dailyRecord?.matchmakingWaitSamples) || 0);
        const waitTotal = Math.max(0, Number(dailyRecord?.matchmakingWaitTotalMs) || 0);
        const peakOnlineLast7Days = recentDaily.reduce((peak, row) => Math.max(peak, Number(row?.peakOnline) || 0), realtime.online);
        const dailyThemeTotal = dailyThemeRows.reduce((sum, row) => sum + Math.max(0, Number(row?.count) || 0), 0);
        const themeUsageToday = dailyThemeRows
            .map(row => ({
                theme: normalizeMonitorTheme(row?._id),
                count: Math.max(0, Number(row?.count) || 0),
                percent: dailyThemeTotal ? Math.round((Math.max(0, Number(row?.count) || 0) / dailyThemeTotal) * 100) : 0
            }))
            .sort((a, b) => b.count - a.count || a.theme.localeCompare(b.theme));
        res.set('Cache-Control', 'no-store');
        res.json({
            ok: true,
            generatedAt: new Date().toISOString(),
            dayKey,
            metrics: {
                ...realtime,
                disconnectsToday: Math.max(realtime.disconnectsToday, Number(dailyRecord?.disconnectsToday) || 0),
                completedToday,
                completedByMode,
                averageMatchmakingWaitSeconds: waitSamples ? Math.round(waitTotal / waitSamples / 1000) : null,
                peakOnlineToday: Math.max(realtime.online, Number(dailyRecord?.peakOnline) || 0),
                peakOnlineLast7Days,
                activePlayersToday: activeToday,
                activePlayersLast24h: activeLast24h,
                themeUsageToday,
                themeUsageOnline: getOnlineThemeUsage(),
                topRoomsToday: roomVisits,
                tournament: {
                    status: tournamentState.status,
                    registrations: Array.isArray(tournamentState.players) ? tournamentState.players.length : 0,
                    capacity: 8
                },
                quarterlyLeague: {
                    year: currentLeague.year,
                    quarter: currentLeague.quarter,
                    participants: leaguePlayers
                },
                rewardedVideo: {
                    status: ADMOB_REWARDED_AD_UNIT_ID ? 'ready' : 'unavailable',
                    grantedToday: adGrantedToday,
                    pendingVerificationToday: adPendingToday,
                    errorsToday: Math.max(0, Number(dailyRecord?.adRewardErrors) || 0)
                },
                disconnectDiagnosticSummary,
                disconnectDiagnostics: recentDisconnects.map((item) => ({
                    eventId: item.eventId,
                    incidentKey: getDisconnectIncidentKey(item),
                    occurredAt: item.occurredAt,
                    resolvedAt: item.resolvedAt,
                    roomId: item.roomId,
                    mode: item.mode,
                    matchId: item.matchId,
                    playerName: item.playerName,
                    opponentName: item.opponentName,
                    trigger: item.trigger,
                    socketReason: item.socketReason,
                    reasonClass: item.reasonClass,
                    transport: item.transport,
                    graceMs: item.graceMs,
                    outcome: item.outcome,
                    reconnectDurationMs: item.reconnectDurationMs,
                    clientOnlineAtDisconnect: item.clientOnlineAtDisconnect,
                    clientConnectionType: item.clientConnectionType,
                    clientDisconnectReason: item.clientDisconnectReason,
                    clientReconnectTransport: item.clientReconnectTransport,
                    clientLifecycleSource: item.clientLifecycleSource,
                    clientLifecycleEpisodeId: item.clientLifecycleEpisodeId,
                    clientLifecycleSeq: item.clientLifecycleSeq,
                    clientNativeConfirmed: item.clientNativeConfirmed,
                    clientNativeActive: item.clientNativeActive,
                    clientVisibilityState: item.clientVisibilityState,
                    subsequentSocketReason: item.subsequentSocketReason,
                    socketDisconnectedAt: item.socketDisconnectedAt,
                    resolutionReason: item.resolutionReason,
                    winnerConnectedAtResolution: item.winnerConnectedAtResolution,
                    reconnectTurnKey: item.reconnectTurnKey,
                    reconnectBudgetMs: item.reconnectBudgetMs,
                    reconnectBudgetUsedMsAtStart: item.reconnectBudgetUsedMsAtStart,
                    reconnectBudgetRemainingMsAtStart: item.reconnectBudgetRemainingMsAtStart,
                    matchResultType: disconnectMatchResultById.get(String(item.matchId || ''))?.resultType || '',
                    matchResultReason: disconnectMatchResultById.get(String(item.matchId || ''))?.reason || '',
                    matchFinishedAt: disconnectMatchResultById.get(String(item.matchId || ''))?.finishedAt || null,
                    matchStartedAt: item.matchStartedAt,
                    matchAgeMs: item.matchAgeMs,
                    moveCount: item.moveCount
                }))
            }
        });
    } catch (error) {
        console.error('Monitor status greška:', error);
        res.status(503).json({ ok: false, reason: 'metrics_unavailable' });
    }
});

function updateOnlineCount() {
    const onlineCount = getUniqueOnlinePlayersCount();
    updateDailyMonitorPeak(onlineCount);
    io.emit('users_count', onlineCount);
    notifyOnlinePlayersStatusChanged();
}

function hasForegroundEvidenceForBackgroundGhost(ghost, data = {}) {
    if (!ghost || ghost.source !== 'app_backgrounded') return true;
    if (ghost.nativeConfirmed === true || ghost.clientSnapshot?.nativeActive === false) {
        return data.nativeVerified === true && data.nativeActive === true;
    }
    return data.visibilityState === 'visible' && data.nativeActive !== false;
}

function lifecycleResumeMatchesGhost(ghost, socket, uid, roomId, data = {}) {
    if (!ghost || ghost.roomId !== roomId) return true;
    const previousEpisode = String(ghost.clientSnapshot?.lifecycleEpisodeId || '');
    const incomingEpisode = String(data.lifecycleEpisodeId || '');
    const previousSeq = Math.max(0, toSafeInt(ghost.clientSnapshot?.lifecycleSeq, 0));
    const incomingSeq = Math.max(0, toSafeInt(data.lifecycleSeq, 0));
    const sameEpisode = !previousEpisode || !incomingEpisode || previousEpisode === incomingEpisode;
    const validOrder = !previousSeq || !incomingSeq || incomingSeq >= previousSeq;
    if (sameEpisode && validOrder) return true;

    // A relaunched WebView has a new lifecycle sequence. Only the current,
    // Firebase-verified replacement socket for this room may cross that boundary.
    const state = roomState[roomId];
    return !!(ghost.oldSocketId !== socket.id && uid &&
        onlinePlayers[uid] === socket.id && getSocketUid(socket.id) === uid &&
        getParticipantIndexForSocketOrUid(state, socket.id, uid) !== -1 &&
        hasForegroundEvidenceForBackgroundGhost(ghost, data));
}

function bindVerifiedPlayerSocket(socket, playerId) {
    if (typeof playerId !== 'string' || playerId.length < 20) return false;

    const stariSocketId = onlinePlayers[playerId];
    let restoredRoomId = null;
    const reconnectGhost = ghostSessions[playerId];
    const reconnectExpired = !!(
        reconnectGhost &&
        Date.now() >= toSafeInt(reconnectGhost.deadlineAt, Number.MAX_SAFE_INTEGER)
    );
    // Socket authentication can finish while a native app is still on Home.
    // Keep its background grace until an explicit foreground signal arrives.
    const backgroundGracePending = !!(reconnectGhost &&
        reconnectGhost.source === 'app_backgrounded' && !reconnectExpired);
    if (reconnectExpired) reconnectGhost.deadlineExpiredAt = reconnectGhost.deadlineExpiredAt || Date.now();

    if (stariSocketId && stariSocketId !== socket.id) {
        const aktivnaSoba = playerRooms[stariSocketId];

        if (aktivnaSoba && !backgroundGracePending &&
            !(reconnectExpired && reconnectGhost.roomId === aktivnaSoba)) {
            console.log(`♻️ ORPHAN DETEKTOVAN: Prebacujem sobu ${aktivnaSoba} sa starog ${stariSocketId} na novi ${socket.id}`);

            socket.join(aktivnaSoba);
            playerRooms[socket.id] = aktivnaSoba;
            delete playerRooms[stariSocketId];

            if (roomState[aktivnaSoba]) {
                const players = roomState[aktivnaSoba].players;
                const idx = players.indexOf(stariSocketId);
                if (idx !== -1) {
                    players[idx] = socket.id;
                    if (!Array.isArray(roomState[aktivnaSoba].playerUids)) roomState[aktivnaSoba].playerUids = [];
                    roomState[aktivnaSoba].playerUids[idx] = playerId;
                }
            }
            // A fast transport replacement can beat the old socket disconnect
            // handler. Reattach the room, but do not announce a recovery unless
            // the opponent was actually told about this grace episode.
            if (reconnectGhost?.roomId === aktivnaSoba) {
                io.to(aktivnaSoba).emit('opponent_connection_restored', { roomId: aktivnaSoba, restoredUid: playerId });
            }
            restoredRoomId = aktivnaSoba;
            rememberRoomPresence(aktivnaSoba, socket);
        }

        const oldSocket = io.sockets.sockets.get(stariSocketId);
        if (oldSocket) {
            oldSocket.disconnect(true);
        }
    }

    const ghost = reconnectGhost;
    if (ghost && reconnectExpired) {
        socket.emit('force_cancel_online', { roomId: ghost.roomId, reason: 'disconnect_grace_expired' });
    } else if (ghost && !backgroundGracePending) {
        if (ghost.oldSocketId !== socket.id && playerRooms[socket.id] !== ghost.roomId) {
            socket.join(ghost.roomId);
            playerRooms[socket.id] = ghost.roomId;

            if (roomState[ghost.roomId]) {
                const players = roomState[ghost.roomId].players;
                const idx = players.indexOf(ghost.oldSocketId);
                if (idx !== -1) {
                    players[idx] = socket.id;
                    if (!Array.isArray(roomState[ghost.roomId].playerUids)) roomState[ghost.roomId].playerUids = [];
                    roomState[ghost.roomId].playerUids[idx] = playerId;
                }
            }
            io.to(ghost.roomId).emit('opponent_connection_restored', { roomId: ghost.roomId, restoredUid: playerId });
            delete playerRooms[ghost.oldSocketId];
        }
        restoredRoomId = ghost.roomId;
        rememberRoomPresence(ghost.roomId, socket);
        if (ghost.diagnosticEventId) {
            socket.pendingDisconnectDiagnosticEventId = ghost.diagnosticEventId;
            resolveDisconnectDiagnostic(ghost.diagnosticEventId, {
                outcome: 'recovered',
                reconnectDurationMs: Math.max(0, Date.now() - toSafeInt(ghost.startedAt, Date.now())),
                clientReconnectTransport: getSocketTransport(socket)
            });
        }
        clearDisconnectGraceForUid(playerId, ghost.roomId);
    } else if (!ghost && disconnectTimers[playerId]) {
        clearDisconnectGraceForUid(playerId);
    }

    socket.verifiedUid = playerId;
    socket.playerId = playerId;
    onlinePlayers[playerId] = socket.id;
    registeredSockets[socket.id] = playerId;
    if (restoredRoomId && roomState[restoredRoomId] && !roomState[restoredRoomId].gameFinished) {
        socket.pendingOnlineRoomResume = restoredRoomId;
    }
    return true;
}

function getChallengeKey(challengerId, targetId) {
    if (!challengerId || !targetId) return null;
    return `${challengerId}:${targetId}`;
}

function clearPendingChallenge(key) {
    const challenge = key ? pendingChallenges[key] : null;
    if (!challenge) return null;
    if (challenge.timeoutId) clearTimeout(challenge.timeoutId);
    delete pendingChallenges[key];
    return challenge;
}

function findPendingChallenge(challengerId, targetId) {
    const directKey = getChallengeKey(challengerId, targetId);
    if (directKey && pendingChallenges[directKey]) {
        return { key: directKey, challenge: pendingChallenges[directKey] };
    }

    for (const key in pendingChallenges) {
        const challenge = pendingChallenges[key];
        if (challenge && challenge.challengerId === challengerId && challenge.targetId === targetId) {
            return { key, challenge };
        }
    }

    return null;
}

function findPendingChallengeById(challengeId) {
    if (!challengeId || !pendingChallenges[challengeId]) return null;
    return { key: challengeId, challenge: pendingChallenges[challengeId] };
}

function challengeMatchesResponder(challenge, challengerId, targetId, targetUid = '') {
    if (!challenge || challenge.challengerId !== challengerId) return false;
    if (challenge.targetId === targetId) return true;
    return !!(targetUid && challenge.targetUid && challenge.targetUid === targetUid);
}

function findPendingChallengeForResponse(challengerId, targetId, challengeId = '') {
    const targetUid = getSocketUid(targetId);
    const byId = findPendingChallengeById(challengeId);
    if (byId && challengeMatchesResponder(byId.challenge, challengerId, targetId, targetUid)) {
        return byId;
    }

    const direct = findPendingChallenge(challengerId, targetId);
    if (direct) return direct;
    if (!targetUid) return null;

    for (const key in pendingChallenges) {
        const challenge = pendingChallenges[key];
        if (challengeMatchesResponder(challenge, challengerId, targetId, targetUid)) {
            return { key, challenge };
        }
    }

    return null;
}

function getRoomInviteKey(hostId, targetId, roomId) {
    if (!hostId || !targetId || !roomId) return null;
    return `${hostId}:${targetId}:${roomId}`;
}

function clearPendingRoomInvite(key) {
    const invite = key ? pendingRoomInvites[key] : null;
    if (!invite) return null;
    if (invite.timeoutId) clearTimeout(invite.timeoutId);
    delete pendingRoomInvites[key];
    return invite;
}

function roomInviteMatchesResponder(invite, hostId, targetId, targetUid = '', roomId = '') {
    if (!invite) return false;
    if (hostId && invite.hostId !== hostId) return false;
    if (roomId && invite.roomId !== roomId) return false;
    if (invite.targetId === targetId) return true;
    return !!(targetUid && invite.targetUid && invite.targetUid === targetUid);
}

function findPendingRoomInviteForResponse(hostId, targetId, roomId = '', inviteId = '') {
    const targetUid = getSocketUid(targetId);
    const byId = inviteId && pendingRoomInvites[inviteId]
        ? { key: inviteId, invite: pendingRoomInvites[inviteId] }
        : null;
    if (byId && roomInviteMatchesResponder(byId.invite, hostId, targetId, targetUid, roomId)) {
        return byId;
    }

    const directKey = getRoomInviteKey(hostId, targetId, roomId);
    if (directKey && pendingRoomInvites[directKey]) {
        return { key: directKey, invite: pendingRoomInvites[directKey] };
    }

    for (const key of Object.keys(pendingRoomInvites)) {
        const invite = pendingRoomInvites[key];
        if (roomInviteMatchesResponder(invite, hostId, targetId, targetUid, roomId)) {
            return { key, invite };
        }
    }

    return null;
}

function clearPendingRoomInvitesForSocket(socketId) {
    for (const key of Object.keys(pendingRoomInvites)) {
        const invite = pendingRoomInvites[key];
        if (invite && (invite.hostId === socketId || invite.targetId === socketId)) {
            clearPendingRoomInvite(key);
        }
    }
}

function expirePendingRoomInvite(key) {
    const invite = clearPendingRoomInvite(key);
    if (!invite) return;

    io.to(invite.hostId).emit('room_invite_expired', {
        roomId: invite.roomId,
        targetName: invite.targetName || 'Igrač'
    });
}

function clearPendingTournamentDuelInvite(key) {
    const invite = key ? pendingTournamentDuelInvites[key] : null;
    if (!invite) return null;
    if (invite.timeoutId) clearTimeout(invite.timeoutId);
    delete pendingTournamentDuelInvites[key];
    return invite;
}

function findPendingTournamentDuelInvite(starterSocketId, targetSocketId, round, index) {
    for (const key of Object.keys(pendingTournamentDuelInvites)) {
        const invite = pendingTournamentDuelInvites[key];
        if (!invite) continue;
        if (invite.starterSocketId === starterSocketId &&
            invite.targetSocketId === targetSocketId &&
            invite.round === round &&
            invite.index === index) {
            return { key, invite };
        }
    }
    return null;
}

function expirePendingTournamentDuelInvite(key) {
    const invite = clearPendingTournamentDuelInvite(key);
    if (!invite) return;
    if (tournamentState.auditPolicyVersion) observeTournamentInvite(invite, 'invite_expired', null);

    io.to(invite.starterSocketId).emit('tourney_duel_expired', {
        matchRoomId: invite.matchRoomId,
        opponentName: invite.targetName || 'Igrač'
    });
    io.to(invite.targetSocketId).emit('tourney_duel_expired', {
        matchRoomId: invite.matchRoomId,
        opponentName: invite.starterName || 'Igrač',
        silent: true
    });
}

function clearPendingTournamentDuelInvitesForSocket(socketId) {
    for (const key of Object.keys(pendingTournamentDuelInvites)) {
        const invite = pendingTournamentDuelInvites[key];
        if (!invite || (invite.starterSocketId !== socketId && invite.targetSocketId !== socketId)) continue;
        clearPendingTournamentDuelInvite(key);
        if (tournamentState.auditPolicyVersion) observeTournamentInvite(invite, 'invite_disconnected',
            invite.starterSocketId === socketId ? invite.starterUid : invite.targetUid);

        const otherSocketId = invite.starterSocketId === socketId ? invite.targetSocketId : invite.starterSocketId;
        io.to(otherSocketId).emit('tourney_duel_expired', {
            matchRoomId: invite.matchRoomId,
            opponentName: invite.starterSocketId === socketId ? invite.starterName : invite.targetName
        });
    }
}

function expirePendingChallenge(key, reason = 'timeout') {
    const challenge = clearPendingChallenge(key);
    if (!challenge) return;

    const payload = {
        reason,
        message: 'Istekao je rok za odgovor na duel izazov. Nema pobede ni kazne.'
    };

    io.to(challenge.targetId).emit('challenge_expired', payload);
    io.to(challenge.challengerId).emit('challenge_expired', payload);
}

function getActiveOnlineRoomForSocket(socketId) {
    if (!socketId) return null;

    const directRoom = playerRooms[socketId];
    if (directRoom && !String(directRoom).startsWith('local_')) {
        const state = roomState[directRoom];
        if (state) {
            if (!state.gameFinished && Array.isArray(state.players) && state.players.includes(socketId)) {
                return directRoom;
            }

            if (!state.gameFinished) delete playerRooms[socketId];
            if (state.gameFinished) return null;
        }

        if (privateRooms[directRoom]) {
            return directRoom;
        }

        delete playerRooms[socketId];
    }

    for (const [roomId, state] of Object.entries(roomState)) {
        if (state && !state.gameFinished && Array.isArray(state.players) && state.players.includes(socketId)) {
            return roomId;
        }
    }

    return null;
}

function getSocketUid(socketId) {
    if (!socketId) return '';
    const clientSocket = io.sockets.sockets.get(socketId);
    return registeredSockets[socketId] || clientSocket?.verifiedUid || clientSocket?.playerId || '';
}

function getActiveOnlineRoomForUid(uid) {
    if (!uid) return null;

    const currentSocketId = onlinePlayers[uid];
    const currentRoom = getActiveOnlineRoomForSocket(currentSocketId);
    if (currentRoom) return currentRoom;

    const ghost = ghostSessions[uid];
    if (ghost && ghost.roomId) {
        const ghostState = roomState[ghost.roomId];
        if (ghostState && !ghostState.gameFinished) return ghost.roomId;
    }

    for (const [roomId, state] of Object.entries(roomState)) {
        if (!state || state.gameFinished || !Array.isArray(state.players)) continue;

        if (Array.isArray(state.playerUids) && state.playerUids.includes(uid)) {
            return roomId;
        }

        if (state.players.some(playerSocketId => getSocketUid(playerSocketId) === uid)) {
            return roomId;
        }
    }

    for (const [roomId, room] of Object.entries(privateRooms)) {
        const participants = [room?.p1, room?.p2].filter(Boolean);
        if (participants.some(player => player.uid === uid || getSocketUid(player.id) === uid)) {
            return roomId;
        }
    }

    return null;
}

function getActiveOnlineRoomForPlayer(socketId, uid = '') {
    return getActiveOnlineRoomForSocket(socketId) || getActiveOnlineRoomForUid(uid);
}

function isLocalRoomId(roomId) {
    return !!roomId && String(roomId).startsWith('local_');
}

function isSpectatableLocalRoom(roomId, socketId = '', uid = '') {
    if (!isLocalRoomId(roomId)) return false;

    const roomClients = io.sockets.adapter.rooms.get(roomId);
    if (!roomClients) return false;

    for (const clientId of roomClients) {
        const clientSocket = io.sockets.sockets.get(clientId);
        if (!clientSocket || clientSocket.isSpectator) continue;

        if (socketId && clientId === socketId) return true;
        if (uid && getSocketUid(clientId) === uid) return true;
        if (!socketId && !uid) return true;
    }

    return false;
}

function releaseLocalRoomForSocket(socketOrId) {
    const socketId = typeof socketOrId === 'string' ? socketOrId : socketOrId?.id;
    if (!socketId) return false;

    const roomId = playerRooms[socketId];
    if (!isLocalRoomId(roomId)) return false;

    const clientSocket = typeof socketOrId === 'string'
        ? io.sockets.sockets.get(socketId)
        : socketOrId;

    if (clientSocket) {
        clientSocket.leave(roomId);
        if (clientSocket.spectatingRoom === roomId) {
            clientSocket.isSpectator = false;
            clientSocket.spectatingRoom = null;
        }
    }

    if (playerRooms[socketId] === roomId) delete playerRooms[socketId];
    delete gameStartTimes[socketId];
    delete gameCarriedDurations[socketId];
    updateRoomSpectators(roomId);
    return true;
}

function getLiveLocalRoomForSocket(socketId, uid = '') {
    const candidateSocketIds = new Set();
    if (socketId) candidateSocketIds.add(socketId);
    if (uid && onlinePlayers[uid]) candidateSocketIds.add(onlinePlayers[uid]);

    for (const candidateSocketId of candidateSocketIds) {
        const directRoom = playerRooms[candidateSocketId];
        if (isSpectatableLocalRoom(directRoom, candidateSocketId, uid)) return directRoom;

        const joinedRooms = io.sockets.adapter.sids.get(candidateSocketId);
        if (!joinedRooms) continue;

        for (const roomId of joinedRooms) {
            if (roomId === candidateSocketId) continue;
            if (isSpectatableLocalRoom(roomId, candidateSocketId, uid)) return roomId;
        }
    }

    return null;
}

function makeBusyState(reason, roomId = null) {
    return { busy: true, reason, roomId };
}

function getWaitingBusyState(socketId, uid = '', options = {}) {
    if (!waitingPlayer) return null;
    if (options.ignoreWaitingSocketId && waitingPlayer.id === options.ignoreWaitingSocketId) return null;
    if (options.ignoreWaitingUid && waitingPlayer.uid && waitingPlayer.uid === options.ignoreWaitingUid) return null;

    if (waitingPlayer.id === socketId) return makeBusyState('waiting_matchmaking');
    if (uid && waitingPlayer.uid && waitingPlayer.uid === uid) return makeBusyState('waiting_matchmaking');
    return null;
}

function leaveWaitingMatchmakingForPlayer(socketId, uid = '') {
    if (!getWaitingBusyState(socketId, uid)) return false;
    waitingPlayer = null;
    notifyOnlinePlayersStatusChanged();
    return true;
}

function isWaitingPrivateRoomParticipant(roomId, socketId = '', uid = '') {
    const room = roomId ? privateRooms[roomId] : null;
    if (!room || room.p2) return false;

    const host = room.p1;
    if (!host) return false;
    if (socketId && host.id === socketId) return true;
    return !!(uid && (host.uid === uid || getSocketUid(host.id) === uid));
}

function getClientBusyState(socketId) {
    if (!socketId) return null;
    const clientSocket = io.sockets.sockets.get(socketId);
    if (clientSocket && clientSocket.clientBusyForInvites) {
        return makeBusyState(clientSocket.clientBusyReason || 'client_busy');
    }
    return null;
}

function getActiveGameStateForSocket(socketId, uid = '', options = {}) {
    if (!socketId) return null;

    const directRoom = playerRooms[socketId];
    if (directRoom) {
        if (isLocalRoomId(directRoom)) {
            if (isSpectatableLocalRoom(directRoom, socketId, uid)) {
                return makeBusyState('local_game', directRoom);
            }

            releaseLocalRoomForSocket(socketId);
        } else {
            const state = roomState[directRoom];
            if (state) {
                if (!state.gameFinished && Array.isArray(state.players) && state.players.includes(socketId)) {
                    return makeBusyState('online_game', directRoom);
                }

                if (state.gameFinished) {
                    return getWaitingBusyState(socketId, uid, options)
                        || (options.ignoreClientBusy ? null : getClientBusyState(socketId));
                }
            }

            if (privateRooms[directRoom]) {
                if (options.ignoreWaitingPrivateRoom && isWaitingPrivateRoomParticipant(directRoom, socketId, uid)) {
                    return null;
                }
                return makeBusyState('private_room', directRoom);
            }

            if (!state) delete playerRooms[socketId];
        }
    }

    for (const [roomId, state] of Object.entries(roomState)) {
        if (state && !state.gameFinished && Array.isArray(state.players) && state.players.includes(socketId)) {
            return makeBusyState('online_game', roomId);
        }
    }

    for (const [roomId, room] of Object.entries(privateRooms)) {
        const participants = [room?.p1, room?.p2].filter(Boolean);
        if (participants.some(player => player.id === socketId)) {
            if (options.ignoreWaitingPrivateRoom && isWaitingPrivateRoomParticipant(roomId, socketId, uid)) {
                continue;
            }
            return makeBusyState('private_room', roomId);
        }
    }

    return getWaitingBusyState(socketId, uid, options) || (options.ignoreClientBusy ? null : getClientBusyState(socketId));
}

function getActiveGameStateForUid(uid = '', options = {}) {
    if (!uid) return null;

    const currentSocketId = onlinePlayers[uid];
    const currentSocketState = getActiveGameStateForSocket(currentSocketId, uid, options);
    if (currentSocketState) return currentSocketState;

    const ghost = ghostSessions[uid];
    if (ghost && ghost.roomId && !isLocalRoomId(ghost.roomId)) {
        const ghostState = roomState[ghost.roomId];
        if (ghostState && !ghostState.gameFinished) return makeBusyState('online_reconnect', ghost.roomId);
    }

    for (const [roomId, state] of Object.entries(roomState)) {
        if (!state || state.gameFinished || !Array.isArray(state.players)) continue;

        if (Array.isArray(state.playerUids) && state.playerUids.includes(uid)) {
            return makeBusyState('online_game', roomId);
        }

        if (state.players.some(playerSocketId => getSocketUid(playerSocketId) === uid)) {
            return makeBusyState('online_game', roomId);
        }
    }

    for (const [roomId, room] of Object.entries(privateRooms)) {
        const participants = [room?.p1, room?.p2].filter(Boolean);
        if (participants.some(player => player.uid === uid || getSocketUid(player.id) === uid)) {
            if (options.ignoreWaitingPrivateRoom && isWaitingPrivateRoomParticipant(roomId, '', uid)) {
                continue;
            }
            return makeBusyState('private_room', roomId);
        }
    }

    return getWaitingBusyState('', uid, options);
}

function getPlayerBusyState(socketId, uid = '', options = {}) {
    return getActiveGameStateForSocket(socketId, uid, options) || getActiveGameStateForUid(uid, options);
}

function isPlayerBusyForInvite(socketId, uid = '', options = {}) {
    return !!getPlayerBusyState(socketId, uid, options);
}

function emitPlayerBusy(socket, ack = null) {
    const payload = { ok: false, reason: 'err_player_busy' };
    if (typeof ack === 'function') ack(payload);
    else if (socket) socket.emit('error_msg', 'err_player_busy');
    return payload;
}

function reattachSocketToRoomByUid(socket, roomId, options = {}) {
    if (!socket) return false;
    const state = roomState[roomId];
    const uid = getSocketUid(socket.id);
    if (!state || state.gameFinished || !uid || !Array.isArray(state.players)) return false;
    const reconnectGhost = ghostSessions[uid];
    if (reconnectGhost?.roomId === roomId &&
        Date.now() >= toSafeInt(reconnectGhost.deadlineAt, Number.MAX_SAFE_INTEGER)) {
        reconnectGhost.deadlineExpiredAt = reconnectGhost.deadlineExpiredAt || Date.now();
        socket.emit('force_cancel_online', { roomId, reason: 'disconnect_grace_expired' });
        return false;
    }
    if (reconnectGhost?.roomId === roomId &&
        reconnectGhost.source === 'app_backgrounded' &&
        options.confirmedForeground !== true) return false;

    let playerIndex = Array.isArray(state.playerUids) ? state.playerUids.indexOf(uid) : -1;
    if (playerIndex === -1) {
        playerIndex = state.players.findIndex(playerSocketId => getSocketUid(playerSocketId) === uid);
    }
    if (playerIndex === -1) return false;

    const oldSocketId = state.players[playerIndex];
    state.players[playerIndex] = socket.id;
    if (!Array.isArray(state.playerUids)) state.playerUids = [];
    state.playerUids[playerIndex] = uid;

    socket.join(roomId);
    playerRooms[socket.id] = roomId;
    if (oldSocketId && oldSocketId !== socket.id && playerRooms[oldSocketId] === roomId) {
        delete playerRooms[oldSocketId];
    }
    if (oldSocketId && oldSocketId !== socket.id) {
        const oldSocket = io.sockets.sockets.get(oldSocketId);
        if (oldSocket) oldSocket.leave(roomId);
    }

    if (reconnectGhost?.diagnosticEventId) {
        socket.pendingDisconnectDiagnosticEventId = reconnectGhost.diagnosticEventId;
    }
    rememberRoomPresence(roomId, socket);
    clearDisconnectGraceForUid(uid, roomId);

    console.log(`♻️ SYNC REATTACH: Vratio sam ${socket.id} u sobu ${roomId} preko UID-a.`);
    io.to(roomId).emit('opponent_connection_restored', { roomId, restoredUid: uid });
    return true;
}

function getParticipantIndexForSocketOrUid(state, socketId, uid = '') {
    if (!state || !Array.isArray(state.players)) return -1;

    const directIndex = socketId ? state.players.indexOf(socketId) : -1;
    if (directIndex !== -1) return directIndex;

    if (uid && Array.isArray(state.playerUids)) {
        const uidIndex = state.playerUids.indexOf(uid);
        if (uidIndex !== -1) return uidIndex;
    }

    if (uid) {
        return state.players.findIndex(playerSocketId => getSocketUid(playerSocketId) === uid);
    }

    return -1;
}

function isActiveOnlineRoom(roomId) {
    if (!roomId || isLocalRoomId(roomId)) return false;
    const state = roomState[roomId];
    return !!(state && !state.gameFinished && Array.isArray(state.players));
}

function isSocketJoinedAsActivePlayer(socketId, roomId) {
    if (!socketId || !isActiveOnlineRoom(roomId)) return false;

    const roomClients = io.sockets.adapter.rooms.get(roomId);
    if (!roomClients || !roomClients.has(socketId)) return false;

    const clientSocket = io.sockets.sockets.get(socketId);
    return !!(clientSocket && !clientSocket.isSpectator);
}

function isPlayerInLiveOnlineRoom(roomId, socketId, uid = '') {
    if (!isActiveOnlineRoom(roomId)) return false;

    const state = roomState[roomId];
    if (getParticipantIndexForSocketOrUid(state, socketId, uid) !== -1) return true;

    return isSocketJoinedAsActivePlayer(socketId, roomId);
}

function getLiveOnlineRoomFromSocketMembership(socketId, uid = '') {
    if (!socketId) return null;

    const joinedRooms = io.sockets.adapter.sids.get(socketId);
    if (!joinedRooms) return null;

    for (const roomId of joinedRooms) {
        if (roomId === socketId) continue;
        if (isPlayerInLiveOnlineRoom(roomId, socketId, uid)) {
            return roomId;
        }
    }

    return null;
}

function refreshOnlineRoomMembership(socket, roomId) {
    if (!socket || !roomId || isLocalRoomId(roomId)) return false;

    const state = roomState[roomId];
    const uid = getSocketUid(socket.id);
    const playerIndex = getParticipantIndexForSocketOrUid(state, socket.id, uid);
    if (!state || state.gameFinished || playerIndex === -1) return false;

    const oldSocketId = state.players[playerIndex];
    state.players[playerIndex] = socket.id;

    if (!Array.isArray(state.playerUids)) state.playerUids = [];
    if (uid) state.playerUids[playerIndex] = uid;

    socket.join(roomId);
    playerRooms[socket.id] = roomId;

    if (oldSocketId && oldSocketId !== socket.id && playerRooms[oldSocketId] === roomId) {
        delete playerRooms[oldSocketId];
    }

    notifyOnlinePlayersStatusChanged();
    return true;
}

function getLiveOnlineRoomForSocket(socketId, uid = '') {
    if (!socketId && !uid) return null;

    const directRoom = socketId ? playerRooms[socketId] : null;
    if (isPlayerInLiveOnlineRoom(directRoom, socketId, uid)) return directRoom;

    const membershipRoom = getLiveOnlineRoomFromSocketMembership(socketId, uid);
    if (membershipRoom) return membershipRoom;

    for (const [roomId, state] of Object.entries(roomState)) {
        if (!state || state.gameFinished || isLocalRoomId(roomId)) continue;
        if (isPlayerInLiveOnlineRoom(roomId, socketId, uid)) {
            return roomId;
        }
    }

    return null;
}

function getPublicPlayerUid(clientSocket, socketId) {
    return clientSocket?.playerId || registeredSockets[socketId] || clientSocket?.verifiedUid || '';
}

function buildOnlinePlayerPresence(clientSocket, socketId, myFriends = []) {
    if (!clientSocket || !clientSocket.playerName) return null;

    const playerUid = getPublicPlayerUid(clientSocket, socketId);
    const busyState = getPlayerBusyState(socketId, playerUid);
    const liveRoomId = getLiveOnlineRoomForSocket(socketId, playerUid);
    const localRoomId = getLiveLocalRoomForSocket(socketId, playerUid);
    const fallbackRoomId = busyState?.roomId;
    const fallbackRoomState = fallbackRoomId ? roomState[fallbackRoomId] : null;
    const spectatableRoomId = liveRoomId || localRoomId || (
        fallbackRoomState && !fallbackRoomState.gameFinished && !isLocalRoomId(fallbackRoomId)
            ? fallbackRoomId
            : null
    );

    return {
        socketId,
        name: clientSocket.playerName,
        photoUrl: clientSocket.photoUrl || '',
        uid: playerUid,
        roomId: spectatableRoomId || fallbackRoomId || '',
        isPlaying: !!spectatableRoomId,
        isTournamentMatch: isActiveOnlineRoom(spectatableRoomId) && isTournamentRoomId(spectatableRoomId),
        canSpectate: !!spectatableRoomId,
        isBusy: !!busyState,
        isFriend: Array.isArray(myFriends) && myFriends.includes(playerUid),
        status: spectatableRoomId ? 'playing' : (busyState ? 'busy' : 'idle')
    };
}

function getOnlinePresenceRank(player) {
    if (!player) return -1;

    const stateRank = player.isPlaying ? 3 : (player.isBusy ? 2 : 1);
    const currentSocketRank = player.uid && onlinePlayers[player.uid] === player.socketId ? 1 : 0;
    return stateRank * 10 + currentSocketRank;
}

function shouldUseOnlinePresence(existing, candidate) {
    if (!candidate) return false;
    if (!existing) return true;

    const candidateRank = getOnlinePresenceRank(candidate);
    const existingRank = getOnlinePresenceRank(existing);
    if (candidateRank !== existingRank) return candidateRank > existingRank;

    if (!existing.photoUrl && candidate.photoUrl) return true;
    return false;
}

function notifyOnlinePlayersStatusChanged() {
    io.emit('online_players_status_changed');
}

function emitAuthoritativeRoomState(socket, roomId, myIndex = null) {
    const state = roomState[roomId];
    if (!socket || !state || state.gameFinished) return false;

    const playerNamesToSync = state.playerNames || state.players.map(id => {
        const pSocket = io.sockets.sockets.get(id);
        return pSocket && pSocket.playerName ? pSocket.playerName : "Igrač";
    });

    const syncNow = Date.now();
    socket.emit('sync_state_response', {
        roomId: roomId,
        matchId: state.matchId,
        boardPending: !!state.boardGate,
        myIndex: Number.isInteger(myIndex) ? myIndex : state.players.indexOf(socket.id),
        players: playerNamesToSync,
        allScores: state.allScores || createEmptyScores(),
        currentPlayerIdx: state.turnIndex,
        brojBacanja: state.brojBacanja || 0,
        kockiceVals: state.kockiceVals || [0,0,0,0,0,0],
        zadrzane: state.zadrzane || [false,false,false,false,false,false],
        najavaAktivna: state.najavaAktivna || false,
        najavljenoPolje: state.najavljenoPolje || null,
        turnStartTime: state.turnStartTime || syncNow,
        turnTimeLimitMs: state.turnClientTimeLimitMs || TURN_TIME_LIMIT,
        turnTimerPaused: hasActiveDisconnectGraceForRoom(roomId),
        disconnectGraceRemainingMs: getRoomDisconnectGraceRemainingMs(roomId),
        serverNow: syncNow
    });
    return true;
}

function flushPendingOnlineRoomResume(socket) {
    const roomId = socket?.pendingOnlineRoomResume;
    if (!roomId) return false;

    delete socket.pendingOnlineRoomResume;
    const state = roomState[roomId];
    if (!state || state.gameFinished) return false;

    socket.emit('online_room_resume_available', { roomId });
    return true;
}

function clearChallengesForSocket(socketId) {
    for (const key of Object.keys(pendingChallenges)) {
        const challenge = pendingChallenges[key];
        if (challenge && (challenge.challengerId === socketId || challenge.targetId === socketId)) {
            clearPendingChallenge(key);
        }
    }
}

function clearPendingChallengesBetweenSockets(socketA, socketB) {
    for (const key of Object.keys(pendingChallenges)) {
        const challenge = pendingChallenges[key];
        if (!challenge) continue;

        const samePair = (
            (challenge.challengerId === socketA && challenge.targetId === socketB) ||
            (challenge.challengerId === socketB && challenge.targetId === socketA)
        );

        if (samePair) clearPendingChallenge(key);
    }
}

function clearPendingChallengesBetweenPlayers(socketA, uidA, socketB, uidB) {
    for (const key of Object.keys(pendingChallenges)) {
        const challenge = pendingChallenges[key];
        if (!challenge) continue;

        const sameSocketPair = (
            (challenge.challengerId === socketA && challenge.targetId === socketB) ||
            (challenge.challengerId === socketB && challenge.targetId === socketA)
        );
        const sameUidPair = uidA && uidB && (
            (challenge.challengerUid === uidA && challenge.targetUid === uidB) ||
            (challenge.challengerUid === uidB && challenge.targetUid === uidA)
        );

        if (sameSocketPair || sameUidPair) clearPendingChallenge(key);
    }
}

function getActivePendingChallengeBetweenSockets(socketA, socketB) {
    const candidates = [
        findPendingChallenge(socketA, socketB),
        findPendingChallenge(socketB, socketA)
    ];

    for (const pending of candidates) {
        if (!pending || !pending.challenge) continue;

        if (Date.now() > pending.challenge.expiresAt) {
            clearPendingChallenge(pending.key);
            continue;
        }

        return pending;
    }

    return null;
}

function getActivePendingChallengeBetweenPlayers(socketA, uidA, socketB, uidB) {
    const socketPending = getActivePendingChallengeBetweenSockets(socketA, socketB);
    if (socketPending) return socketPending;
    if (!uidA || !uidB) return null;

    for (const key of Object.keys(pendingChallenges)) {
        const challenge = pendingChallenges[key];
        if (!challenge) continue;

        const sameUidPair = (
            (challenge.challengerUid === uidA && challenge.targetUid === uidB) ||
            (challenge.challengerUid === uidB && challenge.targetUid === uidA)
        );
        if (!sameUidPair) continue;

        if (Date.now() > challenge.expiresAt) {
            clearPendingChallenge(key);
            continue;
        }

        return { key, challenge };
    }

    return null;
}

function decodeJwtPayloadWithoutVerification(token) {
    try {
        if (typeof token !== 'string') return null;
        const parts = token.split('.');
        if (parts.length < 2) return null;
        const payload = parts[1].replace(/-/g, '+').replace(/_/g, '/');
        return JSON.parse(Buffer.from(payload, 'base64').toString('utf8'));
    } catch (err) {
        return null;
    }
}

function sanitizeFirebaseErrorMessage(err) {
    const message = typeof err?.message === 'string' ? err.message : '';
    return message
        .replace(/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[jwt]')
        .substring(0, 220);
}

function classifyInvalidFirebaseToken(token, err = null) {
    const payload = decodeJwtPayloadWithoutVerification(token);
    const tokenAudience = payload && typeof payload.aud === 'string' ? payload.aud : '';
    const tokenIssuer = payload && typeof payload.iss === 'string' ? payload.iss : '';
    const expectedProjectId = firebaseAdminProjectId || '';
    const firebaseErrorCode = typeof err?.code === 'string' ? err.code : '';
    const firebaseErrorMessage = sanitizeFirebaseErrorMessage(err);
    const lowerMessage = firebaseErrorMessage.toLowerCase();
    const errorDetails = {
        firebaseErrorCode,
        firebaseErrorMessage
    };

    if (!payload) {
        return {
            ok: false,
            reason: 'malformed_firebase_token',
            permanent: false,
            firebaseProjectId: expectedProjectId,
            ...errorDetails
        };
    }

    if (lowerMessage.includes('expired')) {
        return {
            ok: false,
            reason: 'firebase_token_expired',
            permanent: false,
            firebaseProjectId: expectedProjectId,
            tokenAudience,
            tokenIssuer,
            ...errorDetails
        };
    }

    if (lowerMessage.includes('invalid signature')) {
        return {
            ok: false,
            reason: 'firebase_token_invalid_signature',
            permanent: false,
            firebaseProjectId: expectedProjectId,
            tokenAudience,
            tokenIssuer,
            ...errorDetails
        };
    }

    if (lowerMessage.includes('no "kid"') || lowerMessage.includes("no 'kid'")) {
        return {
            ok: false,
            reason: 'firebase_token_missing_kid',
            permanent: false,
            firebaseProjectId: expectedProjectId,
            tokenAudience,
            tokenIssuer,
            ...errorDetails
        };
    }

    if (tokenIssuer && !tokenIssuer.startsWith('https://securetoken.google.com/')) {
        return {
            ok: false,
            reason: 'not_firebase_id_token',
            permanent: false,
            firebaseProjectId: expectedProjectId,
            tokenAudience,
            tokenIssuer,
            ...errorDetails
        };
    }

    if (expectedProjectId && tokenAudience && tokenAudience !== expectedProjectId) {
        return {
            ok: false,
            reason: 'firebase_project_mismatch',
            permanent: true,
            firebaseProjectId: expectedProjectId,
            tokenAudience,
            tokenIssuer,
            ...errorDetails
        };
    }

    return {
        ok: false,
        reason: 'invalid_firebase_token',
        permanent: false,
        firebaseProjectId: expectedProjectId,
        tokenAudience,
        tokenIssuer,
        ...errorDetails
    };
}

function shouldUseFirebaseRestTokenFallback(err) {
    const message = `${err?.message || ''} ${err?.code || ''}`.toLowerCase();
    return message.includes('public keys') ||
        message.includes('google certs') ||
        message.includes('certificate') ||
        message.includes('cert') ||
        message.includes('enotfound') ||
        message.includes('eai_again') ||
        message.includes('etimedout') ||
        message.includes('econnreset') ||
        message.includes('network');
}

async function verifyFirebaseTokenViaRest(token) {
    const apiKey = getFirebaseWebApiKey();
    if (!apiKey) {
        return { ok: false, reason: 'firebase_rest_api_key_missing' };
    }

    const result = await httpsJsonRequest(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`, {
        method: 'POST',
        timeoutMs: 8000,
        body: { idToken: token }
    });

    if (!result.ok) {
        const errorMessage = result.body?.error?.message || result.reason || `http_${result.statusCode || 'unknown'}`;
        return {
            ok: false,
            reason: 'firebase_rest_verify_failed',
            firebaseRestStatusCode: result.statusCode || null,
            firebaseRestError: String(errorMessage).substring(0, 160)
        };
    }

    const user = Array.isArray(result.body?.users) ? result.body.users[0] : null;
    if (!user || typeof user.localId !== 'string' || !user.localId) {
        return { ok: false, reason: 'firebase_rest_user_missing' };
    }

    return {
        ok: true,
        uid: user.localId,
        fallback: 'identitytoolkit_accounts_lookup'
    };
}

async function verifyFirebaseSocketToken(socket, token) {
    if (typeof token !== 'string' || token.length < 100) {
        return { ok: false, reason: 'missing_firebase_token', permanent: false };
    }

    if (!firebaseAuth) {
        const fallbackResult = await verifyFirebaseTokenViaRest(token);
        if (fallbackResult.ok) {
            if (await accountDeletion.isBlocked(fallbackResult.uid)) return { ok: false, reason: 'account_deleted', uid: fallbackResult.uid, permanent: true };
            bindVerifiedPlayerSocket(socket, fallbackResult.uid);
            console.warn(`✅ Firebase token potvrđen preko REST fallback-a za uid=${fallbackResult.uid}`);
            return fallbackResult;
        }

        return {
            ok: false,
            reason: fallbackResult.reason || 'firebase_admin_unavailable',
            permanent: false,
            firebaseAdminUnavailable: true
        };
    }

    try {
        const decoded = await firebaseAuth.verifyIdToken(token);
        if (!decoded || typeof decoded.uid !== 'string') {
            return { ok: false, reason: 'invalid_firebase_token' };
        }

        if (await accountDeletion.isBlocked(decoded.uid)) return { ok: false, reason: 'account_deleted', uid: decoded.uid, permanent: true };
        bindVerifiedPlayerSocket(socket, decoded.uid);
        return { ok: true, uid: decoded.uid };
    } catch (err) {
        const classified = classifyInvalidFirebaseToken(token, err);
        console.warn(`⚠️ Firebase token odbijen (${classified.reason}, server=${classified.firebaseProjectId || 'unknown'}, tokenAud=${classified.tokenAudience || 'unknown'}):`, err.message);

        if (shouldUseFirebaseRestTokenFallback(err)) {
            const fallbackResult = await verifyFirebaseTokenViaRest(token);
            if (fallbackResult.ok) {
                if (await accountDeletion.isBlocked(fallbackResult.uid)) return { ok: false, reason: 'account_deleted', uid: fallbackResult.uid, permanent: true };
                bindVerifiedPlayerSocket(socket, fallbackResult.uid);
                console.warn(`✅ Firebase token potvrđen preko REST fallback-a za uid=${fallbackResult.uid}`);
                return fallbackResult;
            }

            return {
                ...classified,
                restFallback: fallbackResult
            };
        }

        return classified;
    }
}

async function verifyFirebaseSocketAppCheckToken(token) {
    if (typeof token !== 'string' || token.length < 100) {
        return { ok: false, reason: 'missing_app_check_token' };
    }

    if (!firebaseAppCheck) {
        return { ok: false, reason: 'firebase_app_check_unavailable' };
    }

    try {
        const decoded = await firebaseAppCheck.verifyToken(token);
        if (!decoded || typeof decoded.app_id !== 'string' || !decoded.app_id) {
            return { ok: false, reason: 'invalid_app_check_token' };
        }
        return { ok: true, appId: decoded.app_id };
    } catch (error) {
        console.warn('Firebase App Check token odbijen:', error?.message || error);
        return { ok: false, reason: 'invalid_app_check_token' };
    }
}

function getServerQuarterInfo(now = new Date()) {
    const parts = getTimeZoneParts(now, LEADERBOARD_TIME_ZONE);
    return {
        year: parts.year,
        quarter: Math.floor((parts.month - 1) / 3) + 1
    };
}

function getLeagueQuarterInfoForTimestamp(value) {
    if (!value) return getServerQuarterInfo();

    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return getServerQuarterInfo();

    return getServerQuarterInfo(date);
}

function getLeaguePeriodEnd(year, quarter) {
    if (!Number.isInteger(year) || !Number.isInteger(quarter) || quarter < 1 || quarter > 4) return null;

    const nextYear = quarter === 4 ? year + 1 : year;
    const nextMonth = quarter === 4 ? 1 : (quarter * 3) + 1;
    return zonedLocalMidnightToUtc(nextYear, nextMonth, 1, LEADERBOARD_TIME_ZONE);
}

function getLeagueSettlementInfo(year, quarter, now = new Date()) {
    const periodEnd = getLeaguePeriodEnd(year, quarter);
    if (!periodEnd) return { settled: false, retryAfterMs: 0 };

    const settlesAt = new Date(periodEnd.getTime() + LEAGUE_SETTLEMENT_GRACE_MS);
    return {
        settled: now.getTime() >= settlesAt.getTime(),
        periodEnd,
        settlesAt,
        retryAfterMs: Math.max(0, settlesAt.getTime() - now.getTime())
    };
}

function normalizeLeagueMigrationData(rawLeagueData) {
    return normalizeLeagueData(rawLeagueData, { allowZero: false });
}

function normalizeLeagueData(rawLeagueData, options = {}) {
    if (!rawLeagueData || typeof rawLeagueData !== 'object') return null;

    const allowZero = options.allowZero !== false;
    const year = Number(rawLeagueData.year);
    const quarter = Number(rawLeagueData.quarter);
    const baselineScore = Number(rawLeagueData.baselineScore) || 0;
    const quarterlyScore = Number(rawLeagueData.quarterlyScore) || 0;

    if (!Number.isInteger(year) || !Number.isInteger(quarter)) return null;
    if (quarter < 1 || quarter > 4) return null;
    if (!Number.isFinite(quarterlyScore) || quarterlyScore < 0 || (!allowZero && quarterlyScore === 0) || quarterlyScore > MAX_LEAGUE_SCORE) return null;

    return {
        year,
        quarter,
        baselineScore: Math.max(0, Math.min(MAX_LEAGUE_ALL_TIME_SCORE, Math.floor(baselineScore))),
        quarterlyScore: Math.max(0, Math.floor(quarterlyScore))
    };
}

function getDefaultCurrentLeagueData(asOf) {
    const currentPeriod = getServerQuarterInfo(asOf);
    return {
        year: currentPeriod.year,
        quarter: currentPeriod.quarter,
        baselineScore: 0,
        quarterlyScore: 0
    };
}

function compareLeaguePeriod(a, b) {
    if (!a || !b) return 0;
    if (a.year !== b.year) return a.year - b.year;
    return a.quarter - b.quarter;
}

function getLeaguePeriodKey(year, quarter) {
    return `${year}-Q${quarter}`;
}

function isPastLeaguePeriod(year, quarter) {
    return compareLeaguePeriod({ year, quarter }, getServerQuarterInfo()) < 0;
}

function isCurrentLeaguePeriod(leagueData, asOf) {
    const currentPeriod = getServerQuarterInfo(asOf);
    return Boolean(
        leagueData &&
        leagueData.year === currentPeriod.year &&
        leagueData.quarter === currentPeriod.quarter
    );
}

function coerceLeagueDataToCurrentPeriod(rawLeagueData, asOf) {
    const currentLeague = getDefaultCurrentLeagueData(asOf);
    const normalized = normalizeLeagueData(rawLeagueData);
    if (!normalized) return currentLeague;

    if (isCurrentLeaguePeriod(normalized, asOf)) {
        return normalized;
    }

    const isPastPeriod = compareLeaguePeriod(normalized, currentLeague) < 0;
    const rolledBaseline = normalized.baselineScore + (isPastPeriod ? normalized.quarterlyScore : 0);
    return {
        ...currentLeague,
        baselineScore: Math.max(0, Math.min(MAX_LEAGUE_ALL_TIME_SCORE, Math.floor(rolledBaseline))),
        quarterlyScore: 0
    };
}

function mergeLeagueDataValues(currentRaw, incomingRaw) {
    const current = coerceLeagueDataToCurrentPeriod(currentRaw);
    const incoming = normalizeLeagueData(incomingRaw);
    const next = { ...current };

    if (!incoming) return next;

    if (isCurrentLeaguePeriod(incoming)) {
        next.baselineScore = Math.max(next.baselineScore, incoming.baselineScore);
        next.quarterlyScore = Math.max(next.quarterlyScore, incoming.quarterlyScore);
    } else {
        const incomingIsPastPeriod = compareLeaguePeriod(incoming, next) < 0;
        const incomingBaseline = incoming.baselineScore + (incomingIsPastPeriod ? incoming.quarterlyScore : 0);
        next.baselineScore = Math.max(next.baselineScore, incomingBaseline);
    }

    next.baselineScore = Math.max(0, Math.min(MAX_LEAGUE_ALL_TIME_SCORE, Math.floor(next.baselineScore)));
    next.quarterlyScore = Math.max(0, Math.min(MAX_LEAGUE_SCORE, Math.floor(next.quarterlyScore)));
    return next;
}

function buildInitialLeagueData(rawLeagueData) {
    return mergeLeagueDataValues(getDefaultCurrentLeagueData(), rawLeagueData);
}

function normalizeUserLeagueDataForCurrentPeriod(user, asOf) {
    return coerceLeagueDataToCurrentPeriod(user?.leagueData, asOf);
}

function ensureUserLeagueDataCurrentPeriod(user, asOf) {
    if (!user) return null;

    const currentLeague = normalizeUserLeagueDataForCurrentPeriod(user, asOf);
    const existingLeague = normalizeLeagueData(user.leagueData);
    const changed = !existingLeague ||
        existingLeague.year !== currentLeague.year ||
        existingLeague.quarter !== currentLeague.quarter ||
        existingLeague.baselineScore !== currentLeague.baselineScore ||
        existingLeague.quarterlyScore !== currentLeague.quarterlyScore;

    if (changed) {
        user.leagueData = currentLeague;
        if (typeof user.markModified === 'function') user.markModified('leagueData');
    }

    return currentLeague;
}

function mergeLeagueDataIntoUser(user, incomingRaw) {
    if (!user) return null;
    const mergedLeague = mergeLeagueDataValues(user.leagueData, incomingRaw);
    user.leagueData = mergedLeague;
    return mergedLeague;
}

const LEAGUE_RANK_BANDS = [
    { min: 0, max: 4999 },
    { min: 5000, max: 14999 },
    { min: 15000, max: 49999 },
    { min: 50000, max: 99999 },
    { min: 100000, max: MAX_LEAGUE_SCORE }
];
const LEAGUE_RANK_IDS = ['amater', 'profi', 'majstor', 'legenda', 'titan'];
const LEAGUE_PAGE_SIZE = 50;
const LEAGUE_MAX_PAGE_SIZE = 100;

function leagueScoreIdentity(score) {
    return String(score?.playerId || score?._id || `${score?.playerName || 'unknown'}_${score?.year || ''}_${score?.quarter || ''}`);
}

async function fetchTopLeagueScoresForPeriod(year, quarter, limit = 50, scoreFilter = null, offset = 0) {
    const scoreMatch = { $type: 'number', $gt: 0 };
    if (scoreFilter) Object.assign(scoreMatch, scoreFilter);
    const safeLimit = Math.max(1, Math.min(250, toSafeInt(limit, 50)));
    const safeOffset = Math.max(0, toSafeInt(offset, 0));
    const match = {
        year,
        quarter,
        playerId: { $type: 'string' },
        score: scoreMatch
    };

    return LeagueScore.aggregate([
        { $match: match },
        { $sort: { score: -1, date: 1, playerId: 1 } },
        {
            $group: {
                _id: '$playerId',
                playerId: { $first: '$playerId' },
                playerName: { $first: '$playerName' },
                photoUrl: { $first: '$photoUrl' },
                score: { $max: '$score' },
                year: { $first: '$year' },
                quarter: { $first: '$quarter' },
                date: { $first: '$date' }
            }
        },
        { $sort: { score: -1, date: 1, playerId: 1 } },
        { $skip: safeOffset },
        { $limit: safeLimit }
    ]);
}

async function fetchLeagueRankPage(year, quarter, rankId, offset = 0, limit = LEAGUE_PAGE_SIZE) {
    const bandIndex = LEAGUE_RANK_IDS.indexOf(rankId);
    if (bandIndex < 0) return null;

    const band = LEAGUE_RANK_BANDS[bandIndex];
    const safeLimit = Math.max(1, Math.min(LEAGUE_MAX_PAGE_SIZE, toSafeInt(limit, LEAGUE_PAGE_SIZE)));
    const safeOffset = Math.max(0, toSafeInt(offset, 0));
    const rows = await fetchTopLeagueScoresForPeriod(
        year,
        quarter,
        safeLimit + 1,
        { $gte: band.min, $lte: band.max },
        safeOffset
    );
    const hasMore = rows.length > safeLimit;

    return {
        items: rows.slice(0, safeLimit),
        offset: safeOffset,
        nextOffset: safeOffset + Math.min(rows.length, safeLimit),
        hasMore
    };
}

async function fetchLeagueAllTimePage(offset = 0, limit = LEAGUE_PAGE_SIZE) {
    const safeLimit = Math.max(1, Math.min(LEAGUE_MAX_PAGE_SIZE, toSafeInt(limit, LEAGUE_PAGE_SIZE)));
    const safeOffset = Math.max(0, toSafeInt(offset, 0));
    const rows = await LeagueScore.aggregate([
        {
            $match: {
                playerId: { $type: 'string' },
                year: { $type: 'number' },
                quarter: { $type: 'number' },
                score: { $type: 'number', $gt: 0 }
            }
        },
        { $sort: { score: -1, date: -1 } },
        {
            $group: {
                _id: { playerId: "$playerId", year: "$year", quarter: "$quarter" },
                playerName: { $first: "$playerName" },
                photoUrl: { $first: "$photoUrl" },
                score: { $max: "$score" }
            }
        },
        {
            $group: {
                _id: "$_id.playerId",
                playerId: { $first: "$_id.playerId" },
                playerName: { $last: "$playerName" },
                photoUrl: { $last: "$photoUrl" },
                score: { $sum: "$score" }
            }
        },
        { $sort: { score: -1, _id: 1 } },
        { $skip: safeOffset },
        { $limit: safeLimit + 1 }
    ]);
    const hasMore = rows.length > safeLimit;

    return {
        items: rows.slice(0, safeLimit),
        offset: safeOffset,
        nextOffset: safeOffset + Math.min(rows.length, safeLimit),
        hasMore
    };
}

async function fetchLeagueHighscoresForRankBands(year, quarter) {
    const scoresByPlayer = new Map();

    for (const band of LEAGUE_RANK_BANDS) {
        const bandScores = await fetchTopLeagueScoresForPeriod(year, quarter, 50, { $gte: band.min, $lte: band.max });

        bandScores.forEach(score => {
            const key = leagueScoreIdentity(score);
            const current = scoresByPlayer.get(key);
            if (!current || (Number(score.score) || 0) > (Number(current.score) || 0)) {
                scoresByPlayer.set(key, score);
            }
        });
    }

    return Array.from(scoresByPlayer.values())
        .sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0));
}

function powerIndexBeforeLeagueBooking(user, result) {
    const booked = result.leagueBooking?.entries?.find(entry => entry.uid === user.firebaseUid);
    const leaguePts = powerIndexCore.calculateLeaguePowerPoints(user.leagueData) - (booked?.delta || 0);
    return powerIndexCore.calculatePowerIndex(user, { leaguePts });
}

// The result receipt, both standings rows and both profile totals commit together.
async function bookMatchLeague(result, session) {
    if (result.leagueBooking) return;
    const asOf = new Date();
    const period = getLeagueQuarterInfoForTimestamp(result.finishedAt);
    let closed = false;
    if (compareLeaguePeriod(period, getServerQuarterInfo(asOf)) < 0) {
        closed = getLeagueSettlementInfo(period.year, period.quarter, asOf).settled;
        if (!closed) {
            const gate = await LeagueClosing.findOneAndUpdate(
                { _id: getLeaguePeriodKey(period.year, period.quarter) },
                { $inc: { revision: 1 } }, { upsert: true, new: true, session }
            );
            closed = gate.sealed === true;
        }
    }
    const entries = [];
    if (!closed && !result.statsComplete) {
        for (const uid of new Set(result.participants.map(p => p.uid).filter(Boolean))) {
            if (uid.startsWith('guest_')) continue;
            if (result.statsAppliedUids?.includes(uid)) continue;
            const user = await UserProfile.findOne({ firebaseUid: uid }).session(session);
            if (!user) throw Object.assign(new Error('Missing match profile'), { code: 'league_profile_missing' });
            if (hasUserAppliedMatchResult(user, result.matchId)) continue;
            const before = powerIndexCore.calculateLeaguePowerPoints(user.leagueData);
            const league = await applyTechnicalLeagueDelta(user, getLeaguePointsFromStoredMatchResult(result, uid),
                { periodDate: result.finishedAt, session, asOf });
            if (user.isModified('leagueData')) await user.save({ session });
            entries.push({ uid, delta: powerIndexCore.calculateLeaguePowerPoints(league) - before });
        }
    }
    result.leagueBooking = { status: closed ? 'quarter_closed' : 'booked', entries };
    await result.save({ session });
}

async function applyTechnicalLeagueDelta(user, delta, options = {}) {
    if (!user || !user.firebaseUid || !Number.isFinite(Number(delta)) || Number(delta) === 0) {
        return ensureUserLeagueDataCurrentPeriod(user, options.asOf);
    }

    const currentPeriod = getServerQuarterInfo(options.asOf);
    const targetPeriod = Number.isInteger(Number(options.year)) && Number.isInteger(Number(options.quarter))
        ? { year: Number(options.year), quarter: Number(options.quarter) }
        : getLeagueQuarterInfoForTimestamp(options.periodDate || options.finishedAt);

    if (!Number.isInteger(targetPeriod.year) || !Number.isInteger(targetPeriod.quarter) || targetPeriod.quarter < 1 || targetPeriod.quarter > 4) {
        return normalizeUserLeagueDataForCurrentPeriod(user);
    }

    if (compareLeaguePeriod(targetPeriod, currentPeriod) > 0) {
        targetPeriod.year = currentPeriod.year;
        targetPeriod.quarter = currentPeriod.quarter;
    }

    const deltaValue = Math.floor(Number(delta));
    const isCurrentPeriod = targetPeriod.year === currentPeriod.year && targetPeriod.quarter === currentPeriod.quarter;

    if (!isCurrentPeriod) {
        const currentLeague = ensureUserLeagueDataCurrentPeriod(user, options.asOf);
        const existingScore = MONGO_URI
            ? await LeagueScore.findOne({
                playerId: user.firebaseUid,
                year: targetPeriod.year,
                quarter: targetPeriod.quarter
            }).sort({ score: -1 }).session(options.session)
            : null;
        const previousScore = Math.max(0, toSafeInt(existingScore?.score, 0));
        const nextScore = Math.max(0, Math.min(MAX_LEAGUE_SCORE, previousScore + deltaValue));
        const appliedDelta = nextScore - previousScore;

        if (MONGO_URI) {
            if (nextScore > 0) {
                await LeagueScore.findOneAndUpdate(
                    { playerId: user.firebaseUid, year: targetPeriod.year, quarter: targetPeriod.quarter },
                    {
                        $set: {
                            playerName: sanitizeTournamentName(user.playerName || 'Igrac'),
                            photoUrl: String(user.photoUrl || '').substring(0, 500),
                            score: nextScore,
                            date: options.asOf
                        }
                    },
                    { upsert: true, new: true, session: options.session }
                );
            } else {
                await LeagueScore.deleteMany({ playerId: user.firebaseUid, year: targetPeriod.year, quarter: targetPeriod.quarter }, { session: options.session });
            }
        }

        if (appliedDelta !== 0 && compareLeaguePeriod(targetPeriod, currentPeriod) < 0) {
            user.leagueData = {
                ...currentLeague,
                baselineScore: Math.max(0, Math.min(MAX_LEAGUE_ALL_TIME_SCORE, toSafeInt(currentLeague.baselineScore, 0) + appliedDelta))
            };
            user.markModified('leagueData');
        }

        return normalizeUserLeagueDataForCurrentPeriod(user, options.asOf);
    }

    const leagueData = ensureUserLeagueDataCurrentPeriod(user, options.asOf);
    const nextScore = Math.max(
        0,
        Math.min(MAX_LEAGUE_SCORE, Math.floor((Number(leagueData.quarterlyScore) || 0) + deltaValue))
    );

    const nextLeagueData = {
        ...leagueData,
        quarterlyScore: nextScore
    };

    user.leagueData = nextLeagueData;
    user.markModified('leagueData');

    if (MONGO_URI && nextScore > 0) {
        await LeagueScore.findOneAndUpdate(
            { playerId: user.firebaseUid, year: nextLeagueData.year, quarter: nextLeagueData.quarter },
            {
                $set: {
                    playerName: sanitizeTournamentName(user.playerName || 'Igrac'),
                    photoUrl: String(user.photoUrl || '').substring(0, 500),
                    score: nextScore,
                    date: options.asOf
                }
            },
            { upsert: true, new: true, session: options.session }
        );
    } else if (MONGO_URI) {
        await LeagueScore.deleteMany({ playerId: user.firebaseUid, year: nextLeagueData.year, quarter: nextLeagueData.quarter }, { session: options.session });
    }

    return nextLeagueData;
}

let matchResultReconcileTimer = null;
let matchResultReconcileRunning = false;

async function reconcileStoredServerMatchResult(result) {
    if (!result || result.verification !== 'server') return 0;
    const profileUids = (result.participants || []).map(participant => participant.uid);
    if (!profileWrites.owns(profileUids)) return profileWrites.run(profileUids,
        () => reconcileStoredServerMatchResult(result));

    const leaderboardAppliedCount = await persistLeaderboardScoresForMatchResult(result, {
        notifyRecords: false,
        silent: true
    });
    if (result.statsComplete) return leaderboardAppliedCount;
    if (!result.leagueBooking) {
        await mongoose.connection.transaction(async session => {
            const stored = await MatchResult.findOne({ matchId: result.matchId }).session(session);
            if (!stored) throw new Error('Missing match for league reconciliation');
            await bookMatchLeague(stored, session);
        }, { writeConcern: { w: 'majority' } });
    }

    const participants = Array.isArray(result.participants)
        ? result.participants.map(participant => participant.toObject ? participant.toObject() : participant)
        : [];
    const appliedUids = new Set(Array.isArray(result.statsAppliedUids) ? result.statsAppliedUids : []);
    let appliedCount = 0;

    for (const participant of participants) {
        const uid = String(participant?.uid || '').trim();
        if (!uid || appliedUids.has(uid)) continue;

        const user = await UserProfile.findOne({ firebaseUid: uid });
        if (!user) continue;

        if (hasUserAppliedMatchResult(user, result.matchId)) {
            await markMatchResultStatsApplied(result.matchId, uid);
            appliedUids.add(uid);
            appliedCount++;
            continue;
        }

        const opponent = participants.find(candidate => String(candidate?.uid || '').trim() !== uid) || null;
        if (result.resultType === 'technical') {
            if (participant.result === 'win') {
                const reward = Math.max(0, toSafeInt(result.winnerReward, 0));
                changeDucats(user, reward, MAX_BALANCE);
                user.games = Math.max(0, toSafeInt(user.games, 0)) + 1;
                user.totalScoreSum = Math.max(0, toSafeInt(user.totalScoreSum, 0)) + reward;
                user.wins = Math.max(0, toSafeInt(user.wins, 0)) + 1;
                user.currentWinStreak = Math.max(0, toSafeInt(user.currentWinStreak, 0)) + 1;
                user.maxWinStreak = Math.max(toSafeInt(user.maxWinStreak, 0), user.currentWinStreak);
                if (opponent) applyTechnicalDuelH2H(user, opponent, 'win');
            } else if (participant.result === 'loss') {
                const coinPenalty = Math.max(0, toSafeInt(result.loserCoinPenalty, 0));
                user.penaltyPoints = Math.max(0, toSafeInt(user.penaltyPoints, 0)) + Math.max(0, toSafeInt(result.penaltyPoints, 0));
                user.games = Math.max(0, toSafeInt(user.games, 0)) + 1;
                user.losses = Math.max(0, toSafeInt(user.losses, 0)) + 1;
                user.currentWinStreak = 0;
                if (opponent) applyTechnicalDuelH2H(user, opponent, 'loss');
                changeDucats(user, -coinPenalty, MAX_BALANCE);
            }
        } else {
            const score = Math.max(0, Math.min(MAX_SCORE, toSafeInt(participant.score, 0)));
            applyCompletedDuelProfileStats(user, participant.result, score);
            if (opponent) {
                applyCompletedDuelH2H(
                    user,
                    opponent,
                    participant.result,
                    score,
                    Math.max(0, Math.min(MAX_SCORE, toSafeInt(opponent.score, 0)))
                );
            }
        }

        rememberUserAppliedMatchResult(user, result.matchId);
        await user.save();
        await markMatchResultStatsApplied(result.matchId, uid);
        appliedUids.add(uid);
        appliedCount++;

        if (result.resultType === 'technical') rememberServerTechnicalResult(uid, participant.result);
        emitProfileSyncToUid(uid, user, {
            reconciledMatchResult: {
                matchId: result.matchId,
                resultType: participant.result,
                technical: result.resultType === 'technical'
            }
        });
    }

    await MatchResult.updateOne(
        { matchId: result.matchId },
        {
            $set: { lastReconcileAt: new Date(), updatedAt: new Date() },
            $inc: { reconcileAttempts: 1 }
        }
    );
    return appliedCount + leaderboardAppliedCount;
}

async function backfillMissingLeaderboardScoresFromMatchResults(limit = 1000) {
    if (!MONGO_URI || mongoose.connection.readyState !== 1) return 0;

    const missingParticipants = await MatchResult.aggregate([
        { $match: { resultType: 'regular', economyEligible: true } },
        { $unwind: '$participants' },
        {
            $match: {
                'participants.uid': { $type: 'string', $ne: '' },
                'participants.score': { $gt: 0 }
            }
        },
        {
            $lookup: {
                from: Score.collection.name,
                let: { matchId: '$matchId', uid: '$participants.uid' },
                pipeline: [
                    {
                        $match: {
                            $expr: {
                                $and: [
                                    { $eq: ['$matchId', '$$matchId'] },
                                    {
                                        $or: [
                                            { $eq: ['$playerId', '$$uid'] },
                                            { $eq: ['$uid', '$$uid'] }
                                        ]
                                    }
                                ]
                            }
                        }
                    },
                    { $limit: 1 }
                ],
                as: 'storedScores'
            }
        },
        { $match: { storedScores: { $eq: [] } } },
        { $sort: { finishedAt: 1 } },
        { $limit: Math.max(1, Math.min(5000, toSafeInt(limit, 1000))) },
        {
            $project: {
                _id: 0,
                matchId: 1,
                mode: 1,
                finishedAt: 1,
                participant: '$participants'
            }
        }
    ]);

    let insertedCount = 0;
    for (const entry of missingParticipants) {
        const persisted = await persistLeaderboardScoreRecord({
            uid: entry.participant.uid,
            playerName: entry.participant.name,
            score: entry.participant.score,
            mode: entry.mode,
            photoUrl: '',
            matchId: entry.matchId,
            date: entry.finishedAt,
            notifyRecords: false,
            silent: true
        });
        if (persisted.ok && !persisted.duplicate) insertedCount++;
    }

    return insertedCount;
}

async function reconcileIncompleteServerMatchResults(limit = 100) {
    if (!MONGO_URI || matchResultReconcileRunning || mongoose.connection.readyState !== 1) return 0;
    matchResultReconcileRunning = true;
    let appliedCount = 0;

    try {
        const pendingResults = await MatchResult.find({
            verification: 'server',
            statsComplete: { $ne: true }
        }).sort({ createdAt: 1 }).limit(Math.max(1, Math.min(500, toSafeInt(limit, 100))));

        for (const result of pendingResults) {
            try {
                appliedCount += await reconcileStoredServerMatchResult(result);
            } catch (err) {
                console.error(`Greška pri usklađivanju rezultata ${result.matchId}:`, err);
            }
        }
    } finally {
        matchResultReconcileRunning = false;
    }

    return appliedCount;
}

function queueMatchResultReconciliation(delayMs = 1000) {
    if (!MONGO_URI || matchResultReconcileTimer) return;
    matchResultReconcileTimer = setTimeout(async () => {
        matchResultReconcileTimer = null;
        try {
            await reconcileIncompleteServerMatchResults();
            await publishPendingLeaderboardMailboxRecords();
            const pendingRanks = await UserProfile.find({ 'pendingLeagueRankMail.id': { $exists: true } }).limit(100)
                .select('firebaseUid').lean();
            for (const profile of pendingRanks) await publishLeagueRankMail(UserProfile, profile.firebaseUid, notifyPlayerMailbox);
            const pendingStatistics = await UserProfile.find({ $or: [{ 'pendingStatisticsMail.id': { $exists: true } },
                { statisticsMailDirty: true }] }).limit(100)
                .select('firebaseUid').lean();
            for (const profile of pendingStatistics) {
                try { await processStatisticsMailbox(profile.firebaseUid); }
                catch (error) { console.warn('[Statistics mailbox] Retry required:', error.code || error.name); }
            }
            await mailboxStore.drain();
        } catch (error) {
            console.error('[Match reconciliation] Retry required:', error.code || error.name);
        }
    }, Math.max(100, toSafeInt(delayMs, 1000)));
    if (matchResultReconcileTimer.unref) matchResultReconcileTimer.unref();
}

if (MONGO_URI) {
    const matchResultReconcileInterval = setInterval(() => {
        queueMatchResultReconciliation(100);
    }, 60 * 1000);
    if (matchResultReconcileInterval.unref) matchResultReconcileInterval.unref();
}

if (MONGO_URI && PLAYER_REFERRALS_ENABLED) {
    let processingReferrals = false;
    setInterval(async () => {
        if (processingReferrals) return;
        processingReferrals = true;
        try { await playerReferrals.processDue(); }
        catch (error) { console.warn('[Referral] Retry required:', error.code || error.name); }
        finally { processingReferrals = false; }
    }, 15_000).unref();
}

async function archiveLeagueQuarter(year, quarter) {
    if (!Number.isInteger(year) || !Number.isInteger(quarter) || quarter < 1 || quarter > 4) return null;
    if (!isPastLeaguePeriod(year, quarter)) return null;
    const settlement = getLeagueSettlementInfo(year, quarter);
    if (!settlement.settled) return null;

    const periodKey = getLeaguePeriodKey(year, quarter);
    const existingArchive = await LeagueHallOfFame.findOne({ periodKey }).lean();
    const archivedAtMs = existingArchive?.archivedAt ? new Date(existingArchive.archivedAt).getTime() : 0;
    if (existingArchive && archivedAtMs >= settlement.settlesAt.getTime()) {
        if (isRecentMailboxEvent(settlement.settlesAt)) await publishMailboxChampion(leagueChampionNotice(existingArchive));
        return existingArchive;
    }

    // Wait for any last grace-period booking before taking the podium snapshot.
    await LeagueClosing.updateOne({ _id: periodKey }, { $set: { sealed: true } },
        { upsert: true, writeConcern: { w: 'majority' } });
    const topScores = await fetchTopLeagueScoresForPeriod(year, quarter, 3);

    if (!topScores.length) return null;

    const archivedScores = await Promise.all(topScores.map(async (score, index) => {
        const user = await UserProfile.findOne({ firebaseUid: score.playerId }).lean();
        return {
            rank: index + 1,
            playerId: score.playerId,
            playerName: score.playerName,
            photoUrl: score.photoUrl || user?.photoUrl || '',
            score: Math.max(0, toSafeInt(score.score, 0))
        };
    }));

    const champion = archivedScores[0] || null;
    const archive = await LeagueHallOfFame.findOneAndUpdate(
        { periodKey },
        {
            $set: {
                year,
                quarter,
                topScores: archivedScores,
                champion,
                archivedAt: Date.now()
            }
        },
        { upsert: true, new: true }
    ).lean();
    if (isRecentMailboxEvent(settlement.settlesAt)) await publishMailboxChampion(leagueChampionNotice(archive));
    return archive;
}

async function archiveCompletedLeagueQuarters() {
    const periods = await LeagueScore.aggregate([
        { $group: { _id: { year: '$year', quarter: '$quarter' } } },
        { $sort: { '_id.year': 1, '_id.quarter': 1 } }
    ]);

    const archived = [];
    for (const period of periods) {
        const year = Number(period?._id?.year);
        const quarter = Number(period?._id?.quarter);
        if (!Number.isInteger(year) || !Number.isInteger(quarter) || !isPastLeaguePeriod(year, quarter)) continue;
        const archive = await archiveLeagueQuarter(year, quarter);
        if (archive) archived.push(archive);
    }

    return archived;
}

async function syncCurrentLeagueScoreFromUserProfile(user, playerName, photoUrl) {
    if (!user || !user.firebaseUid) return null;

    const leagueData = normalizeUserLeagueDataForCurrentPeriod(user);
    if (!isCurrentLeaguePeriod(leagueData)) return null;

    const score = Math.max(0, Math.min(MAX_LEAGUE_SCORE, toSafeInt(leagueData.quarterlyScore, 0)));
    if (score <= 0) return null;

    let safeName = String(playerName || user.playerName || 'Nepoznat Igrač').trim().substring(0, MAX_NAME_LENGTH);
    if (!safeName || sadrziPsovku(safeName)) {
        safeName = 'Igrač_' + Math.floor(1000 + Math.random() * 9000);
    }

    const safePhotoUrl = String(photoUrl || user.photoUrl || '').substring(0, 500);

    try {
        return await LeagueScore.findOneAndUpdate(
            { playerId: user.firebaseUid, year: leagueData.year, quarter: leagueData.quarter },
            {
                $set: {
                    playerName: safeName,
                    photoUrl: safePhotoUrl
                },
                $setOnInsert: { date: new Date() },
                $max: { score }
            },
            { upsert: true, new: true }
        );
    } catch (err) {
        console.error('Greška pri sinhronizaciji profila sa Kvartalnom Ligom:', err);
        return null;
    }
}

function getLeaguePeriodStart(year, quarter) {
    if (!Number.isInteger(year) || !Number.isInteger(quarter) || quarter < 1 || quarter > 4) return null;
    const startMonth = ((quarter - 1) * 3) + 1;
    return zonedLocalMidnightToUtc(year, startMonth, 1, LEADERBOARD_TIME_ZONE);
}

function getLeaguePointsFromStoredMatchResult(result, playerId) {
    const participant = (result?.participants || []).find((item) => String(item?.uid || '') === String(playerId || ''));
    if (!participant) return 0;

    if (result.resultType === 'regular') {
        return Math.max(0, toSafeInt(participant.score, 0));
    }
    if (participant.result === 'win') {
        return Math.max(0, toSafeInt(result.winnerReward, 0));
    }
    if (participant.result === 'loss') {
        return -Math.max(0, toSafeInt(result.loserCoinPenalty, 0));
    }
    return 0;
}

// Ranije je kvartalni zbir bio odsecan na 1.000.000. Za svaki takav zapis
// ponovo sabiramo isključivo serverom sačuvane rezultate tekućeg kvartala.
// Ne diramo rezultat ako istorija ne daje veći, proverljiv zbir.
async function recoverLegacyCappedLeagueScores() {
    if (!MONGO_URI) return { recovered: 0 };

    const period = getServerQuarterInfo();
    const periodStart = getLeaguePeriodStart(period.year, period.quarter);
    const periodEnd = getLeaguePeriodEnd(period.year, period.quarter);
    if (!periodStart || !periodEnd) return { recovered: 0 };

    const cappedRows = await LeagueScore.find({
        year: period.year,
        quarter: period.quarter,
        score: LEGACY_MAX_LEAGUE_SCORE
    }).lean();

    let recovered = 0;
    for (const row of cappedRows) {
        const playerId = String(row?.playerId || '').trim();
        if (!playerId) continue;

        const results = await MatchResult.find({
            'participants.uid': playerId,
            finishedAt: { $gte: periodStart, $lt: periodEnd }
        }).select('resultType participants winnerReward loserCoinPenalty').lean();

        const reconstructedScore = results.reduce(
            (sum, result) => sum + getLeaguePointsFromStoredMatchResult(result, playerId),
            0
        );
        if (!Number.isSafeInteger(reconstructedScore) || reconstructedScore <= LEGACY_MAX_LEAGUE_SCORE) continue;

        await LeagueScore.updateOne(
            { _id: row._id },
            { $max: { score: reconstructedScore } }
        );

        await UserProfile.updateOne(
            {
                firebaseUid: playerId,
                'leagueData.year': period.year,
                'leagueData.quarter': period.quarter
            },
            { $max: { 'leagueData.quarterlyScore': reconstructedScore } }
        );
        recovered++;
    }

    return { recovered };
}

async function maybeApplyLegacyLeagueMigration(user, submittedStats, playerName, photoUrl) {
    if (!user || !submittedStats || !submittedStats.legacyMigration || user.legacyMigrationApplied) return;

    const migratedLeague = normalizeLeagueMigrationData(submittedStats.leagueData);
    if (!migratedLeague) return;
    if (user.$locals) user.$locals.statisticsMailSuppressed = true;

    const currentPeriod = getServerQuarterInfo();
    const isCurrentPeriod = migratedLeague.year === currentPeriod.year && migratedLeague.quarter === currentPeriod.quarter;
    if (!isCurrentPeriod) {
        user.legacyMigrationApplied = true;
        user.legacyMigratedAt = Date.now();
        return;
    }

    const gamesPlayed = Math.max(Number(submittedStats.games) || 0, Number(user.games) || 0);
    const migrationCeiling = Math.min(MAX_LEAGUE_SCORE, Math.max(MAX_LEAGUE_SCORE_DELTA, gamesPlayed * MAX_LEAGUE_SCORE_DELTA));

    if (migratedLeague.quarterlyScore > migrationCeiling) {
        console.log(`🚨 LEGACY MIGRATION: Odbijen liga skor ${migratedLeague.quarterlyScore} za ${user.firebaseUid}, games=${gamesPlayed}`);
        user.legacyMigrationApplied = true;
        user.legacyMigratedAt = Date.now();
        return;
    }

    const mergedLeague = mergeLeagueDataIntoUser(user, migratedLeague);

    const existingLeagueScore = await LeagueScore.findOne({
        playerId: user.firebaseUid,
        year: migratedLeague.year,
        quarter: migratedLeague.quarter
    });

    const scoreForLeaderboard = Math.max(migratedLeague.quarterlyScore, mergedLeague?.quarterlyScore || 0);
    if (!existingLeagueScore || scoreForLeaderboard > (Number(existingLeagueScore.score) || 0)) {
        await LeagueScore.findOneAndUpdate(
            { playerId: user.firebaseUid, year: migratedLeague.year, quarter: migratedLeague.quarter },
            {
                $set: {
                    playerName,
                    photoUrl,
                    date: Date.now()
                },
                $max: { score: scoreForLeaderboard }
            },
            { upsert: true, new: true }
        );
    }

    user.legacyMigrationApplied = true;
    user.legacyMigratedAt = Date.now();
    console.log(`✅ LEGACY MIGRATION: Prebačeno ${migratedLeague.quarterlyScore} liga poena za ${user.firebaseUid}`);
}

function toSafeInt(value, fallback = 0) {
    const num = Number(value);
    if (!Number.isFinite(num)) return fallback;
    return Math.floor(num);
}

function coerceBooleanSetting(value) {
    if (typeof value === 'boolean') return value;
    if (value === 'true') return true;
    if (value === 'false') return false;
    return null;
}

function normalizeMusicVolume(value, fallback = 0.4) {
    const num = Number(value);
    if (!Number.isFinite(num)) return fallback;
    return Math.max(0, Math.min(1, num));
}

function normalizeLanguageSetting(value, fallback = 'sr') {
    const lang = typeof value === 'string' ? value.trim().toLowerCase() : '';
    if (lang === 'sr' || lang === 'en') return lang;
    return fallback;
}

function isStablePlayerUid(uid) {
    return typeof uid === 'string' &&
        uid.length >= 20 &&
        !uid.startsWith('guest_') &&
        uid !== 'undefined' &&
        uid !== 'null';
}

async function getBestSubmittedScoreForUid(uid) {
    if (!MONGO_URI || !isStablePlayerUid(uid)) return 0;

    const [bestEntry] = await Score.aggregate([
        { $match: { $or: [{ playerId: uid }, { uid }] } },
        { $addFields: { numScore: { $convert: { input: "$score", to: "double", onError: 0, onNull: 0 } } } },
        { $match: { numScore: { $gt: 0, $lte: MAX_SCORE } } },
        { $sort: { numScore: -1 } },
        { $limit: 1 },
        { $project: { _id: 0, score: "$numScore" } }
    ]);

    return Math.max(0, Math.min(MAX_SCORE, toSafeInt(bestEntry?.score, 0)));
}

async function syncUserHighscoreFromScoreHistory(user, uid = user?.firebaseUid) {
    if (!user || !isStablePlayerUid(uid)) return Math.max(0, toSafeInt(user?.highscore, 0));

    const bestScore = await getBestSubmittedScoreForUid(uid);
    const currentHighscore = Math.max(0, toSafeInt(user.highscore, 0));
    if (bestScore > currentHighscore) {
        user.highscore = bestScore;
    }
    return Math.max(currentHighscore, bestScore);
}

let admobRewardKeyCache = {
    fetchedAt: 0,
    keys: new Map()
};

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function sanitizeAdMobNonce(value) {
    const nonce = typeof value === 'string' ? value.trim() : '';
    return /^[A-Za-z0-9_-]{12,96}$/.test(nonce) ? nonce : '';
}

function sanitizeAdMobContext(value) {
    const context = typeof value === 'string' ? value.trim().substring(0, 48) : '';
    return /^[A-Za-z0-9_.:-]+$/.test(context) ? context : 'rewarded_ad';
}

function sanitizeAdMobUid(value) {
    const uid = typeof value === 'string' ? value.trim().substring(0, 128) : '';
    return uid && !uid.startsWith('guest_') ? uid : '';
}

function parseAdMobTimestamp(value) {
    const raw = Math.max(0, toSafeInt(value, 0));
    if (raw > 100000000000000) return Math.floor(raw / 1000);
    return raw;
}

function base64UrlToBuffer(value) {
    let normalized = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
    while (normalized.length % 4) normalized += '=';
    return Buffer.from(normalized, 'base64');
}

function httpsGetJson(url, redirectCount = 0) {
    return new Promise((resolve, reject) => {
        const req = https.get(url, { timeout: 8000 }, (res) => {
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirectCount < 3) {
                res.resume();
                resolve(httpsGetJson(new URL(res.headers.location, url).toString(), redirectCount + 1));
                return;
            }

            if (res.statusCode !== 200) {
                res.resume();
                reject(new Error(`AdMob keys HTTP ${res.statusCode}`));
                return;
            }

            let body = '';
            res.setEncoding('utf8');
            res.on('data', chunk => { body += chunk; });
            res.on('end', () => {
                try {
                    resolve(JSON.parse(body));
                } catch (err) {
                    reject(err);
                }
            });
        });

        req.on('timeout', () => req.destroy(new Error('AdMob keys timeout')));
        req.on('error', reject);
    });
}

async function getAdMobRewardPublicKeys() {
    if (Date.now() - admobRewardKeyCache.fetchedAt < ADMOB_REWARD_KEYS_CACHE_MS && admobRewardKeyCache.keys.size > 0) {
        return admobRewardKeyCache.keys;
    }

    const payload = await httpsGetJson(ADMOB_REWARD_KEYS_URL);
    const keys = new Map();
    (payload.keys || []).forEach(key => {
        const keyId = key.keyId !== undefined ? String(key.keyId) : '';
        const pem = typeof key.pem === 'string' ? key.pem : '';
        if (keyId && pem) keys.set(keyId, pem);
    });

    if (keys.size === 0) throw new Error('AdMob keys response empty');
    admobRewardKeyCache = { fetchedAt: Date.now(), keys };
    return keys;
}

function getRawAdMobSsvQuery(req) {
    const originalUrl = req.originalUrl || req.url || '';
    const queryStart = originalUrl.indexOf('?');
    return queryStart >= 0 ? originalUrl.slice(queryStart + 1) : '';
}

function splitAdMobSsvSignedQuery(rawQuery) {
    const signatureMarker = '&signature=';
    const signatureIndex = rawQuery.indexOf(signatureMarker);
    if (signatureIndex < 0) return null;

    const signedPart = rawQuery.slice(0, signatureIndex);
    const signatureAndKey = rawQuery.slice(signatureIndex + signatureMarker.length);
    const keyMarker = '&key_id=';
    const keyIndex = signatureAndKey.indexOf(keyMarker);
    if (keyIndex < 0) return null;

    return {
        signedPart,
        signature: decodeURIComponent(signatureAndKey.slice(0, keyIndex)),
        keyId: decodeURIComponent(signatureAndKey.slice(keyIndex + keyMarker.length))
    };
}

function parseAdMobCustomData(rawCustomData) {
    if (typeof rawCustomData !== 'string' || !rawCustomData.trim()) return {};
    try {
        const parsed = JSON.parse(rawCustomData);
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (err) {
        console.warn('AdMob SSV custom_data nije JSON:', err.message);
        return {};
    }
}

function isAllowedAdMobRewardUnit(adUnit) {
    if (!ADMOB_ALLOWED_REWARDED_AD_UNITS.size) return true;
    const value = String(adUnit || '').trim();
    if (!value) return false;
    if (ADMOB_ALLOWED_REWARDED_AD_UNITS.has(value)) return true;
    if (value.includes('/')) return ADMOB_ALLOWED_REWARDED_AD_UNITS.has(value.split('/').pop());
    return ADMOB_ALLOWED_REWARDED_AD_UNITS.has(`ca-app-pub-4319963185096437/${value}`);
}

async function verifyAdMobRewardSsvRequest(req) {
    const rawQuery = getRawAdMobSsvQuery(req);
    const signed = splitAdMobSsvSignedQuery(rawQuery);
    if (!signed || !signed.signature || !signed.keyId) {
        return { ok: false, reason: 'missing_signature' };
    }

    const keys = await getAdMobRewardPublicKeys();
    const publicKey = keys.get(String(signed.keyId));
    if (!publicKey) {
        admobRewardKeyCache = { fetchedAt: 0, keys: new Map() };
        const refreshedKeys = await getAdMobRewardPublicKeys();
        const refreshedPublicKey = refreshedKeys.get(String(signed.keyId));
        if (!refreshedPublicKey) return { ok: false, reason: 'unknown_key_id' };
        return verifyAdMobRewardSignatureAndParams(req, signed, refreshedPublicKey);
    }

    return verifyAdMobRewardSignatureAndParams(req, signed, publicKey);
}

function verifyAdMobRewardSignatureAndParams(req, signed, publicKey) {
    let signedContent;
    try {
        // The Google verifier uses URI.getQuery(): percent escapes are decoded once
        // before signature verification, while parameter order is preserved.
        signedContent = decodeURIComponent(signed.signedPart);
    } catch (_) {
        return { ok: false, reason: 'invalid_encoding' };
    }
    const verifier = crypto.createVerify('sha256');
    verifier.update(signedContent, 'utf8');
    verifier.end();

    const signature = base64UrlToBuffer(signed.signature);
    if (!verifier.verify(publicKey, signature)) {
        return { ok: false, reason: 'invalid_signature' };
    }

    const params = {};
    for (const [key, value] of new URLSearchParams(getRawAdMobSsvQuery(req))) {
        params[key] = value;
    }

    return { ok: true, params };
}

async function recordVerifiedAdMobReward(params) {
    // AdMob URL verification sends a signed callback for a test ad unit.
    // Acknowledge it, but never store or grant a reward for an unknown unit.
    if (!isAllowedAdMobRewardUnit(params.ad_unit)) {
        return { ok: true, recorded: false, reason: 'invalid_ad_unit' };
    }
    if (!MONGO_URI) return { ok: true, recorded: false, reason: 'mongo_unavailable' };

    const customData = parseAdMobCustomData(params.custom_data);
    const uid = sanitizeAdMobUid(params.user_id || customData.uid);
    const nonce = sanitizeAdMobNonce(customData.nonce);
    const transactionId = typeof params.transaction_id === 'string' ? params.transaction_id.trim().substring(0, 160) : '';

    if (!uid || !nonce || !transactionId) {
        return { ok: true, recorded: false, reason: 'missing_uid_nonce_or_transaction' };
    }

    const context = sanitizeAdMobContext(customData.context);
    // Offline undo is completed locally after the SDK reward callback; no server claim follows.
    if (context === 'offline_undo') return { ok: true, recorded: false, reason: 'offline_undo_client_reward' };
    const rewardAmount = Math.max(0, Math.min(MAX_BALANCE, toSafeInt(customData.amount || params.reward_amount, 0)));
    const adTimestamp = parseAdMobTimestamp(params.timestamp);
    const record = {
        transactionId,
        uid,
        nonce,
        context,
        claimData: normalizeAdRewardClaimData(context, customData.claimData),
        adUnit: typeof params.ad_unit === 'string' ? params.ad_unit.substring(0, 120) : '',
        adNetwork: typeof params.ad_network === 'string' ? params.ad_network.substring(0, 120) : '',
        rewardAmount,
        rewardItem: typeof params.reward_item === 'string' ? params.reward_item.substring(0, 80) : '',
        adTimestamp,
        receivedAt: new Date(),
        raw: params
    };

    const result = await AdMobRewardVerification.findOneAndUpdate(
        { transactionId },
        { $setOnInsert: record },
        { upsert: true, new: true }
    );

    return { ok: true, recorded: true, reward: result };
}

async function waitForVerifiedAdMobReward(uid, nonce, contexts, options = {}) {
    if (!REQUIRE_ADMOB_SSV && SERVER_RUNTIME.environment !== 'production') {
        recordMonitorAdOutcome('success');
        return { ok: true, bypassed: true };
    }

    const cleanUid = sanitizeAdMobUid(uid);
    const cleanNonce = sanitizeAdMobNonce(nonce);
    if (!cleanUid || !cleanNonce) {
        return { ok: false, reason: 'ad_verification_required', permanent: false };
    }

    const allowedContexts = Array.isArray(contexts) && contexts.length > 0
        ? [...new Set(contexts.map(sanitizeAdMobContext).filter(Boolean))]
        : [];
    const waitMs = options.timeoutMs || ADMOB_SSV_WAIT_TIMEOUT_MS;
    const deadline = Date.now() + waitMs;
    const minAdTimestamp = Math.max(
        0,
        Date.now() - ADMOB_SSV_MAX_AGE_MS,
        toSafeInt(options.minAdTimestamp, 0)
    );

    while (Date.now() <= deadline) {
        const query = {
            uid: cleanUid,
            nonce: cleanNonce
        };

        if (allowedContexts.length > 0) query.context = { $in: allowedContexts };
        const reward = await AdMobRewardVerification.findOne(query);

        const recoverable = reward && (reward.context.startsWith('shop_') || reward.context === 'undo_tokens' ||
            (reward.context === 'game_double' && reward.claimData?.matchId) ||
            (reward.context === 'daily_double' && reward.claimData?.claimToken));
        if (reward && (reward.claimedAt || (recoverable
            ? reward.adTimestamp >= Math.max(0, toSafeInt(options.minAdTimestamp, 0))
            : reward.adTimestamp >= minAdTimestamp))) {
            recordMonitorAdOutcome('success');
            return { ok: true, reward };
        }
        await sleep(ADMOB_SSV_POLL_MS);
    }

    recordMonitorAdOutcome('error');
    return { ok: false, reason: 'ad_verification_pending', permanent: false, retryAfterMs: 2000 };
}

async function grantVerifiedAdMobReward(uid, verification, claimKey, operation) {
    return adMobRewardClaims.claim(uid, verification, claimKey, operation);
}

function normalizeAdRewardClaimData(context, data = {}) {
    if (context === 'game_double') return {
        matchId: String(data?.matchId || '').slice(0, 128), score: Math.max(0, Math.min(MAX_SCORE, toSafeInt(data?.score, 0)))
    };
    if (context === 'daily_double') return {
        dayKey: String(data?.dayKey || '').slice(0, 10), claimToken: String(data?.claimToken || '').slice(0, 64),
        amount: Math.max(0, Math.min(MAX_DAILY_REWARD, toSafeInt(data?.amount, 0)))
    };
    return {};
}

app.get('/api/admob/reward-ssv', async (req, res) => {
    try {
        const verified = await verifyAdMobRewardSsvRequest(req);
        if (!verified.ok) {
            console.warn(`⚠️ AdMob SSV odbijen: ${verified.reason}`);
            res.status(400).send(verified.reason || 'invalid');
            return;
        }

        const recordResult = await recordVerifiedAdMobReward(verified.params);
        if (recordResult.recorded) {
            console.info('✅ AdMob SSV nagrada verifikovana i upisana.');
            const uid = recordResult.reward?.uid;
            const socketId = uid ? onlinePlayers[uid] : null;
            if (socketId) {
                io.to(socketId).emit('admob_reward_verified', {
                    nonce: recordResult.reward.nonce,
                    context: recordResult.reward.context
                });
            }
        }

        res.status(200).send('OK');
    } catch (err) {
        console.error('❌ AdMob SSV callback greška:', err);
        res.status(500).send('server_error');
    }
});

function sanitizeIdArray(value, maxItems = 150) {
    if (!Array.isArray(value)) return [];
    const seen = new Set();

    value.forEach(item => {
        if (typeof item !== 'string') return;
        const cleaned = item.trim().substring(0, 80);
        if (cleaned) seen.add(cleaned);
    });

    return Array.from(seen).slice(0, maxItems);
}

function filterIdsByCategory(items, allowedIds) {
    return sanitizeIdArray(items).filter(id => allowedIds.has(id));
}

function sumTrophyRewards(trophyIds) {
    return sanitizeIdArray(trophyIds).reduce((sum, id) => sum + (TROPHY_REWARDS[id] || 0), 0);
}

function sanitizeTrophyIds(trophyIds) {
    return sanitizeIdArray(trophyIds).filter(id => ALL_TROPHY_IDS.has(id));
}

async function ensureTrophyRewardLedger(user) {
    if (!user) return [];

    if (Array.isArray(user.claimedTrophyRewards)) {
        return sanitizeTrophyIds(user.claimedTrophyRewards);
    }

    const initialLedger = sanitizeTrophyIds(user.unlockedTrophies);
    user.claimedTrophyRewards = initialLedger;
    if (typeof user.unmarkModified === 'function') {
        user.unmarkModified('claimedTrophyRewards');
    }

    try {
        const query = user._id
            ? { _id: user._id, claimedTrophyRewards: { $exists: false } }
            : { firebaseUid: user.firebaseUid, claimedTrophyRewards: { $exists: false } };
        await UserProfile.updateOne(query, { $set: { claimedTrophyRewards: initialLedger } });
    } catch (err) {
        console.warn('⚠️ Trophy reward ledger inicijalizacija nije uspela:', err.message);
        throw err;
    }

    return initialLedger;
}

function getRequestedUnlockSet(stats) {
    return new Set([
        ...sanitizeIdArray(stats?.unlockedSkins),
        ...sanitizeIdArray(stats?.unlockedEffects),
        ...sanitizeIdArray(stats?.yamb_unlocked),
        ...sanitizeIdArray(stats?.unlockedThemes)
    ]);
}

function getExistingUnlockSet(user) {
    return new Set([
        ...sanitizeIdArray(user?.unlockedSkins),
        ...sanitizeIdArray(user?.unlockedEffects),
        ...sanitizeIdArray(user?.yamb_unlocked),
        ...sanitizeIdArray(user?.unlockedTrophies)
    ]);
}

function getShopItemDiscountedPrice(price) {
    return Math.max(0, Math.floor(Math.max(0, toSafeInt(price, 0)) * SHOP_DISCOUNT_MULTIPLIER));
}

function getShopDiscountAdContext(itemId) {
    return `shop_discount:${String(itemId || '').trim()}`;
}

function getShopAdUnlockAdContext(itemId) {
    return `shop_ad_unlock:${String(itemId || '').trim()}`;
}

function getShopAdUnlockTarget(itemId) {
    return Math.max(0, toSafeInt(SHOP_AD_UNLOCK_TARGETS[String(itemId || '').trim()], 0));
}

function isPaidShopUnlockId(id) {
    return !SHOP_AD_UNLOCK_IDS.has(id) && Math.max(0, toSafeInt(SHOP_ITEM_PRICES[id], 0)) > 0;
}

function normalizeShopDiscounts(value, now = Date.now()) {
    if (!value || typeof value !== 'object') return {};

    const clean = {};
    Object.entries(value).forEach(([rawId, rawEntry]) => {
        const id = String(rawId || '').trim().substring(0, 80);
        const price = SHOP_ITEM_PRICES[id];
        if (typeof price !== 'number' || price <= 0) return;

        const entry = rawEntry && typeof rawEntry === 'object' ? rawEntry : {};
        const expiresAt = Math.max(0, toSafeInt(entry.expiresAt, 0));
        if (expiresAt <= now) return;

        clean[id] = {
            claimedAt: Math.max(0, Math.min(expiresAt, toSafeInt(entry.claimedAt, now))),
            expiresAt
        };
    });

    return clean;
}

function normalizeShopAdUnlocks(value) {
    if (!value || typeof value !== 'object') return {};

    const clean = {};
    Object.entries(value).forEach(([rawId, rawEntry]) => {
        const id = String(rawId || '').trim().substring(0, 80);
        const target = getShopAdUnlockTarget(id);
        if (target <= 0) return;

        const entry = rawEntry && typeof rawEntry === 'object' ? rawEntry : {};
        const progress = Math.max(0, Math.min(target, toSafeInt(entry.progress, 0)));
        clean[id] = {
            progress,
            target,
            updatedAt: Math.max(0, toSafeInt(entry.updatedAt, 0))
        };
    });

    return clean;
}

function addUnlockedShopItemToUser(user, itemId) {
    if (!user || !itemId) return false;

    let changed = false;
    const addToField = (field, unlockId = itemId) => {
        const current = sanitizeIdArray(user[field]);
        if (current.includes(unlockId)) return;
        current.push(unlockId);
        user[field] = current;
        changed = true;
    };

    addToField('yamb_unlocked');
    if (SKIN_UNLOCK_IDS.has(itemId)) addToField('unlockedSkins');
    if (EFFECT_UNLOCK_IDS.has(itemId)) addToField('unlockedEffects');
    const giftSkin = THEME_GIFT_SKINS[itemId];
    if (giftSkin) {
        addToField('yamb_unlocked', giftSkin);
        addToField('unlockedSkins', giftSkin);
        user.activeSkin = giftSkin;
        changed = true;
    }

    return changed;
}

const shopPurchases = createShopPurchases({ connection: mongoose.connection, profiles: UserProfile, purchases: ShopPurchase,
    profileWrites, guardWrite: accountDeletion.guardWrite, limit: MAX_BALANCE,
    itemFor: id => typeof SHOP_ITEM_PRICES[id] === 'number' ? {
        id, price: SHOP_ITEM_PRICES[id], adUnlock: SHOP_AD_UNLOCK_IDS.has(id), themeGift: !!GIFT_SKIN_THEMES[id],
        req: id === 'thunder' ? 'sveti_ilija' : ''
    } : null,
    ownedItems: getExistingUnlockSet, discountFor: (user, id) => normalizeShopDiscounts(user.shopDiscounts)[id],
    addItem: addUnlockedShopItemToUser });

function getPaidUnlockPurchaseSummary(requestedUnlocks, existingUnlocks, requestedTrophies, pendingDiscounts = {}) {
    const trophySet = new Set(sanitizeIdArray(requestedTrophies));
    const discountState = normalizeShopDiscounts(pendingDiscounts);
    let total = 0;
    const paidIds = [];
    const discountedIds = [];

    requestedUnlocks.forEach(id => {
        if (GIFT_SKIN_THEMES[id] || RETIRED_SKIN_IDS.has(id)) return;
        if (existingUnlocks.has(id) || FREE_UNLOCK_IDS.has(id) || trophySet.has(id)) return;
        if (!isPaidShopUnlockId(id)) {
            total += 50000;
            return;
        }
        const price = SHOP_ITEM_PRICES[id];
        paidIds.push(id);
        if (discountState[id]) {
            total += getShopItemDiscountedPrice(price);
            discountedIds.push(id);
            return;
        }
        total += Math.max(0, price);
    });

    return { total, paidIds, discountedIds };
}

function getPaidUnlockCost(requestedUnlocks, existingUnlocks, requestedTrophies, pendingDiscounts = {}) {
    return getPaidUnlockPurchaseSummary(requestedUnlocks, existingUnlocks, requestedTrophies, pendingDiscounts).total;
}

function estimateEconomyCeiling(stats) {
    const tournamentWins = Math.max(0, toSafeInt(stats?.tournamentWins));
    const trophyRewards = sumTrophyRewards(stats?.unlockedTrophies);

    return Math.min(
        MAX_BALANCE,
        1000 + trophyRewards + (tournamentWins * MAX_TOURNEY_REWARD) + 50000
    );
}

function calculateAllowedBalanceIncrease(user, stats) {
    const todayStr = getDailyChallengeDayKey();
    const legacyTodayStr = getLegacyDailyDayKey();
    const requestedDailyReward = Math.max(0, Math.min(MAX_DAILY_REWARD, toSafeInt(stats?.dailyRewardAmount, 0)));
    const expectedDailyReward = user?.firebaseUid ? getDailyChallengeForUid(user.firebaseUid).reward : 0;
    const dailyRewardMatchesChallenge = requestedDailyReward === expectedDailyReward ||
        requestedDailyReward === expectedDailyReward * 2;
    const dailyStartedToday = isDailyKeyToday(user.lastDaily, todayStr, legacyTodayStr) ||
        isDailyKeyToday(stats?.lastDaily, todayStr, legacyTodayStr);
    const dailyClaimRequested = isDailyKeyToday(stats?.dailyRewardClaimed, todayStr, legacyTodayStr) &&
        requestedDailyReward > 0 &&
        dailyRewardMatchesChallenge;
    const dailyAllowance = !REQUIRE_ADMOB_SSV &&
        dailyStartedToday &&
        dailyClaimRequested &&
        !isDailyKeyToday(user.lastDailyRewardClaimed, todayStr, legacyTodayStr)
        ? requestedDailyReward
        : 0;

    return dailyAllowance;
}

function clearPendingGameRewardSession(uid, rewardSession) {
    if (!uid || !rewardSession) return;
    if (rewardSession.socketId) delete pendingGameRewards[rewardSession.socketId];
    if (pendingGameRewardsByUid[uid] === rewardSession) delete pendingGameRewardsByUid[uid];
}

function getGameRewardAdMinTimestamp(completedMatch, rewardSession) {
    const finishedAtMs = new Date(completedMatch?.finishedAt || completedMatch?.createdAt).getTime();
    return (Number.isFinite(finishedAtMs) ? finishedAtMs : rewardSession.createdAt) - 5000;
}

function openPendingGameRewardSession(uid, socketId, matchId, score, mode) {
    if (!uid || !socketId || !matchId) return null;

    const rewardSession = {
        uid,
        socketId,
        matchId,
        score: Math.max(0, Math.min(MAX_SCORE, toSafeInt(score, 0))),
        mode: String(mode || 'Solo').substring(0, 24),
        createdAt: Date.now()
    };
    const previousRewardSession = pendingGameRewardsByUid[uid];
    if (previousRewardSession && previousRewardSession.socketId) {
        delete pendingGameRewards[previousRewardSession.socketId];
    }
    pendingGameRewards[socketId] = rewardSession;
    pendingGameRewardsByUid[uid] = rewardSession;

    setTimeout(() => {
        if (pendingGameRewards[socketId] === rewardSession) delete pendingGameRewards[socketId];
        if (pendingGameRewardsByUid[uid] === rewardSession) delete pendingGameRewardsByUid[uid];
    }, GAME_REWARD_CLAIM_WINDOW_MS);

    return rewardSession;
}

async function resolvePendingGameRewardSession(uid, socketId, data = {}) {
    const requestedMatchId = String(data?.matchId || '').trim().substring(0, 128);
    let rewardSession = pendingGameRewards[socketId] || pendingGameRewardsByUid[uid];

    if (rewardSession && rewardSession.uid === uid) {
        const sessionIsCurrent = Date.now() - rewardSession.createdAt <= GAME_REWARD_CLAIM_WINDOW_MS;
        const requestedSessionMatches = !requestedMatchId || rewardSession.matchId === requestedMatchId;
        if (sessionIsCurrent && requestedSessionMatches) {
            return { ok: true, rewardSession };
        }
        clearPendingGameRewardSession(uid, rewardSession);
    }

    if (!requestedMatchId) {
        return { ok: false, reason: 'missing_reward_session', permanent: false };
    }

    const submittedScore = Number(data?.score);
    const expectedScore = Number.isInteger(submittedScore) ? Math.floor(submittedScore) : null;
    const verifiedMatch = await findVerifiedMatchParticipant(uid, requestedMatchId, expectedScore);
    if (!verifiedMatch.ok) {
        return { ok: false, reason: verifiedMatch.reason, permanent: false };
    }

    rewardSession = openPendingGameRewardSession(
        uid,
        socketId,
        verifiedMatch.matchId,
        verifiedMatch.score,
        verifiedMatch.result.mode
    );
    if (!rewardSession) {
        return { ok: false, reason: 'missing_reward_session', permanent: false };
    }

    return { ok: true, rewardSession, restored: true };
}

async function ensureGameRewardScoreRecord(uid, matchId) {
    const storedScore = await Score.findOne({ playerId: uid, matchId }).select('recordAchievements').lean();
    if (storedScore) return storedScore;

    // Reuse the verified score writer before finalizing an economic entitlement.
    const verified = await findVerifiedMatchParticipant(uid, matchId);
    if (!verified.ok) return null;
    const persisted = await persistLeaderboardScoreRecord({
        uid, matchId: verified.matchId, playerName: verified.participant.name,
        score: verified.score, mode: verified.result.mode,
        date: verified.result.finishedAt || verified.result.createdAt || Date.now(),
        notifyRecords: false, silent: true
    });
    return persisted.ok ? persisted.score : null;
}

async function claimVerifiedGameRewardBalance(uid, matchId, reward, session = null) {
    if (!profileWrites.owns(uid)) return profileWrites.run(uid, () => claimVerifiedGameRewardBalance(uid, matchId, reward, session));
    if (!session) return mongoose.connection.transaction(tx => claimVerifiedGameRewardBalance(uid, matchId, reward, tx),
        { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } });
    const safeReward = Math.max(0, Math.min(MAX_REWARD_PER_GAME, toSafeInt(reward, 0)));
    const match = await MatchResult.findOne({ matchId, 'participants.uid': uid }, null, { session });
    const user = await UserProfile.findOne({ firebaseUid: uid }, null, { session });
    if (!match || !user) return { ok: false, claimed: false, user };
    const key = crypto.createHash('sha256').update(uid).digest('hex');
    const previous = match.rewardPayouts?.[key];
    const legacyClaimed = !previous && ((match.rewardClaimedUids || []).includes(uid) || hasUserClaimedGameReward(user, matchId));
    const delta = legacyClaimed ? 0 : Math.max(0, safeReward - Math.max(0, toSafeInt(previous?.amount, 0)));
    if (delta > 0) {
        changeDucats(user, delta, MAX_BALANCE);
        user.claimedGameRewardIds = [...new Set([...(user.claimedGameRewardIds || []), matchId])].slice(-RECENT_MATCH_RESULT_MEMORY);
        user.markModified('claimedGameRewardIds');
        await user.save({ session });
    }
    await MatchResult.updateOne({ matchId, 'participants.uid': uid }, {
        $addToSet: { rewardClaimedUids: uid },
        $set: { updatedAt: new Date(), ...(delta > 0 ? { [`rewardPayouts.${key}`]: { amount: safeReward } } : {}) }
    }, { session });
    return { ok: true, claimed: delta > 0, reward: delta, user };
}

function filterAllowedUnlocks(clientItems, serverItems, requestedTrophies, acceptPaidUnlocks, ownedThemes = []) {
    const themeSet = new Set(['dark', 'light', 'medium', 'winter', ...sanitizeIdArray(ownedThemes)]);
    const giftAllowed = id => !GIFT_SKIN_THEMES[id] || themeSet.has(GIFT_SKIN_THEMES[id]);
    const serverSet = new Set(sanitizeIdArray(serverItems).filter(id => !RETIRED_SKIN_IDS.has(id) && giftAllowed(id)));
    const trophySet = new Set(sanitizeIdArray(requestedTrophies));

    sanitizeIdArray(clientItems).forEach(id => {
        if (RETIRED_SKIN_IDS.has(id) || !giftAllowed(id)) return;
        if (GIFT_SKIN_THEMES[id]) {
            serverSet.add(id);
            return;
        }
        if (serverSet.has(id) || FREE_UNLOCK_IDS.has(id) || trophySet.has(id) || (acceptPaidUnlocks && isPaidShopUnlockId(id))) {
            serverSet.add(id);
        }
    });

    return Array.from(serverSet);
}

function clampSafeInt(value, min, max, fallback = 0) {
    return Math.max(min, Math.min(max, toSafeInt(value, fallback)));
}

function normalizeProfileStats(stats) {
    const games = clampSafeInt(stats?.games, 0, MAX_PROFILE_GAMES);
    const penaltyPoints = clampSafeInt(stats?.penaltyPoints, 0, MAX_PENALTY_POINTS);
    const competitiveLimit = games + Math.min(penaltyPoints, MAX_PROFILE_COMPETITIVE_BUFFER);

    let wins = clampSafeInt(stats?.wins, 0, competitiveLimit);
    let losses = clampSafeInt(stats?.losses, 0, competitiveLimit);

    if (wins + losses > competitiveLimit) {
        losses = Math.max(0, competitiveLimit - wins);
    }

    const highscore = clampSafeInt(stats?.highscore, 0, MAX_SCORE);
    const totalScoreSum = clampSafeInt(stats?.totalScoreSum, 0, games * MAX_SCORE);
    const tournamentWins = clampSafeInt(stats?.tournamentWins, 0, games);
    const maxWinStreak = clampSafeInt(stats?.maxWinStreak, 0, wins);
    const currentWinStreak = clampSafeInt(stats?.currentWinStreak, 0, maxWinStreak);

    return {
        games,
        wins,
        losses,
        highscore,
        totalScoreSum,
        tournamentWins,
        maxWinStreak,
        currentWinStreak,
        penaltyPoints
    };
}

function hasProfileStatsPayload(stats, normalizedStats = normalizeProfileStats(stats)) {
    return normalizedStats.games > 0 ||
        normalizedStats.wins > 0 ||
        normalizedStats.losses > 0 ||
        normalizedStats.highscore > 0 ||
        normalizedStats.totalScoreSum > 0 ||
        normalizedStats.tournamentWins > 0 ||
        sanitizeIdArray(stats?.unlockedTrophies).length > 0;
}

function isProgressTrophyEarned(trophyId, stats) {
    switch (trophyId) {
        case 'first_play': return stats.games >= 1;
        case 'apprentice': return stats.games >= 10;
        case 'veteran': return stats.games >= 50;
        case 'score_1000': return stats.highscore >= 1000;
        case 'grandmaster': return stats.highscore >= 1250;
        case 'legend': return stats.highscore >= 2000;
        case 'mythic': return stats.highscore >= 2500;
        case 'godlike': return stats.highscore >= 3000;
        default: return false;
    }
}

function getTrophyCell(sheet, col, row) {
    const colData = sheet && typeof sheet === 'object' && sheet[col] && typeof sheet[col] === 'object'
        ? sheet[col]
        : null;
    if (!colData || !Object.prototype.hasOwnProperty.call(colData, row)) return null;

    const value = colData[row];
    if (value === null || value === undefined || value === '') return null;

    const num = Number(value);
    if (!Number.isFinite(num)) return null;
    return Math.max(0, Math.min(MAX_SCORE, Math.floor(num)));
}

function sumTopRows(sheet, col) {
    return ['1', '2', '3', '4', '5', '6'].reduce((total, row) => total + (getTrophyCell(sheet, col, row) || 0), 0);
}

function hasOnlyYambZeros(sheet) {
    let hasYambZero = false;

    return KOLONE.every(col => REDOVI_IGRA.every(row => {
        const value = getTrophyCell(sheet, col, row);
        if (value === null) return false;
        if (value !== 0) return true;
        if (row !== 'Yamb') return false;
        hasYambZero = true;
        return true;
    })) && hasYambZero;
}

function isBelgradeNightOwlHour() {
    try {
        const hourString = new Intl.DateTimeFormat('en-US', {
            hour: 'numeric',
            hour12: false,
            timeZone: 'Europe/Belgrade'
        }).format(new Date());
        const hour = Number(hourString);
        return hour >= 3 && hour <= 5;
    } catch (err) {
        const hour = new Date().getHours();
        return hour >= 3 && hour <= 5;
    }
}

function normalizeTrophyProof(rawProof) {
    const proof = rawProof && typeof rawProof === 'object' ? rawProof : {};
    const flags = proof.flags && typeof proof.flags === 'object' ? proof.flags : {};
    const stats = proof.stats && typeof proof.stats === 'object' ? proof.stats : {};

    return {
        finalScore: clampSafeInt(proof.finalScore, 0, MAX_SCORE),
        sheet: proof.sheet && typeof proof.sheet === 'object' ? proof.sheet : {},
        mode: typeof proof.mode === 'string' ? proof.mode.substring(0, 30) : '',
        flags: {
            hasProphet: flags.hasProphet === true,
            hasSvetiIlija: flags.hasSvetiIlija === true,
            scoreDiff: clampSafeInt(flags.scoreDiff, -MAX_SCORE, MAX_SCORE),
            localHour: Number.isInteger(Number(flags.localHour)) && Number(flags.localHour) >= 0 && Number(flags.localHour) <= 23
                ? Number(flags.localHour)
                : null
        },
        stats: normalizeProfileStats({
            ...stats,
            highscore: Math.max(toSafeInt(stats.highscore), toSafeInt(proof.finalScore))
        })
    };
}

function getTrophyProgressStats(user, proof) {
    const serverStats = normalizeProfileStats({
        games: user?.games,
        wins: user?.wins,
        losses: user?.losses,
        highscore: user?.highscore,
        totalScoreSum: user?.totalScoreSum,
        tournamentWins: user?.tournamentWins,
        maxWinStreak: user?.maxWinStreak,
        currentWinStreak: user?.currentWinStreak,
        penaltyPoints: user?.penaltyPoints
    });

    return {
        games: Math.max(serverStats.games, proof.stats.games),
        wins: Math.max(serverStats.wins, proof.stats.wins),
        losses: Math.max(serverStats.losses, proof.stats.losses),
        highscore: Math.max(serverStats.highscore, proof.stats.highscore, proof.finalScore),
        totalScoreSum: Math.max(serverStats.totalScoreSum, proof.stats.totalScoreSum),
        tournamentWins: Math.max(serverStats.tournamentWins, proof.stats.tournamentWins),
        maxWinStreak: Math.max(serverStats.maxWinStreak, proof.stats.maxWinStreak),
        currentWinStreak: Math.max(serverStats.currentWinStreak, proof.stats.currentWinStreak),
        penaltyPoints: Math.max(serverStats.penaltyPoints, proof.stats.penaltyPoints)
    };
}

function isSpecialTrophyEarned(trophyId, proof) {
    const sheet = proof.sheet;

    switch (trophyId) {
        case 'kafana':
            return proof.mode === 'Hotseat';
        case 'surgeon':
            return REDOVI_IGRA.every(row => {
                const value = getTrophyCell(sheet, 'Ručno', row);
                return value !== null && value !== 0;
            });
        case 'immortal':
            return KOLONE.every(col => REDOVI_IGRA.every(row => {
                const value = getTrophyCell(sheet, col, row);
                return value !== null && value !== 0;
            }));
        case 'minimal':
            return KOLONE.some(col => {
                const value = getTrophyCell(sheet, col, 'Min');
                return value !== null && value > 0 && value < 7;
            });
        case 'math':
            return KOLONE.some(col => sumTopRows(sheet, col) === 63);
        case 'concrete':
            return KOLONE.every(col => {
                const value = getTrophyCell(sheet, col, 'Kenta');
                return value !== null && value > 0;
            });
        case 'perfectionist':
            return KOLONE.every(col => sumTopRows(sheet, col) >= 60);
        case 'miner':
            return KOLONE.some(col => {
                const max = getTrophyCell(sheet, col, 'Max');
                const min = getTrophyCell(sheet, col, 'Min');
                const one = getTrophyCell(sheet, col, '1');
                return max !== null && min !== null && one !== null && ((max - min) * one) > 60;
            });
        case 'prophet':
            return proof.flags.hasProphet;
        case 'sveti_ilija':
            return proof.flags.hasSvetiIlija;
        case 'sniper': {
            const value = getTrophyCell(sheet, 'Najava', 'Yamb');
            return value !== null && value > 0;
        }
        case 'hazard': {
            const value = getTrophyCell(sheet, 'Ručno', 'Yamb');
            return value !== null && value > 0;
        }
        case 'firecracker':
            return KOLONE.filter(col => {
                const value = getTrophyCell(sheet, col, 'Yamb');
                return value !== null && value > 0;
            }).length >= 5;
        case 'potato':
            return KOLONE.some(col => getTrophyCell(sheet, col, 'Yamb') === 0);
        case 'achilles':
            return hasOnlyYambZeros(sheet);
        case 'night_owl':
            return proof.flags.localHour === null
                ? isBelgradeNightOwlHour()
                : proof.flags.localHour >= 3 && proof.flags.localHour <= 5;
        case 'close_call': {
            if (!['Hotseat', 'Online', 'AI'].includes(proof.mode)) return false;
            const diff = Math.abs(proof.flags.scoreDiff);
            return diff > 0 && diff < 5;
        }
        case 'spite':
            return ['Hotseat', 'Online', 'AI'].includes(proof.mode) && proof.flags.scoreDiff >= 200;
        default:
            return false;
    }
}

function isTrophyClaimEarned(trophyId, user, rawProof) {
    const proof = normalizeTrophyProof(rawProof);
    const progressStats = getTrophyProgressStats(user, proof);

    if (isProgressTrophyEarned(trophyId, progressStats)) return true;
    if (!SPECIAL_TROPHY_IDS.has(trophyId)) return false;

    return isSpecialTrophyEarned(trophyId, proof);
}

function filterAllowedTrophies(stats, clientTrophies, serverTrophies = [], allowLegacySpecial = false) {
    const accepted = new Set(
        sanitizeIdArray(serverTrophies).filter(id => ALL_TROPHY_IDS.has(id))
    );

    sanitizeIdArray(clientTrophies).forEach(id => {
        if (!ALL_TROPHY_IDS.has(id)) return;
        if (accepted.has(id) || isProgressTrophyEarned(id, stats)) {
            accepted.add(id);
            return;
        }
        if (allowLegacySpecial && stats.games > 0 && SPECIAL_TROPHY_IDS.has(id)) {
            accepted.add(id);
        }
    });

    return Array.from(accepted);
}

function buildInitialProfileState(stats, verifiedTournamentWins = 0) {
    const normalized = normalizeProfileStats(stats);
    normalized.tournamentWins = Math.max(0, toSafeInt(verifiedTournamentWins, 0));
    const hasPayload = hasProfileStatsPayload(stats, normalized);
    const unlockedTrophies = filterAllowedTrophies(normalized, stats?.unlockedTrophies, [], hasPayload);

    return {
        stats: normalized,
        unlockedTrophies,
        hasPayload
    };
}

function applyProfileStatsGuard(user, stats) {
    const incoming = normalizeProfileStats(stats);
    const hasPayload = hasProfileStatsPayload(stats, incoming);
    const allowLegacyImport = !user.statsMigrationApplied && hasPayload;
    if (allowLegacyImport && user.$locals) user.$locals.statisticsMailSuppressed = true;

    const oldStats = {
        games: Math.max(0, toSafeInt(user.games)),
        wins: Math.max(0, toSafeInt(user.wins)),
        losses: Math.max(0, toSafeInt(user.losses)),
        highscore: Math.max(0, toSafeInt(user.highscore)),
        totalScoreSum: Math.max(0, toSafeInt(user.totalScoreSum)),
        tournamentWins: Math.max(0, toSafeInt(user.tournamentWins)),
        maxWinStreak: Math.max(0, toSafeInt(user.maxWinStreak)),
        currentWinStreak: Math.max(0, toSafeInt(user.currentWinStreak)),
        penaltyPoints: Math.max(0, toSafeInt(user.penaltyPoints))
    };

    const maxGameDelta = allowLegacyImport ? MAX_PROFILE_LEGACY_GAME_IMPORT : 0;
    const requestedGameDelta = Math.max(0, incoming.games - oldStats.games);
    const acceptedGameDelta = Math.min(requestedGameDelta, maxGameDelta);

    if (requestedGameDelta > maxGameDelta) {
        console.log(`🚨 STATS GUARD: Ograničen skok partija sa ${oldStats.games} na ${incoming.games}. Prihvatam +${acceptedGameDelta}.`);
    }

    user.games = oldStats.games + acceptedGameDelta;

    const oldCompetitiveTotal = oldStats.wins + oldStats.losses;
    const requestedWinsDelta = Math.max(0, incoming.wins - oldStats.wins);
    const requestedLossesDelta = Math.max(0, incoming.losses - oldStats.losses);
    const legacyCompetitiveRoom = allowLegacyImport
        ? Math.max(0, user.games + Math.min(incoming.penaltyPoints, MAX_PROFILE_COMPETITIVE_BUFFER) - oldCompetitiveTotal)
        : 0;
    const recentTechnicalResult = getRecentServerTechnicalResult(user.firebaseUid);
    const isServerTechnicalEcho = !allowLegacyImport &&
        acceptedGameDelta === 0 &&
        recentTechnicalResult &&
        (
            (recentTechnicalResult.resultType === 'win' && requestedWinsDelta === 1 && requestedLossesDelta === 0) ||
            (recentTechnicalResult.resultType === 'loss' && requestedLossesDelta === 1 && requestedWinsDelta === 0)
        );
    let remainingCompetitiveDelta = allowLegacyImport && !isServerTechnicalEcho
        ? acceptedGameDelta + legacyCompetitiveRoom + 1
        : 0;

    const acceptedWinsDelta = Math.min(requestedWinsDelta, remainingCompetitiveDelta);
    user.wins = oldStats.wins + acceptedWinsDelta;
    remainingCompetitiveDelta -= acceptedWinsDelta;

    const acceptedLossesDelta = Math.min(requestedLossesDelta, remainingCompetitiveDelta);
    user.losses = oldStats.losses + acceptedLossesDelta;

    if (isServerTechnicalEcho) {
        console.log(`🛡️ STATS GUARD: Ignorišem eho serverske tehničke ${recentTechnicalResult.resultType === 'win' ? 'pobede' : 'kazne'} za ${user.playerName || user.firebaseUid}.`);
    } else if (requestedWinsDelta + requestedLossesDelta > acceptedWinsDelta + acceptedLossesDelta) {
        console.log(`🚨 STATS GUARD: Ograničen skok W/L statistike za ${user.playerName || user.firebaseUid}.`);
    }

    user.highscore = allowLegacyImport
        ? Math.max(oldStats.highscore, Math.min(incoming.highscore, MAX_SCORE))
        : oldStats.highscore;

    const maxTotalScoreSum = Math.min(
        user.games * MAX_SCORE,
        oldStats.totalScoreSum + (acceptedGameDelta * MAX_SCORE) + (allowLegacyImport ? MAX_SCORE : 0)
    );
    if (incoming.totalScoreSum > maxTotalScoreSum) {
        console.log(`🚨 STATS GUARD: Ograničen totalScoreSum sa ${incoming.totalScoreSum} na ${maxTotalScoreSum}.`);
    }
    user.totalScoreSum = Math.max(oldStats.totalScoreSum, Math.min(incoming.totalScoreSum, maxTotalScoreSum));

    const requestedTournamentDelta = Math.max(0, incoming.tournamentWins - oldStats.tournamentWins);
    const acceptedTournamentDelta = 0;
    if (requestedTournamentDelta > acceptedTournamentDelta) {
        console.log(`🚨 STATS GUARD: Ograničen skok turnirskih pobeda sa ${oldStats.tournamentWins} na ${incoming.tournamentWins}.`);
    }
    user.tournamentWins = oldStats.tournamentWins + acceptedTournamentDelta;

    user.penaltyPoints = Math.max(oldStats.penaltyPoints, Math.min(incoming.penaltyPoints, MAX_PENALTY_POINTS));

    const nextMaxWinStreak = Math.max(oldStats.maxWinStreak, Math.min(incoming.maxWinStreak, user.wins));
    let nextCurrentWinStreak = Math.min(oldStats.currentWinStreak, nextMaxWinStreak);

    if (allowLegacyImport) {
        nextCurrentWinStreak = Math.min(
            Math.max(nextCurrentWinStreak, incoming.currentWinStreak),
            nextMaxWinStreak
        );
    } else if (acceptedLossesDelta > 0 && incoming.currentWinStreak === 0) {
        nextCurrentWinStreak = 0;
    } else if (acceptedWinsDelta > 0) {
        nextCurrentWinStreak = Math.min(
            Math.max(oldStats.currentWinStreak + acceptedWinsDelta, incoming.currentWinStreak),
            nextMaxWinStreak
        );
    }

    user.maxWinStreak = nextMaxWinStreak;
    user.currentWinStreak = nextCurrentWinStreak;

    const acceptedStats = {
        games: user.games,
        wins: user.wins,
        losses: user.losses,
        highscore: user.highscore,
        totalScoreSum: user.totalScoreSum,
        tournamentWins: user.tournamentWins,
        maxWinStreak: user.maxWinStreak,
        currentWinStreak: user.currentWinStreak,
        penaltyPoints: user.penaltyPoints
    };
    const acceptedTrophies = filterAllowedTrophies(acceptedStats, stats?.unlockedTrophies, user.unlockedTrophies, allowLegacyImport);

    if (allowLegacyImport) {
        user.statsMigrationApplied = true;
        user.statsMigratedAt = Date.now();
    }

    return {
        oldStats,
        incomingStats: incoming,
        acceptedStats,
        acceptedTrophies,
        acceptedGameDelta,
        acceptedTournamentDelta,
        allowLegacyImport
    };
}

function pickAllowedInventoryItem(requested, allowedItems, fallback, defaultId) {
    const allowedSet = new Set(sanitizeIdArray(allowedItems));
    const requestedId = sanitizeIdArray([requested], 1)[0];
    const fallbackId = sanitizeIdArray([fallback], 1)[0];

    if (requestedId && allowedSet.has(requestedId)) return requestedId;
    if (fallbackId && allowedSet.has(fallbackId)) return fallbackId;
    return defaultId;
}

function normalizeActiveSelections(user, fallbackActive = {}) {
    const skinItems = filterIdsByCategory([
        ...sanitizeIdArray(user.unlockedSkins),
        ...sanitizeIdArray(user.yamb_unlocked),
        ...Array.from(FREE_UNLOCK_IDS)
    ], SKIN_UNLOCK_IDS);
    const effectItems = filterIdsByCategory([
        ...sanitizeIdArray(user.unlockedEffects),
        ...sanitizeIdArray(user.yamb_unlocked),
        ...Array.from(FREE_UNLOCK_IDS)
    ], EFFECT_UNLOCK_IDS);
    const themeItems = filterIdsByCategory([
        ...sanitizeIdArray(user.yamb_unlocked),
        ...Array.from(FREE_UNLOCK_IDS)
    ], THEME_UNLOCK_IDS);

    user.activeSkin = pickAllowedInventoryItem(user.activeSkin, skinItems, fallbackActive.activeSkin, 'default');
    user.activeEffect = pickAllowedInventoryItem(user.activeEffect, effectItems, fallbackActive.activeEffect, 'confetti');
    user.activeTheme = pickAllowedInventoryItem(user.activeTheme, themeItems, fallbackActive.activeTheme, 'dark');
}

function hasMeaningfulStoredProfile(user) {
    if (!user) return false;

    const numericFields = [
        'games',
        'wins',
        'losses',
        'highscore',
        'totalScoreSum',
        'balance',
        'undoTokens',
        'currentWinStreak',
        'maxWinStreak',
        'tournamentWins',
        'penaltyPoints'
    ];
    if (numericFields.some(field => Math.max(0, toSafeInt(user[field], 0)) > 0)) return true;

    const unlockFields = ['unlockedTrophies', 'unlockedSkins', 'unlockedEffects', 'yamb_unlocked'];
    if (unlockFields.some(field => sanitizeIdArray(user[field]).some(id => !FREE_UNLOCK_IDS.has(id)))) return true;

    const leagueData = user.leagueData || {};
    if (Math.max(0, toSafeInt(leagueData.baselineScore, 0)) > 0 ||
        Math.max(0, toSafeInt(leagueData.quarterlyScore, 0)) > 0) {
        return true;
    }

    return user.h2hStats && typeof user.h2hStats === 'object' && Object.keys(user.h2hStats).length > 0;
}

async function backupMeaningfulProfile(user, reason = 'profile_sync') {
    if (!MONGO_URI || !hasMeaningfulStoredProfile(user)) return;

    try {
        const rawProfile = typeof user.toObject === 'function'
            ? user.toObject({ depopulate: true, versionKey: false })
            : { ...user };
        delete rawProfile._id;

        await UserProfileBackup.create({
            firebaseUid: user.firebaseUid,
            playerName: user.playerName || '',
            reason,
            profile: rawProfile
        });

        const oldBackups = await UserProfileBackup.find({ firebaseUid: user.firebaseUid })
            .sort({ createdAt: -1 })
            .skip(PROFILE_BACKUP_KEEP_LIMIT)
            .select('_id')
            .lean();

        if (oldBackups.length > 0) {
            await UserProfileBackup.deleteMany({ _id: { $in: oldBackups.map(item => item._id) } });
        }
    } catch (err) {
        console.warn(`⚠️ PROFILE BACKUP: Nije uspelo čuvanje snapshot-a za ${user.playerName || user.firebaseUid}:`, err.message);
    }
}

function isEmptyClientProfileSnapshot(stats = {}) {
    const normalized = normalizeProfileStats(stats);
    if (hasProfileStatsPayload(stats, normalized)) return false;
    if (Math.max(0, toSafeInt(stats.balance, 0)) > 0) return false;
    if (Math.max(0, toSafeInt(stats.undoTokens, 0)) > 0) return false;

    const unlockFields = ['unlockedSkins', 'unlockedEffects', 'yamb_unlocked', 'unlockedThemes'];
    if (unlockFields.some(field => sanitizeIdArray(stats[field]).some(id => !FREE_UNLOCK_IDS.has(id)))) return false;

    const leagueData = stats.leagueData || {};
    if (Math.max(0, toSafeInt(leagueData.baselineScore, 0)) > 0 ||
        Math.max(0, toSafeInt(leagueData.quarterlyScore, 0)) > 0) {
        return false;
    }

    return !(stats.h2hStats && typeof stats.h2hStats === 'object' && Object.keys(stats.h2hStats).length > 0);
}

function buildInitialEconomyState(stats, acceptedTrophies = null) {
    const requestedTrophies = acceptedTrophies ? sanitizeIdArray(acceptedTrophies) : sanitizeIdArray(stats?.unlockedTrophies);
    const requestedUnlocks = getRequestedUnlockSet(stats);
    const requestedPaidUnlockCost = getPaidUnlockCost(requestedUnlocks, new Set(requestedTrophies), requestedTrophies);
    const economyCeiling = estimateEconomyCeiling({ ...stats, unlockedTrophies: requestedTrophies });
    const requestedBalance = Math.max(0, Math.min(MAX_BALANCE, toSafeInt(stats?.balance, 0)));
    const purchaseCoverage = Math.max(0, economyCeiling - requestedBalance);
    const acceptsPaidUnlocks = requestedPaidUnlockCost === 0 || purchaseCoverage >= requestedPaidUnlockCost;
    const acceptedBalance = Math.min(requestedBalance, economyCeiling);
    const undoLimit = Math.min(
        MAX_UNDO_TOKENS,
        MAX_IMPORTED_UNDO_TOKENS_BASE + (Math.max(0, toSafeInt(stats?.games)) * 3)
    );
    const generalUnlocks = [
        ...sanitizeIdArray(stats?.yamb_unlocked),
        ...sanitizeIdArray(stats?.unlockedThemes)
    ];
    const acceptedThemeUnlocks = filterAllowedUnlocks(generalUnlocks.filter(id => THEME_UNLOCK_IDS.has(id)), [], requestedTrophies, acceptsPaidUnlocks);
    const acceptedGeneralUnlocks = filterAllowedUnlocks(generalUnlocks, [], requestedTrophies, acceptsPaidUnlocks, acceptedThemeUnlocks);

    if (!acceptsPaidUnlocks && requestedPaidUnlockCost > 0) {
        console.log(`🚨 ECONOMY GUARD: Novi profil poslao unlock-e bez pokrića. Potrebno ${requestedPaidUnlockCost}, pokriće ${purchaseCoverage}.`);
    }

    return {
        balance: Math.max(0, Math.min(MAX_BALANCE, acceptedBalance)),
        undoTokens: Math.max(0, Math.min(MAX_UNDO_TOKENS, undoLimit, toSafeInt(stats?.undoTokens, 0))),
        unlockedTrophies: requestedTrophies,
        unlockedSkins: filterAllowedUnlocks(stats?.unlockedSkins, [], requestedTrophies, acceptsPaidUnlocks, acceptedGeneralUnlocks),
        unlockedEffects: filterAllowedUnlocks(stats?.unlockedEffects, [], requestedTrophies, acceptsPaidUnlocks),
        yamb_unlocked: acceptedGeneralUnlocks
    };
}

// ==================================================================
// --- POMOĆNA FUNKCIJA ZA BROJANJE GLEDALACA ---
// ==================================================================
function updateRoomSpectators(roomId) {
    if (!roomId) return;
    const clients = io.sockets.adapter.rooms.get(roomId);
    if (!clients) {
        io.to(roomId).emit('room_spectators_count', 0);
        return;
    }

    let spectatorCount = 0;
    for (const clientId of clients) {
        const clientSocket = io.sockets.sockets.get(clientId);
        if (clientSocket && clientSocket.isSpectator) {
            spectatorCount++;
        }
    }
    io.to(roomId).emit('room_spectators_count', spectatorCount);
}

function clearSpectatingRoom(socket, options = {}) {
    if (!socket || !socket.spectatingRoom) return null;

    const previousRoomId = socket.spectatingRoom;
    socket.leave(previousRoomId);
    socket.isSpectator = false;
    socket.spectatingRoom = null;

    if (!options.skipSpectatorCount) {
        updateRoomSpectators(previousRoomId);
    }

    return previousRoomId;
}

let deletionTournamentSettlementRunning = false;
function isDeletedTournamentPlayer(player) {
    return /^deleted_[a-f0-9-]{36}$/.test(String(player?.id || ''));
}

async function settleDeletedTournamentParticipants() {
    if (deletionTournamentSettlementRunning || tournamentState.status !== 'active') return;
    deletionTournamentSettlementRunning = true;
    try {
        for (const round of ['qf', 'sf', 'f']) {
            for (const [index, match] of (tournamentState.bracket[round] || []).entries()) {
                if (!match || match.winnerId || ['double_dq', 'void', 'empty'].includes(match.review?.kind) || !match.p1 || !match.p2) continue;
                const removed = [match.p1, match.p2].filter(isDeletedTournamentPlayer);
                if (!removed.length) continue;
                if (tournamentState.auditPolicyVersion) {
                    const winner = removed.length === 2 ? match.p1 : removed[0].id === match.p1.id ? match.p2 : match.p1;
                    if (!await applyTournamentTechnicalWinner(`tourney_${round}_${index}_account_deletion`, winner.id, 'account_deleted')) {
                        throw new Error('tournament_account_deletion_settlement_pending');
                    }
                    continue;
                }
                match.prizeAwards = match.prizeAwards || {};
                removed.forEach(player => { match.prizeAwards[player.id] = true; });
                if (removed.length === 2) {
                    match.winnerId = match.p1.id;
                    match.prizesAwarded = true;
                    match.statsRecorded = true;
                    setTournamentMatchResult(match, 'technical', 1, 0, { reason: 'account_deleted' });
                    advanceTournamentBracket(round, index, match.p1);
                } else {
                    const winner = isDeletedTournamentPlayer(match.p1) ? match.p2 : match.p1;
                    await applyTournamentTechnicalWinner(`tourney_${round}_${index}_account_deletion`, winner.id, 'account_deleted');
                }
            }
        }
    } finally { deletionTournamentSettlementRunning = false; }
}

async function prepareRuntimeForAccountDeletion(uid, replacement) {
    if (tournamentState.auditPolicyVersion) await accountDeletion.waitForWrites(uid);
    const references = value => deletionReferenceHashes(value).has(deletionIdentityHash(uid));
    const sockets = [...io.sockets.sockets.values()].filter(socket => socket.verifiedUid === uid || socket.playerId === uid);

    // End live rooms before disconnecting their sockets, so the ordinary
    // disconnect handler cannot create a new grace session for this account.
    for (const [roomId, state] of Object.entries(roomState)) {
        if (!references(state)) continue;
        state.gameFinished = true;
        io.to(roomId).emit('force_cancel_online', { roomId, reason: 'account_deleted' });
        cleanupOnlineRoom(roomId);
    }
    // Ordinary recovery keeps an expired ghost for timeout adjudication. A
    // deletion must also remove that expired session, without resuming a room.
    if (disconnectTimers[uid]) clearTimeout(disconnectTimers[uid]);
    if (ghostSessions[uid]?.diagnosticConfirmTimer) clearTimeout(ghostSessions[uid].diagnosticConfirmTimer);
    delete disconnectTimers[uid];
    delete ghostSessions[uid];
    recentLifecycleGraceByUid.delete(uid);
    if (waitingPlayer && references(waitingPlayer)) waitingPlayer = null;
    for (const [roomId, room] of Object.entries(privateRooms)) if (references(room)) delete privateRooms[roomId];
    for (const store of [pendingGameRewards, pendingGameRewardsByUid, chatBans, globalChatRateLimits,
        globalChatReportLimits, pendingChallenges, pendingRoomInvites, pendingTournamentDuelInvites]) {
        for (const [key, value] of Object.entries(store)) {
            if (key !== uid && !references(value)) continue;
            if (value?.timeoutId) clearTimeout(value.timeoutId);
            delete store[key];
        }
    }
    for (const store of [recentEndedOnlineRooms, recentServerTechnicalResults]) {
        for (const [key, value] of store) if (key === uid || references(value)) store.delete(key);
    }

    if (['registration', 'confirmation'].includes(tournamentState.status)) {
        tournamentState.players = tournamentState.players.filter(player => player.id !== uid);
        removePlayerFromTournamentBracket(uid);
    }
    tournamentState = scrubDeletedAccountReferences(tournamentState, uid, replacement);
    for (const round of ['qf', 'sf', 'f']) for (const match of tournamentState.bracket[round] || []) {
        if (!match) continue;
        const removed = [match.p1, match.p2].filter(isDeletedTournamentPlayer);
        if (!removed.length) continue;
        match.prizeAwards = match.prizeAwards || {};
        removed.forEach(player => { match.prizeAwards[player.id] = true; });
        if (removed.some(player => player.id === match.winnerId)) match.statsRecorded = true;
    }
    await settleDeletedTournamentParticipants();
    // Unlike the ordinary best-effort save, this write must succeed before a
    // deletion job can finish; otherwise the durable job will retry it.
    if (tournamentState.auditPolicyVersion && !tournamentReadinessCore.isPrestart(tournamentState)) {
        await getTournamentSchedulingRuntime().save();
    } else {
        await mongoose.model('TournamentState').findOneAndUpdate({}, tournamentState, { upsert: true });
    }

    await enqueueGlobalChatWrite(() => {
        globalChatHistory = globalChatHistory.filter(message => message.senderUid !== uid && message.senderId !== uid);
    });
    delete onlinePlayers[uid];
    for (const socket of sockets) {
        clearChallengesForSocket(socket.id);
        clearPendingRoomInvitesForSocket(socket.id);
        clearPendingTournamentDuelInvitesForSocket(socket.id);
        socket.emit('account_deletion_started', { uid });
        delete registeredSockets[socket.id];
        delete playerRooms[socket.id];
        socket.verifiedUid = null;
        socket.playerId = null;
        socket.playerName = '';
        socket.photoUrl = '';
        socket.playerStats = null;
        socket.disconnect(true);
    }
    publishGlobalChat('global_chat_history', globalChatHistory);
    io.emit('tourney_state_update', tournamentState);
}

let mailboxGameNotices = [];
try { mailboxGameNotices = parseGameNotices(process.env.PLAYER_MAILBOX_ANNOUNCEMENTS); }
catch (_) { console.warn('PLAYER_MAILBOX_ANNOUNCEMENTS is invalid; personal mail remains available.'); }
const mailboxStore = createMailboxStore({ profiles: UserProfile, entries: PlayerMailboxEntry,
    notices: PlayerGameNotice, gameNotices: mailboxGameNotices });
let tournamentMailbox;
async function syncTournamentMailbox() {
    if (!MONGO_URI || mongoose.connection.readyState !== 1 || !tournamentStateInitialized) return;
    tournamentMailbox ||= createTournamentMailbox({ connection: mongoose.connection,
        currentNotice: notice => getTournamentReadinessStore().currentNotice(notice),
        guardWrite: values => accountDeletion.guardWrite(values), notify: notifyPlayerMailbox,
        changed: () => io.emit('player_mailbox_official_changed') });
    try { await tournamentMailbox.sync(); }
    catch (error) { console.warn('[Tournament mailbox] Delivery will retry:', error.code || error.name); }
}
const tournamentMailboxInterval = setInterval(() => { void syncTournamentMailbox(); }, 15000);
if (tournamentMailboxInterval.unref) tournamentMailboxInterval.unref();
async function publishMailboxChampion(notice) {
    if (notice && await persistChampionNotice(PlayerGameNotice, notice)) io.emit('player_mailbox_official_changed');
}
function publishLeaderboardMailboxRecord(score) {
    return publishLeaderboardRecordNotice({ scores: Score, notices: PlayerGameNotice,
        changed: () => io.emit('player_mailbox_official_changed') }, score);
}
async function publishPendingLeaderboardMailboxRecords() {
    if (!MONGO_URI || mongoose.connection.readyState !== 1) return;
    const pending = await Score.find({ mailboxRecordPending: true }).sort({ date: 1 }).limit(100)
        .select('mailboxRecordNotice mailboxRecordPending date').lean();
    for (const score of pending) await publishLeaderboardMailboxRecord(score);
}
async function processStatisticsMailbox(uid) {
    return profileWrites.run(uid, async () => {
        const profile = await UserProfile.findOne({ firebaseUid: uid });
        if (!profile) return;
        if (profile.statisticsMailDirty) await profile.save();
        await publishStatisticsMail(UserProfile, uid, notifyPlayerMailbox);
    });
}
const playerSupport = createPlayerSupport({ connection: mongoose.connection, tickets: PlayerSupportTicket,
    profiles: UserProfile, matches: MatchResult, submissions: MatchResultSubmissionDiagnostic,
    disconnects: DisconnectDiagnostic, notify: notifyPlayerMailbox });

// --- SOCKET.IO LOGIKA ---
io.on('connection', (socket) => {
    const mailboxAccess = { verifiedUid: getVerifiedUid, available: () => !!MONGO_URI && mongoose.connection.readyState === 1,
        ownerUid: GLOBAL_CHAT_OWNER_UID };
    registerPlayerMailbox(socket, { ...mailboxAccess, profiles: UserProfile, store: mailboxStore,
        publishOfficialNotice: async ({ id, type, ...notice }) => {
            const result = await PlayerGameNotice.updateOne({ _id: id }, { $setOnInsert: notice }, { upsert: true });
            if (result.upsertedCount) io.emit('player_mailbox_official_changed');
        },
        notify: uid => {
            for (const client of io.sockets.sockets.values()) {
                if (client !== socket && getVerifiedUid(client) === uid) client.emit('player_mailbox_changed', { recipientUid: uid });
            }
        } });
    playerSupport.bind(socket, mailboxAccess);
    socket.on('player_referral_code', async (_data, ack) => {
        if (typeof ack !== 'function') return;
        const uid = getVerifiedUid(socket);
        if (!uid) return ack({ ok: false, reason: 'auth_required' });
        if (!referralAttributionAvailable()) return ack({ ok: false, reason: 'unavailable' });
        try {
            const code = await playerReferrals.issueCode(uid);
            return ack(code ? { ok: true, code, recipientUid: uid } : { ok: false, reason: 'unavailable' });
        } catch (error) {
            console.warn('[Referral] Code unavailable:', error.code || error.name);
            return ack({ ok: false, reason: 'unavailable' });
        }
    });
    profileWrites.bindSocket(socket, [
        'set_player_data', 'request_profile_sync', 'request_daily_challenge',
        'claim_trophy_reward', 'claim_daily_reward', 'check_quarter_reward',
        'claim_shop_ad_reward', 'claim_shop_discount', 'claim_shop_ad_unlock',
        'claim_undo_token_reward', 'claim_game_reward', 'submit_match_result', 'submit_score', 'submit_league_score', 'undo_last_move',
        'purchase_shop_item', 'check_reward_eligibility', 'get_pending_ad_rewards', 'get_pending_game_rewards', 'get_pending_quarter_rewards'
    ]);

    socket.use(async (_packet, next) => {
        if (!ACCOUNT_DELETION_ENABLED || !socket.verifiedUid) return next();
        try {
            if (await accountDeletion.isBlocked(socket.verifiedUid)) {
                socket.emit('account_deletion_started', { uid: socket.verifiedUid });
                return next(new Error('account_deleted'));
            }
            next();
        } catch (_) { next(new Error('account_deletion_check_unavailable')); }
    });

    let clientIp = socket.handshake.headers['x-forwarded-for'] || socket.handshake.address;
    if (typeof clientIp === 'string') clientIp = clientIp.split(',')[0].trim();

    activeConnections.set(socket.id, clientIp);
    console.log(`🔗 Novi klijent: ${socket.id} (IP: ${clientIp})`);

    updateOnlineCount();

    let adDiagnosticWindowStartedAt = Date.now();
    let adDiagnosticCount = 0;
    socket.on('admob_client_diagnostic', (data = {}) => {
        if (!data || typeof data !== 'object') return;
        if (!getVerifiedUid(socket)) return;
        const now = Date.now();
        if (now - adDiagnosticWindowStartedAt > 60 * 60 * 1000) {
            adDiagnosticWindowStartedAt = now;
            adDiagnosticCount = 0;
        }
        if (++adDiagnosticCount > 12) return;
        const phase = String(data.phase || '');
        if (phase !== 'load_failed' && phase !== 'ready_timeout') return;
        const code = Number.isInteger(data.code) && data.code >= -1 && data.code <= 20 ? data.code : 'unknown';
        const message = String(data.message || '').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 160);
        console.warn(`[AdMob client] ${phase} code=${code} loading=${data.loading === true} message=${message}`);
    });

    socket.on('monitor_theme_seen', (data = {}) => {
        socket.activeTheme = normalizeMonitorTheme(data.theme);
        touchMonitorActivity(getVerifiedUid(socket), socket.activeTheme);
    });

    socket.on('monitor_room_visit', (data = {}) => {
        recordMonitorRoomVisit(socket, data.room);
    });

    // ==================================================================
    // POPRAVLJENO: SAFETY NET KLIJENTSKA PROVERA TAJMERA SA GRACE PERIODOM
    // ==================================================================
    socket.on('online_board_ready', data => acceptOnlineBoardReady(socket, data));
    socket.on('check_timeout', (data) => {
        const roomId = data.roomId;
        const state = roomState[roomId];

        if (!state) {
            socket.emit('force_cancel_online', { roomId: roomId || null });
            return;
        }

        if (state.gameFinished || state.boardGate) return;

        const currentTurnPlayer = state.players[state.turnIndex];
        if (socket.id === currentTurnPlayer) return;
        if (hasActiveDisconnectGraceForRoom(roomId)) return;

        const elapsed = Date.now() - (state.turnStartTime || 0);
        const turnTimeoutMs = Math.max(1000, toSafeInt(state.turnTimeoutMs, TOTAL_TIMEOUT));

        if (elapsed >= turnTimeoutMs) {
            console.log(`🛡️ SAFETY NET: Vreme zaista isteklo (${elapsed}ms/${turnTimeoutMs}ms). Prekidam!`);
            const timerToken = state.turnTimerToken !== undefined ? state.turnTimerToken : null;
            handleTechnicalTimeout(roomId, currentTurnPlayer, timerToken);
            return;
        }

        if (!roomTimers[roomId]) {
            const remaining = Math.max(1, turnTimeoutMs - elapsed);
            const timerToken = state.turnTimerToken;
            roomTimers[roomId] = setTimeout(() => {
                delete roomTimers[roomId];
                handleTechnicalTimeout(roomId, null, timerToken);
            }, remaining);
        }

        console.log(`⏳ SAFETY NET: Klijent žuri. Još uvek teče Grace Period. Preostalo: ${turnTimeoutMs - elapsed}ms`);
    });

    // DODATO: Provera da li je soba još uvek živa kada se klijent vrati u igru
    socket.on('check_room_status', (data) => {
        const roomId = String(data?.roomId || '');
        const state = roomState[roomId];
        const isActive = !!(state && !state.gameFinished);
        const endedRoom = isActive ? null : getRecentEndedOnlineRoom(roomId);
        socket.emit('room_status_result', {
            active: isActive,
            roomId,
            duelType: getOnlineDuelType(roomId),
            tournament: isTournamentRoomId(roomId),
            reason: endedRoom?.reason || '',
            tournamentReplay: endedRoom?.reason === 'tournament_mutual_disconnect_replay',
            turnTimerPaused: isActive ? hasActiveDisconnectGraceForRoom(roomId) : false,
            disconnectGraceRemainingMs: isActive ? getRoomDisconnectGraceRemainingMs(roomId) : 0
        });
    });

    socket.on('online_app_backgrounded', (data = {}) => {
        if (data.roomId && playerRooms[socket.id] && data.roomId !== playerRooms[socket.id]) return;
        const roomId = playerRooms[socket.id] || String(data.roomId || '');
        if (!roomId || isLocalRoomId(roomId)) return;

        const state = roomState[roomId];
        if (!state || state.gameFinished || !Array.isArray(state.players) || !state.players.includes(socket.id)) return;

        rememberClientConnectionDiagnosticSnapshot(socket, data);
        socket.clientLifecycleSource = String(data.lifecycleSource || 'legacy_unspecified').substring(0, 48);
        beginReconnectGraceForSocket(socket, roomId, 'app_backgrounded', '', data);
    });

    socket.on('online_presence_ping', (data = {}) => {
        if (data.roomId && playerRooms[socket.id] && data.roomId !== playerRooms[socket.id]) return;
        const roomId = playerRooms[socket.id] || String(data.roomId || '');
        if (!roomId || isLocalRoomId(roomId)) return;
        rememberClientConnectionDiagnosticSnapshot(socket, data);
        const uid = getSocketUid(socket.id) || socket.verifiedUid || socket.playerId;
        const ghost = uid && ghostSessions[uid];
        if (ghost && Date.now() >= toSafeInt(ghost.deadlineAt, Number.MAX_SAFE_INTEGER)) {
            ghost.deadlineExpiredAt = ghost.deadlineExpiredAt || Date.now();
            socket.emit('force_cancel_online', { roomId, reason: 'disconnect_grace_expired' });
            return;
        }
        if (ghost?.roomId === roomId && !hasForegroundEvidenceForBackgroundGhost(ghost, data)) return;
        if (!lifecycleResumeMatchesGhost(ghost, socket, uid, roomId, data)) return;
        if (ghost?.roomId === roomId && ghost.oldSocketId !== socket.id) {
            if (!data.foreground ||
                !reattachSocketToRoomByUid(socket, roomId, { confirmedForeground: true })) return;
            emitAuthoritativeRoomState(socket, roomId);
            return;
        }
        if (!rememberRoomPresence(roomId, socket)) return;
        if (data.foreground === true && roomState[roomId]?.tournamentAuditGame && getVerifiedUid(socket) === uid) {
            observeTournamentRoom(roomId, 'presence_observed', uid, Date.now());
        }
        // Only explicit foreground evidence from the actual player repairs a missed resume.
        // Legacy tournament heartbeats may run in the background and must not cancel grace.
        if (data.foreground === true && ghost?.source === 'app_backgrounded' &&
            ghost.roomId === roomId && ghost.oldSocketId === socket.id && socket.connected) {
            if (clearDisconnectGraceForUid(uid, roomId)) {
                io.to(roomId).emit('opponent_connection_restored', { roomId, restoredUid: uid });
                emitAuthoritativeRoomState(socket, roomId);
            }
        }
    });

    socket.on('online_app_resumed', (data = {}, ack) => {
        const reply = (payload) => { if (typeof ack === 'function') ack(payload); };
        if (data.roomId && playerRooms[socket.id] && data.roomId !== playerRooms[socket.id]) {
            reply({ ok: false, reason: 'room_mismatch' });
            return;
        }
        const roomId = playerRooms[socket.id] || String(data.roomId || '');
        const uid = getSocketUid(socket.id) || socket.verifiedUid || socket.playerId;
        if (!uid || !roomId) {
            reply({ ok: false, reason: 'auth_or_room_missing' });
            return;
        }

        const ghost = ghostSessions[uid];
        if (ghost && Date.now() >= toSafeInt(ghost.deadlineAt, Number.MAX_SAFE_INTEGER)) {
            ghost.deadlineExpiredAt = ghost.deadlineExpiredAt || Date.now();
            socket.emit('force_cancel_online', { roomId, reason: 'disconnect_grace_expired' });
            reply({ ok: false, reason: 'disconnect_grace_expired' });
            return;
        }
        const state = roomState[roomId];
        if (!state || state.gameFinished) {
            reply({ ok: false, reason: 'room_closed' });
            return;
        }
        if (ghost?.roomId === roomId && !hasForegroundEvidenceForBackgroundGhost(ghost, data)) {
            reply({ ok: false, reason: 'foreground_not_verified' });
            return;
        }
        if (!lifecycleResumeMatchesGhost(ghost, socket, uid, roomId, data)) {
            reply({ ok: false, reason: 'stale_lifecycle' });
            return;
        }
        const reboundFromBackground = !!(ghost?.roomId === roomId && ghost.oldSocketId !== socket.id);
        if (reboundFromBackground) {
            if (!reattachSocketToRoomByUid(socket, roomId, { confirmedForeground: true })) {
                reply({ ok: false, reason: 'room_reattach_failed' });
                return;
            }
        } else if (!rememberRoomPresence(roomId, socket)) {
            reply({ ok: false, reason: 'room_not_active' });
            return;
        }

        rememberClientConnectionDiagnosticSnapshot(socket, data);
        const restored = reboundFromBackground ? false : clearDisconnectGraceForUid(uid, roomId);
        if (restored) {
            io.to(roomId).emit('opponent_connection_restored', { roomId, restoredUid: uid });
        }

        if (state && !state.gameFinished && playerRooms[socket.id] === roomId) {
            emitAuthoritativeRoomState(socket, roomId);
            reply({ ok: true, roomId });
        } else {
            reply({ ok: false, reason: 'room_not_active' });
        }
    });

    socket.on('auth_firebase_token', async (data, ack) => {
        const token = typeof data === 'string' ? data : data?.token;
        const appCheckToken = typeof data === 'object' ? data?.appCheckToken : '';
        const appCheckResult = await verifyFirebaseSocketAppCheckToken(appCheckToken);

        if (FIREBASE_APP_CHECK_ENFORCE && !appCheckResult.ok) {
            const result = {
                ok: false,
                reason: appCheckResult.reason,
                appCheckEnforced: true
            };
            if (typeof ack === 'function') ack(result);
            socket.emit('auth_required', result);
            return;
        }

        const result = await verifyFirebaseSocketToken(socket, token);
        result.appCheck = {
            verified: !!appCheckResult.ok,
            enforced: FIREBASE_APP_CHECK_ENFORCE,
            reason: appCheckResult.ok ? null : appCheckResult.reason
        };
        if (typeof ack === 'function') ack(result);
        if (result.ok) emitPendingTournamentPrizes(socket).catch(() => {});
        if (result.reason === 'account_deleted') socket.emit('account_deletion_started', { uid: result.uid });
        if (!result.ok) socket.emit('auth_required', result);
    });

    socket.on('set_my_id', (playerId, ack) => {
        if (socket.verifiedUid && playerId === socket.verifiedUid) {
            bindVerifiedPlayerSocket(socket, socket.verifiedUid);
            if (typeof ack === 'function') ack({ ok: true, uid: socket.verifiedUid });
            return;
        }

        const result = { ok: false, reason: 'firebase_token_required' };
        if (typeof ack === 'function') ack(result);
        socket.emit('auth_required', result);
    });

    socket.on('push_register_token', async (data = {}, ack) => {
        const reply = createPushReply(socket, ack, 'push_register_token_result');
        const uid = socket.verifiedUid;
        if (!uid) return rejectPushWithoutAuth(socket, reply);

        const result = await registerPushToken(uid, data);
        reply(result);
    });

    socket.on('push_unregister_token', async (data = {}, ack) => {
        const reply = createPushReply(socket, ack, 'push_unregister_token_result');
        const uid = socket.verifiedUid;
        if (!uid) return rejectPushWithoutAuth(socket, reply);

        const result = await unregisterPushToken(uid, data);
        reply(result);
    });

    socket.on('claim_trophy_reward', async (data, ack) => {
        data = data || {};

        const reply = (payload) => {
            if (typeof ack === 'function') ack(payload);
            socket.emit('trophy_reward_result', payload);
        };

        const trophyId = typeof data.trophyId === 'string' ? data.trophyId.trim().substring(0, 80) : '';
        if (!ALL_TROPHY_IDS.has(trophyId)) {
            reply({ ok: false, reason: 'invalid_trophy' });
            return;
        }

        const reward = TROPHY_REWARDS[trophyId] || 0;

        if (!MONGO_URI) {
            reply({ ok: true, localFallback: true, trophyId, reward });
            return;
        }

        const verifiedUid = socket.verifiedUid;
        if (!verifiedUid) {
            const result = { ok: false, reason: 'firebase_token_required' };
            reply(result);
            socket.emit('auth_required', result);
            return;
        }

        try {
            const user = await UserProfile.findOne({ firebaseUid: verifiedUid });
            if (!user) {
                reply({ ok: false, reason: 'profile_not_found' });
                return;
            }

            const claimedRewards = await ensureTrophyRewardLedger(user);
            const unlocked = new Set(sanitizeTrophyIds(user.unlockedTrophies));
            const claimed = new Set(claimedRewards);
            if (claimed.has(trophyId)) {
                emitProfileSync(socket, user, {
                    trophyReward: {
                        trophyId,
                        reward: 0,
                        alreadyClaimed: true
                    }
                });
                reply({
                    ok: true,
                    trophyId,
                    reward: 0,
                    alreadyClaimed: true,
                    balance: Math.max(0, toSafeInt(user.balance)),
                    unlockedTrophies: Array.from(unlocked)
                });
                return;
            }

            if (!isTrophyClaimEarned(trophyId, user, data.proof)) {
                reply({ ok: false, reason: 'trophy_not_earned', trophyId });
                return;
            }

            const claimedRewardsToPersist = Array.from(new Set([
                ...claimedRewards,
                trophyId
            ]));
            const updatedUser = await UserProfile.findOneAndUpdate(
                {
                    firebaseUid: verifiedUid,
                    claimedTrophyRewards: { $ne: trophyId }
                },
                {
                    $addToSet: {
                        unlockedTrophies: trophyId,
                        claimedTrophyRewards: { $each: claimedRewardsToPersist }
                    },
                    $inc: { balance: reward }
                },
                { new: true }
            );

            if (!updatedUser) {
                const freshUser = await UserProfile.findOne({ firebaseUid: verifiedUid });
                if (freshUser) emitProfileSync(socket, freshUser);
                reply({
                    ok: true,
                    trophyId,
                    reward: 0,
                    alreadyClaimed: true,
                    balance: freshUser ? Math.max(0, toSafeInt(freshUser.balance)) : Math.max(0, toSafeInt(user.balance)),
                    unlockedTrophies: freshUser ? freshUser.unlockedTrophies : Array.from(unlocked)
                });
                return;
            }

            if (toSafeInt(updatedUser.balance) > MAX_BALANCE) {
                Object.assign(updatedUser, walletState(updatedUser, MAX_BALANCE));
                await updatedUser.save();
            }

            emitProfileSync(socket, updatedUser, {
                trophyReward: {
                    trophyId,
                    reward,
                    balance: updatedUser.balance
                }
            });
            reply({
                ok: true,
                trophyId,
                reward,
                balance: updatedUser.balance,
                unlockedTrophies: updatedUser.unlockedTrophies
            });
        } catch (err) {
            console.error('❌ claim_trophy_reward greška:', err);
            reply({ ok: false, reason: 'server_error' });
        }
    });

    socket.on('request_profile_sync', async (data = {}, ack) => {
        const reply = typeof ack === 'function' ? ack : () => {};
        const verifiedUid = socket.verifiedUid;

        if (!verifiedUid) {
            const result = { ok: false, reason: 'firebase_token_required' };
            reply(result);
            socket.emit('auth_required', result);
            return;
        }

        if (!MONGO_URI) {
            const result = { ok: false, reason: 'mongo_unavailable' };
            reply(result);
            socket.emit('sync_unavailable', result);
            return;
        }

        try {
            const user = await UserProfile.findOne({ firebaseUid: verifiedUid });
            if (!user) {
                reply({ ok: false, reason: 'profile_not_found' });
                return;
            }

            emitProfileSync(socket, user);
            reply({ ok: true, uid: verifiedUid, cloudStats: buildProfileSyncPayload(user) });
        } catch (err) {
            console.error("Greška pri povlačenju profila:", err);
            reply({ ok: false, reason: 'server_error' });
        }
    });

    socket.on('request_daily_challenge', async (data = {}, ack) => {
        const replyDailyChallenge = (payload) => {
            if (typeof ack === 'function') ack(payload);
            socket.emit('daily_challenge_data', payload);
            return payload;
        };

        try {
            const uid = getVerifiedUid(socket);
            if (!uid) {
                const result = { ok: false, reason: 'auth_required' };
                socket.emit('auth_required', { ok: false, reason: 'firebase_token_required' });
                return replyDailyChallenge(result);
            }

            const challenge = getDailyChallengeForUid(uid);
            const legacyTodayStr = getLegacyDailyDayKey();

            if (!MONGO_URI) {
                return replyDailyChallenge({
                    ok: true,
                    ...challenge,
                    alreadyClaimed: false,
                    localFallback: true
                });
            }

            const user = await UserProfile.findOne({ firebaseUid: uid });
            if (!user) {
                return replyDailyChallenge({ ok: false, reason: 'auth_required' });
            }

            const alreadyStarted = isDailyKeyToday(user.lastDaily, challenge.dayKey, legacyTodayStr);
            const alreadyClaimed = isDailyKeyToday(user.lastDailyRewardClaimed, challenge.dayKey, legacyTodayStr) ||
                !!user.dailyRewardPayouts?.[challenge.dayKey];
            let changed = false;

            if (!alreadyStarted || user.lastDaily !== challenge.dayKey) {
                user.lastDaily = challenge.dayKey;
                changed = true;
            }

            if (alreadyClaimed && user.lastDailyRewardClaimed !== challenge.dayKey) {
                user.lastDailyRewardClaimed = challenge.dayKey;
                changed = true;
            }

            if (changed) await user.save();

            return replyDailyChallenge({
                ok: true,
                ...challenge,
                alreadyClaimed,
                balance: Math.max(0, toSafeInt(user.balance, 0))
            });
        } catch (err) {
            console.error('❌ request_daily_challenge greška:', err);
            return replyDailyChallenge({ ok: false, reason: 'server_error' });
        }
    });

    socket.on('set_player_data', async (data, ack) => {
        data = data || {};
        const reply = typeof ack === 'function' ? ack : () => {};
        const verifiedUid = socket.verifiedUid;
        const stariPlayerId = socket.playerId;

        socket.photoUrl = typeof data.photoUrl === 'string' ? data.photoUrl.substring(0, 500) : '';

        let bezbednoIme = "Nepoznat Igrač";
        
        if (typeof data.name === 'string') {
            let unesenoIme = data.name.trim().substring(0, 24);
            if (sadrziPsovku(unesenoIme)) {
                bezbednoIme = "Igrač_" + Math.floor(1000 + Math.random() * 9000);
            } else {
                bezbednoIme = unesenoIme;
            }
        }
        
        socket.playerName = bezbednoIme;
        if (verifiedUid) {
            socket.playerId = verifiedUid;
        }
        data.name = bezbednoIme;
        socket.activeTheme = normalizeMonitorTheme(data?.stats?.activeTheme);

        if (stariPlayerId && stariPlayerId !== socket.playerId) {
            delete onlinePlayers[stariPlayerId];
        }

        if (socket.playerId) {
            onlinePlayers[socket.playerId] = socket.id;
            registeredSockets[socket.id] = socket.playerId;
        }

        if (!verifiedUid) {
            socket.playerStats = data.stats || { wins: 0, losses: 0 };
            updateOnlineCount();
            reply({ ok: false, reason: 'firebase_token_required' });
            if (data.uid || data.playerId) {
                socket.emit('auth_required', { ok: false, reason: 'firebase_token_required' });
            }
            return;
        }

        touchMonitorActivity(verifiedUid, socket.activeTheme);
        globalChatActivity.snapshot(socket);
        void globalChatModeration.pushCapabilities(socket);

        try {
            if (!MONGO_URI) {
                socket.emit('sync_unavailable', { ok: false, reason: 'mongo_unavailable' });
                reply({ ok: false, reason: 'mongo_unavailable' });
                updateOnlineCount(); 
                flushPendingOnlineRoomResume(socket);
                return;
            }

            let user = await UserProfile.findOne({ firebaseUid: verifiedUid });
            const s = data.stats || {}; 

            if (user) {
                const allowLegacyH2HImport = !user.h2hMigrationApplied && !user.statsMigrationApplied;
                if (allowLegacyH2HImport) user.$locals.statisticsMailSuppressed = true;
                const emptyClientSnapshot = isEmptyClientProfileSnapshot(s);
                const storedProfileHasProgress = hasMeaningfulStoredProfile(user);
                if (emptyClientSnapshot && storedProfileHasProgress) {
                    await backupMeaningfulProfile(user, 'before_empty_client_profile_sync');
                }

                user.playerName = data.name;
                user.lastLogin = Date.now();
                user.photoUrl = socket.photoUrl || user.photoUrl;
                await ensureTrophyRewardLedger(user);
                const previousActive = {
                    activeSkin: user.activeSkin,
                    activeEffect: user.activeEffect,
                    activeTheme: user.activeTheme
                };
                const ignoreEmptyClientSnapshot = emptyClientSnapshot && storedProfileHasProgress;
                if (ignoreEmptyClientSnapshot) {
                    console.log(`🛡️ PROFILE SYNC: Ignorišem prazan lokalni snapshot za ${user.playerName || verifiedUid}; vraćam postojeći cloud profil.`);
                }

                if (!ignoreEmptyClientSnapshot && s.activeSkin !== undefined && s.activeSkin !== null) user.activeSkin = s.activeSkin;
                if (!ignoreEmptyClientSnapshot && s.activeEffect !== undefined && s.activeEffect !== null) user.activeEffect = s.activeEffect;
                if (!ignoreEmptyClientSnapshot && s.activeTheme !== undefined && s.activeTheme !== null) user.activeTheme = s.activeTheme;
                const requestedSoundEnabled = coerceBooleanSetting(s.soundEnabled);
                const requestedVibrationEnabled = coerceBooleanSetting(s.vibrationEnabled);
                const requestedMusicEnabled = coerceBooleanSetting(s.musicEnabled);
                const requestedLanguage = normalizeLanguageSetting(s.language, null);
                const canApplyClientProfileSettings = !ignoreEmptyClientSnapshot;

                if (canApplyClientProfileSettings) {
                    if (requestedSoundEnabled !== null) user.soundEnabled = requestedSoundEnabled;
                    if (requestedVibrationEnabled !== null) user.vibrationEnabled = requestedVibrationEnabled;
                    if (requestedMusicEnabled !== null) user.musicEnabled = requestedMusicEnabled;
                    if (s.musicVolume !== undefined && s.musicVolume !== null) {
                        user.musicVolume = normalizeMusicVolume(s.musicVolume, user.musicVolume ?? 0.4);
                    }
                    if (requestedLanguage) user.language = requestedLanguage;
                }

                if (s.penaltyPoints !== undefined && s.penaltyPoints > (user.penaltyPoints || 0)) {
                    user.penaltyPoints = s.penaltyPoints;
                }

                const todayStr = getDailyChallengeDayKey();
                const legacyTodayStr = getLegacyDailyDayKey();
                const clientLastDailyToday = isDailyKeyToday(s.lastDaily, todayStr, legacyTodayStr);
                const clientDailyClaimedToday = isDailyKeyToday(s.dailyRewardClaimed, todayStr, legacyTodayStr);
                if (isDailyKeyToday(user.lastDaily, todayStr, legacyTodayStr) && user.lastDaily !== todayStr) {
                    user.lastDaily = todayStr;
                }
                if (isDailyKeyToday(user.lastDailyRewardClaimed, todayStr, legacyTodayStr) && user.lastDailyRewardClaimed !== todayStr) {
                    user.lastDailyRewardClaimed = todayStr;
                }
                const requestedDailyReward = Math.max(0, Math.min(MAX_DAILY_REWARD, toSafeInt(s.dailyRewardAmount, 0)));
                const expectedDailyReward = getDailyChallengeForUid(verifiedUid).reward;
                const dailyRewardMatchesChallenge = requestedDailyReward === expectedDailyReward ||
                    requestedDailyReward === expectedDailyReward * 2;
                const hasDailyClaimPayload = clientDailyClaimedToday || s.dailyRewardAmount !== undefined;
                const dailyStartedToday = isDailyKeyToday(user.lastDaily, todayStr, legacyTodayStr) || clientLastDailyToday;
                const shouldMarkDailyRewardClaimed = !REQUIRE_ADMOB_SSV &&
                    dailyStartedToday &&
                    clientDailyClaimedToday &&
                    requestedDailyReward > 0 &&
                    dailyRewardMatchesChallenge &&
                    !isDailyKeyToday(user.lastDailyRewardClaimed, todayStr, legacyTodayStr);

                // 🛡️ NOVO: Popravljena logika (INVENTORY DESYNC FIX)
                const isFreshLogin = (toSafeInt(s.games, 0) === 0);
                const statsGuard = applyProfileStatsGuard(user, s);
                const scoreHistoryHighscore = await syncUserHighscoreFromScoreHistory(user, verifiedUid);
                if (scoreHistoryHighscore > statsGuard.acceptedStats.highscore) {
                    statsGuard.acceptedStats.highscore = scoreHistoryHighscore;
                }
                const oldUserGames = statsGuard.oldStats.games;
                const oldTournamentWins = statsGuard.oldStats.tournamentWins;
                const oldBalance = Math.max(0, toSafeInt(user.balance));
                const oldUndoTokens = Math.max(0, toSafeInt(user.undoTokens));
                const requestedTrophies = statsGuard.acceptedTrophies;
                const existingUnlocksBefore = getExistingUnlockSet(user);
                const requestedUnlocks = getRequestedUnlockSet(s);
                const paidUnlockSummary = getPaidUnlockPurchaseSummary(requestedUnlocks, existingUnlocksBefore, requestedTrophies, user.shopDiscounts);
                const requestedPaidUnlockCost = paidUnlockSummary.total;

                const statsForEconomy = { ...s, ...statsGuard.acceptedStats, unlockedTrophies: requestedTrophies };
                
                // 🛡️ SECURITY FIX: Da li je klijentova verzija statistike sinhronizovana
                const isClientSynced = !ignoreEmptyClientSnapshot && (s.games >= oldUserGames);

                // 🛡️ SHOP EXPLOIT FIX (ANTI-RESTORE BACKUP)
                let isUsingOldBackup = false;
                const checkMissing = (clientArr, serverArr) => {
                    if (!serverArr || serverArr.length === 0) return false;
                    const clientSet = new Set(clientArr || []);
                    return serverArr.some(item => !clientSet.has(item));
                };

                if (checkMissing(s.unlockedSkins, user.unlockedSkins) ||
                    checkMissing(s.unlockedEffects, user.unlockedEffects) ||
                    checkMissing(s.yamb_unlocked, user.yamb_unlocked)) {
                    isUsingOldBackup = true;
                }

                let acceptedBalance = oldBalance;
                const requestedBalance = Math.max(0, Math.min(MAX_BALANCE, toSafeInt(s.balance, oldBalance)));
                const requestedBalanceDelta = requestedBalance - oldBalance;
                const legacyEconomyAllowance = !user.economyMigrationApplied
                    ? Math.max(0, estimateEconomyCeiling({ ...s, tournamentWins: oldTournamentWins }) - oldBalance)
                    : 0;
                const allowedBalanceIncrease = calculateAllowedBalanceIncrease(user, s) +
                    legacyEconomyAllowance;
                const earnedBalanceIncrease = (shouldMarkDailyRewardClaimed ? requestedDailyReward : 0) +
                    legacyEconomyAllowance;
                const hasEarnedBalanceIncrease = requestedBalanceDelta > 0 && requestedBalanceDelta <= earnedBalanceIncrease;
                const isDailyBalanceOverage = hasDailyClaimPayload && requestedDailyReward > 0 && requestedBalanceDelta > 0 && (
                    (shouldMarkDailyRewardClaimed && requestedBalanceDelta > earnedBalanceIncrease) ||
                    (!shouldMarkDailyRewardClaimed && isDailyKeyToday(user.lastDailyRewardClaimed, todayStr, legacyTodayStr) && requestedBalanceDelta === requestedDailyReward)
                );
                const purchaseCoverage = Math.max(0, oldBalance + allowedBalanceIncrease - requestedBalance);
                const acceptsPaidUnlocks = requestedPaidUnlockCost === 0 || purchaseCoverage >= requestedPaidUnlockCost;

                const hasAcceptedPaidPurchase = requestedPaidUnlockCost > 0 && acceptsPaidUnlocks;

                if (typeof s.balance === 'number' && isClientSynced) {
                    if (isUsingOldBackup && requestedBalance > oldBalance && !hasEarnedBalanceIncrease) {
                        console.log(`🚨 HACK POKUŠAJ (Inventory Desync): Igrač ${user.playerName} odbijen skok dukata sa ${oldBalance} na ${requestedBalance}!`);
                    } else if (requestedBalanceDelta === 0) {
                        acceptedBalance = requestedBalance;
                    } else if (requestedBalanceDelta < 0) {
                        if (hasAcceptedPaidPurchase) {
                            // A client snapshot may predate a refund/prize. Charge
                            // the priced unlocks without discarding newer credits.
                            acceptedBalance = Math.max(requestedBalance, oldBalance - requestedPaidUnlockCost);
                        } else {
                            console.log(`🛡️ ECONOMY GUARD: Ignorišem zastareli pad dukata sa ${oldBalance} na ${requestedBalance} bez nove kupovine.`);
                        }
                    } else if (isDailyBalanceOverage) {
                        console.log(`🛡️ DAILY GUARD: Odbijen dodatni dnevni skok dukata za ${user.playerName}. Dozvoljeno daily +earned ${earnedBalanceIncrease}, traženo +${requestedBalanceDelta}.`);
                    } else if (requestedBalanceDelta <= allowedBalanceIncrease) {
                        acceptedBalance = requestedBalance;
                        if (shouldMarkDailyRewardClaimed) {
                            user.lastDailyRewardClaimed = todayStr;
                        }
                    } else {
                        console.log(`🚨 ECONOMY GUARD: Odbijen skok dukata sa ${oldBalance} na ${requestedBalance}. Dozvoljeno +${allowedBalanceIncrease}, traženo +${requestedBalanceDelta}.`);
                    }

                    user.balance = acceptedBalance;
                }

                if (typeof s.undoTokens === 'number' && isClientSynced) {
                    const requestedUndoTokens = Math.max(0, Math.min(MAX_UNDO_TOKENS, toSafeInt(s.undoTokens, oldUndoTokens)));
                    const undoDelta = requestedUndoTokens - oldUndoTokens;
                    const legacyUndoAllowance = !user.economyMigrationApplied
                        ? Math.max(0, Math.min(MAX_UNDO_TOKENS, (Math.max(0, toSafeInt(s.games)) * 3) + 20) - oldUndoTokens)
                        : 0;
                    const allowedUndoIncrease = legacyUndoAllowance;

                    if (!user.economyMigrationApplied && undoDelta >= 0 && undoDelta <= allowedUndoIncrease) {
                        user.undoTokens = requestedUndoTokens;
                    } else if (undoDelta !== 0) {
                        console.log(`ECONOMY GUARD: Ignored token snapshot ${requestedUndoTokens}; server balance remains ${oldUndoTokens}.`);
                    }
                }

                // 🛡️ SECURITY FIX INVENTARA: Dodajemo u bazu SAMO ako je klijent sinhronizovan
                if (isClientSynced) {
                    if (requestedTrophies.length > 0) {
                        const mergedTrophies = new Set([...user.unlockedTrophies, ...requestedTrophies]);
                        user.unlockedTrophies = Array.from(mergedTrophies);
                    }
                    const generalUnlocks = [
                        ...sanitizeIdArray(s.yamb_unlocked),
                        ...sanitizeIdArray(s.unlockedThemes)
                    ];
                    if (generalUnlocks.length > 0) {
                        const acceptedThemes = filterAllowedUnlocks(
                            generalUnlocks.filter(id => THEME_UNLOCK_IDS.has(id)),
                            sanitizeIdArray(user.yamb_unlocked).filter(id => THEME_UNLOCK_IDS.has(id)),
                            requestedTrophies, acceptsPaidUnlocks
                        );
                        user.yamb_unlocked = filterAllowedUnlocks(generalUnlocks, user.yamb_unlocked, requestedTrophies, acceptsPaidUnlocks, acceptedThemes);
                    }
                    if (s.unlockedSkins && s.unlockedSkins.length > 0) {
                        user.unlockedSkins = filterAllowedUnlocks(s.unlockedSkins, user.unlockedSkins, requestedTrophies, acceptsPaidUnlocks, user.yamb_unlocked);
                    }
                    if (s.unlockedEffects && s.unlockedEffects.length > 0) {
                        user.unlockedEffects = filterAllowedUnlocks(s.unlockedEffects, user.unlockedEffects, requestedTrophies, acceptsPaidUnlocks);
                    }

                    if (!acceptsPaidUnlocks && requestedPaidUnlockCost > 0) {
                        console.log(`🚨 ECONOMY GUARD: Odbijeni novi unlock-i bez pokrića kupovine. Potrebno ${requestedPaidUnlockCost}, pokriće ${purchaseCoverage}.`);
                    }

                    if (hasAcceptedPaidPurchase && paidUnlockSummary.discountedIds.length > 0) {
                        const pendingDiscounts = normalizeShopDiscounts(user.shopDiscounts);
                        paidUnlockSummary.discountedIds.forEach(id => {
                            delete pendingDiscounts[id];
                        });
                        user.shopDiscounts = pendingDiscounts;
                        if (typeof user.markModified === 'function') user.markModified('shopDiscounts');
                    }
                }

                normalizeActiveSelections(user, previousActive);

                if (!user.economyMigrationApplied) {
                    user.economyMigrationApplied = true;
                    user.economyMigratedAt = Date.now();
                }

                if (isDailyKeyToday(user.lastDaily, todayStr, legacyTodayStr)) {
                    user.lastDaily = todayStr;
                    if (s.lastDaily !== todayStr) {
                        s.lastDaily = todayStr;
                    }
                } else {
                    if (s.lastDaily) {
                        user.lastDaily = clientLastDailyToday ? todayStr : s.lastDaily;
                    }
                }

                if (s.h2hStats) {
                    const oldCloudH2H = user.h2hStats || {};
                    const cloudH2H = normalizeH2HStatsForUser(oldCloudH2H, user.firebaseUid, user.playerName);
                    const localH2H = normalizeH2HStatsForUser(s.h2hStats, user.firebaseUid, user.playerName);

                    // Za postojeće profile server je jedini autoritet za online H2H.
                    // Klijentski zbir prihvatamo samo kao jednokratni legacy import kada cloud nema H2H.
                    const authoritativeH2H = Object.keys(cloudH2H).length > 0 || !allowLegacyH2HImport
                        ? cloudH2H
                        : localH2H;
                    if (JSON.stringify(oldCloudH2H) !== JSON.stringify(authoritativeH2H)) {
                        user.set('h2hStats', authoritativeH2H);
                        user.markModified('h2hStats');
                    }
                    if (allowLegacyH2HImport) {
                        user.h2hMigrationApplied = true;
                        user.h2hMigratedAt = Date.now();
                    }
                }

                ensureUserLeagueDataCurrentPeriod(user);
                await maybeApplyLegacyLeagueMigration(user, s, data.name, socket.photoUrl || '');
                await user.save();
                await syncCurrentLeagueScoreFromUserProfile(user, data.name, socket.photoUrl || '');

                emitProfileSync(socket, user, data.referralCode ? { referralChecked: true, recipientUid: verifiedUid } : {});
            } else {
                const verifiedTournamentWins = await getVerifiedTournamentWins(verifiedUid);
                const initialProfile = buildInitialProfileState(s, verifiedTournamentWins);
                const initialEconomy = buildInitialEconomyState(
                    { ...s, tournamentWins: verifiedTournamentWins },
                    initialProfile.unlockedTrophies
                );
                const initialGames = initialProfile.stats.games;
                const initialWins = initialProfile.stats.wins;
                const initialLosses = initialProfile.stats.losses;
                const scoreHistoryHighscore = await getBestSubmittedScoreForUid(verifiedUid);
                const initialHighscore = Math.max(scoreHistoryHighscore, initialProfile.stats.highscore);
                const initialTotalScoreSum = initialProfile.stats.totalScoreSum;

                const referral = referralAttributionAvailable() && data.referralCode
                    ? await playerReferrals.prepareAttribution(verifiedUid, data.referralCode, uid => firebaseAuth.getUser(uid))
                    : undefined;
                user = new UserProfile({
                    firebaseUid: verifiedUid,
                    referral,
                    playerName: data.name,
                    photoUrl: socket.photoUrl || '',
                    wins: initialWins, losses: initialLosses, games: initialGames,
                    highscore: initialHighscore, totalScoreSum: initialTotalScoreSum,
                    balance: initialEconomy.balance, undoTokens: initialEconomy.undoTokens, currentWinStreak: initialProfile.stats.currentWinStreak,
                    maxWinStreak: initialProfile.stats.maxWinStreak,
                    tournamentWins: initialProfile.stats.tournamentWins,
                    activeSkin: s.activeSkin || 'default',
                    activeTheme: s.activeTheme || 'dark',
                    activeEffect: s.activeEffect || 'confetti',
                    soundEnabled: coerceBooleanSetting(s.soundEnabled) ?? true,
                    vibrationEnabled: coerceBooleanSetting(s.vibrationEnabled) ?? true,
                    musicEnabled: coerceBooleanSetting(s.musicEnabled) ?? true,
                    musicVolume: normalizeMusicVolume(s.musicVolume, 0.4),
                    language: normalizeLanguageSetting(s.language, 'sr'),
                    penaltyPoints: initialProfile.stats.penaltyPoints,
                    h2hStats: normalizeH2HStatsForUser(s.h2hStats || {}, verifiedUid, data.name),
                    unlockedTrophies: initialEconomy.unlockedTrophies,
                    claimedTrophyRewards: initialEconomy.unlockedTrophies,
                    unlockedSkins: initialEconomy.unlockedSkins,
                    unlockedEffects: initialEconomy.unlockedEffects,
                    yamb_unlocked: initialEconomy.yamb_unlocked,
                    lastDaily: normalizeDailyKeyForSync(s.lastDaily),
                    leagueData: getDefaultCurrentLeagueData(),
                    statsMigrationApplied: true,
                    statsMigratedAt: Date.now(),
                    h2hMigrationApplied: true,
                    h2hMigratedAt: Date.now(),
                    economyMigrationApplied: true,
                    economyMigratedAt: Date.now()
                });
                normalizeActiveSelections(user);
                await maybeApplyLegacyLeagueMigration(user, s, data.name, socket.photoUrl || '');
                let releaseReferralWrite;
                if (referral) {
                    try { releaseReferralWrite = await accountDeletion.guardWrite(referral.inviterUid); }
                    catch (error) {
                        if (error.code !== 'account_deleted') throw error;
                        user.referral = undefined;
                    }
                }
                try { await user.save(); } finally { releaseReferralWrite?.(); }
                await syncCurrentLeagueScoreFromUserProfile(user, data.name, socket.photoUrl || '');

                emitProfileSync(socket, user, data.referralCode ? { referralChecked: true, recipientUid: verifiedUid } : {});
            }
            
            socket.playerStats = {
                wins: user.wins,
                losses: user.losses,
                games: user.games,
                highscore: user.highscore,
                totalScoreSum: user.totalScoreSum,
                currentWinStreak: user.currentWinStreak,
                maxWinStreak: user.maxWinStreak,
                tournamentWins: user.tournamentWins,
                unlockedTrophies: user.unlockedTrophies,
                leagueData: user.leagueData,
                penaltyPoints: user.penaltyPoints || 0,
                h2hRecord: buildH2HRecordSummary(user.h2hStats, user.firebaseUid, user.playerName)
            };

            updateOnlineCount();
            flushPendingOnlineRoomResume(socket);
            reply({ ok: true, uid: verifiedUid, cloudStats: buildProfileSyncPayload(user) });
        } catch (err) {
            console.error("Greška pri sinhronizaciji korisnika:", err);
            reply({ ok: false, reason: 'server_error' });
            socket.playerStats = data.stats || { wins: 0, losses: 0 };
            updateOnlineCount();
            flushPendingOnlineRoomResume(socket);
        }
    });

    socket.on('claim_daily_reward', async (data = {}, ack) => {
        const replyDailyReward = (payload) => {
            if (typeof ack === 'function') ack(payload);
            socket.emit('daily_reward_result', payload);
            return payload;
        };

        try {
            const rawReward = toSafeInt(data?.amount, 0);
            let reward = Math.max(0, rawReward);

            if (reward <= 0 || reward > MAX_DAILY_REWARD) {
                return replyDailyReward({ ok: false, reason: 'invalid_reward', permanent: true });
            }

            const uid = getVerifiedUid(socket);
            if (!uid) {
                socket.emit('auth_required', { ok: false, reason: 'firebase_token_required' });
                return replyDailyReward({ ok: false, reason: 'auth_required' });
            }

            const signedDay = verifyDailyClaimToken(uid, data?.dayKey, data?.claimToken);
            const challenge = getDailyChallengeForUid(uid, signedDay ? new Date(data.dayKey + 'T12:00:00Z') : new Date());
            const todayStr = challenge.dayKey;
            const legacyTodayStr = getLegacyDailyDayKey(signedDay ? new Date(data.dayKey + 'T12:00:00Z') : new Date());
            const replyExpiredChallenge = () => replyDailyReward({
                ok: false,
                reason: 'daily_challenge_expired',
                dayKey: getDailyChallengeDayKey(),
                permanent: true
            });
            // Older clients omit dayKey; updated clients bind the claim to its original day.
            if (data?.dayKey !== undefined && data.dayKey !== todayStr) {
                return replyExpiredChallenge();
            }
            const expectedReward = data?.doubled ? challenge.reward * 2 : challenge.reward;
            const legacyReward = data?.doubled ? challenge.baseReward * 2 : challenge.baseReward;
            if ((reward !== expectedReward && reward !== legacyReward) || expectedReward <= 0 || expectedReward > MAX_DAILY_REWARD) {
                return replyDailyReward({ ok: false, reason: 'invalid_reward', permanent: true });
            }
            // A pre-update client can still submit the old base amount; the server awards the full reward.
            reward = expectedReward;

            if (!MONGO_URI) {
                return replyDailyReward({ ok: true, reward, localFallback: true });
            }

            const user = await UserProfile.findOne({ firebaseUid: uid });
            if (!user) {
                return replyDailyReward({ ok: false, reason: 'auth_required' });
            }
            if (getDailyChallengeDayKey() !== todayStr && !signedDay) return replyExpiredChallenge();

            const recordedDaily = user.dailyRewardPayouts?.[todayStr];
            if ((isDailyKeyToday(user.lastDailyRewardClaimed, todayStr, legacyTodayStr) && !recordedDaily) ||
                (recordedDaily && recordedDaily.amount >= reward)) {
                if (user.lastDailyRewardClaimed !== todayStr && getDailyChallengeDayKey() === todayStr) {
                    user.lastDailyRewardClaimed = todayStr;
                    await user.save();
                }
                emitProfileSync(socket, user);
                return replyDailyReward({
                    ok: false,
                    reason: 'daily_already_claimed',
                    balance: Math.max(0, toSafeInt(user.balance, 0)),
                    permanent: true
                });
            }

            let adVerification = null;
            if (data?.doubled || reward > MAX_DAILY_BASE_REWARD) {
                adVerification = await waitForVerifiedAdMobReward(
                    uid,
                    data?.ssvNonce,
                    ['daily_double', 'generic_reward'],
                    { claimedBy: 'daily_double', clientRewarded: data?.clientRewarded === true }
                );
                if (!adVerification.ok) {
                    return replyDailyReward(adVerification);
                }
            }
            const awardDailyReward = async session => {
                if (getDailyChallengeDayKey() !== todayStr && !signedDay) return {
                    ok: false, reason: 'daily_challenge_expired', dayKey: getDailyChallengeDayKey(), permanent: true
                };
                const fresh = await UserProfile.findOne({ firebaseUid: uid }, null, { session });
                if (!fresh) return { ok: false, reason: 'auth_required' };
                const previous = fresh.dailyRewardPayouts?.[todayStr];
                const legacyClaim = !previous && isDailyKeyToday(fresh.lastDailyRewardClaimed, todayStr, legacyTodayStr);
                const delta = legacyClaim ? 0 : Math.max(0, reward - Math.max(0, toSafeInt(previous?.amount, 0)));
                if (!delta) return { ok: false, reason: 'daily_already_claimed', permanent: true, balance: fresh.balance, user: fresh };
                const payoutPath = `dailyRewardPayouts.${todayStr}.amount`;
                const updatedUser = await UserProfile.findOneAndUpdate(
                    {
                        firebaseUid: uid,
                        [payoutPath]: previous ? previous.amount : { $exists: false }
                    },
                    walletUpdate(delta, MAX_BALANCE, {
                        dailyRewardPayouts: { $mergeObjects: [{ $ifNull: ['$dailyRewardPayouts', {}] }, { [todayStr]: { amount: reward } }] },
                        ...(getDailyChallengeDayKey() === todayStr ? { lastDaily: todayStr, lastDailyRewardClaimed: todayStr } : {})
                    }),
                    { new: true, session }
                );

                if (!updatedUser) {
                    const freshUser = await UserProfile.findOne({ firebaseUid: uid }, null, { session });
                    return {
                        ok: false,
                        reason: 'daily_already_claimed',
                        balance: freshUser ? Math.max(0, toSafeInt(freshUser.balance, 0)) : Math.max(0, toSafeInt(user.balance, 0)),
                        permanent: true, user: freshUser
                    };
                }

                if (toSafeInt(updatedUser.balance, 0) > MAX_BALANCE) {
                    Object.assign(updatedUser, walletState(updatedUser, MAX_BALANCE));
                    await updatedUser.save({ session });
                }

                return { ok: true, reward: delta, totalReward: reward, balance: updatedUser.balance,
                    pendingDucats: updatedUser.pendingDucats, user: updatedUser };
            };
            const awarded = adVerification
                ? await grantVerifiedAdMobReward(uid, adVerification, `daily_double:${todayStr}`, awardDailyReward)
                : await awardDailyReward(null);
            const { user: awardedUser, ...result } = awarded;
            if (awardedUser) emitProfileSync(socket, awardedUser, {
                ...(result.ok ? { dailyReward: { reward: result.reward, balance: awardedUser.balance } } : {})
            });
            return replyDailyReward(result);
        } catch (err) {
            console.error('❌ claim_daily_reward greška:', err);
            return replyDailyReward({ ok: false, reason: 'server_error', permanent: false });
        }
    });

    socket.on('get_online_players_list', async () => {
        let myFriends = [];
        const requesterUid = getVerifiedUid(socket);
        if (MONGO_URI && requesterUid) {
            try {
                const me = await UserProfile.findOne({ firebaseUid: requesterUid });
                if (me && me.friends) {
                    myFriends = me.friends;
                }
            } catch (e) {
                console.error("Greška pri dohvatanju prijatelja na serveru:", e);
            }
        }

        const onlinePlayersByUid = new Map();
        
        io.sockets.sockets.forEach((clientSocket, id) => {
            const player = buildOnlinePlayerPresence(clientSocket, id, myFriends);
            if (!player) return;

            const playerKey = player.uid || id;
            const existing = onlinePlayersByUid.get(playerKey);
            if (shouldUseOnlinePresence(existing, player)) {
                onlinePlayersByUid.set(playerKey, player);
            }
        });

        socket.emit('online_players_list_data', Array.from(onlinePlayersByUid.values()));
    });

    socket.on('get_online_players', () => {
        const playersMap = new Map(); 
        
        io.sockets.sockets.forEach((clientSocket, id) => {
            const presence = buildOnlinePlayerPresence(clientSocket, id);
            if (!presence) return;
            
            const uniqueKey = presence.uid || id;

            const playerData = {
                id,
                socketId: id,
                playerId: presence.uid,
                name: presence.name,
                photoUrl: presence.photoUrl,
                stats: clientSocket.playerStats || { wins: 0, losses: 0 },
                status: presence.status,
                isPlaying: presence.isPlaying,
                isTournamentMatch: presence.isTournamentMatch,
                isBusy: presence.isBusy,
                canSpectate: presence.canSpectate
            };

            if (playersMap.has(uniqueKey)) {
                const existing = playersMap.get(uniqueKey);
                if (shouldUseOnlinePresence(existing, playerData)) {
                    playersMap.set(uniqueKey, playerData);
                }
            } else {
                playersMap.set(uniqueKey, playerData);
            }
        });

        socket.emit('online_players_list', Array.from(playersMap.values()));
    });

    socket.on('back_to_menu', async () => {
        socket.clientBusyForInvites = false;
        socket.clientBusyReason = '';
        clearPendingRoomInvitesForSocket(socket.id);
        clearPendingTournamentDuelInvitesForSocket(socket.id);
        const activeRoomId = playerRooms[socket.id];

        if (socket.isSpectator && socket.spectatingRoom) {
            const roomId = socket.spectatingRoom;
            socket.leave(roomId);
            socket.isSpectator = false;
            socket.spectatingRoom = null;
            updateRoomSpectators(roomId);
            return;
        }

        if (activeRoomId) {
            const state = roomState[activeRoomId];
            const isActivePlayer = !state || state.players.includes(socket.id);

            if (!isActivePlayer) {
                console.log(`ℹ️ Ignorišem back_to_menu za socket koji nije igrač u sobi ${activeRoomId}: ${socket.id}`);
                socket.leave(activeRoomId);
                delete playerRooms[socket.id];
                updateRoomSpectators(activeRoomId);
                return;
            }

            if (state && state.gameFinished) {
                console.log(`📢 Igrač ${socket.id} napušta završenu sobu ${activeRoomId}`);
                socket.to(activeRoomId).emit('opponent_left', { roomId: activeRoomId, gameFinished: true });
                cleanupOnlineRoom(activeRoomId);
                updateOnlineCount();
                return;
            }

            if (state && (state.completionSettlementPromise || state.technicalTimeoutInProgress || state.disconnectResolutionInProgress || state.menuExitInProgress)) {
                console.log(`ℹ️ Ignorišem paralelni back_to_menu u sobi ${activeRoomId}; konačni ishod se već obrađuje.`);
                return;
            }
            if (state) state.menuExitInProgress = true;

            console.log(`📢 Igrač ${socket.id} se vratio u meni, napušta sobu ${activeRoomId}`);
            let technicalResult = { winnerReward: 500, loserCoinPenalty: 500 };
            let technicalWinner = null;
            let technicalLoser = null;

            if (state) {
                const quitterParticipant = getRoomParticipantMeta(state, socket.id);
                const pid = quitterParticipant.uid;
                technicalLoser = quitterParticipant;
                if (pid) {
                    const penaltyAmount = getDynamicPenalty(activeRoomId);
                    const oppSocketId = state.players.find(id => id !== socket.id);
                    const winnerParticipant = getRoomParticipantMeta(state, oppSocketId);
                    const winnerUid = winnerParticipant.uid;
                    const h2hKey = getH2HKeyForOpponent(winnerParticipant);
                    technicalWinner = winnerParticipant;

                    technicalResult = await applyServerSideTechnicalResult(winnerUid, pid, penaltyAmount, h2hKey, {
                        winnerOpponent: quitterParticipant,
                        loserOpponent: winnerParticipant,
                        roomId: activeRoomId,
                        reason: 'back_to_menu'
                    });
                    if (technicalResult.obsolete) return;
                    if (technicalResult.conflict) return endConflictingOnlineRoom(activeRoomId);
                    const bracketSettled = await applyTournamentTechnicalWinner(activeRoomId, winnerUid, 'back_to_menu');
                    if (state.tournamentAuditGame && !bracketSettled) {
                        interruptAuditedTournamentRoom(activeRoomId, state);
                        return;
                    }
                }
            }

            socket.to(activeRoomId).emit('opponent_left', {
                roomId: activeRoomId,
                matchId: technicalResult.matchId || ensureRoomMatchId(activeRoomId, state),
                winnerId: technicalWinner?.socketId || '',
                loserId: technicalLoser?.socketId || socket.id,
                duelType: getOnlineDuelType(activeRoomId),
                winnerName: technicalWinner?.name || 'Igrac',
                loserName: technicalLoser?.name || 'Igrac',
                reward: technicalResult.winnerReward,
                coinPenalty: technicalResult.loserCoinPenalty,
                serverApplied: technicalResult.serverApplied,
                leagueStatus: technicalResult.leagueStatus
            });

            cleanupOnlineRoom(activeRoomId);
            socket.leave(activeRoomId);
        }

        if (waitingPlayer && waitingPlayer.id === socket.id) {
            waitingPlayer = null;
        }
        
        updateOnlineCount();
    });

    socket.on('request_spectate', (target, ack) => {
        const replySpectate = (payload) => {
            if (typeof ack === 'function') ack(payload);
            return payload;
        };
        const targetSocketId = typeof target === 'string' ? target : target?.socketId;
        const requestedRoomId = typeof target === 'object' && target ? String(target.roomId || '') : '';
        const requestedTargetUid = typeof target === 'object' && target
            ? String(target.uid || target.playerId || '')
            : '';
        const targetUid = getSocketUid(targetSocketId) || requestedTargetUid;
        const requestedLocalRoom = requestedRoomId && isSpectatableLocalRoom(requestedRoomId, targetSocketId, targetUid);
        const roomId = (
            requestedLocalRoom ||
            (requestedRoomId &&
            isActiveOnlineRoom(requestedRoomId) &&
            (
                (!targetSocketId && !targetUid) ||
                isPlayerInLiveOnlineRoom(requestedRoomId, targetSocketId, targetUid)
            ))
        )
            ? requestedRoomId
            : (getLiveOnlineRoomForSocket(targetSocketId, targetUid) || getLiveLocalRoomForSocket(targetSocketId, targetUid));
        const state = roomId ? roomState[roomId] : null;

        if (!roomId || (!isLocalRoomId(roomId) && (!state || state.gameFinished))) {
            socket.emit('error_msg', 'err_spectate_not_in_game');
            return replySpectate({ ok: false, reason: 'err_spectate_not_in_game' });
        }

        const requesterUid = getSocketUid(socket.id);
        const isParticipant = isLocalRoomId(roomId)
            ? isSpectatableLocalRoom(roomId, socket.id, requesterUid)
            : getParticipantIndexForSocketOrUid(state, socket.id, requesterUid) !== -1;
        if (isParticipant) {
            socket.emit('error_msg', 'err_spectate_participant');
            return replySpectate({ ok: false, reason: 'err_spectate_participant' });
        }
        const activeGame = getPlayerBusyState(socket.id, requesterUid, {
            ignoreWaitingSocketId: socket.id, ignoreWaitingUid: requesterUid, ignoreClientBusy: true
        });
        if (activeGame) {
            socket.emit('error_msg', 'err_spectate_already_in_game');
            return replySpectate({ ok: false, reason: 'err_spectate_already_in_game' });
        }
        leaveWaitingMatchmakingForPlayer(socket.id, requesterUid);

        if (isLocalRoomId(roomId)) {
            if (socket.spectatingRoom && socket.spectatingRoom !== roomId) {
                clearSpectatingRoom(socket);
            }

            socket.join(roomId);
            socket.isSpectator = true;
            socket.spectatingRoom = roomId;

            socket.emit('spectate_started', { roomId: roomId });
            socket.to(roomId).emit('request_state_sync', { senderSocketId: socket.id });
            console.log(`👁️ Igrač ${socket.id} počeo da gleda lokalnu sobu ${roomId} (Client Sync)`);
            updateRoomSpectators(roomId);
            return replySpectate({ ok: true, roomId, spectating: true, local: true });
        }

        if (socket.spectatingRoom && socket.spectatingRoom !== roomId) {
            clearSpectatingRoom(socket);
        }

        socket.join(roomId);
        socket.isSpectator = true;
        socket.spectatingRoom = roomId;

        socket.emit('spectate_started', { roomId: roomId });
        emitAuthoritativeRoomState(socket, roomId, -1);
        console.log(`👁️ Igrač ${socket.id} počeo da gleda sobu ${roomId} (Server Sync)`);
        updateRoomSpectators(roomId);
        return replySpectate({ ok: true, roomId, spectating: true });
    });

    socket.on('stop_spectating', () => {
        if (socket.spectatingRoom) {
            const roomId = socket.spectatingRoom;
            socket.leave(roomId);
            console.log(`👁️ Igrač ${socket.id} je prestao da gleda sobu ${roomId}`);
            socket.isSpectator = false;
            socket.spectatingRoom = null;
            
            updateRoomSpectators(roomId);
        }
    });

    socket.on('start_local_game', (payload, ack) => {
        const roomId = typeof payload === 'string' ? payload : payload?.roomId;
        const reply = (result) => {
            if (typeof ack === 'function') ack(result);
            return result;
        };
        const uid = getVerifiedUid(socket);
        if (!uid) return reply({ ok: false, reason: 'auth_required' });
        if (!roomId) return reply({ ok: false, reason: 'invalid_room' });

        const suppliedToken = typeof payload === 'object' ? payload?.gameSessionToken : '';
        const suppliedSession = verifyLocalGameSessionToken(suppliedToken, uid);
        const carriedDurationMs = typeof payload === 'object' ? payload?.carriedDurationMs : 0;
        const gameSessionToken = suppliedSession.ok
            ? suppliedSession.token
            : createLocalGameSessionToken(uid, carriedDurationMs);
        const session = verifyLocalGameSessionToken(gameSessionToken, uid);
        const previousRoomId = playerRooms[socket.id];
        if (previousRoomId && previousRoomId !== roomId && isLocalRoomId(previousRoomId)) {
            socket.leave(previousRoomId);
        }
        socket.join(roomId);
        playerRooms[socket.id] = roomId;
        gameStartTimes[socket.id] = session.startedAt;
        gameCarriedDurations[socket.id] = 0;
        console.log(`🏠 Igrač ${socket.id} započeo lokalnu partiju u sobi: ${roomId}`);
        return reply({ ok: true, gameSessionToken, startedAt: session.startedAt });
    });

    socket.on('set_player_busy', (data = {}) => {
        socket.clientBusyForInvites = !!data.busy;
        socket.clientBusyReason = socket.clientBusyForInvites
            ? String(data.reason || 'client_busy').slice(0, 40)
            : '';
        notifyOnlinePlayersStatusChanged();
    });

    socket.on('game_session_start', (data = {}) => {
        const roomId = typeof data === 'string' ? data : data?.roomId;
        if (roomId) refreshOnlineRoomMembership(socket, roomId);
        startScoreSession(socket.id);
        console.log(`⏱️ Igrač ${socket.id} započeo partiju u ${new Date().toLocaleTimeString()}`);
    });

    socket.on('check_quarter_reward', async (data, ack) => {
        const replyQuarterReward = (payload) => {
            socket.emit('quarter_reward_check_result', payload);
            if (typeof ack === 'function') ack(payload);
        };

        try {
            if (!MONGO_URI) return replyQuarterReward({ ok: false, reason: 'db_unavailable', permanent: false });
            const year = Number(data?.year);
            const quarter = Number(data?.quarter);
            const playerId = socket.verifiedUid;

            if (!Number.isInteger(year) || !Number.isInteger(quarter) || quarter < 1 || quarter > 4) {
                return replyQuarterReward({ ok: false, reason: 'invalid_request', permanent: true });
            }
            if (!playerId) {
                return replyQuarterReward({ ok: false, reason: 'auth_required', permanent: false });
            }
            if (!isPastLeaguePeriod(year, quarter)) {
                return replyQuarterReward({ ok: false, reason: 'quarter_not_finished', permanent: true });
            }

            const settlement = getLeagueSettlementInfo(year, quarter);
            if (!settlement.settled) {
                return replyQuarterReward({
                    ok: false,
                    reason: 'quarter_settling',
                    permanent: false,
                    retryAfterMs: settlement.retryAfterMs
                });
            }

            const rewardKey = getLeaguePeriodKey(year, quarter);

            const user = await UserProfile.findOne({ firebaseUid: playerId });
            if (!user) return replyQuarterReward({ ok: false, reason: 'auth_required', permanent: true });

            if (user.claimedLeagueRewards && user.claimedLeagueRewards.includes(rewardKey)) {
                return replyQuarterReward({ ok: true, status: 'already_claimed', periodKey: rewardKey });
            }

            const archivedQuarter = await archiveLeagueQuarter(year, quarter);
            const topScores = archivedQuarter?.topScores || [];
            
            let rank = -1;
            for (let i = 0; i < topScores.length; i++) {
                if (topScores[i].playerId === playerId) {
                    rank = i + 1; 
                    break;
                }
            }

            if (rank > 0) {
                let rewardAmount = 0;
                if (rank === 1) rewardAmount = 10000;
                else if (rank === 2) rewardAmount = 5000;
                else if (rank === 3) rewardAmount = 2500;

                const updatedUser = await UserProfile.findOneAndUpdate(
                    {
                        firebaseUid: playerId,
                        claimedLeagueRewards: { $ne: rewardKey }
                    },
                    {
                        $addToSet: { claimedLeagueRewards: rewardKey },
                        $inc: { balance: rewardAmount },
                        ...(rewardAmount > 0 ? { $push: { playerMailbox: appendMail(
                            createMail('league_reward', { rank, reward: rewardAmount }, `league:${rewardKey}`)) } } : {})
                    },
                    { new: true }
                );

                if (!updatedUser) {
                    const freshUser = await UserProfile.findOne({ firebaseUid: playerId });
                    if (freshUser) emitProfileSync(socket, freshUser);
                    return replyQuarterReward({
                        ok: true,
                        status: 'already_claimed',
                        periodKey: rewardKey,
                        balance: freshUser ? Math.max(0, toSafeInt(freshUser.balance, 0)) : Math.max(0, toSafeInt(user.balance, 0))
                    });
                }

                if (toSafeInt(updatedUser.balance, 0) > MAX_BALANCE) {
                    Object.assign(updatedUser, walletState(updatedUser, MAX_BALANCE));
                    await updatedUser.save();
                }

                emitProfileSync(socket, updatedUser);
                if (rewardAmount > 0) notifyPlayerMailbox(playerId);
                socket.emit('quarter_reward', { rank: rank, reward: rewardAmount });
                return replyQuarterReward({
                    ok: true,
                    status: 'reward_claimed',
                    periodKey: rewardKey,
                    rank,
                    reward: rewardAmount,
                    balance: Math.max(0, toSafeInt(updatedUser.balance, 0))
                });
            }

            return replyQuarterReward({ ok: true, status: 'not_qualified', periodKey: rewardKey });
        } catch (err) {
            console.error("Greška pri proveri kvartalne nagrade:", err);
            return replyQuarterReward({ ok: false, reason: 'server_error', permanent: false });
        }
    });

    socket.on('purchase_shop_item', async (data = {}, ack) => {
        const reply = payload => { if (typeof ack === 'function') ack(payload); };
        const uid = getVerifiedUid(socket);
        if (!uid) return reply({ ok: false, reason: 'auth_required' });
        if (!MONGO_URI) return reply({ ok: false, reason: 'db_unavailable' });
        try {
            const { user, ...result } = await shopPurchases.purchase(uid, data);
            if (user) emitProfileSync(socket, user);
            reply({ ...result, recipientUid: uid, ...(user ? { cloudStats: buildProfileSyncPayload(user) } : {}) });
        } catch (error) {
            console.error('Shop purchase failed:', error.code || error.name);
            reply({ ok: false, reason: 'server_error' });
        }
    });

    socket.on('check_reward_eligibility', async (data = {}, ack) => {
        const reply = payload => { if (typeof ack === 'function') ack(payload); };
        const uid = getVerifiedUid(socket);
        if (!uid) return reply({ ok: false, reason: 'auth_required' });
        if (!MONGO_URI) return reply({ ok: false, reason: 'db_unavailable' });
        try {
            const user = await UserProfile.findOne({ firebaseUid: uid });
            if (!user) return reply({ ok: false, reason: 'auth_required' });
            const context = sanitizeAdMobContext(data.context);
            let amount = 0, cooldownAt = 0, cooldownMs = 0;
            if (context === 'undo_tokens') {
                if (user.undoTokens >= MAX_UNDO_TOKENS) return reply({ ok: false, reason: 'undo_tokens_max' });
                cooldownAt = user.lastUndoRewardedRewardAt; cooldownMs = UNDO_REWARDED_REWARD_COOLDOWN_MS;
            } else if (context === 'shop_ad_reward') {
                amount = SHOP_AD_REWARD_AMOUNT;
                cooldownAt = user.lastShopAdRewardAt; cooldownMs = SHOP_AD_REWARD_COOLDOWN_MS;
            } else if (context === 'game_double') {
                const verified = await findVerifiedMatchParticipant(uid, data.claimData?.matchId, toSafeInt(data.claimData?.score, -1));
                if (!verified.ok) return reply({ ok: false, reason: verified.reason });
                const scoreRecord = await ensureGameRewardScoreRecord(uid, verified.matchId);
                if (!scoreRecord) return reply({ ok: false, reason: 'game_reward_metadata_pending', permanent: false, retryAfterMs: 2000 });
                const payout = calculateSoloRecordPayout(verified.score, scoreRecord?.recordAchievements || []);
                const key = crypto.createHash('sha256').update(uid).digest('hex');
                const previous = verified.result.rewardPayouts?.[key];
                if (!previous && ((verified.result.rewardClaimedUids || []).includes(uid) || hasUserClaimedGameReward(user, verified.matchId))) {
                    return reply({ ok: false, reason: 'ad_reward_already_claimed' });
                }
                amount = Math.max(0, payout.adReward - toSafeInt(previous?.amount, 0));
                if (!amount) return reply({ ok: false, reason: 'ad_reward_already_claimed' });
            } else if (context === 'daily_double') {
                const dayKey = data.claimData?.dayKey;
                if (!verifyDailyClaimToken(uid, dayKey, data.claimData?.claimToken)) return reply({ ok: false, reason: 'daily_challenge_expired' });
                const challenge = getDailyChallengeForUid(uid, new Date(dayKey + 'T12:00:00Z'));
                if (!user.dailyRewardPayouts?.[dayKey] && isDailyKeyToday(user.lastDailyRewardClaimed, dayKey, getLegacyDailyDayKey(new Date(dayKey + 'T12:00:00Z')))) {
                    return reply({ ok: false, reason: 'daily_already_claimed' });
                }
                amount = Math.max(0, challenge.reward * 2 - toSafeInt(user.dailyRewardPayouts?.[dayKey]?.amount, 0));
                if (!amount) return reply({ ok: false, reason: 'daily_already_claimed' });
            } else if (context.startsWith('shop_discount:') || context.startsWith('shop_ad_unlock:')) {
                const id = context.split(':')[1];
                const isUnlock = context.startsWith('shop_ad_unlock:');
                if (!(isUnlock ? SHOP_AD_UNLOCK_IDS.has(id) : SHOP_ITEM_PRICES[id] > 0)) return reply({ ok: false, reason: 'invalid_shop_item' });
                if (getExistingUnlockSet(user).has(id)) return reply({ ok: false, reason: 'already_unlocked' });
            } else return reply({ ok: false, reason: 'invalid_reward_context' });
            const wait = cooldownMs - (Date.now() - Math.max(0, toSafeInt(cooldownAt, 0)));
            if (cooldownAt > 0 && wait > 0) return reply({ ok: false, reason: 'ad_reward_cooldown', retryAfterMs: wait });
            if (walletState(user, MAX_BALANCE).balance + amount > MAX_BALANCE) return reply({ ok: false, reason: 'wallet_capacity' });
            reply({ ok: true, recipientUid: uid });
        } catch (_) { reply({ ok: false, reason: 'server_error' }); }
    });

    socket.on('get_pending_ad_rewards', async (data = {}, ack) => {
        const reply = payload => { if (typeof ack === 'function') ack(payload); };
        const uid = getVerifiedUid(socket);
        if (!uid || !MONGO_URI) return reply({ ok: false, reason: uid ? 'db_unavailable' : 'auth_required' });
        if (data.after && !/^[a-f0-9]{24}$/.test(data.after)) return reply({ ok: false, reason: 'invalid_request', permanent: true });
        try {
            const records = await AdMobRewardVerification.find({ uid, claimedAt: null,
                ...(data.after ? { _id: { $gt: data.after } } : {}) }).sort({ _id: 1 }).limit(101).lean();
            const page = records.slice(0, 100);
            reply({ ok: true, recipientUid: uid, entries: page.map(record => ({ nonce: record.nonce, context: record.context,
                claimData: record.claimData || normalizeAdRewardClaimData(record.context, parseAdMobCustomData(record.raw?.custom_data)?.claimData) })),
                next: records.length > 100 ? String(page[page.length - 1]._id) : '' });
        } catch (_) { reply({ ok: false, reason: 'server_error' }); }
    });

    socket.on('get_pending_game_rewards', async (data = {}, ack) => {
        const reply = payload => { if (typeof ack === 'function') ack(payload); };
        const uid = getVerifiedUid(socket);
        if (!uid || !MONGO_URI) return reply({ ok: false, reason: uid ? 'db_unavailable' : 'auth_required' });
        if (data.after && !/^[a-f0-9]{24}$/.test(data.after)) return reply({ ok: false, reason: 'invalid_request', permanent: true });
        try {
            const records = await MatchResult.find({ resultType: 'regular', economyEligible: true, rewardClaimedUids: { $ne: uid },
                participants: { $elemMatch: { uid, score: { $gt: 0 } } }, ...(data.after ? { _id: { $gt: data.after } } : {})
            }).sort({ _id: 1 }).limit(101).lean();
            const page = records.slice(0, 100);
            reply({ ok: true, recipientUid: uid, entries: page.map(record => ({ matchId: record.matchId,
                score: record.participants.find(participant => participant.uid === uid).score })),
                next: records.length > 100 ? String(page[page.length - 1]._id) : '' });
        } catch (_) { reply({ ok: false, reason: 'server_error' }); }
    });

    socket.on('get_pending_quarter_rewards', async (_data = {}, ack) => {
        const reply = payload => { if (typeof ack === 'function') ack(payload); };
        const uid = getVerifiedUid(socket);
        if (!uid || !MONGO_URI) return reply({ ok: false, reason: uid ? 'db_unavailable' : 'auth_required' });
        try {
            const user = await UserProfile.findOne({ firebaseUid: uid }).select('claimedLeagueRewards').lean();
            if (!user) return reply({ ok: false, reason: 'auth_required' });
            const periods = await LeagueScore.find({ playerId: uid }).select('year quarter').lean();
            const archived = await LeagueHallOfFame.find({ 'topScores.playerId': uid }).select('year quarter').lean();
            const pending = new Map();
            for (const period of [...periods, ...archived]) {
                const key = getLeaguePeriodKey(period.year, period.quarter);
                if (isPastLeaguePeriod(period.year, period.quarter) && !(user.claimedLeagueRewards || []).includes(key)) {
                    pending.set(key, { year: period.year, quarter: period.quarter });
                }
            }
            reply({ ok: true, recipientUid: uid, entries: [...pending.values()] });
        } catch (_) { reply({ ok: false, reason: 'server_error' }); }
    });

    socket.on('claim_shop_ad_reward', async (data = {}, ack) => {
        const reply = (payload) => {
            socket.emit('shop_ad_reward_result', payload);
            if (typeof ack === 'function') ack(payload);
        };

        try {
            if (!MONGO_URI) {
                reply({ ok: true, reward: SHOP_AD_REWARD_AMOUNT, localFallback: true });
                return;
            }

            const uid = getVerifiedUid(socket);
            if (!uid) {
                socket.emit('auth_required', { ok: false, reason: 'firebase_token_required' });
                reply({ ok: false, reason: 'auth_required' });
                return;
            }

            const adVerification = await waitForVerifiedAdMobReward(
                uid,
                data?.ssvNonce,
                ['shop_ad_reward', 'generic_reward'],
                { claimedBy: 'shop_ad_reward' }
            );
            if (!adVerification.ok) {
                reply(adVerification);
                return;
            }

            const awarded = await grantVerifiedAdMobReward(uid, adVerification, 'shop_ad_reward', async session => {
                const user = await UserProfile.findOne({ firebaseUid: uid }, null, { session });
                if (!user) return { ok: false, reason: 'auth_required' };
                const now = Date.now();
                const elapsed = now - Math.max(0, toSafeInt(user.lastShopAdRewardAt, 0));
                if (user.lastShopAdRewardAt > 0 && elapsed < SHOP_AD_REWARD_COOLDOWN_MS) {
                    return { ok: false, reason: 'ad_reward_cooldown', retryAfterMs: SHOP_AD_REWARD_COOLDOWN_MS - elapsed };
                }
                user.lastShopAdRewardAt = now;
                changeDucats(user, SHOP_AD_REWARD_AMOUNT, MAX_BALANCE);
                await user.save({ session });
                return { ok: true, reward: SHOP_AD_REWARD_AMOUNT, balance: user.balance, user };
            });
            const { user: awardedUser, ...result } = awarded;
            if (awardedUser) emitProfileSync(socket, awardedUser);
            reply(result);
        } catch (err) {
            console.error("Greška pri shop ad nagradi:", err);
            reply({ ok: false, reason: 'err_server_conn' });
        }
    });

    socket.on('claim_shop_discount', async (data = {}, ack) => {
        const reply = (payload) => {
            socket.emit('shop_discount_result', payload);
            if (typeof ack === 'function') ack(payload);
        };

        try {
            const itemId = String(data?.itemId || '').trim().substring(0, 80);
            const price = SHOP_ITEM_PRICES[itemId];
            if (typeof price !== 'number' || price <= 0) {
                reply({ ok: false, reason: 'invalid_shop_item', permanent: true });
                return;
            }

            const discountedPrice = getShopItemDiscountedPrice(price);
            const expiresAt = Date.now() + SHOP_DISCOUNT_WINDOW_MS;
            const discountContext = getShopDiscountAdContext(itemId);

            if (!MONGO_URI) {
                reply({ ok: true, itemId, originalPrice: price, discountedPrice, expiresAt, localFallback: true });
                return;
            }

            const uid = getVerifiedUid(socket);
            if (!uid) {
                socket.emit('auth_required', { ok: false, reason: 'firebase_token_required' });
                reply({ ok: false, reason: 'auth_required' });
                return;
            }

            const adVerification = await waitForVerifiedAdMobReward(
                uid,
                data?.ssvNonce,
                [discountContext],
                { claimedBy: discountContext, clientRewarded: data?.clientRewarded === true }
            );
            if (!adVerification.ok) {
                reply(adVerification);
                return;
            }

            const awarded = await grantVerifiedAdMobReward(uid, adVerification, discountContext, async session => {
                const user = await UserProfile.findOne({ firebaseUid: uid }, null, { session });
                if (!user) return { ok: false, reason: 'auth_required' };
                if (getExistingUnlockSet(user).has(itemId)) return { ok: false, reason: 'already_unlocked', permanent: true };
                const expiresAt = Date.now() + SHOP_DISCOUNT_WINDOW_MS;
                const pendingDiscounts = normalizeShopDiscounts(user.shopDiscounts);
                pendingDiscounts[itemId] = { claimedAt: Date.now(), expiresAt };
                user.shopDiscounts = pendingDiscounts;
                user.markModified('shopDiscounts');
                await user.save({ session });
                return { ok: true, itemId, originalPrice: price, discountedPrice, expiresAt, user };
            });
            const { user: awardedUser, ...result } = awarded;
            if (awardedUser && result.alreadyClaimed) {
                const activeDiscount = normalizeShopDiscounts(awardedUser.shopDiscounts)[itemId];
                result.expiresAt = activeDiscount?.expiresAt || 0;
                result.discountedPrice = activeDiscount ? discountedPrice : price;
            }
            if (awardedUser) emitProfileSync(socket, awardedUser);
            reply(result);
        } catch (err) {
            console.error("Greška pri shop popustu:", err);
            reply({ ok: false, reason: 'err_server_conn' });
        }
    });

    socket.on('claim_shop_ad_unlock', async (data = {}, ack) => {
        const reply = (payload) => {
            socket.emit('shop_ad_unlock_result', payload);
            if (typeof ack === 'function') ack(payload);
        };

        try {
            const itemId = String(data?.itemId || '').trim().substring(0, 80);
            const target = getShopAdUnlockTarget(itemId);
            if (target <= 0 || !SHOP_AD_UNLOCK_IDS.has(itemId)) {
                reply({ ok: false, reason: 'invalid_shop_item', permanent: true });
                return;
            }

            const adContext = getShopAdUnlockAdContext(itemId);

            if (!MONGO_URI) {
                reply({ ok: true, itemId, progress: target, target, unlocked: true, localFallback: true });
                return;
            }

            const uid = getVerifiedUid(socket);
            if (!uid) {
                socket.emit('auth_required', { ok: false, reason: 'firebase_token_required' });
                reply({ ok: false, reason: 'auth_required' });
                return;
            }

            const adVerification = await waitForVerifiedAdMobReward(
                uid,
                data?.ssvNonce,
                [adContext],
                { claimedBy: adContext, clientRewarded: data?.clientRewarded === true }
            );
            if (!adVerification.ok) {
                reply(adVerification);
                return;
            }

            const awarded = await grantVerifiedAdMobReward(uid, adVerification, adContext, async session => {
                const user = await UserProfile.findOne({ firebaseUid: uid }, null, { session });
                if (!user) return { ok: false, reason: 'auth_required' };
                if (getExistingUnlockSet(user).has(itemId)) {
                    return { ok: true, itemId, progress: target, target, unlocked: true, alreadyUnlocked: true, user };
                }
                const unlocks = normalizeShopAdUnlocks(user.shopAdUnlocks);
                const current = unlocks[itemId] || { progress: 0, target };
                const progress = Math.min(target, Math.max(0, toSafeInt(current.progress, 0)) + 1);
                const unlocked = progress >= target;
                unlocks[itemId] = { progress, target, updatedAt: Date.now() };
                user.shopAdUnlocks = unlocks;
                if (unlocked) addUnlockedShopItemToUser(user, itemId);
                user.markModified('shopAdUnlocks');
                user.markModified('yamb_unlocked');
                user.markModified('unlockedSkins');
                user.markModified('unlockedEffects');
                await user.save({ session });
                return { ok: true, itemId, progress, target, unlocked, user };
            });
            const { user: awardedUser, ...result } = awarded;
            if (awardedUser) {
                if (result.alreadyClaimed) {
                    result.progress = normalizeShopAdUnlocks(awardedUser.shopAdUnlocks)[itemId]?.progress || 0;
                    result.unlocked = getExistingUnlockSet(awardedUser).has(itemId);
                }
                emitProfileSync(socket, awardedUser);
            }
            reply(result);
        } catch (err) {
            console.error("Greška pri shop ad unlock-u:", err);
            reply({ ok: false, reason: 'err_server_conn' });
        }
    });

    socket.on('claim_shop_interstitial_reward', async (data = {}, ack) => {
        const reply = (payload) => {
            socket.emit('shop_interstitial_reward_result', payload);
            if (typeof ack === 'function') ack(payload);
        };

        reply({ ok: false, reason: 'unsupported_unverified_ad_reward', permanent: true });
    });

    socket.on('claim_undo_token_reward', async (data = {}, ack) => {
        const reply = (payload) => {
            socket.emit('undo_token_reward_result', payload);
            if (typeof ack === 'function') ack(payload);
        };

        try {
            const rewardType = String(data?.type || 'rewarded') === 'interstitial' ? 'interstitial' : 'rewarded';
            if (rewardType === 'interstitial') {
                reply({ ok: false, reason: 'unsupported_unverified_ad_reward', permanent: true, type: rewardType });
                return;
            }
            const rewardAmount = UNDO_REWARDED_REWARD_AMOUNT;

            if (!MONGO_URI) {
                reply({ ok: true, reward: rewardAmount, localFallback: true, type: rewardType });
                return;
            }

            const uid = getVerifiedUid(socket);
            if (!uid) {
                socket.emit('auth_required', { ok: false, reason: 'firebase_token_required' });
                reply({ ok: false, reason: 'auth_required' });
                return;
            }

            const adVerification = await waitForVerifiedAdMobReward(
                uid,
                data?.ssvNonce,
                ['undo_tokens', 'generic_reward'],
                { claimedBy: 'undo_tokens' }
            );
            if (!adVerification.ok) {
                reply(adVerification);
                return;
            }

            const awarded = await grantVerifiedAdMobReward(uid, adVerification, 'undo_tokens', async session => {
                const user = await UserProfile.findOne({ firebaseUid: uid }, null, { session });
                if (!user) return { ok: false, reason: 'auth_required' };
                const currentTokens = Math.max(0, Math.min(MAX_UNDO_TOKENS, toSafeInt(user.undoTokens, 0)));
                if (currentTokens >= MAX_UNDO_TOKENS) {
                    return { ok: false, reason: 'undo_tokens_max', undoTokens: currentTokens, permanent: false, user };
                }
                const now = Date.now();
                const elapsed = now - Math.max(0, toSafeInt(user.lastUndoRewardedRewardAt, 0));
                if (user.lastUndoRewardedRewardAt > 0 && elapsed < UNDO_REWARDED_REWARD_COOLDOWN_MS) {
                    return { ok: false, reason: 'ad_reward_cooldown', retryAfterMs: UNDO_REWARDED_REWARD_COOLDOWN_MS - elapsed };
                }
                const grantedTokens = Math.min(rewardAmount, MAX_UNDO_TOKENS - currentTokens);
                user.lastUndoRewardedRewardAt = now;
                user.undoTokens = currentTokens + grantedTokens;
                await user.save({ session });
                return { ok: true, reward: grantedTokens, undoTokens: user.undoTokens, type: rewardType, user };
            });
            const { user: awardedUser, ...result } = awarded;
            if (awardedUser) emitProfileSync(socket, awardedUser);
            reply(result);
        } catch (err) {
            console.error("Greška pri undo token ad nagradi:", err);
            reply({ ok: false, reason: 'err_server_conn' });
        }
    });

    socket.on('get_previous_quarter_winner', async (data) => {
        try {
            if (!MONGO_URI) return;
            const year = Number(data?.year);
            const quarter = Number(data?.quarter);
            if (!Number.isInteger(year) || !Number.isInteger(quarter) || quarter < 1 || quarter > 4 || !isPastLeaguePeriod(year, quarter)) {
                socket.emit('previous_quarter_winner_data', null);
                return;
            }

            const settlement = getLeagueSettlementInfo(year, quarter);
            if (!settlement.settled) {
                socket.emit('previous_quarter_winner_data', { settling: true, year, quarter, retryAfterMs: settlement.retryAfterMs });
                return;
            }

            const archivedQuarter = await archiveLeagueQuarter(year, quarter);
            const topScore = archivedQuarter?.champion;
            
            if (topScore) {
                const user = await UserProfile.findOne({ firebaseUid: topScore.playerId }).lean();
                const photoUrl = user && user.photoUrl ? user.photoUrl : '';
                
                socket.emit('previous_quarter_winner_data', {
                    year: year,
                    quarter: quarter,
                    playerName: topScore.playerName,
                    score: topScore.score,
                    photoUrl: photoUrl
                });
            } else {
                socket.emit('previous_quarter_winner_data', null);
            }
        } catch (err) {
            console.error("Greška pri dohvatanju pobednika kvartala:", err);
        }
    });

    socket.on('get_hall_of_fame', async () => {
        try {
            if (!MONGO_URI) return;

            await archiveCompletedLeagueQuarters();
            const archivedQuarters = await LeagueHallOfFame.find()
                .sort({ year: 1, quarter: 1 })
                .lean();

            let champions = [];
            let medalsCount = {};
            let cycleCounter = 1;

            archivedQuarters.forEach(quarterArchive => {
                const qScores = Array.isArray(quarterArchive.topScores) ? quarterArchive.topScores : [];

                qScores.slice(0, 3).forEach((p, index) => {
                    const playerKey = p.playerId || `${p.playerName}_${index}`;
                    if (!medalsCount[playerKey]) {
                        medalsCount[playerKey] = {
                            playerId: p.playerId,
                            playerName: p.playerName,
                            photoUrl: p.photoUrl || '',
                            gold: 0, silver: 0, bronze: 0, total: 0
                        };
                    }
                    if (index === 0) medalsCount[playerKey].gold++;
                    if (index === 1) medalsCount[playerKey].silver++;
                    if (index === 2) medalsCount[playerKey].bronze++;
                    medalsCount[playerKey].total++;
                });

                const champion = quarterArchive.champion || qScores[0];
                if (champion) {
                    champions.push({
                        cycle: cycleCounter++,
                        year: quarterArchive.year,
                        quarter: quarterArchive.quarter,
                        playerName: champion.playerName,
                        photoUrl: champion.photoUrl || '',
                        score: champion.score
                    });
                }
            });
            
            let medalsList = Object.values(medalsCount);
            medalsList.sort((a, b) => {
                if (b.gold !== a.gold) return b.gold - a.gold;
                if (b.silver !== a.silver) return b.silver - a.silver;
                return b.bronze - a.bronze;
            });
            
            champions.sort((a, b) => b.cycle - a.cycle);
            
            socket.emit('hall_of_fame_data', {
                medals: medalsList,
                champions: champions
            });
            
        } catch (err) {
            console.error("Greška kod Dvorane Slavnih:", err);
        }
    });

    // ==================================================================
    // TOP 3 ZA OVU NEDELJU (AGGREGATE FIX)
    // ==================================================================
    socket.on('get_weekly_top3', async () => {
        try {
            if (!MONGO_URI) return;

            const startOfWeek = getLeaderboardPeriodStart('weekly');

            const topScores = await Score.aggregate([
                { 
                    $match: { 
                        date: { $gte: startOfWeek },
                        $or: [
                            { playerId: { $type: 'string', $not: /guest/i, $regex: /.{20,}/ } },
                            { uid: { $type: 'string', $not: /guest/i, $regex: /.{20,}/ } }
                        ]
                    } 
                },
                { $addFields: getLeaderboardScoreAddFields() },
                { $match: { stableUid: { $ne: null } } },
                { $sort: { numScore: -1, date: 1 } },
                {
                    $group: {
                        _id: "$stableUid",
                        bestEntry: { $first: "$$ROOT" } 
                    }
                },
                { $replaceRoot: { newRoot: "$bestEntry" } }, 
                { $sort: { numScore: -1, date: 1 } },
                { $limit: 3 }
            ]);

            const formattedTop3 = topScores.map(s => ({
                name: s.playerName,
                score: s.score,
                photoUrl: s.photoUrl || ''
            }));

            socket.emit('weekly_top3_data', formattedTop3);
        } catch (err) {
            console.error("Greška pri dohvatanju Weekly Top 3:", err);
        }
    });

    socket.on('get_waiting_top3', async (period = 'weekly') => {
        try {
            if (!MONGO_URI) return;

            const safePeriod = ['weekly', 'monthly', 'all_time'].includes(period) ? period : 'weekly';
            const matchFilter = {
                $or: [
                    { playerId: { $type: 'string', $not: /guest/i, $regex: /.{20,}/ } },
                    { uid: { $type: 'string', $not: /guest/i, $regex: /.{20,}/ } }
                ]
            };
            const periodStart = getLeaderboardPeriodStart(safePeriod);
            if (periodStart) matchFilter.date = { $gte: periodStart };

            const topScores = await Score.aggregate([
                { $match: matchFilter },
                { $addFields: getLeaderboardScoreAddFields() },
                { $match: { stableUid: { $ne: null } } },
                { $sort: { numScore: -1, date: 1 } },
                {
                    $group: {
                        _id: "$stableUid",
                        bestEntry: { $first: "$$ROOT" }
                    }
                },
                { $replaceRoot: { newRoot: "$bestEntry" } },
                { $sort: { numScore: -1, date: 1 } },
                { $limit: 3 }
            ]);

            const formattedTop3 = topScores.map(s => ({
                name: s.playerName,
                score: s.score,
                photoUrl: s.photoUrl || ''
            }));

            socket.emit('waiting_top3_data', { period: safePeriod, data: formattedTop3 });
        } catch (err) {
            console.error("Greška pri dohvatanju Waiting Top 3:", err);
        }
    });
    // ==================================================================

    // ==================================================================
    // GLOBALNA TOP LISTA (AGGREGATE FIX)
    // ==================================================================
    socket.on('get_global_highscores', async (requestData) => {
        const legacyRequest = typeof requestData === 'string';
        const requestedPeriod = legacyRequest ? requestData : requestData?.period;
        const period = ['weekly', 'monthly', 'all_time'].includes(requestedPeriod)
            ? requestedPeriod
            : 'weekly';
        const offset = legacyRequest ? 0 : Math.max(0, Math.min(1000000, toSafeInt(requestData?.offset, 0)));
        const limit = legacyRequest ? 100 : Math.max(10, Math.min(100, toSafeInt(requestData?.limit, 50)));
        const requestId = legacyRequest ? undefined : requestData?.requestId;

        const emitResult = (data, hasMore = false, error = null) => {
            if (legacyRequest) {
                socket.emit('global_highscores_data', data);
                return;
            }

            socket.emit('global_highscores_data', {
                period,
                offset,
                limit,
                hasMore,
                requestId,
                ...(error ? { error } : {}),
                data
            });
        };

        try {
            if (!MONGO_URI) {
                emitResult([], false, 'db_unavailable');
                return;
            }

            let matchFilter = {
                $or: [
                    { playerId: { $type: 'string', $not: /guest/i, $regex: /.{20,}/ } },
                    { uid: { $type: 'string', $not: /guest/i, $regex: /.{20,}/ } }
                ]
            };
            
            if (period === 'weekly') {
                matchFilter.date = { $gte: getLeaderboardPeriodStart('weekly') };
            } else if (period === 'monthly') {
                matchFilter.date = { $gte: getLeaderboardPeriodStart('monthly') };
            }

            const scores = await Score.aggregate([
                { $match: matchFilter },
                { $addFields: getLeaderboardScoreAddFields() },
                { $match: { stableUid: { $ne: null } } },
                { $sort: { numScore: -1, date: 1 } }, 
                {
                    $group: {
                        _id: "$stableUid", 
                        bestEntry: { $first: "$$ROOT" } 
                    }
                },
                { $replaceRoot: { newRoot: "$bestEntry" } },
                { $sort: { numScore: -1, date: 1, stableUid: 1 } },
                { $skip: offset },
                { $limit: limit + (legacyRequest ? 0 : 1) },
                { $project: { mailboxRecordNotice: 0, mailboxRecordPending: 0 } }
            ]);

            const hasMore = !legacyRequest && scores.length > limit;
            const pageScores = hasMore ? scores.slice(0, limit) : scores;
            const formattedScores = pageScores.map(s => ({
                ...s,
                uid: s.stableUid || s.playerId || s.uid 
            }));

            emitResult(formattedScores, hasMore);
        } catch (err) {
            console.error("Greška pri dohvatanju skorova:", err);
            emitResult([], false, 'server_error');
        }
    });

    socket.on('submit_match_result', async (data = {}, ack) => {
        let diagnosticStage = 'authentication';
        let diagnosticMatchId = '';
        const diagnosticUid = String(socket.verifiedUid || '').trim();
        const replyMatchResult = (ok, reason = null, permanent = !ok, extra = {}) => {
            const result = { ok, reason, permanent, ...extra };
            void recordMatchResultSubmissionDiagnostic({
                uid: diagnosticUid,
                playerName: socket.playerName || 'Igrac',
                clientResultId: data?.clientResultId,
                matchId: extra.matchId || diagnosticMatchId,
                mode: data?.mode,
                stage: diagnosticStage,
                ...result
            });
            if (typeof ack === 'function') ack(result);
            return result;
        };

        const verifiedUid = socket.verifiedUid;
        if (!verifiedUid) {
            const result = replyMatchResult(false, 'firebase_token_required', false);
            socket.emit('auth_required', result);
            return;
        }
        diagnosticStage = 'database';
        if (!MONGO_URI) return replyMatchResult(false, 'db_unavailable', false);

        diagnosticStage = 'payload_validation';
        const normalized = buildClientReportedMatchResult(verifiedUid, socket.playerName || 'Igrac', data);
        if (!normalized.ok) return replyMatchResult(false, normalized.reason, true);
        diagnosticMatchId = normalized.payload.matchId;

        try {
            diagnosticStage = 'session_validation';
            // A signed session remains valid proof when a completed result had to
            // wait in the durable client queue for longer than six hours.
            const session = verifyLocalGameSessionToken(
                data?.gameSessionToken,
                verifiedUid,
                { allowExpired: true }
            );
            const existingResult = await MatchResult.findOne({ matchId: normalized.payload.matchId });
            if (!session.ok && !existingResult) {
                return replyMatchResult(false, session.reason, false);
            }
            if (session.ok && session.duration < MIN_GAME_DURATION && !existingResult) {
                return replyMatchResult(false, 'game_too_short', true);
            }
            const reportedFinishedAt = new Date(normalized.payload.finishedAt).getTime();
            if (session.ok && !existingResult && (
                reportedFinishedAt < session.startedAt - (5 * 60 * 1000) ||
                reportedFinishedAt > session.startedAt + MAX_GAME_DURATION + (5 * 60 * 1000)
            )) {
                return replyMatchResult(false, 'invalid_finished_at', true);
            }
            normalized.payload.gameSessionId = existingResult
                ? String(existingResult.gameSessionId || '')
                : session.sessionId;
            normalized.payload.economyEligible = existingResult
                ? existingResult.economyEligible === true
                : true;

            diagnosticStage = 'ledger_write';
            const ledgerWrite = await ensureMatchResult(normalized.payload);
            if (!ledgerWrite.ok) {
                return replyMatchResult(
                    false,
                    ledgerWrite.reason || 'server_error',
                    ledgerWrite.reason === 'match_result_conflict'
                );
            }

            const matchId = normalized.payload.matchId;
            diagnosticStage = 'leaderboard_write';
            await persistLeaderboardScoresForMatchResult(ledgerWrite.result, {
                notifyRecords: true,
                silent: true
            });
            const appliedUids = new Set(Array.isArray(ledgerWrite.result?.statsAppliedUids)
                ? ledgerWrite.result.statsAppliedUids
                : []);
            if (appliedUids.has(verifiedUid)) {
                const appliedUser = await UserProfile.findOne({ firebaseUid: verifiedUid });
                diagnosticStage = 'complete';
                return replyMatchResult(true, null, false, {
                    matchId, duplicate: true, statsApplied: true,
                    powerIndexGain: getRecentPowerIndexGain(appliedUser, matchId)
                });
            }

            diagnosticStage = 'profile_lookup';
            const user = await UserProfile.findOne({ firebaseUid: verifiedUid });
            if (!user) return replyMatchResult(false, 'profile_not_found', false, { matchId });

            if (hasUserAppliedMatchResult(user, matchId)) {
                await markMatchResultStatsApplied(matchId, verifiedUid);
                diagnosticStage = 'complete';
                return replyMatchResult(true, null, false, {
                    matchId, duplicate: true, statsApplied: true,
                    powerIndexGain: getRecentPowerIndexGain(user, matchId)
                });
            }

            const profileMayIncludeResult = data.profileMayIncludeResult === true;
            const alreadyIncludedInProfile = profileMayIncludeResult &&
                normalized.profileGamesAfter > 0 &&
                toSafeInt(user.games, 0) >= normalized.profileGamesAfter &&
                toSafeInt(user.totalScoreSum, 0) >= normalized.profileTotalScoreAfter &&
                toSafeInt(user.highscore, 0) >= normalized.profileHighscoreAfter;
            const powerIndexBefore = powerIndexBeforeLeagueBooking(user, ledgerWrite.result);

            if (!alreadyIncludedInProfile) {
                const score = normalized.selfParticipant.score;
                user.games = Math.max(0, toSafeInt(user.games, 0)) + 1;
                user.totalScoreSum = Math.max(0, toSafeInt(user.totalScoreSum, 0)) + score;
                user.highscore = Math.max(Math.max(0, toSafeInt(user.highscore, 0)), score);
            }

            diagnosticStage = 'stats_application';
            const powerIndexAfter = powerIndexCore.calculatePowerIndex(user);
            const powerIndexGain = alreadyIncludedInProfile ? null : powerIndexAfter - powerIndexBefore;
            rememberUserAppliedMatchResult(user, matchId);
            if (powerIndexGain !== null) rememberRecentPowerIndexGain(user, matchId, powerIndexGain);
            await user.save();
            await markMatchResultStatsApplied(matchId, verifiedUid);
            emitProfileSyncToUid(verifiedUid, user, {
                matchResult: {
                    matchId,
                    mode: normalized.payload.mode,
                    resultType: normalized.selfParticipant.result,
                    powerIndexGain
                }
            });

            diagnosticStage = 'complete';
            return replyMatchResult(true, null, false, {
                matchId,
                duplicate: !ledgerWrite.created || alreadyIncludedInProfile,
                statsApplied: true,
                powerIndexGain
            });
        } catch (err) {
            console.error('Greška pri upisu lokalnog rezultata partije:', err);
            return replyMatchResult(false, 'server_error', false);
        }
    });

    socket.on('get_match_power_index_gain', async (data = {}, ack) => {
        const reply = (payload) => {
            if (typeof ack === 'function') ack(payload);
        };
        const uid = socket.verifiedUid;
        if (!uid) return reply({ ok: false, reason: 'firebase_token_required' });
        if (!MONGO_URI) return reply({ ok: false, reason: 'db_unavailable' });
        try {
            const verifiedMatch = await findVerifiedMatchParticipant(uid, data?.matchId, null, { allowZeroScore: true });
            if (!verifiedMatch.ok) return reply({ ok: false, reason: verifiedMatch.reason, pending: true });
            const user = await UserProfile.findOne({ firebaseUid: uid });
            if (!user) return reply({ ok: false, reason: 'profile_not_found', pending: true });
            return reply({
                ok: true,
                matchId: verifiedMatch.matchId,
                powerIndexGain: getRecentPowerIndexGain(user, verifiedMatch.matchId),
                pending: !hasUserAppliedMatchResult(user, verifiedMatch.matchId)
            });
        } catch (err) {
            console.warn('Power Index rezultat nije dostupan:', err);
            return reply({ ok: false, reason: 'server_error', pending: true });
        }
    });

    socket.on('submit_score', async (data, ack) => {
        const replyScoreSubmit = (ok, reason = null, permanent = !ok, extra = {}) => {
            const result = { ok, reason, permanent, ...extra };
            if (typeof ack === 'function') ack(result);
            if (!ok) socket.emit('score_submit_rejected', result);
            return result;
        };

        try {
            if (!MONGO_URI) return replyScoreSubmit(false, 'db_unavailable', false);

            const submittedScore = Number(data?.score);
            if (!Number.isInteger(submittedScore)) return replyScoreSubmit(false, 'invalid_score_type');

            const finalUid = socket.verifiedUid || socket.playerId;

            if (typeof finalUid !== 'string' || finalUid.length === 0 || finalUid.startsWith('guest_') || finalUid.length < 20) {
                return replyScoreSubmit(false, 'invalid_player');
            }

            if (submittedScore <= 0 || submittedScore > MAX_SCORE) {
                console.log(`🚨 HACK POKUSAJ (Value): ${socket.id} salje nemoguc skor: ${submittedScore}`);
                return replyScoreSubmit(false, 'score_out_of_range');
            }

            if (!String(data?.matchId || '').trim()) {
                return replyScoreSubmit(false, 'match_result_required', true);
            }

            const verifiedMatch = await findVerifiedMatchParticipant(finalUid, data?.matchId, submittedScore);
            if (!verifiedMatch.ok) {
                return replyScoreSubmit(false, verifiedMatch.reason, false);
            }

            let finalName = (socket.playerName || data?.playerName || "Nepoznat Igrač").toString().trim().substring(0, MAX_NAME_LENGTH);
            if (!finalName) finalName = "Nepoznat Igrač";
            let finalPhoto = (socket.photoUrl || data?.photoUrl || '').toString().substring(0, 500);
            const finalMode = String(verifiedMatch.result.mode || data?.mode || 'Solo').trim().substring(0, 24) || 'Solo';
            const persistedScore = await persistLeaderboardScoreRecord({
                uid: finalUid,
                playerName: finalName,
                score: submittedScore,
                mode: finalMode,
                photoUrl: finalPhoto,
                date: verifiedMatch.result.finishedAt || verifiedMatch.result.createdAt,
                matchId: verifiedMatch.matchId
            });

            if (!persistedScore.ok) {
                return replyScoreSubmit(false, persistedScore.reason || 'server_error', false);
            }

            const profileForRecord = await UserProfile.findOne({ firebaseUid: finalUid });
            const rewardClaimedInLedger = Array.isArray(verifiedMatch.result.rewardClaimedUids) &&
                verifiedMatch.result.rewardClaimedUids.includes(finalUid);
            if (profileForRecord) {
                profileForRecord.playerName = finalName;
                if (finalPhoto) profileForRecord.photoUrl = finalPhoto;
                if (submittedScore > Math.max(0, toSafeInt(profileForRecord.highscore, 0))) {
                    profileForRecord.highscore = submittedScore;
                    await profileForRecord.save();
                    emitProfileSync(socket, profileForRecord);
                } else if (profileForRecord.isModified()) {
                    await profileForRecord.save();
                }

                if (!rewardClaimedInLedger && !hasUserClaimedGameReward(profileForRecord, verifiedMatch.matchId)) {
                    openPendingGameRewardSession(finalUid, socket.id, verifiedMatch.matchId, submittedScore, finalMode);
                }
            }

            clearScoreSession(socket.id);
            return replyScoreSubmit(true, null, false, {
                matchId: verifiedMatch.matchId,
                duplicate: !!persistedScore.duplicate,
                recordAchievements: persistedScore.recordAchievements || [],
                soloRewardPreview: ['solo', 'hotseat', 'random', 'online', 'friend_invite', 'challenge', 'tournament'].includes(finalMode.toLowerCase())
                    ? calculateSoloRecordPayout(submittedScore, persistedScore.recordAchievements) : null,
                rewardClaimed: rewardClaimedInLedger || (profileForRecord ? hasUserClaimedGameReward(profileForRecord, verifiedMatch.matchId) : false)
            });

        } catch (err) {
            console.error("❌ Greška pri upisu u MongoDB:", err);
            return replyScoreSubmit(false, 'server_error', false);
        }
    });

    socket.on('claim_game_reward', async (data = {}, ack) => {
        const replyGameReward = (payload) => {
            if (typeof ack === 'function') ack(payload);
            socket.emit('game_reward_result', payload);
            return payload;
        };

        try {
            const finalUid = socket.verifiedUid || socket.playerId;
            if (typeof finalUid !== 'string' || finalUid.length === 0 || finalUid.startsWith('guest_') || finalUid.length < 20) {
                return replyGameReward({ ok: false, reason: 'invalid_player', permanent: true });
            }

            if (!MONGO_URI) {
                const localScore = Math.max(0, Math.min(MAX_SCORE, toSafeInt(data?.score, 0)));
                const localReward = Math.min(MAX_REWARD_PER_GAME, localScore * (data?.doubled ? 2 : 1));
                return replyGameReward({ ok: true, localFallback: true, reward: localReward });
            }

            const rewardResolution = await resolvePendingGameRewardSession(finalUid, socket.id, data);
            if (!rewardResolution.ok) return replyGameReward(rewardResolution);
            const rewardSession = rewardResolution.rewardSession;

            const submittedScore = Number(data?.score);
            if (Number.isFinite(submittedScore) && Math.floor(submittedScore) !== rewardSession.score) {
                return replyGameReward({ ok: false, reason: 'score_mismatch', permanent: true });
            }

            const multiplier = data?.doubled ? 2 : 1;
            const localRecordReward = ['solo', 'hotseat', 'random', 'online', 'friend_invite', 'challenge', 'tournament'].includes(String(rewardSession.mode || '').toLowerCase());
            const soloScoreRecord = localRecordReward
                ? await ensureGameRewardScoreRecord(finalUid, rewardSession.matchId)
                : null;
            if (localRecordReward && !soloScoreRecord) {
                return replyGameReward({ ok: false, reason: 'game_reward_metadata_pending', permanent: false, retryAfterMs: 2000 });
            }
            const payout = calculateSoloRecordPayout(
                rewardSession.score,
                soloScoreRecord?.recordAchievements || []
            );
            const reward = localRecordReward
                ? (multiplier === 2 ? payout.adReward : payout.baseReward)
                : Math.max(0, Math.min(MAX_REWARD_PER_GAME, rewardSession.score * multiplier));

            if (rewardSession.claimInProgress) {
                return replyGameReward({ ok: false, reason: 'reward_claim_in_progress', permanent: false, retryAfterMs: 1000 });
            }
            if (rewardSession.claimedAt) {
                clearPendingGameRewardSession(finalUid, rewardSession);
                return replyGameReward({ ok: false, reason: 'missing_reward_session', permanent: false });
            }

            rewardSession.claimInProgress = true;
            const releaseRewardClaimLock = () => {
                if (rewardSession.claimInProgress && !rewardSession.claimedAt) {
                    rewardSession.claimInProgress = false;
                }
            };

            let user = await UserProfile.findOne({ firebaseUid: finalUid });
            if (!user) {
                releaseRewardClaimLock();
                return replyGameReward({ ok: false, reason: 'profile_not_found', permanent: false });
            }

            const rewardClaimedInLedger = await MatchResult.exists({
                matchId: rewardSession.matchId,
                rewardClaimedUids: finalUid
            });
            const payoutHistory = await MatchResult.findOne({ matchId: rewardSession.matchId }).select('rewardPayouts').lean();
            const payoutKey = crypto.createHash('sha256').update(finalUid).digest('hex');
            const previousPayout = payoutHistory?.rewardPayouts?.[payoutKey];
            if ((rewardClaimedInLedger || hasUserClaimedGameReward(user, rewardSession.matchId)) &&
                (!previousPayout || previousPayout.amount >= reward)) {
                if (!rewardClaimedInLedger) await MatchResult.updateOne({ matchId: rewardSession.matchId }, { $addToSet: { rewardClaimedUids: finalUid } });
                rewardSession.claimedAt = Date.now();
                clearPendingGameRewardSession(finalUid, rewardSession);
                emitProfileSync(socket, user);
                return replyGameReward({
                    ok: true,
                    reward: 0,
                    balance: Math.max(0, toSafeInt(user.balance, 0)),
                    alreadyClaimed: true,
                    doubled: multiplier === 2
                });
            }

            let adVerification = null;
            if (multiplier === 2) {
                // A recovered claim session may be opened only after the ad was watched.
                // The completed match, not this in-memory session, is the time boundary.
                const completedMatch = await MatchResult.findOne({ matchId: rewardSession.matchId })
                    .select('finishedAt createdAt').lean();
                const minAdTimestamp = getGameRewardAdMinTimestamp(completedMatch, rewardSession);
                adVerification = await waitForVerifiedAdMobReward(
                    finalUid,
                    data?.ssvNonce,
                    ['game_double', 'generic_reward'],
                    {
                        claimedBy: 'game_double',
                        minAdTimestamp,
                        clientRewarded: data?.clientRewarded === true,
                        timeoutMs: Math.max(1000, Math.min(ADMOB_SSV_WAIT_TIMEOUT_MS,
                            toSafeInt(data?.verificationWaitMs, ADMOB_SSV_WAIT_TIMEOUT_MS)))
                    }
                );
                if (!adVerification.ok) {
                    releaseRewardClaimLock();
                    return replyGameReward(adVerification);
                }
            }

            const awardGameReward = async session => {
                const balanceClaim = await claimVerifiedGameRewardBalance(
                    finalUid,
                    rewardSession.matchId,
                    reward,
                    session
                );
                if (!balanceClaim.ok || !balanceClaim.user) {
                    return { ok: false, reason: 'profile_not_found', permanent: false };
                }
                const paidUser = balanceClaim.user;
                if (!balanceClaim.claimed) {
                    return {
                        ok: true,
                        reward: 0,
                        balance: Math.max(0, toSafeInt(paidUser.balance, 0)),
                        alreadyClaimed: true,
                        doubled: multiplier === 2, user: paidUser
                    };
                }

                return { ok: true, reward: balanceClaim.reward, totalReward: reward,
                    balance: paidUser.balance, pendingDucats: paidUser.pendingDucats, doubled: multiplier === 2,
                    soloRewardPreview: localRecordReward ? payout : null, user: paidUser };
            };
            const awarded = adVerification
                ? await grantVerifiedAdMobReward(finalUid, adVerification, `game_double:${rewardSession.matchId}`, awardGameReward)
                : await awardGameReward(null);
            if (!awarded.ok) {
                releaseRewardClaimLock();
                return replyGameReward(awarded);
            }
            const { user: awardedUser, ...result } = awarded;
            user = awardedUser;
            rewardSession.claimedAt = Date.now();
            delete pendingGameRewards[socket.id];
            clearPendingGameRewardSession(finalUid, rewardSession);

            emitProfileSync(socket, user, {
                gameReward: {
                    reward: result.reward,
                    balance: user.balance,
                    doubled: multiplier === 2
                }
            });

            return replyGameReward(result);
        } catch (err) {
            console.error("❌ claim_game_reward greška:", err);
            const finalUid = socket.verifiedUid || socket.playerId;
            const rewardSession = finalUid ? (pendingGameRewards[socket.id] || pendingGameRewardsByUid[finalUid]) : null;
            if (rewardSession && rewardSession.claimInProgress && !rewardSession.claimedAt) {
                rewardSession.claimInProgress = false;
            }
            return replyGameReward({ ok: false, reason: 'server_error', permanent: false });
        }
    });

    socket.on('get_league_rank_page', async (reqData = {}, ack) => {
        const replyLeaguePage = (payload) => {
            if (typeof ack === 'function') ack(payload);
            else socket.emit('league_rank_page_data', payload);
            return payload;
        };

        try {
            const rankId = String(reqData.rankId || '').trim().toLowerCase();
            if (![...LEAGUE_RANK_IDS, 'alltime'].includes(rankId)) {
                return replyLeaguePage({ ok: false, reason: 'invalid_rank', rankId });
            }

            const requestedYear = Number(reqData.year);
            const requestedQuarter = Number(reqData.quarter);
            const currentPeriod = getServerQuarterInfo();
            const year = Number.isInteger(requestedYear) ? requestedYear : currentPeriod.year;
            const quarter = Number.isInteger(requestedQuarter) && requestedQuarter >= 1 && requestedQuarter <= 4
                ? requestedQuarter
                : currentPeriod.quarter;
            const offset = Math.max(0, toSafeInt(reqData.offset, 0));
            const limit = Math.max(1, Math.min(LEAGUE_MAX_PAGE_SIZE, toSafeInt(reqData.limit, LEAGUE_PAGE_SIZE)));
            const page = rankId === 'alltime'
                ? await fetchLeagueAllTimePage(offset, limit)
                : await fetchLeagueRankPage(year, quarter, rankId, offset, limit);

            if (!page) return replyLeaguePage({ ok: false, reason: 'invalid_rank', rankId });
            return replyLeaguePage({
                ok: true,
                rankId,
                year,
                quarter,
                items: page.items,
                offset: page.offset,
                nextOffset: page.nextOffset,
                hasMore: page.hasMore
            });
        } catch (err) {
            console.error('Greška pri straničenju Kvartalne lige:', err);
            return replyLeaguePage({
                ok: false,
                reason: 'server_error',
                rankId: String(reqData.rankId || '').trim().toLowerCase()
            });
        }
    });

    socket.on('get_league_highscores', async (reqData) => {
        try {
            if (!MONGO_URI) {
                socket.emit('league_highscores_data', [
                    { playerName: "Mock Šampion", score: 105400 },
                    { playerName: "Mock Igrač", score: 85200 },
                ]);
                return;
            }
            
            const requestedYear = Number(reqData?.year);
            const requestedQuarter = Number(reqData?.quarter);
            const currentPeriod = getServerQuarterInfo();
            const year = Number.isInteger(requestedYear) ? requestedYear : currentPeriod.year;
            const quarter = Number.isInteger(requestedQuarter) && requestedQuarter >= 1 && requestedQuarter <= 4
                ? requestedQuarter
                : currentPeriod.quarter;
            
            const scores = await fetchLeagueHighscoresForRankBands(year, quarter);

            socket.emit('league_highscores_data', scores);
        } catch (err) {
            console.error("Greška pri dohvatanju kvartalne lige:", err);
            socket.emit('league_highscores_data', []);
        }
    });

    socket.on('get_league_alltime_highscores', async () => {
        try {
            if (!MONGO_URI) {
                socket.emit('league_alltime_data', [
                    { playerName: "Mock Legenda", score: 250000 },
                    { playerName: "Mock Majstor", score: 145000 },
                ]);
                return;
            }
            
            const allTimeScores = await LeagueScore.aggregate([
                {
                    $match: {
                        playerId: { $type: 'string' },
                        year: { $type: 'number' },
                        quarter: { $type: 'number' },
                        score: { $type: 'number', $gt: 0 }
                    }
                },
                { $sort: { score: -1, date: -1 } },
                {
                    $group: {
                        _id: { playerId: "$playerId", year: "$year", quarter: "$quarter" },
                        playerName: { $first: "$playerName" },
                        photoUrl: { $first: "$photoUrl" },
                        score: { $max: "$score" }
                    }
                },
                {
                    $group: {
                        _id: "$_id.playerId",
                        playerName: { $last: "$playerName" },
                        photoUrl: { $last: "$photoUrl" },
                        score: { $sum: "$score" }
                    }
                },
                { $sort: { score: -1 } },
                { $limit: 50 }
            ]);
            
            socket.emit('league_alltime_data', allTimeScores);
        } catch (err) {
            console.error("Greška pri dohvatanju All-Time lige:", err);
            socket.emit('league_alltime_data', []);
        }
    });

    socket.on('submit_league_score', async (data, ack) => {
        const replyLeagueSubmit = (ok, reason = null, permanent = !ok, extra = {}) => {
            const result = { ok, reason, permanent, ...extra };
            if (typeof ack === 'function') ack(result);
            if (!ok) socket.emit('league_score_rejected', result);
            return result;
        };

        try {
            if (!MONGO_URI) return replyLeagueSubmit(false, 'db_unavailable', false);

            const submittedScore = Number(data?.score);
            const submittedYear = Number(data?.year);
            const submittedQuarter = Number(data?.quarter);
            const uniqueId = socket.verifiedUid || socket.playerId || registeredSockets[socket.id];

            if (typeof uniqueId !== 'string' || uniqueId.length === 0 || uniqueId.startsWith('guest_') || uniqueId.startsWith('usr_') || uniqueId.length < 20) {
                return replyLeagueSubmit(false, 'invalid_player');
            }

            if (!Number.isInteger(submittedScore) || submittedScore < 0 || submittedScore > MAX_LEAGUE_SCORE) {
                return replyLeagueSubmit(false, 'score_out_of_range');
            }

            if (!Number.isInteger(submittedYear) || !Number.isInteger(submittedQuarter) || submittedQuarter < 1 || submittedQuarter > 4) {
                return replyLeagueSubmit(false, 'invalid_period');
            }

            const currentPeriod = getServerQuarterInfo();
            if (submittedYear !== currentPeriod.year || submittedQuarter !== currentPeriod.quarter) {
                return replyLeagueSubmit(false, 'stale_period');
            }

            let rawName = (socket.playerName || data?.playerName || "Nepoznat Igrač").toString().trim().substring(0, MAX_NAME_LENGTH);
            let finalName = sadrziPsovku(rawName)
                ? "Igrač_" + Math.floor(1000 + Math.random() * 9000)
                : rawName;

            if (finalName.length === 0) finalName = "Nepoznat Igrač";

            const [currentDoc, profileUser] = await Promise.all([
                LeagueScore.findOne({ playerId: uniqueId, year: submittedYear, quarter: submittedQuarter }).sort({ score: -1 }),
                UserProfile.findOne({ firebaseUid: uniqueId })
            ]);
            const currentScore = currentDoc ? Number(currentDoc.score) || 0 : 0;
            const profileLeague = profileUser ? normalizeUserLeagueDataForCurrentPeriod(profileUser) : null;
            const profileScore = profileLeague && isCurrentLeaguePeriod(profileLeague)
                ? Number(profileLeague.quarterlyScore) || 0
                : 0;
            const trustedScore = Math.max(currentScore, profileScore);
            const delta = submittedScore - trustedScore;

            if (delta > 0) {
                console.log(`🚨 LEADERBOARD SAFEGUARD: Odbijen klijentski rast lige sa ${trustedScore} na ${submittedScore}.`);
                return replyLeagueSubmit(false, 'match_result_required');
            }

            const acceptedScore = Math.max(trustedScore, submittedScore);
            const photoUrl = (socket.photoUrl || data?.photoUrl || '').toString().substring(0, 500);
            if (submittedScore === 0 && profileScore === 0) {
                if (currentScore > 0) {
                    await LeagueScore.deleteMany({ playerId: uniqueId, year: submittedYear, quarter: submittedQuarter });
                    console.log(`🧹 LEAGUE RESET: Uklonjen preneti skor ${currentScore} za ${uniqueId} u ${submittedYear}/Q${submittedQuarter}.`);
                }

                let syncedLeagueData = {
                    year: submittedYear,
                    quarter: submittedQuarter,
                    baselineScore: profileLeague?.baselineScore || 0,
                    quarterlyScore: 0
                };

                if (profileUser) {
                    syncedLeagueData = mergeLeagueDataIntoUser(profileUser, syncedLeagueData);
                    profileUser.playerName = finalName;
                    profileUser.photoUrl = photoUrl;
                    await profileUser.save();
                    emitProfileSync(socket, profileUser, {
                        leagueSubmit: {
                            score: 0,
                            resetEmptyQuarter: currentScore > 0
                        }
                    });
                }

                return replyLeagueSubmit(true, null, false, {
                    score: 0,
                    leagueData: syncedLeagueData,
                    resetEmptyQuarter: currentScore > 0
                });
            }

            const savedLeagueScore = await LeagueScore.findOneAndUpdate(
                { playerId: uniqueId, year: submittedYear, quarter: submittedQuarter },
                {
                    $set: {
                        playerName: finalName,
                        photoUrl
                    },
                    $setOnInsert: { date: new Date() },
                    $max: { score: acceptedScore }
                },
                { upsert: true, new: true }
            );
            const savedScore = Math.max(Number(savedLeagueScore?.score) || 0, acceptedScore);
            let syncedLeagueData = {
                year: submittedYear,
                quarter: submittedQuarter,
                baselineScore: profileLeague?.baselineScore || 0,
                quarterlyScore: savedScore
            };

            if (profileUser) {
                syncedLeagueData = mergeLeagueDataIntoUser(profileUser, syncedLeagueData);
                profileUser.playerName = finalName;
                profileUser.photoUrl = photoUrl;
                await profileUser.save();
                emitProfileSync(socket, profileUser, {
                    leagueSubmit: {
                        score: savedScore,
                        keptExisting: submittedScore < savedScore
                    }
                });
            }

            return replyLeagueSubmit(true, null, false, {
                score: savedScore,
                leagueData: syncedLeagueData,
                keptExisting: submittedScore < savedScore
            });
        } catch (err) {
            console.error("Greška pri upisu u kvartalnu ligu:", err);
            return replyLeagueSubmit(false, 'server_error', false);
        }
    });

    // ==================================================================
    // TOP LISTA VATRENOG NIZA (MAX FIX + TRENUTNI NIZ)
    // ==================================================================
    const buildStreakLeaderboardPayload = async (options = {}) => {
        const offset = Math.max(0, toSafeInt(options.offset, 0));
        const limit = Math.max(10, Math.min(100, toSafeInt(options.limit, 50)));
        const requesterUid = String(options.requesterUid || '').trim();

        // Prvo dohvatamo sve koji imaju bilo kakav niz
        const users = await UserProfile.find({
            $or: [
                { maxWinStreak: { $gt: 0 } },
                { currentWinStreak: { $gt: 0 } }
            ]
        }).select('firebaseUid playerName photoUrl maxWinStreak currentWinStreak').lean();

        const rankedPlayers = users.map(p => {
            const currentWinStreak = Math.max(0, toSafeInt(p.currentWinStreak, 0));
            const maxWinStreak = Math.max(
                Math.max(0, toSafeInt(p.maxWinStreak, 0)),
                currentWinStreak
            );

            return {
                uid: p.firebaseUid,
                name: p.playerName,
                photoUrl: sanitizeTournamentPhotoUrl(p.photoUrl || ''),
                maxWinStreak,
                currentWinStreak
            };
        });

        // Sortiramo ih po najvećem ikada ostvarenom nizu, pa po trenutnom nizu kao tie-breaker.
        rankedPlayers.sort((a, b) => {
            if (b.maxWinStreak !== a.maxWinStreak) return b.maxWinStreak - a.maxWinStreak;
            if (b.currentWinStreak !== a.currentWinStreak) return b.currentWinStreak - a.currentWinStreak;
            return String(a.name || '').localeCompare(String(b.name || ''), 'sr');
        });

        const rankedWithPositions = rankedPlayers.map((player, idx) => ({
            ...player,
            rank: idx + 1,
            isMe: !!requesterUid && player.uid === requesterUid
        }));
        const pagePlayers = rankedWithPositions.slice(offset, offset + limit);
        const myPlayer = requesterUid
            ? rankedWithPositions.find(player => player.uid === requesterUid) || null
            : null;

        return {
            ok: true,
            players: pagePlayers,
            offset,
            limit,
            total: rankedWithPositions.length,
            hasMore: offset + limit < rankedWithPositions.length,
            myRank: myPlayer ? myPlayer.rank : null,
            myPlayer
        };
    };

    socket.on('get_streak_leaderboard', async () => {
        try {
            if (!MONGO_URI) {
                socket.emit('streak_leaderboard_data', []);
                return;
            }

            const requesterUid = getSocketUid(socket.id) || socket.verifiedUid || socket.playerId || '';
            const payload = await buildStreakLeaderboardPayload({ offset: 0, limit: 50, requesterUid });
            socket.emit('streak_leaderboard_data', payload.players);
        } catch (err) {
            console.error("Greška pri dohvatanju streak liste:", err);
            socket.emit('streak_leaderboard_data', []);
        }
    });

    socket.on('get_streak_leaderboard_page', async (options = {}) => {
        try {
            if (!MONGO_URI) {
                socket.emit('streak_leaderboard_page_data', {
                    ok: false,
                    players: [],
                    offset: 0,
                    limit: 50,
                    total: 0,
                    hasMore: false,
                    myRank: null,
                    myPlayer: null
                });
                return;
            }

            const requesterUid = getSocketUid(socket.id) ||
                socket.verifiedUid ||
                socket.playerId ||
                String(options.uid || '').trim();
            const payload = await buildStreakLeaderboardPayload({
                offset: options.offset,
                limit: options.limit,
                requesterUid
            });

            socket.emit('streak_leaderboard_page_data', payload);
        } catch (err) {
            console.error("Greška pri dohvatanju paginirane streak liste:", err);
            socket.emit('streak_leaderboard_page_data', {
                ok: false,
                players: [],
                offset: 0,
                limit: 50,
                total: 0,
                hasMore: false,
                myRank: null,
                myPlayer: null
            });
        }
    });
    // ==================================================================

    const buildPowerIndexLeaderboardPayload = async (options = {}) => {
        const offset = Math.max(0, toSafeInt(options.offset, 0));
        const limit = Math.max(10, Math.min(100, toSafeInt(options.limit, 50)));
        const requesterUid = String(options.requesterUid || '').trim();

        const users = await UserProfile.find({ games: { $gt: 0 } }).lean();
        const rankedPlayers = users.map(user => {
            const power = Number(sanitizeTournamentPi(powerIndexCore.calculatePowerIndex(user))) || 0;

            return {
                uid: user.firebaseUid,
                playerName: user.playerName,
                photoUrl: sanitizeTournamentPhotoUrl(user.photoUrl || ''),
                powerIndex: power
            };
        });

        rankedPlayers.sort((a, b) => {
            if (b.powerIndex !== a.powerIndex) return b.powerIndex - a.powerIndex;
            return String(a.playerName || '').localeCompare(String(b.playerName || ''), 'sr');
        });

        const rankedWithPositions = rankedPlayers.map((player, idx) => ({
            ...player,
            rank: idx + 1,
            isMe: !!requesterUid && player.uid === requesterUid
        }));
        const pagePlayers = rankedWithPositions.slice(offset, offset + limit);
        const myPlayer = requesterUid
            ? rankedWithPositions.find(player => player.uid === requesterUid) || null
            : null;

        return {
            ok: true,
            players: pagePlayers,
            offset,
            limit,
            total: rankedWithPositions.length,
            hasMore: offset + limit < rankedWithPositions.length,
            myRank: myPlayer ? myPlayer.rank : null,
            myPlayer
        };
    };

    socket.on('get_power_index_leaderboard', async () => {
        try {
            if (!MONGO_URI) {
                socket.emit('power_index_data', []);
                return;
            }

            const requesterUid = getSocketUid(socket.id) || socket.verifiedUid || socket.playerId || '';
            const payload = await buildPowerIndexLeaderboardPayload({ offset: 0, limit: 50, requesterUid });
            const top50 = payload.players;

            socket.emit('power_index_data', top50);
        } catch (err) {
            console.error("Greška pri dohvatanju Power Index liste:", err);
            socket.emit('power_index_data', []);
        }
    });

    socket.on('get_power_index_leaderboard_page', async (options = {}) => {
        try {
            if (!MONGO_URI) {
                socket.emit('power_index_page_data', {
                    ok: false,
                    players: [],
                    offset: 0,
                    limit: 50,
                    total: 0,
                    hasMore: false,
                    myRank: null,
                    myPlayer: null
                });
                return;
            }

            const requesterUid = getSocketUid(socket.id) ||
                socket.verifiedUid ||
                socket.playerId ||
                String(options.uid || '').trim();
            const payload = await buildPowerIndexLeaderboardPayload({
                offset: options.offset,
                limit: options.limit,
                requesterUid
            });

            socket.emit('power_index_page_data', payload);
        } catch (err) {
            console.error("Greška pri dohvatanju paginirane Power Index liste:", err);
            socket.emit('power_index_page_data', {
                ok: false,
                players: [],
                offset: 0,
                limit: 50,
                total: 0,
                hasMore: false,
                myRank: null,
                myPlayer: null
            });
        }
    });

    const getConnectedFriendSocketId = (uid) => {
        const socketId = uid ? onlinePlayers[uid] : null;
        if (!socketId) return null;

        const liveSocket = io.sockets.sockets.get(socketId);
        if (liveSocket && liveSocket.connected) return socketId;

        delete onlinePlayers[uid];
        return null;
    };

    socket.on('get_public_player_summary', async (options = {}, ack) => {
        const reply = (payload) => {
            if (typeof ack === 'function') ack(payload);
        };

        if (!MONGO_URI) {
            reply({ ok: false, reason: 'err_friends_unavailable' });
            return;
        }

        const requesterUid = getSocketUid(socket.id) || socket.verifiedUid || socket.playerId || '';
        const targetUid = String(options.uid || '').trim().substring(0, 200);
        const targetName = String(options.name || '').trim().substring(0, 120);
        if (!requesterUid) {
            reply({ ok: false, reason: 'err_friend_auth_required' });
            return;
        }
        if (!targetUid && !targetName) {
            reply({ ok: false, reason: 'err_friend_target_missing' });
            return;
        }

        try {
            let profile = targetUid
                ? await UserProfile.findOne({ firebaseUid: targetUid }).lean()
                : null;
            if (!profile && targetName) {
                const escapedName = targetName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                const exactMatches = await UserProfile.find({
                    playerName: new RegExp('^' + escapedName + '$', 'i')
                }).limit(2).lean();
                if (exactMatches.length === 1) profile = exactMatches[0];
                if (exactMatches.length > 1) {
                    reply({ ok: false, reason: 'err_friend_target_ambiguous' });
                    return;
                }
            }
            if (!profile) {
                reply({ ok: false, reason: 'err_friend_target_missing' });
                return;
            }

            reply({
                ok: true,
                uid: profile.firebaseUid,
                name: sanitizeTournamentName(profile.playerName || 'Igrac'),
                photoUrl: sanitizeTournamentPhotoUrl(profile.photoUrl || ''),
                powerIndex: sanitizeTournamentPi(powerIndexCore.calculatePowerIndex(profile))
            });
        } catch (err) {
            console.error('Greška pri dohvatanju javnog profila rivala:', err);
            reply({ ok: false, reason: 'err_server_conn' });
        }
    });

    const buildFriendsListPayload = async (profile) => {
        let friendsData = [];
        let requestsData = [];
        const notificationsData = Array.isArray(profile.friendNotifications)
            ? profile.friendNotifications.map(n => ({
                type: n.type || '',
                fromUid: n.fromUid || '',
                fromName: n.fromName || 'Igrač',
                photoUrl: n.photoUrl || '',
                createdAt: n.createdAt || Date.now()
            }))
            : [];

        if (profile.friends && profile.friends.length > 0) {
            const friends = await UserProfile.find({ firebaseUid: { $in: profile.friends } });
            friendsData = friends.map(f => {
                const friendSocketId = getConnectedFriendSocketId(f.firebaseUid);
                const isOnline = !!friendSocketId;

                const h2hRecord = buildH2HRecordSummary(f.h2hStats, f.firebaseUid, f.playerName);
                const pi = sanitizeTournamentPi(powerIndexCore.calculatePowerIndex(f));

                return {
                    uid: f.firebaseUid,
                    socketId: friendSocketId,
                    name: f.playerName,
                    photoUrl: f.photoUrl,
                    isOnline: isOnline,
                    pi,
                    stats: {
                        wins: f.wins,
                        losses: f.losses,
                        games: f.games,
                        highscore: f.highscore,
                        totalScoreSum: f.totalScoreSum,
                        tournamentWins: f.tournamentWins,
                        currentWinStreak: f.currentWinStreak,
                        maxWinStreak: f.maxWinStreak,
                        unlockedTrophies: f.unlockedTrophies,
                        leagueData: f.leagueData,
                        penaltyPoints: f.penaltyPoints || 0,
                        h2hWins: h2hRecord.wins,
                        h2hLosses: h2hRecord.losses,
                        h2hDraws: h2hRecord.draws,
                        h2hGames: h2hRecord.games
                    },
                    h2hRecord
                };
            });
        }

        if (profile.friendRequests && profile.friendRequests.length > 0) {
            const requests = await UserProfile.find({ firebaseUid: { $in: profile.friendRequests } });
            requestsData = requests.map(r => ({
                uid: r.firebaseUid,
                name: r.playerName,
                photoUrl: r.photoUrl
            }));
        }

        return { ok: true, recipientUid: profile.firebaseUid, friends: friendsData, requests: requestsData, notifications: notificationsData };
    };

    socket.on('search_player', async (query, ack) => {
        const replySearch = (payload) => {
            if (typeof ack === 'function') ack(payload);
            else socket.emit('search_results', payload.ok === false ? payload : (Array.isArray(payload.results) ? payload.results : []));
        };

        if (!MONGO_URI) {
            replySearch({ ok: false, reason: 'err_friends_unavailable', results: [] });
            return;
        }

        try {
            const safeQuery = String(query || '').trim();
            if (!safeQuery) {
                replySearch({ ok: true, results: [] });
                return;
            }

            const escapedQuery = safeQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const regex = new RegExp('^' + escapedQuery + '$', 'i');
            const users = await UserProfile.find({ playerName: regex }).limit(5);

            const results = users.map(u => {
                const friendSocketId = getConnectedFriendSocketId(u.firebaseUid);

                return {
                    uid: u.firebaseUid,
                    name: u.playerName,
                    photoUrl: u.photoUrl,
                    socketId: friendSocketId,
                    isOnline: !!friendSocketId
                };
            });
            replySearch({ ok: true, results });
        } catch(err) {
            console.error(err);
            replySearch({ ok: false, reason: 'err_server_conn', results: [] });
        }
    });

    socket.on('send_friend_req', async (data = {}, ack) => {
        const { targetId, targetUid } = data || {};
        const replyRequest = (payload) => {
            if (typeof ack === 'function') ack(payload);
            else if (!payload.ok) socket.emit('error_msg', payload.reason || 'err_server_conn');
        };

        if (!MONGO_URI) {
            replyRequest({ ok: false, reason: 'err_friends_unavailable' });
            return;
        }

        try {
            const targetSocket = targetId ? io.sockets.sockets.get(targetId) : null;
            const requesterUid = getVerifiedUid(socket);
            const resolvedTargetUid = targetUid || (targetSocket && getSocketUid(targetSocket.id)) || (targetSocket && targetSocket.playerId);

            if (!requesterUid) {
                replyRequest({ ok: false, reason: 'err_friend_auth_required' });
                return;
            }
            if (typeof resolvedTargetUid !== 'string' || !/^[A-Za-z0-9_:-]{1,128}$/.test(resolvedTargetUid)) {
                replyRequest({ ok: false, reason: 'err_friend_target_missing' });
                return;
            }
            if (resolvedTargetUid === requesterUid) {
                replyRequest({ ok: false, reason: 'err_friend_self' });
                return;
            }

            const [me, targetProfile] = await Promise.all([
                UserProfile.findOne({ firebaseUid: requesterUid }),
                UserProfile.findOne({ firebaseUid: resolvedTargetUid })
            ]);

            if (!me) {
                replyRequest({ ok: false, reason: 'err_friend_profile_missing' });
                return;
            }
            if (!targetProfile) {
                replyRequest({ ok: false, reason: 'err_friend_target_missing' });
                return;
            }

            const targetFriends = Array.isArray(targetProfile.friends) ? targetProfile.friends : [];
            const targetRequests = Array.isArray(targetProfile.friendRequests) ? targetProfile.friendRequests : [];
            const myRequests = Array.isArray(me.friendRequests) ? me.friendRequests : [];

            if (targetFriends.includes(me.firebaseUid)) {
                replyRequest({ ok: false, reason: 'err_friend_already_added' });
                return;
            }
            if (myRequests.includes(targetProfile.firebaseUid)) {
                replyRequest({ ok: false, reason: 'err_friend_request_waiting_on_you' });
                return;
            }
            if (targetRequests.includes(me.firebaseUid)) {
                replyRequest({ ok: true, status: 'already_pending' });
                return;
            }

            const request = await UserProfile.updateOne({
                firebaseUid: resolvedTargetUid, friendRequests: { $ne: me.firebaseUid }, friends: { $ne: me.firebaseUid }
            }, {
                $addToSet: { friendRequests: me.firebaseUid },
                $push: { playerMailbox: appendMail(createMail('friend_request', { fromUid: me.firebaseUid, fromName: me.playerName })) }
            });
            if (!request.modifiedCount) return replyRequest({ ok: true, status: 'already_pending' });
            notifyPlayerMailbox(resolvedTargetUid);

            const targetSocketId = getConnectedFriendSocketId(resolvedTargetUid);
            if (targetSocketId) {
                io.to(targetSocketId).emit('incoming_friend_req', {
                    challengerUid: me.firebaseUid,
                    challengerName: me.playerName,
                    photoUrl: me.photoUrl || ''
                });
            }

            replyRequest({ ok: true, status: 'sent', targetOnline: !!targetSocketId });
        } catch(e) {
            console.error(e);
            replyRequest({ ok: false, reason: 'err_server_conn' });
        }
    });

    socket.on('resolve_friend_req', async (data = {}, ack) => {
        const { challengerUid, accepted } = data || {};
        const shouldAccept = accepted === true;
        const replyResolve = (payload) => {
            if (typeof ack === 'function') ack(payload);
            else if (!payload.ok) socket.emit('error_msg', payload.reason || 'err_server_conn');
        };

        if (!MONGO_URI) {
            replyResolve({ ok: false, reason: 'err_friends_unavailable' });
            return;
        }

        try {
            const responderUid = getVerifiedUid(socket);
            if (!responderUid) {
                replyResolve({ ok: false, reason: 'err_friend_auth_required' });
                return;
            }
            if (typeof challengerUid !== 'string' || !/^[A-Za-z0-9_:-]{1,128}$/.test(challengerUid)) {
                replyResolve({ ok: false, reason: 'err_friend_request_missing' });
                return;
            }

            const me = await UserProfile.findOne({ firebaseUid: responderUid });
            const friend = await UserProfile.findOne({ firebaseUid: challengerUid });

            if (!me || !friend) {
                replyResolve({ ok: false, reason: 'err_friend_request_missing' });
                return;
            }

            const meRequests = Array.isArray(me.friendRequests) ? me.friendRequests : [];
            const hadRequest = meRequests.includes(challengerUid);
            const alreadyFriends = Array.isArray(me.friends) && me.friends.includes(friend.firebaseUid);

            if (!hadRequest && !alreadyFriends) {
                replyResolve({ ok: false, reason: 'err_friend_request_missing' });
                return;
            }

            const challengerSocketId = getConnectedFriendSocketId(challengerUid);
            const notificationPayload = { name: me.playerName, uid: me.firebaseUid, photoUrl: me.photoUrl || '' };
            if (hadRequest) {
                const legacyNotice = { type: shouldAccept ? 'accepted' : 'declined', fromUid: me.firebaseUid,
                    fromName: me.playerName, photoUrl: me.photoUrl || '', createdAt: Date.now() };
                const mail = createMail(shouldAccept ? 'friend_accepted' : 'friend_declined', legacyNotice);
                const applied = await mongoose.connection.transaction(async session => {
                    const resolved = await UserProfile.updateOne({ firebaseUid: responderUid, friendRequests: challengerUid }, {
                        $pull: { friendRequests: challengerUid },
                        ...(shouldAccept ? { $addToSet: { friends: challengerUid } } : {})
                    }, { session });
                    if (!resolved.modifiedCount) return false;
                    const sent = await UserProfile.updateOne({ firebaseUid: challengerUid }, {
                        ...(shouldAccept ? { $addToSet: { friends: responderUid } } : {}),
                        $push: { playerMailbox: appendMail(mail),
                            ...(!challengerSocketId ? { friendNotifications: legacyNotice } : {}) }
                    }, { session });
                    if (!sent.matchedCount) throw new Error('friend_profile_missing');
                    return true;
                });
                if (!applied) return replyResolve({ ok: false, reason: 'err_friend_request_missing' });
                notifyPlayerMailbox(challengerUid);
                if (challengerSocketId) {
                    io.to(challengerSocketId).emit(shouldAccept ? 'friend_req_accepted' : 'friend_req_declined', notificationPayload);
                }
            }

            replyResolve({
                ok: true,
                accepted: shouldAccept,
                challengerOnline: !!challengerSocketId,
                friend: {
                    uid: friend.firebaseUid,
                    name: friend.playerName,
                    photoUrl: friend.photoUrl || ''
                }
            });
        } catch(err) {
            console.error(err);
            replyResolve({ ok: false, reason: 'err_server_conn' });
        }
    });

    socket.on('remove_friend', async (data = {}, ack) => {
        if (typeof ack !== 'function') return;
        const uid = getVerifiedUid(socket);
        if (!uid) return ack({ ok: false, reason: 'err_friend_auth_required' });
        if (!MONGO_URI || mongoose.connection.readyState !== 1) return ack({ ok: false, reason: 'err_friends_unavailable' });
        const targetUid = data?.targetUid;
        if (typeof targetUid !== 'string' || !/^[A-Za-z0-9_:-]{1,128}$/.test(targetUid) || targetUid === uid) {
            return ack({ ok: false, reason: 'err_friend_target_missing' });
        }
        try {
            const result = await profileWrites.run([uid, targetUid], () =>
                removeFriendship({ connection: mongoose.connection, profiles: UserProfile }, uid, targetUid));
            ack(getVerifiedUid(socket) === uid ? { ...result, recipientUid: uid } : { ok: false });
            if (result.ok && result.removed) {
                for (const client of io.sockets.sockets.values()) {
                    const recipientUid = getVerifiedUid(client);
                    if (client !== socket && [uid, targetUid].includes(recipientUid)) {
                        client.emit('friendships_changed', { recipientUid });
                    }
                }
            }
        } catch (_) { ack({ ok: false, reason: 'err_server_conn' }); }
    });

    socket.on('get_friends_list', async (ack) => {
        const replyList = (payload) => {
            if (typeof ack === 'function') ack(payload);
            socket.emit('friends_list_data', payload);
        };

        if (!MONGO_URI) {
            replyList({ ok: false, reason: 'err_friends_unavailable', friends: [], requests: [], notifications: [] });
            return;
        }

        try {
            const requesterUid = getSocketUid(socket.id) || socket.playerId;
            if (!requesterUid) {
                replyList({ ok: false, reason: 'err_friend_auth_required', friends: [], requests: [], notifications: [] });
                return;
            }

            const me = await UserProfile.findOne({ firebaseUid: requesterUid });
            if (me) {
                const payload = await buildFriendsListPayload(me);
                if (payload.notifications.length > 0) {
                    me.friendNotifications = [];
                    await me.save();
                }
                replyList(payload);
            } else {
                replyList({ ok: false, reason: 'err_friend_profile_missing', friends: [], requests: [], notifications: [] });
            }
        } catch(err) {
            console.error(err);
            replyList({ ok: false, reason: 'err_server_conn', friends: [], requests: [], notifications: [] });
        }
    });

    socket.on('send_room_invite', (data, ack) => {
        const { targetSocketId, targetUid, roomId } = data || {};
        let resolvedTargetId = targetSocketId;
        let targetSocket = resolvedTargetId ? io.sockets.sockets.get(resolvedTargetId) : null;
        const requestedTargetUid = typeof targetUid === 'string' ? targetUid : '';
        const replyInvite = (payload) => {
            if (typeof ack === 'function') ack(payload);
            else if (!payload.ok) socket.emit('error_msg', payload.reason || 'err_server_conn');
        };

        if (!roomId) {
            replyInvite({ ok: false, reason: 'err_invalid_room' });
            return;
        }
        if (privateRooms[roomId]?.p1?.id !== socket.id) {
            replyInvite({ ok: false, reason: 'err_invalid_room' });
            return;
        }

        if (requestedTargetUid && onlinePlayers[requestedTargetUid] && onlinePlayers[requestedTargetUid] !== socket.id) {
            const currentTargetSocket = io.sockets.sockets.get(onlinePlayers[requestedTargetUid]);
            if (currentTargetSocket) {
                resolvedTargetId = currentTargetSocket.id;
                targetSocket = currentTargetSocket;
            }
        }

        if (targetSocket) {
            const resolvedTargetUid = getSocketUid(resolvedTargetId) || requestedTargetUid || '';
            if (isPlayerBusyForInvite(resolvedTargetId, resolvedTargetUid, { ignoreWaitingPrivateRoom: true })) {
                emitPlayerBusy(socket, ack);
                return;
            }

            const existingInvite = findPendingRoomInviteForResponse(socket.id, resolvedTargetId, roomId);
            if (existingInvite && existingInvite.invite && Date.now() <= existingInvite.invite.expiresAt) {
                replyInvite({ ok: false, reason: 'room_invite_pending' });
                return;
            }
            if (existingInvite) clearPendingRoomInvite(existingInvite.key);

            const inviteKey = getRoomInviteKey(socket.id, resolvedTargetId, roomId);
            const createdAt = Date.now();
            const expiresAt = createdAt + ROOM_INVITE_RESPONSE_WINDOW_MS;
            pendingRoomInvites[inviteKey] = {
                hostId: socket.id,
                targetId: resolvedTargetId,
                hostUid: getSocketUid(socket.id),
                targetUid: resolvedTargetUid,
                roomId,
                hostName: sanitizeTournamentName(socket.playerName || 'Igrač'),
                targetName: sanitizeTournamentName(targetSocket.playerName || 'Igrač'),
                createdAt,
                expiresAt,
                timeoutId: setTimeout(() => {
                    expirePendingRoomInvite(inviteKey);
                }, ROOM_INVITE_RESPONSE_WINDOW_MS)
            };

            const hostName = `${sanitizeTournamentName(socket.playerName || 'Igrač')}|||${socket.id}`;
            socket.to(resolvedTargetId).emit('incoming_room_invite', {
                roomId,
                hostName,
                hostSocketId: socket.id,
                inviteId: inviteKey,
                expiresAt
            });
            replyInvite({ ok: true });
        } else {
            replyInvite({ ok: false, reason: 'err_player_not_on_server' });
        }
    });

    socket.on('room_invite_response', (data = {}, ack) => {
        const reply = payload => { if (typeof ack === 'function') ack(payload); };
        const hostSocketId = data.hostSocketId || data.hostId || '';
        const roomId = data.roomId || '';
        const inviteId = data.inviteId || '';
        const accepted = data.accepted === true;
        const isBusy = data.busy === true;
        const pending = findPendingRoomInviteForResponse(hostSocketId, socket.id, roomId, inviteId);
        const invite = pending ? clearPendingRoomInvite(pending.key) : null;
        if (!invite) {
            reply({ ok: false, reason: 'room_invite_expired_self' });
            return;
        }

        const hostSocket = io.sockets.sockets.get(invite.hostId);
        const targetName = invite?.targetName || sanitizeTournamentName(socket.playerName || 'Igrač');

        if (!hostSocket || privateRooms[invite.roomId]?.p1?.id !== invite.hostId) {
            reply({ ok: false, reason: 'room_invite_expired_self' });
            return;
        }

        if (isBusy) {
            hostSocket.emit('room_invite_busy', { roomId, targetName });
            reply({ ok: true });
            return;
        }

        hostSocket.emit(accepted ? 'room_invite_accepted' : 'room_invite_declined', {
            roomId,
            targetName
        });
        reply({ ok: true });
    });

    socket.on('find_game', (data) => {
        let nickname = typeof data === 'string' ? data : data.nickname;
        let photoUrl = typeof data === 'string' ? '' : data.photoUrl;
        const requesterUid = getSocketUid(socket.id);

        if (waitingPlayer && waitingPlayer.id === socket.id) return;

        releaseLocalRoomForSocket(socket);

        const matchmakingBusyState = getPlayerBusyState(socket.id, requesterUid, {
            ignoreWaitingSocketId: socket.id,
            ignoreWaitingUid: requesterUid,
            ignoreClientBusy: true
        });
        if (matchmakingBusyState) {
            console.warn(`Random matchmaking blocked for ${socket.id}: ${matchmakingBusyState.reason || 'busy'} ${matchmakingBusyState.roomId || ''}`);
            socket.emit('error_msg', 'err_matchmaking_busy');
            return;
        }

        clearSpectatingRoom(socket);

        // Random matchmaking nije direktna pozivnica. Ako se isti nalog ponovo
        // povezao dok je samo čekao, nova konekcija preuzima njegovo mesto u redu.
        if (waitingPlayer && requesterUid && waitingPlayer.uid === requesterUid) {
            waitingPlayer = { id: socket.id, uid: requesterUid, nickname: nickname, stats: socket.playerStats, photoUrl: photoUrl, queuedAt: waitingPlayer.queuedAt || Date.now() };
            socket.emit('waiting_for_opponent');
            return;
        }

        if (waitingPlayer) {
            const opponentId = waitingPlayer.id;
            const opponentName = waitingPlayer.nickname;
            const opponentStats = waitingPlayer.stats;
            const opponentPhoto = waitingPlayer.photoUrl;
            
            const opponentSocket = io.sockets.sockets.get(opponentId);

            if (opponentSocket) {
                releaseLocalRoomForSocket(opponentSocket);
                const opponentUid = getSocketUid(opponentId);
                const opponentMatchmakingBusyState = getPlayerBusyState(opponentId, opponentUid, {
                    ignoreWaitingSocketId: opponentId,
                    ignoreWaitingUid: opponentUid,
                    ignoreClientBusy: true
                });
                if (opponentMatchmakingBusyState) {
                    console.warn(`Random waiting player skipped for ${opponentId}: ${opponentMatchmakingBusyState.reason || 'busy'} ${opponentMatchmakingBusyState.roomId || ''}`);
                    waitingPlayer = { id: socket.id, uid: requesterUid, nickname: nickname, stats: socket.playerStats, photoUrl: photoUrl, queuedAt: Date.now() };
                    socket.emit('waiting_for_opponent');
                    return;
                }

                const roomId = `room_${opponentId}_${socket.id}`;
                recordMonitorWait(waitingPlayer.queuedAt);
                waitingPlayer = null;

                socket.join(roomId);
                opponentSocket.join(roomId);

                playerRooms[socket.id] = roomId;
                playerRooms[opponentId] = roomId;
                
                startScoreSession(socket.id);
                startScoreSession(opponentId);

                console.log(`⚔️ RANDOM MATCH: ${nickname} vs ${opponentName} (Room: ${roomId})`);

                roomState[roomId] = {
                    matchId: createServerMatchId(),
                    matchStartedAt: Date.now(),
                    players: [opponentId, socket.id],
                    playerUids: [
                        opponentSocket.playerId || registeredSockets[opponentId] || '',
                        socket.playerId || registeredSockets[socket.id] || ''
                    ],
                    playerNames: [opponentName, nickname],
                    turnIndex: 0,
                    moveCount: 0,
                    allScores: createEmptyScores(),
                    kockiceVals: [0,0,0,0,0,0],
                    zadrzane: [false,false,false,false,false,false],
                    brojBacanja: 0,
                    najavaAktivna: false,
                    najavljenoPolje: null
                };
                const firstTurn = prepareOnlineFirstTurn(roomId);
                notifyOnlinePlayersStatusChanged();

                io.to(opponentId).emit('game_start', {
                    ...firstTurn,
                    roomId: roomId, opponent: nickname, oppStats: socket.playerStats, oppPhoto: photoUrl, oppUid: socket.playerId || registeredSockets[socket.id] || '', myIndex: 0, duelType: getOnlineDuelType(roomId)
                });
                socket.emit('game_start', {
                    ...firstTurn,
                    roomId: roomId, opponent: opponentName, oppStats: opponentStats, oppPhoto: opponentPhoto, oppUid: opponentSocket.playerId || registeredSockets[opponentId] || '', myIndex: 1, duelType: getOnlineDuelType(roomId)
                });

            } else {
                waitingPlayer = { id: socket.id, uid: requesterUid, nickname: nickname, stats: socket.playerStats, photoUrl: photoUrl, queuedAt: Date.now() };
                socket.emit('waiting_for_opponent');
            }
        } else {
            waitingPlayer = { id: socket.id, uid: requesterUid, nickname: nickname, stats: socket.playerStats, photoUrl: photoUrl, queuedAt: Date.now() };
            socket.emit('waiting_for_opponent');
            console.log(`⏳ ${nickname} čeka random protivnika...`);
        }
    });

    socket.on('join_private_game', async (data) => {
        let nickname = data.nickname || data;
        let roomId = data.roomId;
        let photoUrl = data.photoUrl || '';
        console.log(`🏠 Zahtev za Private sobu: ${roomId} od ${nickname}`);

        if (!roomId) { socket.emit('error_msg', 'err_invalid_room'); return; }

        if (!authorizeManagedTournamentJoin(socket, roomId)) {
            socket.emit('tourney_duel_expired', { matchRoomId: roomId, reason: 'tourney_schedule_stale' });
            return;
        }

        const existingState = roomState[roomId];
        if (existingState) {
            const playerIndex = existingState.players?.indexOf(socket.id) ?? -1;
            if (playerIndex !== -1) emitAuthoritativeRoomState(socket, roomId, playerIndex);
            else socket.emit('room_full');
            return;
        }

        const requesterUid = getSocketUid(socket.id);
        const busyState = getPlayerBusyState(socket.id, requesterUid, {
            ignoreWaitingSocketId: socket.id,
            ignoreWaitingUid: requesterUid
        });
        if (busyState && busyState.roomId !== roomId) {
            if (busyState.reason === 'private_room' && isWaitingPrivateRoomParticipant(busyState.roomId, socket.id, requesterUid)) {
                cleanupOnlineRoom(busyState.roomId);
            } else {
                socket.emit('error_msg', 'err_player_busy');
                return;
            }
        }

        clearSpectatingRoom(socket);
        leaveWaitingMatchmakingForPlayer(socket.id, requesterUid);

        if (tournamentState.auditPolicyVersion) {
            const ticket = authorizedTournamentRooms.get(roomId);
            const info = ticket && parseTournamentRoomId(roomId);
            if (info) observeTournamentInvite({ ...info, ...ticket, matchRoomId: roomId },
                'room_arrival', getVerifiedUid(socket));
        }

        if (!privateRooms[roomId]) {
            privateRooms[roomId] = { queuedAt: Date.now(), p1: { id: socket.id, uid: socket.playerId || registeredSockets[socket.id] || '', name: nickname, stats: socket.playerStats, photoUrl: photoUrl } };
            socket.join(roomId);
            playerRooms[socket.id] = roomId;
            socket.emit('private_waiting', { roomId });
            console.log(`--> Soba ${roomId} kreirana. Čeka se P2.`);
        } 
        else if (!privateRooms[roomId].p2) {
            const p1 = privateRooms[roomId].p1;
            const p1Socket = io.sockets.sockets.get(p1.id);
            
            if (!p1Socket) {
                console.log("--> Host je nestao. Postajem novi host.");
                privateRooms[roomId] = { queuedAt: Date.now(), p1: { id: socket.id, uid: socket.playerId || registeredSockets[socket.id] || '', name: nickname, stats: socket.playerStats, photoUrl: photoUrl } };
                socket.join(roomId); playerRooms[socket.id] = roomId;
                socket.emit('private_waiting', { roomId });
                return;
            }

            if (p1.id === socket.id) return;

            privateRooms[roomId].p2 = { id: socket.id, uid: socket.playerId || registeredSockets[socket.id] || '', name: nickname };
            recordMonitorWait(privateRooms[roomId].queuedAt);
            socket.join(roomId);
            playerRooms[socket.id] = roomId; playerRooms[p1.id] = roomId;
            startScoreSession(socket.id); startScoreSession(p1.id);

            console.log(`⚔️ PRIVATE MATCH: ${p1.name} vs ${nickname} u sobi ${roomId}`);

            const tournamentTicket = authorizedTournamentRooms.get(roomId);
            const nextRoom = {
                matchId: createServerMatchId(),
                matchStartedAt: Date.now(),
                ...(tournamentTicket ? { tournamentScheduleId: tournamentTicket.scheduleId } : {}),
                players: [p1.id, socket.id],
                playerUids: [
                    p1.uid || registeredSockets[p1.id] || '',
                    socket.playerId || registeredSockets[socket.id] || ''
                ],
                playerNames: [p1.name, nickname],
                turnIndex: 0,
                moveCount: 0,
                allScores: createEmptyScores(),
                kockiceVals: [0,0,0,0,0,0],
                zadrzane: [false,false,false,false,false,false],
                brojBacanja: 0,
                najavaAktivna: false,
                najavljenoPolje: null
            };
            if (tournamentTicket && tournamentState.auditPolicyVersion) {
                const reservation = privateRooms[roomId];
                const valid = () => privateRooms[roomId] === reservation && !roomState[roomId]
                    && p1Socket.connected && socket.connected && playerRooms[p1.id] === roomId && playerRooms[socket.id] === roomId
                    && authorizeManagedTournamentJoin(socket, roomId) && authorizeManagedTournamentJoin(p1Socket, roomId);
                if (!await persistAuditedTournamentGame(roomId, nextRoom, valid)) {
                    authorizedTournamentRooms.delete(roomId);
                    if (privateRooms[roomId] === reservation && !roomState[roomId]) cleanupOnlineRoom(roomId);
                    for (const playerSocket of [p1Socket, socket]) playerSocket.emit('tourney_duel_expired', { matchRoomId: roomId, reason: 'tourney_schedule_stale' });
                    return;
                }
            }
            if (tournamentTicket) authorizedTournamentRooms.delete(roomId);
            roomState[roomId] = nextRoom;
            const firstTurn = prepareOnlineFirstTurn(roomId);
            notifyOnlinePlayersStatusChanged();
            clearPendingRoomInvitesForSocket(socket.id);
            clearPendingRoomInvitesForSocket(p1.id);

            io.to(p1.id).emit('game_start', { ...firstTurn, roomId: roomId, opponent: nickname, oppStats: socket.playerStats, oppPhoto: photoUrl, oppUid: socket.playerId || registeredSockets[socket.id] || '', myIndex: 0, duelType: getOnlineDuelType(roomId) });
            socket.emit('game_start', { ...firstTurn, roomId: roomId, opponent: p1.name, oppStats: p1.stats, oppPhoto: p1.photoUrl, oppUid: p1.uid || registeredSockets[p1.id] || '', myIndex: 1, duelType: getOnlineDuelType(roomId) });

            delete privateRooms[roomId]; 
        } else {
            socket.emit('room_full');
        }
    });

    const relayEvent = (eventName, data = {}) => {
        const roomId = playerRooms[socket.id];
        if (roomId) {
            const state = roomState[roomId];
            const isGameplayEvent = ['remote_move', 'remote_roll', 'remote_hold', 'remote_announce'].includes(eventName);
            let relayData = { ...(data || {}), roomId };
            let emitToWholeRoom = false;
            let syncSenderAfterRelay = false;
            let playerIndex = -1;

            if (!state && isGameplayEvent && !isLocalRoomId(roomId)) {
                console.warn(`🚨 BLOKIRAN GAMEPLAY DOGAĐAJ BEZ ROOM STATE: event=${eventName}, socket=${socket.id}, room=${roomId}`);
                socket.emit('error_msg', 'err_invalid_room');
                return;
            }

            if (state && isGameplayEvent) {
                if (state.gameFinished) return;
                if (state.boardGate) {
                    emitAuthoritativeRoomState(socket, roomId);
                    return;
                }

                playerIndex = state.players.indexOf(socket.id);

                if (hasActiveDisconnectGraceForRoom(roomId)) {
                    console.warn(`🚨 BLOKIRAN GAMEPLAY DOGAĐAJ TOKOM RECONNECT GRACE: event=${eventName}, socket=${socket.id}, room=${roomId}`);
                    emitAuthoritativeRoomState(socket, roomId, playerIndex);
                    return;
                }

                if (playerIndex === -1 || state.turnIndex !== playerIndex) {
                    console.warn(`🚨 BLOKIRAN LAG/POTEZ (${eventName}) - Igrač: ${socket.id}, Na potezu je: ${state.turnIndex}`);
                    
                    // ---> FIX: SERVER POPRAVLJA DESINHRONIZACIJU <---
                    const playerNamesToSync = state.playerNames || state.players.map(id => {
                        const pSocket = io.sockets.sockets.get(id);
                        return pSocket && pSocket.playerName ? pSocket.playerName : "Igrač";
                    });

                    const syncNow = Date.now();
                    socket.emit('sync_state_response', {
                        roomId: roomId,
                        matchId: state.matchId,
                        boardPending: !!state.boardGate,
                        myIndex: playerIndex !== -1 ? playerIndex : 0,
                        players: playerNamesToSync,
                        allScores: state.allScores || createEmptyScores(),
                        currentPlayerIdx: state.turnIndex,
                        brojBacanja: state.brojBacanja || 0,
                        kockiceVals: state.kockiceVals || [0,0,0,0,0,0],
                        zadrzane: state.zadrzane || [false,false,false,false,false,false],
                        najavaAktivna: state.najavaAktivna || false,
                        najavljenoPolje: state.najavljenoPolje || null,
                        turnStartTime: state.turnStartTime || syncNow,
                        turnTimeLimitMs: state.turnClientTimeLimitMs || TURN_TIME_LIMIT,
                        turnTimerPaused: hasActiveDisconnectGraceForRoom(roomId),
                        disconnectGraceRemainingMs: getRoomDisconnectGraceRemainingMs(roomId),
                        serverNow: syncNow
                    });
                    
                    return; 
                }

                if (eventName === 'remote_move') {
                    if (toSafeInt(data?.pIdx, -1) !== playerIndex) {
                        console.warn(`🚨 BLOKIRAN POTEZ ZA TUĐU TABELU: socket=${socket.id}, playerIndex=${playerIndex}, pIdx=${data?.pIdx}, room=${roomId}`);
                        emitAuthoritativeRoomState(socket, roomId, playerIndex);
                        return;
                    }

                    const moveCol = typeof data?.col === 'string' ? data.col : '';
                    const moveRow = typeof data?.row === 'string' ? data.row : '';
                    const movePoints = Number(data?.points);
                    if (!KOLONE.includes(moveCol) || !REDOVI_IGRA.includes(moveRow) || !Number.isFinite(movePoints) || movePoints < 0 || movePoints > MAX_SCORE) {
                        console.warn(`🚨 BLOKIRAN NEVALIDAN POTEZ: socket=${socket.id}, col=${moveCol}, row=${moveRow}, points=${data?.points}, room=${roomId}`);
                        emitAuthoritativeRoomState(socket, roomId, playerIndex);
                        return;
                    }

                    if (!state.allScores) state.allScores = createEmptyScores();
                    const playerSheet = state.allScores[playerIndex];
                    const diceValues = normalizeDiceValues(state.kockiceVals);
                    if (!playerSheet || !playerSheet[moveCol] || !diceValues || state.brojBacanja <= 0) {
                        console.warn(`🚨 BLOKIRAN POTEZ BEZ VAŽEĆEG BACANJA: socket=${socket.id}, room=${roomId}`);
                        emitAuthoritativeRoomState(socket, roomId, playerIndex);
                        return;
                    }

                    if (playerSheet[moveCol][moveRow] !== null) {
                        console.warn(`🚨 BLOKIRAN POTEZ U POPUNJENO POLJE: socket=${socket.id}, col=${moveCol}, row=${moveRow}, room=${roomId}`);
                        emitAuthoritativeRoomState(socket, roomId, playerIndex);
                        return;
                    }

                    if (state.najavaAktivna) {
                        console.warn(`🚨 BLOKIRAN POTEZ DOK JE NAJAVA AKTIVNA: socket=${socket.id}, room=${roomId}`);
                        emitAuthoritativeRoomState(socket, roomId, playerIndex);
                        return;
                    }

                    if (state.najavljenoPolje) {
                        if (moveCol !== "Najava" || moveRow !== state.najavljenoPolje.row) {
                            console.warn(`🚨 BLOKIRAN POTEZ U POGREŠNO NAJAVLJENO POLJE: socket=${socket.id}, room=${roomId}`);
                            emitAuthoritativeRoomState(socket, roomId, playerIndex);
                            return;
                        }
                    } else if (moveCol === "Najava" && state.brojBacanja > 1) {
                        console.warn(`🚨 BLOKIRAN POTEZ U NAJAVU BEZ NAJAVE: socket=${socket.id}, room=${roomId}`);
                        emitAuthoritativeRoomState(socket, roomId, playerIndex);
                        return;
                    }

                    if (!isValidColumnOrderForMove(moveRow, moveCol, playerSheet)) {
                        console.warn(`🚨 BLOKIRAN POTEZ ZBOG REDOSLEDA KOLONE: socket=${socket.id}, col=${moveCol}, row=${moveRow}, room=${roomId}`);
                        emitAuthoritativeRoomState(socket, roomId, playerIndex);
                        return;
                    }

                    const serverPoints = calculateServerMovePoints(moveRow, moveCol, diceValues, state.brojBacanja);
                    if (Math.floor(movePoints) !== serverPoints) {
                        console.warn(`🚨 KORIGOVAN POTEZ: socket=${socket.id}, client=${movePoints}, server=${serverPoints}, room=${roomId}`);
                        syncSenderAfterRelay = true;
                    }

                    state.lastUndoMove = {
                        socketId: socket.id,
                        playerIndex,
                        col: moveCol,
                        row: moveRow,
                        previousValue: playerSheet[moveCol][moveRow],
                        diceValues: Array.isArray(diceValues) ? [...diceValues] : [0, 0, 0, 0, 0, 0],
                        held: Array.isArray(state.zadrzane) ? [...state.zadrzane] : [false, false, false, false, false, false],
                        rollCount: Math.max(0, toSafeInt(state.brojBacanja, 0)),
                        najavaAktivna: !!state.najavaAktivna,
                        najavljenoPolje: state.najavljenoPolje ? { ...state.najavljenoPolje } : null,
                        turnIndex: state.turnIndex,
                        moveCount: Math.max(0, toSafeInt(state.moveCount, 0)),
                        createdAt: Date.now()
                    };

                    playerSheet[moveCol][moveRow] = serverPoints;
                    state.brojBacanja = 0;
                    state.zadrzane = [false,false,false,false,false,false];
                    state.najavaAktivna = false;
                    state.najavljenoPolje = null;
                    relayData = { roomId, row: moveRow, col: moveCol, points: serverPoints, pIdx: playerIndex };
                }
                else if (eventName === 'remote_roll') {
                    if (state.lastUndoMove && state.lastUndoMove.playerIndex !== playerIndex) {
                        state.lastUndoMove = null;
                    }

                    if (state.najavaAktivna || state.brojBacanja >= 3) {
                        console.warn(`🚨 BLOKIRANO BACANJE: socket=${socket.id}, bacanje=${state.brojBacanja}, najava=${state.najavaAktivna}, room=${roomId}`);
                        emitAuthoritativeRoomState(socket, roomId, playerIndex);
                        return;
                    }

                    const held = normalizeHeldValues(state.zadrzane) || [false,false,false,false,false,false];
                    const nextValues = rollServerDice(state.kockiceVals, held);
                    const nextRollCount = state.brojBacanja + 1;
                    state.kockiceVals = nextValues;
                    state.brojBacanja = nextRollCount;
                    if (state.tournamentAuditGame && !state.firstRollAt) {
                        state.firstRollAt = Date.now();
                        observeTournamentRoom(roomId, 'first_roll_accepted', getSocketUid(socket.id), state.firstRollAt);
                    }
                    state.zadrzane = held;
                    relayData = {
                        roomId,
                        values: nextValues,
                        bacanje: nextRollCount,
                        held,
                        pIdx: playerIndex
                    };
                    emitToWholeRoom = true;
                }
                else if (eventName === 'remote_hold') {
                    if (state.lastUndoMove && state.lastUndoMove.playerIndex !== playerIndex) {
                        state.lastUndoMove = null;
                    }

                    const holdIndex = toSafeInt(data?.index, -1);
                    if (holdIndex < 0 || holdIndex >= 6 || state.brojBacanja <= 0) {
                        console.warn(`🚨 BLOKIRANO DRŽANJE KOCKICE: socket=${socket.id}, index=${data?.index}, bacanje=${state.brojBacanja}, room=${roomId}`);
                        emitAuthoritativeRoomState(socket, roomId, playerIndex);
                        return;
                    }

                    if (!state.zadrzane) state.zadrzane = [false,false,false,false,false,false];
                    state.zadrzane[holdIndex] = data?.status === true;
                    relayData = { roomId, index: holdIndex, status: state.zadrzane[holdIndex], pIdx: playerIndex };
                }
                else if (eventName === 'remote_announce') {
                    if (state.lastUndoMove && state.lastUndoMove.playerIndex !== playerIndex) {
                        state.lastUndoMove = null;
                    }

                    const announceType = data?.type || 'start';
                    if (announceType === 'start') {
                        if (state.brojBacanja !== 1 || state.najavljenoPolje) {
                            console.warn(`🚨 BLOKIRAN START NAJAVE: socket=${socket.id}, bacanje=${state.brojBacanja}, room=${roomId}`);
                            emitAuthoritativeRoomState(socket, roomId, playerIndex);
                            return;
                        }
                        state.najavaAktivna = true;
                        state.najavljenoPolje = null;
                        relayData = { roomId, type: 'start', pIdx: playerIndex };
                    }
                    else if (announceType === 'cancel') {
                        if (state.brojBacanja !== 1) {
                            emitAuthoritativeRoomState(socket, roomId, playerIndex);
                            return;
                        }
                        state.najavaAktivna = false;
                        state.najavljenoPolje = null;
                        relayData = { roomId, type: 'cancel', pIdx: playerIndex };
                    }
                    else if (announceType === 'selected') {
                        const announceRow = typeof data?.row === 'string' ? data.row : '';
                        if (!state.najavaAktivna || state.brojBacanja !== 1 || !REDOVI_IGRA.includes(announceRow)
                            || state.allScores?.[playerIndex]?.Najava?.[announceRow] !== null) {
                            console.warn(`🚨 BLOKIRAN IZBOR NAJAVE: socket=${socket.id}, row=${announceRow}, room=${roomId}`);
                            emitAuthoritativeRoomState(socket, roomId, playerIndex);
                            return;
                        }
                        state.najavaAktivna = false;
                        state.najavljenoPolje = { row: announceRow, col: 'Najava' };
                        relayData = { roomId, type: 'selected', row: announceRow, pIdx: playerIndex };
                    } else {
                        emitAuthoritativeRoomState(socket, roomId, playerIndex);
                        return;
                    }
                }
            }

            if (emitToWholeRoom) {
                io.to(roomId).emit(eventName, relayData);
            } else {
                socket.to(roomId).emit(eventName, relayData);
            }

            if (eventName === 'remote_move' && roomState[roomId]) {
                roomState[roomId].moveCount = (roomState[roomId].moveCount || 0) + 1;
                roomState[roomId].turnIndex = roomState[roomId].turnIndex === 0 ? 1 : 0;
                const updatedState = roomState[roomId];
                if (hasCompletedOnlineDuelScores(updatedState)) {
                    stopTurnTimer(roomId);
                    settleCompletedOnlineRoom(roomId, socket.id).catch(err => {
                        console.error(`Greška pri automatskom zatvaranju završene online sobe ${roomId}:`, err);
                    });
                } else {
                    startTurnTimer(roomId);
                }
                if (syncSenderAfterRelay) emitAuthoritativeRoomState(socket, roomId, playerIndex);
            }
        }
    };

    socket.on('dice_roll', (data) => relayEvent('remote_roll', data));
    socket.on('dice_hold', (data) => relayEvent('remote_hold', data));
    socket.on('player_move', (data) => relayEvent('remote_move', data));
    socket.on('announce', (data) => relayEvent('remote_announce', data));
    
    // --- OVO JE ISPRAVLJENO U KORAKU 2 (Bezbedan State Sync + Prevencija lažne pobede) ---
    socket.on('request_state_sync', (data) => {
        // Ako socket još nije ubačen u sobu (mikro-delay kod rekonekcije), probaj iz payload-a
        const requestedRoomId = data && data.roomId;

        if (requestedRoomId && playerRooms[socket.id] && requestedRoomId !== playerRooms[socket.id]) {
            console.log(`ℹ️ Ignorišem sync zahtev za staru sobu ${requestedRoomId}; aktivna soba je ${playerRooms[socket.id]}.`);
            return;
        }

        if (requestedRoomId && !playerRooms[socket.id]) {
            reattachSocketToRoomByUid(socket, requestedRoomId);
        }

        const roomId = playerRooms[socket.id] || requestedRoomId;
        const requestedState = roomId ? roomState[roomId] : null;
        const socketUid = getSocketUid(socket.id);
        const reconnectGhost = socketUid ? ghostSessions[socketUid] : null;
        if (roomId && reconnectGhost?.roomId === roomId &&
            Date.now() >= toSafeInt(reconnectGhost.deadlineAt, Number.MAX_SAFE_INTEGER)) {
            reconnectGhost.deadlineExpiredAt = reconnectGhost.deadlineExpiredAt || Date.now();
            socket.emit('force_cancel_online', { roomId, reason: 'disconnect_grace_expired' });
            return;
        }
        const roomClients = roomId ? io.sockets.adapter.rooms.get(roomId) : null;
        const socketIsRoomMember = !!(roomClients && roomClients.has(socket.id));

        // Reauth may have completed while the app is still on Home. The room
        // exists, but this socket must wait for foreground before reattaching;
        // treating it as a missing room would falsely force-cancel the duel.
        if (requestedState && !requestedState.gameFinished && reconnectGhost?.roomId === roomId &&
            reconnectGhost.source === 'app_backgrounded' && !socketIsRoomMember) return;

        if (roomId && requestedState && !socketIsRoomMember && !socketUid) {
            socket.pendingOnlineRoomResume = roomId;
            socket.emit('auth_required', { ok: false, reason: 'firebase_token_required' });
            console.log(`ℹ️ Odlažem sync za sobu ${roomId}; socket ${socket.id} još nema potvrđen UID.`);
            return;
        }

        if (roomId && requestedState && socketIsRoomMember) {
            const state = requestedState;
            console.log(`🛡️ SERVER SYNC: Šaljem bezbedno autoritativno stanje sobe ${roomId} igraču ${socket.id}`);
            
            const playerNamesToSync = state.playerNames || state.players.map(id => {
                const pSocket = io.sockets.sockets.get(id);
                return pSocket && pSocket.playerName ? pSocket.playerName : "Igrač";
            });

            const syncNow = Date.now();
            socket.emit('sync_state_response', {
                roomId: roomId,
                matchId: state.matchId,
                boardPending: !!state.boardGate,
                myIndex: state.players.indexOf(socket.id),
                players: playerNamesToSync,
                allScores: state.allScores || createEmptyScores(),
                currentPlayerIdx: state.turnIndex,
                brojBacanja: state.brojBacanja || 0,
                kockiceVals: state.kockiceVals || [0,0,0,0,0,0],
                zadrzane: state.zadrzane || [false,false,false,false,false,false],
                najavaAktivna: state.najavaAktivna || false,
                najavljenoPolje: state.najavljenoPolje || null,
                turnStartTime: state.turnStartTime || syncNow,
                turnTimeLimitMs: state.turnClientTimeLimitMs || TURN_TIME_LIMIT,
                turnTimerPaused: hasActiveDisconnectGraceForRoom(roomId),
                disconnectGraceRemainingMs: getRoomDisconnectGraceRemainingMs(roomId),
                serverNow: syncNow
            });
        } else if (roomId && socketIsRoomMember) {
             // Pitaj protivnika za state ako je na serveru izgubljen, ALI SAMO AKO JE PROTIVNIK TU
             const clients = roomClients;
             if (clients && clients.size > 0 && Array.from(clients).some(c => c !== socket.id)) {
                 socket.to(roomId).emit('request_state_sync', { senderSocketId: socket.id });
             } else {
                 // Protivnik nije tu, partija je zvanično mrtva!
                 socket.emit('force_cancel_online', { roomId });
             }
        } else {
            // Ako soba više ne postoji (istekao grace period)
            const endedRoom = getRecentEndedOnlineRoom(roomId || requestedRoomId);
            socket.emit('force_cancel_online', {
                roomId: roomId || requestedRoomId || null,
                reason: endedRoom?.reason || '',
                matchId: endedRoom?.matchId || '',
                tournamentReplay: endedRoom?.reason === 'tournament_mutual_disconnect_replay'
            }); // Izbacujemo ga nazad u meni
        }
    });

    socket.on('undo_last_move', async (data = {}, ack) => {
        const reply = (payload) => {
            if (typeof ack === 'function') ack(payload);
            socket.emit('undo_move_result', payload);
        };

        try {
            const roomId = playerRooms[socket.id];
            const requestedRoomId = typeof data?.roomId === 'string' ? data.roomId : '';

            if (!roomId || (requestedRoomId && requestedRoomId !== roomId) || isLocalRoomId(roomId)) {
                reply({ ok: false, reason: 'undo_unavailable', permanent: true });
                return;
            }

            const state = roomState[roomId];
            if (!state || state.gameFinished || state.completionSettlementPromise ||
                state.technicalTimeoutInProgress || state.disconnectResolutionInProgress || state.menuExitInProgress) {
                reply({ ok: false, reason: 'undo_unavailable', permanent: true });
                return;
            }

            const undoMove = state.lastUndoMove;
            const playerIndex = state.players.indexOf(socket.id);
            if (!undoMove || undoMove.socketId !== socket.id || undoMove.playerIndex !== playerIndex) {
                reply({ ok: false, reason: 'undo_unavailable', permanent: true });
                return;
            }

            if ((data.row !== undefined && data.row !== undoMove.row) ||
                (data.col !== undefined && data.col !== undoMove.col) ||
                (data.pIdx !== undefined && toSafeInt(data.pIdx, -1) !== playerIndex)) {
                reply({ ok: false, reason: 'undo_expired', permanent: true });
                return;
            }

            const expectedNextTurn = playerIndex === 0 ? 1 : 0;
            if (state.turnIndex !== expectedNextTurn || Math.max(0, toSafeInt(state.brojBacanja, 0)) !== 0) {
                state.lastUndoMove = null;
                reply({ ok: false, reason: 'undo_expired', permanent: true });
                return;
            }

            const sheet = state.allScores?.[playerIndex];
            if (!sheet || !sheet[undoMove.col] || !REDOVI_IGRA.includes(undoMove.row)) {
                state.lastUndoMove = null;
                reply({ ok: false, reason: 'undo_unavailable', permanent: true });
                return;
            }

            let updatedUser = null;
            if (MONGO_URI) {
                const uid = getVerifiedUid(socket);
                if (!uid) {
                    socket.emit('auth_required', { ok: false, reason: 'firebase_token_required' });
                    reply({ ok: false, reason: 'auth_required' });
                    return;
                }

                updatedUser = await UserProfile.findOneAndUpdate(
                    { firebaseUid: uid, undoTokens: { $gte: 1 } },
                    { $inc: { undoTokens: -1 } },
                    { new: true }
                );

                if (!updatedUser) {
                    const currentUser = await UserProfile.findOne({ firebaseUid: uid });
                    if (currentUser) emitProfileSync(socket, currentUser);
                    reply({
                        ok: false,
                        reason: 'undo_no_tokens',
                        undoTokens: currentUser ? Math.max(0, toSafeInt(currentUser.undoTokens, 0)) : 0,
                        permanent: true
                    });
                    return;
                }

                // Opponent gameplay is not covered by this account's profile write lock.
                if (roomState[roomId] !== state || playerRooms[socket.id] !== roomId ||
                    state.lastUndoMove !== undoMove || state.turnIndex !== expectedNextTurn ||
                    Math.max(0, toSafeInt(state.brojBacanja, 0)) !== 0 || state.gameFinished ||
                    state.completionSettlementPromise || state.technicalTimeoutInProgress ||
                    state.disconnectResolutionInProgress || state.menuExitInProgress) {
                    const refundedUser = await UserProfile.findOneAndUpdate(
                        { firebaseUid: uid },
                        { $inc: { undoTokens: 1 } },
                        { new: true }
                    );
                    if (refundedUser) emitProfileSync(socket, refundedUser);
                    reply({
                        ok: false,
                        reason: 'undo_expired',
                        undoTokens: refundedUser ? Math.max(0, toSafeInt(refundedUser.undoTokens, 0)) : undefined,
                        permanent: true
                    });
                    return;
                }
            }

            sheet[undoMove.col][undoMove.row] = undoMove.previousValue ?? null;
            state.kockiceVals = Array.isArray(undoMove.diceValues) ? [...undoMove.diceValues] : [0, 0, 0, 0, 0, 0];
            state.zadrzane = Array.isArray(undoMove.held) ? [...undoMove.held] : [false, false, false, false, false, false];
            state.brojBacanja = Math.max(0, toSafeInt(undoMove.rollCount, 0));
            state.najavaAktivna = !!undoMove.najavaAktivna;
            state.najavljenoPolje = undoMove.najavljenoPolje ? { ...undoMove.najavljenoPolje } : null;
            state.turnIndex = undoMove.turnIndex;
            state.moveCount = Math.max(0, toSafeInt(undoMove.moveCount, 0));
            state.lastUndoMove = null;

            startTurnTimer(roomId);

            state.players.forEach((playerSocketId, index) => {
                const clientSocket = io.sockets.sockets.get(playerSocketId);
                if (clientSocket) emitAuthoritativeRoomState(clientSocket, roomId, index);
            });

            if (updatedUser) emitProfileSync(socket, updatedUser);

            reply({
                ok: true,
                undoTokens: updatedUser ? Math.max(0, toSafeInt(updatedUser.undoTokens, 0)) : undefined,
                localFallback: !MONGO_URI
            });
        } catch (err) {
            console.error('Greška pri online undo rollback-u:', err);
            reply({ ok: false, reason: 'err_server_conn' });
        }
    });

    socket.on('sync_state_response', (data) => {
        const roomId = playerRooms[socket.id];
        if (roomId) {
            if (data && data.roomId && data.roomId !== roomId) {
                console.log(`ℹ️ Ignorišem sync_state_response za staru sobu ${data.roomId}; aktivna soba je ${roomId}.`);
                return;
            }

            if (isLocalRoomId(roomId)) {
                const roomClients = io.sockets.adapter.rooms.get(roomId);
                if (!roomClients || !roomClients.has(socket.id) || socket.isSpectator) return;

                const targetSocketId = typeof data?.targetSocketId === 'string' ? data.targetSocketId : '';
                const spectatorPayload = {
                    ...data,
                    roomId,
                    myIndex: -1
                };
                delete spectatorPayload.targetSocketId;

                const emitToSpectator = (clientId) => {
                    const clientSocket = io.sockets.sockets.get(clientId);
                    if (!clientSocket || !clientSocket.isSpectator) return;
                    if (clientSocket.spectatingRoom !== roomId || !roomClients.has(clientId)) return;
                    clientSocket.emit('sync_state_response', spectatorPayload);
                };

                if (targetSocketId) {
                    emitToSpectator(targetSocketId);
                } else {
                    for (const clientId of roomClients) emitToSpectator(clientId);
                }
                return;
            }

            const state = roomState[roomId];
            if (!state || state.gameFinished) return;

            const playerIndex = state.players.indexOf(socket.id);
            if (playerIndex === -1) {
                console.log(`ℹ️ Ignorišem sync_state_response od socket-a koji nije igrač u sobi ${roomId}: ${socket.id}`);
                return;
            }

            console.log(`ℹ️ Ignorišem klijentski sync_state_response za sobu ${roomId}; server šalje autoritativno stanje.`);
            state.players.forEach((playerSocketId, index) => {
                const clientSocket = io.sockets.sockets.get(playerSocketId);
                if (clientSocket) emitAuthoritativeRoomState(clientSocket, roomId, index);
            });
        }
    });

    duelChat.bind(socket);

    socket.on('connection_diagnostic_snapshot', (data = {}) => {
        rememberClientConnectionDiagnosticSnapshot(socket, data);
    });

    socket.on('connection_diagnostic', (data = {}) => {
        if (!socket.verifiedUid || !socket.pendingDisconnectDiagnosticEventId) return;

        const eventId = socket.pendingDisconnectDiagnosticEventId;
        socket.pendingDisconnectDiagnosticEventId = '';
        resolveDisconnectDiagnostic(eventId, {
            clientOnlineAtDisconnect: typeof data.onlineAtDisconnect === 'boolean' ? data.onlineAtDisconnect : null,
            clientConnectionType: String(data.connectionType || '').substring(0, 32),
            clientDisconnectReason: String(data.disconnectReason || '').substring(0, 120),
            clientReconnectTransport: String(data.reconnectTransport || getSocketTransport(socket)).substring(0, 32)
        });
    });

    globalChatActivity.bind(socket);
    globalChatMutations.bind(socket);
    globalChatModeration.bind(socket);

    socket.on('request_global_chat_history', () => {
        if (!socket.playerName || !socket.verifiedUid) {
            socket.emit('error_msg', 'err_chat_auth_required');
            return;
        }
        socket.emit('global_chat_history', globalChatHistory);
    });

    socket.on('global_chat_msg', async (data, ack) => {
        const reject = reason => {
            if (typeof ack === 'function') return ack({ ok: false, reason });
            if (['err_chat_auth_required', 'err_chat_slow_down', 'err_chat_suspended', 'err_chat_banned'].includes(reason)) {
                socket.emit('error_msg', reason);
            } else socket.emit('global_chat_post_rejected', { reason });
        };
        try {
            if (!socket.connected || !socket.playerName || !socket.verifiedUid) return reject('err_chat_auth_required');
            if (!data || typeof data !== 'object' || Array.isArray(data) || typeof data.msg !== 'string')
                return reject('err_chat_invalid_message');
            if (!data.msg.trim() || data.msg.length > 550) return reject('err_chat_edit_length');

            const uid = socket.verifiedUid;
            const playerName = socket.playerName;
            const isCurrentIdentity = () => socket.connected && socket.verifiedUid === uid && socket.playerName === playerName;
            const originalMsg = data.msg.replace(/\s+/g, ' ').trim();
            let clientIp = socket.handshake.headers['x-forwarded-for'] || socket.handshake.address;
            if (typeof clientIp === 'string') clientIp = clientIp.split(',')[0].trim();

            const now = Date.now();
            const rateState = globalChatRateLimits[uid] || { lastAt: 0, spamStrikes: 0, mutedUntil: 0 };
            if (rateState.mutedUntil > now) return reject('err_chat_slow_down');
            if (now - (rateState.lastAt || 0) < GLOBAL_CHAT_MIN_INTERVAL_MS) {
                rateState.spamStrikes = (rateState.spamStrikes || 0) + 1;
                rateState.lastSeenAt = now;
                if (rateState.spamStrikes >= GLOBAL_CHAT_SPAM_STRIKE_LIMIT) {
                    rateState.mutedUntil = now + GLOBAL_CHAT_SPAM_MUTE_MS;
                    rateState.spamStrikes = 0;
                }
                globalChatRateLimits[uid] = rateState;
                return reject('err_chat_slow_down');
            }
            rateState.lastAt = now;
            rateState.lastSeenAt = now;
            rateState.spamStrikes = 0;
            globalChatRateLimits[uid] = rateState;

            // Always acquire the chat queue before the profile scope, never in reverse order.
            const result = await enqueueGlobalChatWrite(() => profileWrites.run(uid, async () => {
                if (!isCurrentIdentity()) return { ok: false, reason: 'err_chat_auth_required' };
                let chatProfile = null;
                if (MONGO_URI) {
                    try {
                        chatProfile = await UserProfile.findOne({ firebaseUid: uid })
                            .select('chatBanUntil chatBanStrikes chatBanPermanent').lean();
                    } catch (err) {
                        console.error('Greška pri proveri chat bana:', err);
                        return { ok: false, reason: 'err_server_conn' };
                    }
                    if (!isCurrentIdentity()) return { ok: false, reason: 'err_chat_auth_required' };
                    if (chatProfile?.chatBanPermanent || toSafeInt(chatProfile?.chatBanUntil, 0) > Date.now())
                        return { ok: false, reason: 'err_chat_suspended' };
                } else if (chatBans[clientIp]?.banUntil > now) return { ok: false, reason: 'err_chat_suspended' };

                const safeSender = playerName.substring(0, 20);
                const safeMsg = cenzurisiPoruku(originalMsg);
                if (safeMsg !== originalMsg) {
                    if (MONGO_URI) {
                        const currentStrikes = Math.max(0, toSafeInt(chatProfile?.chatBanStrikes, 0));
                        const nextStrikes = currentStrikes + 1;
                        const banDurationMs = Math.pow(2, nextStrikes - 1) * GLOBAL_CHAT_PROFANITY_BAN_BASE_MS;
                        const banUntil = now + banDurationMs;
                        try {
                            await UserProfile.findOneAndUpdate(
                                { firebaseUid: uid },
                                { $set: { chatBanUntil: banUntil, chatBanPermanent: false,
                                    chatBanReason: 'chat_auto_profanity', chatBanActorUid: '', chatBanAt: now }, $inc: { chatBanStrikes: 1 } },
                                { upsert: false }
                            );
                            const GlobalChatModerationLog = mongoose.model('GlobalChatModerationLog');
                            await GlobalChatModerationLog.create({
                                uid, playerName: safeSender, socketId: socket.id, ip: clientIp || '',
                                originalMsg, filteredMsg: safeMsg, previousStrikes: currentStrikes, nextStrikes,
                                banUntil, banDurationMs, createdAt: now
                            });
                        } catch (err) {
                            console.error('Greška pri upisu chat bana ili moderation loga:', err);
                        }
                    } else {
                        if (!chatBans[clientIp]) chatBans[clientIp] = { strikes: 0, banUntil: 0 };
                        chatBans[clientIp].strikes += 1;
                        chatBans[clientIp].banUntil = now + Math.pow(2, chatBans[clientIp].strikes - 1) * GLOBAL_CHAT_PROFANITY_BAN_BASE_MS;
                    }
                    if (isCurrentIdentity()) {
                        void globalChatModeration.pushCapabilities(socket).catch(() => {});
                        return { ok: false, reason: 'err_chat_banned' };
                    }
                    return { ok: false, reason: 'err_chat_auth_required' };
                }

                if (!isCurrentIdentity()) return { ok: false, reason: 'err_chat_auth_required' };
                const message = await appendGlobalChatMessageToDb({
                    id: createGlobalChatMessageId(), sender: safeSender, senderId: socket.id,
                    senderUid: uid, msg: safeMsg, createdAt: Date.now()
                });
                // Publish only committed messages, in the same order as edits and weekly resets.
                globalChatHistory.push(message);
                if (globalChatHistory.length > MAX_CHAT_HISTORY) globalChatHistory.shift();
                if (isCurrentIdentity()) globalChatActivity.stop(socket);
                publishGlobalChat('global_chat_msg', message);
                return { ok: true, message };
            }));
            if (!isCurrentIdentity()) return reject('err_chat_auth_required');
            if (!result.ok) return reject(result.reason);
            if (typeof ack === 'function') ack(result);
        } catch (err) {
            console.error('Greška pri slanju Global chat poruke:', err);
            reject('err_chat_save_failed');
        }
    });

    socket.on('report_global_chat_msg', async (data = {}) => {
        if (!socket.playerName || !socket.verifiedUid) {
            socket.emit('global_chat_report_result', { ok: false, reason: 'err_chat_auth_required' });
            return;
        }

        if (!MONGO_URI) {
            socket.emit('global_chat_report_result', { ok: false, reason: 'err_server_conn' });
            return;
        }

        const uid = socket.verifiedUid;
        const playerName = socket.playerName;
        const now = Date.now();
        const lastReportAt = globalChatReportLimits[uid] || 0;
        if (now - lastReportAt < GLOBAL_CHAT_REPORT_COOLDOWN_MS) {
            socket.emit('global_chat_report_result', { ok: false, reason: 'err_chat_report_slow_down' });
            return;
        }

        const messageId = typeof data?.messageId === 'string' ? data.messageId : '';
        const reportedMessage = globalChatHistory.find(message => message.id === messageId);
        if (!reportedMessage) {
            socket.emit('global_chat_report_result', { ok: false, reason: 'err_chat_report_missing' });
            return;
        }

        if (reportedMessage.senderUid && reportedMessage.senderUid === uid) {
            socket.emit('global_chat_report_result', { ok: false, reason: 'err_chat_report_self' });
            return;
        }

        // Reserve the cooldown before the first await; parallel requests share this UID.
        globalChatReportLimits[uid] = now;
        try {
            const GlobalChatReport = mongoose.model('GlobalChatReport');
            await GlobalChatReport.create({
                messageId: reportedMessage.id,
                reportedByUid: uid,
                reportedByName: playerName,
                senderUid: reportedMessage.senderUid || '',
                senderName: reportedMessage.sender || 'Nepoznat',
                msg: reportedMessage.msg || '',
                messageCreatedAt: reportedMessage.createdAt || 0,
                messageRevision: reportedMessage.revision || 0,
                reportReason: typeof data?.reason === 'string' ? data.reason.trim().slice(0, 300) : '',
                reportedAt: now
            });
            if (socket.verifiedUid === uid) socket.emit('global_chat_report_result', { ok: true, reason: 'chat_report_sent' });
            notifyChatUid(GLOBAL_CHAT_OWNER_UID, 'global_chat_moderation_changed', { kind: 'report' });
        } catch (err) {
            if (globalChatReportLimits[uid] === now) delete globalChatReportLimits[uid];
            console.error('Greška pri čuvanju prijave chat poruke:', err);
            if (socket.verifiedUid === uid) socket.emit('global_chat_report_result', { ok: false, reason: 'err_server_conn' });
        }
    });

    socket.on('send_challenge', (data, ack) => {
        const { targetId, targetUid } = data || {};
        let resolvedTargetId = targetId;
        let targetSocket = resolvedTargetId ? io.sockets.sockets.get(resolvedTargetId) : null;
        const challengerUid = getSocketUid(socket.id);
        const requestedTargetUid = typeof targetUid === 'string' ? targetUid : '';
        const replyChallenge = (payload) => {
            if (typeof ack === 'function') ack(payload);
            else if (!payload.ok) socket.emit('error_msg', payload.reason || 'err_server_conn');
        };

        if (requestedTargetUid && onlinePlayers[requestedTargetUid] && onlinePlayers[requestedTargetUid] !== socket.id) {
            const currentTargetSocket = io.sockets.sockets.get(onlinePlayers[requestedTargetUid]);
            if (currentTargetSocket) {
                resolvedTargetId = currentTargetSocket.id;
                targetSocket = currentTargetSocket;
            }
        }

        if ((!targetSocket || targetSocket.id === socket.id) && requestedTargetUid && onlinePlayers[requestedTargetUid]) {
            resolvedTargetId = onlinePlayers[requestedTargetUid];
            targetSocket = io.sockets.sockets.get(resolvedTargetId);
        }
        
        if (targetSocket && targetSocket.id !== socket.id) {
            const resolvedTargetUid = getSocketUid(resolvedTargetId) || requestedTargetUid || '';
            if (isPlayerBusyForInvite(socket.id, challengerUid, {
                ignoreWaitingSocketId: socket.id,
                ignoreWaitingUid: challengerUid
            })) {
                emitPlayerBusy(socket, ack);
                return;
            }

            if (isPlayerBusyForInvite(resolvedTargetId, resolvedTargetUid)) {
                emitPlayerBusy(socket, ack);
                return;
            }

            if (getActivePendingChallengeBetweenPlayers(socket.id, challengerUid, resolvedTargetId, resolvedTargetUid)) {
                replyChallenge({ ok: false, reason: 'duel_pending' });
                return;
            }

            const leftMatchmaking = leaveWaitingMatchmakingForPlayer(socket.id, challengerUid);
            const challengeKey = getChallengeKey(socket.id, resolvedTargetId);
            clearPendingChallenge(challengeKey);

            const createdAt = Date.now();
            const expiresAt = createdAt + CHALLENGE_RESPONSE_WINDOW_MS;
            pendingChallenges[challengeKey] = {
                challengerId: socket.id,
                targetId: resolvedTargetId,
                challengerUid,
                targetUid: resolvedTargetUid,
                createdAt,
                expiresAt,
                timeoutId: setTimeout(() => {
                    expirePendingChallenge(challengeKey, 'timeout');
                }, CHALLENGE_RESPONSE_WINDOW_MS)
            };

            socket.to(resolvedTargetId).emit('incoming_challenge', {
                challengerId: socket.id,
                challengerName: sanitizeTournamentName(socket.playerName || "Igrač"),
                challengeId: challengeKey,
                expiresAt
            });
            replyChallenge({ ok: true, leftMatchmaking });
        } else {
            replyChallenge({ ok: false, reason: 'err_player_not_on_server' });
        }
    });

    socket.on('challenge_response', (data = {}) => {
        const { challengerId, challengeId } = data || {};
        const accepted = data?.accepted === true;
        const challengerSocket = io.sockets.sockets.get(challengerId);
        const pending = findPendingChallengeForResponse(challengerId, socket.id, challengeId);

        if (accepted) {
            if (pending && challengeId && pending.key !== challengeId) {
                socket.emit('challenge_expired', {
                    reason: 'late_response',
                    message: 'Istekao je rok za odgovor na duel izazov. Nema pobede ni kazne.'
                });
                return;
            }

            if (!pending || !pending.challenge || Date.now() > pending.challenge.expiresAt) {
                if (pending) expirePendingChallenge(pending.key, 'late_response');
                else socket.emit('challenge_expired', {
                    reason: 'late_response',
                    message: 'Istekao je rok za odgovor na duel izazov. Nema pobede ni kazne.'
                });
                return;
            }

            if (!challengerSocket) {
                clearPendingChallenge(pending.key);
                socket.emit('error_msg', 'err_challenger_left');
                return;
            }

            const challengerUid = pending.challenge.challengerUid || getSocketUid(challengerId);
            const responderUid = pending.challenge.targetUid || getSocketUid(socket.id);
            if (isPlayerBusyForInvite(challengerId, challengerUid) || isPlayerBusyForInvite(socket.id, responderUid)) {
                clearPendingChallengesBetweenPlayers(challengerId, challengerUid, socket.id, responderUid);
                socket.emit('error_msg', 'err_player_busy');
                if (challengerSocket) challengerSocket.emit('error_msg', 'err_player_busy');
                return;
            }

            socket.clientBusyForInvites = false;
            socket.clientBusyReason = '';
            clearPendingChallengesBetweenPlayers(challengerId, challengerUid, socket.id, responderUid);
            const roomName = `duel_${challengerId}_${socket.id}`;

            clearSpectatingRoom(socket);
            clearSpectatingRoom(challengerSocket);
            socket.join(roomName);
            challengerSocket.join(roomName);

            playerRooms[socket.id] = roomName;
            playerRooms[challengerId] = roomName;
            startScoreSession(socket.id);
            startScoreSession(challengerId);

            console.log(`⚔️ DUEL POČINJE: ${challengerId} vs ${socket.id} u sobi ${roomName}`);

            roomState[roomName] = {
                matchId: createServerMatchId(),
                matchStartedAt: Date.now(),
                players: [challengerId, socket.id],
                playerUids: [challengerUid, responderUid],
                playerNames: [challengerSocket.playerName || "Igrač 1", socket.playerName || "Igrač 2"],
                turnIndex: 0,
                moveCount: 0,
                allScores: createEmptyScores(),
                kockiceVals: [0,0,0,0,0,0],
                zadrzane: [false,false,false,false,false,false],
                brojBacanja: 0,
                najavaAktivna: false,
                najavljenoPolje: null
            };
            const firstTurn = prepareOnlineFirstTurn(roomName);
            notifyOnlinePlayersStatusChanged();

            challengerSocket.emit('game_start', {
                ...firstTurn,
                roomId: roomName,
                opponent: socket.playerName || "Igrač 2",
                oppStats: socket.playerStats,
                oppPhoto: socket.photoUrl || '',
                oppUid: socket.playerId || registeredSockets[socket.id] || '',
                myIndex: 0,
                duelType: getOnlineDuelType(roomName),
                directDuel: true
            });
            socket.emit('game_start', {
                roomId: roomName,
                ...firstTurn,
                opponent: challengerSocket.playerName || "Igrač 1",
                oppStats: challengerSocket.playerStats,
                oppPhoto: challengerSocket.photoUrl || '',
                oppUid: challengerSocket.playerId || registeredSockets[challengerId] || '',
                myIndex: 1,
                duelType: getOnlineDuelType(roomName),
                directDuel: true
            });

            setTimeout(() => {
                if (!roomState[roomName] || roomState[roomName].gameFinished) return;
                challengerSocket.emit('online_room_resume_available', { roomId: roomName, directDuel: true });
                socket.emit('online_room_resume_available', { roomId: roomName, directDuel: true });
            }, 1200);

        } else {
            if (!pending) return;
            if (pending && challengeId && pending.key !== challengeId) return;
            if (pending) clearPendingChallenge(pending.key);
            if (!data || !data.busy) {
                notifyOnlinePlayersStatusChanged();
            }
            if (challengerSocket) {
                if (data && data.busy) {
                    socket.to(challengerId).emit('error_msg', 'err_player_busy');
                } else {
                    socket.to(challengerId).emit('challenge_declined', {});
                }
            }
        }
    });

    socket.on('game_over', async () => {
        const roomId = playerRooms[socket.id];
        const scoreSessionStartedAt = gameStartTimes[socket.id];
        const carriedDurationAtGameOver = gameCarriedDurations[socket.id];

        if (scoreSessionStartedAt) {
            setTimeout(() => {
                if (gameStartTimes[socket.id] === scoreSessionStartedAt && gameCarriedDurations[socket.id] === carriedDurationAtGameOver) {
                    clearScoreSession(socket.id);
                }
            }, TOP_SCORE_SUBMIT_GRACE_MS);
        }

        if (roomId) {
            if (isLocalRoomId(roomId)) {
                if (playerRooms[socket.id] === roomId) delete playerRooms[socket.id];
                socket.leave(roomId);
                return;
            }

            console.log(`🏁 Igra završena u sobi: ${roomId}`);
            const state = roomState[roomId];
            if (!state || state.gameFinished) return;

            if (!hasCompletedOnlineDuelScores(state)) {
                console.warn(`🚨 BLOKIRAN PRERANI GAME OVER: socket=${socket.id}, room=${roomId}`);
                emitAuthoritativeRoomState(socket, roomId, Array.isArray(state.players) ? state.players.indexOf(socket.id) : -1);
                return;
            }

            await settleCompletedOnlineRoom(roomId, socket.id);
        }
    });

    socket.on('request_rematch', (data = {}, ack) => {
        const roomId = playerRooms[socket.id];
        const state = roomId && roomState[roomId];
        const players = Array.isArray(state?.players) ? state.players : [];
        const tournamentRoom = getOnlineDuelType(roomId) === 'tournament';
        const ready = state?.gameFinished === true && players.length === 2
            && (!tournamentRoom || isTournamentDrawRematchAllowed(roomId, state))
            && players.includes(socket.id)
            && players.every(id => io.sockets.sockets.get(id)?.rooms.has(roomId));
        if (!ready) {
            if (typeof ack === 'function') ack({ ok: false, reason: 'rematch_unavailable' });
            return;
        }
        state.rematchRequestedBy = socket.id;
        state.rematchRequestedAt = Date.now();
        if (typeof ack === 'function') ack({ ok: true });
        socket.to(roomId).emit('rematch_requested', { roomId });
    });

    socket.on('decline_rematch', () => {
        const roomId = playerRooms[socket.id];
        const state = roomId && roomState[roomId];
        if (!state || !state.players?.includes(socket.id) || state.rematchRequestedBy === socket.id) return;
        const requester = state.rematchRequestedBy;
        state.rematchRequestedBy = null;
        state.rematchRequestedAt = null;
        if (requester) io.to(requester).emit('rematch_declined');
    });

    socket.on('accept_rematch', async (data = {}, ack) => {
        const roomId = playerRooms[socket.id];
        const state = roomId && roomState[roomId];
        const playersArr = Array.isArray(state?.players) ? [...state.players] : [];
        const tournamentRoom = getOnlineDuelType(roomId) === 'tournament';
        const ready = state?.gameFinished === true && playersArr.length === 2
            && (!tournamentRoom || isTournamentDrawRematchAllowed(roomId, state))
            && playersArr.includes(socket.id)
            && state.rematchRequestedBy && state.rematchRequestedBy !== socket.id
            && Date.now() - Number(state.rematchRequestedAt || 0) < 120000
            && playersArr.every(id => io.sockets.sockets.get(id)?.rooms.has(roomId));
        if (!ready) {
            if (typeof ack === 'function') ack({ ok: false, reason: 'rematch_unavailable' });
            return;
        }
        for (const clientId of playersArr) gameStartTimes[clientId] = Date.now();
        const p1 = io.sockets.sockets.get(playersArr[0]);
        const p2 = io.sockets.sockets.get(playersArr[1]);
        const roundInfo = tournamentRoom && state.tournamentScheduleId ? parseTournamentRoomId(roomId) : null;
        const scheduleId = roundInfo && getTournamentMatch(roundInfo.round, roundInfo.index)?.match?.scheduling?.id;
        const nextRoom = {
                    matchId: createServerMatchId(),
                    matchStartedAt: Date.now(),
                    ...(scheduleId ? { tournamentScheduleId: scheduleId } : {}),
                    players: playersArr,
                    playerUids: playersArr.map(playerSocketId => getSocketUid(playerSocketId)),
                    playerNames: [p1 ? p1.playerName : "Igrač 1", p2 ? p2.playerName : "Igrač 2"],
                    turnIndex: 0,
                    moveCount: 0,
                    allScores: createEmptyScores(),
                    kockiceVals: [0,0,0,0,0,0],
                    zadrzane: [false,false,false,false,false,false],
                    brojBacanja: 0,
                    najavaAktivna: false,
                    najavljenoPolje: null
        };
        if (scheduleId && tournamentState.auditPolicyVersion) {
            const valid = () => roomState[roomId] === state && state.gameFinished && p1?.connected && p2?.connected
                && p1.rooms.has(roomId) && p2.rooms.has(roomId) && getTournamentMatch(roundInfo.round, roundInfo.index)?.match?.scheduling?.id === scheduleId;
            if (!await persistAuditedTournamentGame(roomId, nextRoom, valid)) {
                if (typeof ack === 'function') ack({ ok: false, reason: 'err_server_conn' });
                return;
            }
        }
        clearFinishedRoomCleanup(roomId);
        roomState[roomId] = nextRoom;
        const firstTurn = prepareOnlineFirstTurn(roomId);
        notifyOnlinePlayersStatusChanged();
        if (typeof ack === 'function') ack({ ok: true });
        io.in(roomId).emit('rematch_started', { roomId, ...firstTurn });
        console.log(`🔄 Revanš pokrenut u sobi: ${roomId}`);
    });

    socket.on('tourney_reset', async () => {
        if (!requireTournamentAuth(socket)) return;
        if (!isTournamentAdmin(socket)) {
            console.warn(`⚠️ Odbijen pokušaj resetovanja turnira od ${socket.verifiedUid}.`);
            rejectTournamentAction(socket, 'err_invalid_room');
            return;
        }

        if ((tournamentReadinessCore.isPrestart(tournamentState) && tournamentState.players.length > 0)
            || (tournamentState.auditPolicyVersion && tournamentState.status === 'active')) {
            rejectTournamentAction(socket, 'tourney_readiness_reset_blocked');
            return;
        }

        console.log("⚠️ TURNIR JE RESETOVAN OD STRANE KORISNIKA!");
        await resetTournamentForNextCycle('admin');
    });

    socket.on('tourney_get_state', (data = {}) => {
        if (!tournamentStateInitialized) return;
        if (data?.clientProtocol === tournamentReliability.CLIENT_PROTOCOL) socket.tournamentClientProtocol = data.clientProtocol;
        socket.emit('tourney_state_update', { ...tournamentState, serverTime: Date.now() });
        emitTournamentReadinessNotices(socket).catch(() => {});
    });

    socket.on('tourney_get_notices', (data = {}) => {
        if (data?.clientProtocol === tournamentReliability.CLIENT_PROTOCOL) socket.tournamentClientProtocol = data.clientProtocol;
        emitTournamentReadinessNotices(socket).catch(() => {});
    });

    socket.on('tourney_get_reliability', () => {
        emitTournamentReliabilityStatus(socket).catch(() => {});
    });

    socket.on('tourney_prize_notice_read', async (data = {}) => {
        const uid = getVerifiedUid(socket);
        if (!uid || !MONGO_URI || typeof data?.id !== 'string' || !/^[a-f0-9]{64}$/.test(data.id)) return;
        try {
            await UserProfile.updateOne({ firebaseUid: uid }, { $pull: { pendingTournamentPrizes: { id: data.id } } },
                { writeConcern: { w: 'majority' } });
        } catch (error) {
            console.error('Tournament prize notice acknowledgement failed:', error.code || error.name);
        }
    });

    socket.on('tourney_notice_read', async (data = {}) => {
        const uid = requireTournamentAuth(socket);
        const noticeId = data?.noticeId;
        if (!uid || typeof noticeId !== 'string' || noticeId.length > 160 || !MONGO_URI) return;
        try { await getTournamentReadinessStore().acknowledge(uid, noticeId); }
        catch (error) { console.error('Tournament notice acknowledgement failed:', error.code || error.name); }
    });

    socket.on('tourney_readiness_confirm', async (data = {}) => {
        const uid = requireTournamentAuth(socket);
        const reply = (ok, reason) => socket.emit('tourney_readiness_result', { ok, reason,
            entryId: typeof data?.entryId === 'string' ? data.entryId : '', cycleId: typeof data?.cycleId === 'string' ? data.cycleId : '' });
        if (!uid) return reply(false, 'auth_required');
        if (!tournamentStateInitialized) {
            reply(false, 'err_server_conn');
            return;
        }
        try {
            const result = await runTournamentReadinessCommand('confirm', {
                uid, cycleId: data?.cycleId, entryId: data?.entryId, clientProtocol: data?.clientProtocol
            });
            reply(result.ok, result.reason);
            socket.emit('tourney_state_update', { ...tournamentState, serverTime: Date.now() });
        } catch (error) {
            console.error('Tournament readiness confirmation failed:', error.code || error.name);
            reply(false, 'err_server_conn');
        }
    });

    socket.on('get_tourney_stats', async () => {
        try {
            if (!MONGO_URI) {
                socket.emit('tourney_stats_data', [{ playerName: "Mock Šampion", wins: 5, championships: [] }]);
                return;
            }
            const stats = await buildTourneyStatsPayload();
            socket.emit('tourney_stats_data', stats);
        } catch (err) {
            console.error("Greška pri dohvatanju turnirske statistike:", err);
            socket.emit('tourney_stats_data', []);
        }
    });

    socket.on('tourney_register', async function registerTournament(playerData = {}) {
        const uid = requireTournamentAuth(socket);
        if (!uid) {
            socket.emit('tourney_register_result', { ok: false, reason: 'auth_required' });
            return;
        }
        if (!tournamentStateInitialized) {
            socket.emit('tourney_register_result', { ok: false, reason: 'err_server_conn' });
            return;
        }

        if (!tournamentReadinessCore.isManaged(tournamentState) && !legacyTournamentWrites.owns('registration')) {
            const edition = tournamentState.tournamentNumber;
            return legacyTournamentWrites.run('registration', () => profileWrites.run(uid, () => {
                if (getVerifiedUid(socket) !== uid) return socket.emit('tourney_register_result', { ok: false, reason: 'auth_required' });
                if (tournamentState.tournamentNumber !== edition || tournamentReadinessCore.isManaged(tournamentState)) {
                    return socket.emit('tourney_register_result', { ok: false, reason: 'tourney_readiness_stale' });
                }
                return registerTournament(playerData);
            }));
        }

        if (tournamentReadinessCore.isManaged(tournamentState)) {
            if (tournamentState.reliabilityPolicyVersion && !tournamentReliability.accepts(tournamentState, playerData)) {
                socket.emit('tourney_register_result', { ok: false, reason: 'tourney_client_update_required' });
                return;
            }
            if (playerData?.tournamentRulesAccepted !== true
                || playerData?.tournamentRulesVersion !== TOURNEY_PARTICIPATION_RULES_VERSION) {
                socket.emit('tourney_register_result', { ok: false, reason: 'tourney_rules_acceptance_required' });
                return;
            }
            try {
                const serverPi = await calculateTournamentPi(uid, playerData?.pi);
                const result = await runTournamentReadinessCommand('register', {
                    uid, cycleId: playerData?.cycleId, requestId: playerData?.entryRequestId,
                      joinAndStart: playerData?.joinAndStart === true,
                    policyVersion: playerData?.readinessPolicyVersion, accepted: playerData?.readinessPolicyAccepted,
                    clientProtocol: playerData?.clientProtocol, reliabilityRulesAccepted: playerData?.reliabilityRulesAccepted,
                    player: { name: sanitizeTournamentName(socket.playerName || playerData?.name),
                        photoUrl: sanitizeTournamentPhotoUrl(socket.photoUrl || playerData?.photoUrl),
                        pi: serverPi, participationRulesVersion: TOURNEY_PARTICIPATION_RULES_VERSION,
                        participationRulesAcceptedAt: Date.now() }
                });
                socket.emit('tourney_register_result', { ok: result.ok, reason: result.reason,
                    alreadyRegistered: result.alreadyRegistered, blockedEdition: result.blockedEdition });
                socket.emit('tourney_state_update', { ...tournamentState, serverTime: Date.now() });
            } catch (error) {
                console.error('Tournament readiness registration failed:', error.code || error.name);
                socket.emit('tourney_register_result', { ok: false, reason: 'err_server_conn' });
            }
            return;
        }

        if (tournamentState.status !== 'registration') {
            if (tournamentState.status === 'active' && tournamentState.players.some(p => p.id === uid)) {
                socket.emit('tourney_register_result', { ok: true, alreadyRegistered: true });
                return;
            }
            socket.emit('tourney_register_result', { ok: false, reason: 'msg_room_full' });
            return;
        }

        if (!MONGO_URI && tournamentState.players.some(p => p.id === uid)) {
            socket.emit('tourney_register_result', { ok: true, alreadyRegistered: true });
            return;
        }

        if (
            playerData.tournamentRulesAccepted !== true
            || playerData.tournamentRulesVersion !== TOURNEY_PARTICIPATION_RULES_VERSION
        ) {
            socket.emit('tourney_register_result', { ok: false, reason: 'tourney_rules_acceptance_required' });
            return;
        }

        const edition = tournamentState.tournamentNumber;
        try {
            const serverPi = await calculateTournamentPi(uid, playerData.pi);

            const tournamentPlayer = {
                id: uid,
                name: sanitizeTournamentName(socket.playerName || playerData.name),
                photoUrl: sanitizeTournamentPhotoUrl(socket.photoUrl || playerData.photoUrl),
                pi: serverPi,
                participationRulesVersion: TOURNEY_PARTICIPATION_RULES_VERSION,
                participationRulesAcceptedAt: Date.now()
            };

            let result;
            if (MONGO_URI) {
                result = await legacyTournamentRegistration.register(edition, tournamentPlayer);
            } else {
                if (tournamentState.tournamentNumber !== edition || tournamentState.status !== 'registration'
                    || tournamentState.players.length >= 8 || tournamentState.readinessPolicyVersion) {
                    socket.emit('tourney_register_result', { ok: false, reason: 'tourney_readiness_stale' });
                    return;
                }
                const state = structuredClone(tournamentState);
                seatLegacyTournamentPlayer(state, tournamentPlayer);
                result = { ok: true, state };
            }
            if (!result.ok) {
                socket.emit('tourney_register_result', { ok: false, reason: result.reason });
                return;
            }
            const sameRegistration = tournamentState.tournamentNumber === edition
                && tournamentState.status === 'registration' && !tournamentState.readinessPolicyVersion;
            if (sameRegistration) {
                const { status, players, bracket } = result.state;
                Object.assign(tournamentState, { status, players, bracket });
            }
            if (result.user) emitProfileSync(socket, result.user);
            socket.emit('tourney_register_result', {
                ok: true, alreadyRegistered: result.alreadyRegistered, balance: result.user?.balance
            });
            if (!sameRegistration) return;
            emitTournamentStateUpdate();
            if (result.alreadyRegistered) return;
            if (tournamentState.status === 'active') {
                scheduleTournamentAutoReset();
                queueTournamentPush(() => notifyTournamentStarted(), 'started', { retry: true });
            } else if (tournamentState.players.length === 7) {
                queueTournamentPush(() => notifyTournamentOneSpotLeft(), 'one_spot_left', { retry: true });
            }
        } catch (err) {
            console.error("Greška pri turnirskoj prijavi:", err);
            socket.emit('tourney_register_result', { ok: false, reason: 'err_server_conn' });
        }
    });

    socket.on('tourney_update_pi', async (data = {}) => {
        const uid = requireTournamentAuth(socket);
        if (!uid) return;
        if (tournamentReadinessCore.isPrestart(tournamentState)) return;

        const pi = await calculateTournamentPi(uid, data.pi);
        let updated = false;

        const player = tournamentState.players.find(p => p.id === uid);
        if (player && player.pi !== pi) {
            player.pi = pi;
            updated = true;
        }

        if (tournamentState.bracket) {
            ['qf', 'sf', 'f'].forEach(round => {
                if (tournamentState.bracket[round]) {
                    tournamentState.bracket[round].forEach(match => {
                        if (match) {
                            if (match.p1 && match.p1.id === uid && match.p1.pi !== pi) {
                                match.p1.pi = pi;
                                updated = true;
                            }
                            if (match.p2 && match.p2.id === uid && match.p2.pi !== pi) {
                                match.p2.pi = pi;
                                updated = true;
                            }
                        }
                    });
                }
            });
        }

        if (updated) {
            saveTournamentToDb();
            io.emit('tourney_state_update', tournamentState);
        }
    });

    socket.on('tourney_unregister', async function unregisterTournament(data = {}) {
        const uid = requireTournamentAuth(socket);
        if (!uid) {
            socket.emit('tourney_unregister_result', { ok: false, reason: 'auth_required' });
            return;
        }
        if (!tournamentStateInitialized) {
            socket.emit('tourney_unregister_result', { ok: false, reason: 'err_server_conn' });
            return;
        }

        if (!tournamentReadinessCore.isManaged(tournamentState) && !legacyTournamentWrites.owns('registration')) {
            const edition = tournamentState.tournamentNumber;
            return legacyTournamentWrites.run('registration', () => profileWrites.run(uid, () => {
                if (getVerifiedUid(socket) !== uid) return socket.emit('tourney_unregister_result', { ok: false, reason: 'auth_required' });
                if (tournamentState.tournamentNumber !== edition || tournamentReadinessCore.isManaged(tournamentState)) {
                    return socket.emit('tourney_unregister_result', { ok: false, reason: 'tourney_readiness_stale' });
                }
                return unregisterTournament(data);
            }));
        }

        if (tournamentReadinessCore.isManaged(tournamentState)) {
            try {
                const result = await runTournamentReadinessCommand('withdraw', {
                    uid, cycleId: data?.cycleId, entryId: data?.entryId
                });
                socket.emit('tourney_unregister_result', { ok: result.ok, reason: result.reason,
                    alreadyUnregistered: result.alreadyUnregistered, refundRecorded: result.ok });
                socket.emit('tourney_state_update', { ...tournamentState, serverTime: Date.now() });
            } catch (error) {
                console.error('Tournament readiness withdrawal failed:', error.code || error.name);
                socket.emit('tourney_unregister_result', { ok: false, reason: 'err_server_conn' });
            }
            return;
        }

        if (tournamentState.status !== 'registration') {
            socket.emit('tourney_unregister_result', { ok: false, reason: 'tourney_cannot_unregister' });
            return;
        }

        if (!tournamentState.players.some(p => p.id === uid)) {
            socket.emit('tourney_unregister_result', { ok: true, alreadyUnregistered: true });
            return;
        }

        try {
            const tournamentNumber = tournamentState.tournamentNumber;
            const result = MONGO_URI
                ? await legacyTournamentWithdrawals.withdraw(uid, tournamentNumber)
                : { ok: true, state: { ...tournamentState, players: tournamentState.players.filter(player => player.id !== uid) } };
            if (!result.ok) {
                socket.emit('tourney_unregister_result', { ok: false, reason: result.reason });
                return;
            }
            if (result.state && tournamentState.tournamentNumber === tournamentNumber && tournamentState.status === 'registration') {
                tournamentState.players = result.state.players;
                tournamentState.bracket = result.state.bracket;
                tournamentState.pushFlags = result.state.pushFlags;
                if (!MONGO_URI) removePlayerFromTournamentBracket(uid);
            }
            io.emit('tourney_state_update', tournamentState);

            if (result.user) emitProfileSync(socket, result.user);
            socket.emit('tourney_unregister_result', {
                ok: true,
                alreadyUnregistered: result.alreadyUnregistered,
                balance: result.user ? result.user.balance : undefined
            });
            console.log(`↩️ Poništena prijava za turnir: ${uid}`);
        } catch (err) {
            console.error("Greška pri turnirskoj odjavi:", err);
            socket.emit('tourney_unregister_result', { ok: false, reason: 'err_server_conn' });
        }
    });

    socket.on('tourney_propose_time', async (data = {}) => {
        const uid = requireTournamentAuth(socket);
        if (!uid) return;
        if (tournamentSchedulingCore.isManaged(tournamentState)) {
            return handleTournamentScheduling(socket, 'propose', data, uid);
        }

        if (!isTournamentSchedulingUnlocked()) {
            return rejectTournamentAction(socket, 'tourney_schedule_locked_until_full');
        }

        const matchInfo = getTournamentMatch(data.round, data.index);
        if (!matchInfo) return rejectTournamentAction(socket, 'err_invalid_room');

        const { match, index } = matchInfo;
        if (!isTournamentParticipant(match, uid)) return rejectTournamentAction(socket, 'err_invalid_room');

        const proposedTime = normalizeTournamentTime(data.proposedTime);
        if (!proposedTime) return rejectTournamentAction(socket, 'err_invalid_room');

        match.proposedTime = proposedTime;
        match.proposedById = uid;
        match.timeAccepted = false;
        match.time = null;
        saveTournamentToDb();
        io.emit('tourney_state_update', tournamentState);
        queueTournamentPush(() => notifyTournamentTimeProposed(match, data.round, index, uid), 'time_proposed');
    });

    socket.on('tourney_accept_time', async (data = {}) => {
        const uid = requireTournamentAuth(socket);
        if (!uid) return;
        if (tournamentSchedulingCore.isManaged(tournamentState)) {
            return handleTournamentScheduling(socket, 'accept', data, uid);
        }

        if (!isTournamentSchedulingUnlocked()) {
            return rejectTournamentAction(socket, 'tourney_schedule_locked_until_full');
        }

        const matchInfo = getTournamentMatch(data.round, data.index);
        if (!matchInfo) return rejectTournamentAction(socket, 'err_invalid_room');

        const { match, index } = matchInfo;
        if (!isTournamentParticipant(match, uid)) return rejectTournamentAction(socket, 'err_invalid_room');
        if (!match.proposedTime) return rejectTournamentAction(socket, 'err_invalid_room');
        if (match.proposedById && match.proposedById === uid) return rejectTournamentAction(socket, 'err_invalid_room');

        match.timeAccepted = true;
        match.time = match.proposedTime;
        match.pushRemindersSent = {};
        saveTournamentToDb();
        io.emit('tourney_state_update', tournamentState);
        queueTournamentPush(() => notifyTournamentTimeAccepted(match, data.round, index), 'time_accepted');
        queueTournamentPush(() => notifyTournamentFinalScheduled(match, data.round, index), 'final_scheduled', { retry: true });
    });

    socket.on('tourney_start_duel', (data = {}) => {
        const uid = requireTournamentAuth(socket);
        if (!uid) return;
        if (tournamentState.reliabilityPolicyVersion && !tournamentReliability.accepts(tournamentState, data)) {
            return rejectTournamentAction(socket, 'tourney_client_update_required');
        }

        if (!isTournamentSchedulingUnlocked()) {
            return rejectTournamentAction(socket, 'tourney_schedule_locked_until_full');
        }

        const matchInfo = getTournamentMatch(data.round, data.index);
        if (!matchInfo) return rejectTournamentAction(socket, 'err_invalid_room');

        const { match, index } = matchInfo;
        if (!isTournamentParticipant(match, uid)) return rejectTournamentAction(socket, 'err_invalid_room');
        if (match.winnerId || !match.timeAccepted) return rejectTournamentAction(socket, 'err_invalid_room');
        if (tournamentSchedulingCore.isManaged(tournamentState) && (
            data.cycleId !== tournamentState.registrationCycleId || data.scheduleId !== match.scheduling?.id
            || data.acceptedId !== match.scheduling?.accepted?.id
            || !canStartManagedTournamentMatch(match, data.round, index))) {
            return rejectTournamentAction(socket, 'tourney_schedule_stale');
        }

        const opponent = getTournamentOpponent(match, uid);
        const starter = getTournamentPlayer(match, uid);
        if (!opponent) return rejectTournamentAction(socket, 'err_invalid_room');

        if (isPlayerBusyForInvite(socket.id, uid)) {
            socket.emit('error_msg', 'err_player_busy');
            return;
        }

        if (tournamentState.auditPolicyVersion) {
            const at = Date.now();
            const a = match.scheduling.accepted;
            queueTournamentAuditObservation(tournamentAudit.event(tournamentState, data.round, index, match,
                'launch_requested', [a.id, uid, Math.floor(at / 30000)], at, { actorUid: uid,
                    details: { acceptedId: a.id, scheduledAt: a.at, opponentConnected: !!onlinePlayers[opponent.id] } }));
        }

        if (onlinePlayers[opponent.id]) {
            const opponentSocketId = onlinePlayers[opponent.id];
            if (isPlayerBusyForInvite(opponentSocketId, opponent.id)) {
                socket.emit('error_msg', 'err_player_busy');
                return;
            }

            const existingInvite = findPendingTournamentDuelInvite(socket.id, opponentSocketId, String(data.round || ''), index);
            if (existingInvite) {
                socket.emit('tourney_duel_pending', {
                    opponentName: sanitizeTournamentName(opponent.name || 'Igrač'),
                    expiresAt: existingInvite.invite.expiresAt
                });
                return;
            }
            if (tournamentSchedulingCore.isManaged(tournamentState) && isTournamentMatchInPlay(data.round, index)) {
                return rejectTournamentAction(socket, 'tourney_schedule_busy');
            }

            const matchRoomId = `tourney_${data.round}_${index}_${Date.now()}_${Math.floor(Math.random() * 100000)}`;
            const createdAt = Date.now();
            const expiresAt = Math.min(createdAt + ROOM_INVITE_RESPONSE_WINDOW_MS, match.scheduling?.deadlineAt ?? Infinity);
            pendingTournamentDuelInvites[matchRoomId] = {
                matchRoomId,
                starterSocketId: socket.id,
                targetSocketId: opponentSocketId,
                starterUid: uid,
                targetUid: opponent.id,
                starterName: sanitizeTournamentName(starter?.name || socket.playerName || 'Igrač'),
                targetName: sanitizeTournamentName(opponent.name || 'Igrač'),
                round: String(data.round || ''),
                index,
                cycleId: tournamentState.registrationCycleId,
                scheduleId: match.scheduling?.id,
                acceptedId: match.scheduling?.accepted?.id,
                createdAt,
                expiresAt,
                timeoutId: setTimeout(() => {
                    expirePendingTournamentDuelInvite(matchRoomId);
                }, Math.max(1, expiresAt - createdAt))
            };
            if (tournamentState.auditPolicyVersion) observeTournamentInvite(pendingTournamentDuelInvites[matchRoomId], 'invite_sent', uid, createdAt);

            io.to(opponentSocketId).emit('tourney_duel_ready', {
                matchRoomId,
                targetId: opponent.id,
                opponentName: sanitizeTournamentName(starter?.name || socket.playerName),
                expiresAt
            });
            socket.emit('tourney_duel_pending', {
                opponentName: sanitizeTournamentName(opponent.name || 'Igrač'),
                expiresAt
            });
        } else {
            if (tournamentState.notificationPolicyVersion) {
                queueManagedTournamentDuelNotice(data.round, index, uid).catch(error => {
                    console.error('[Tournament notices] Duel request:', error.code || error.name);
                });
            } else {
                queueTournamentPush(() => notifyTournamentDuelRequested(match, data.round, index, uid), 'duel_requested');
            }
            socket.emit('error_msg', 'err_tourney_opp_offline');
        }
    });

    socket.on('tourney_attendance', async (data = {}, ack) => {
        const uid = requireTournamentAuth(socket);
        const ok = uid ? await recordTournamentAppointmentPresence(socket, data, uid) : false;
        if (typeof ack === 'function') ack({ ok });
    });

    socket.on('tourney_duel_response', (data = {}) => {
        const matchRoomId = String(data.matchRoomId || '');
        const invite = pendingTournamentDuelInvites[matchRoomId] || null;
        if (!invite) {
            socket.emit('tourney_duel_expired', {
                matchRoomId,
                opponentName: 'Igrač'
            });
            return;
        }

        const responderUid = getSocketUid(socket.id);
        if (tournamentSchedulingCore.isManaged(tournamentState) && getVerifiedUid(socket) !== invite.targetUid) return;
        if (tournamentState.reliabilityPolicyVersion && !tournamentReliability.accepts(tournamentState, data)) {
            return rejectTournamentAction(socket, 'tourney_client_update_required');
        }
        if (invite.targetSocketId !== socket.id && (!responderUid || responderUid !== invite.targetUid)) {
            return;
        }

        clearPendingTournamentDuelInvite(matchRoomId);

        const starterSocket = io.sockets.sockets.get(invite.starterSocketId);
        if (!starterSocket) {
            socket.emit('tourney_duel_expired', {
                matchRoomId,
                opponentName: invite.starterName || 'Igrač'
            });
            return;
        }

        if (data.busy === true) {
            if (tournamentState.auditPolicyVersion) observeTournamentInvite(invite, 'invite_busy', invite.targetUid);
            starterSocket.emit('tourney_duel_busy', {
                matchRoomId,
                opponentName: invite.targetName || 'Igrač'
            });
            return;
        }

        if (data.accepted !== true) {
            if (tournamentState.auditPolicyVersion) observeTournamentInvite(invite, 'invite_declined', invite.targetUid);
            starterSocket.emit('tourney_duel_declined', {
                matchRoomId,
                opponentName: invite.targetName || 'Igrač'
            });
            return;
        }

        if (Date.now() > invite.expiresAt) {
            if (tournamentState.auditPolicyVersion) observeTournamentInvite(invite, 'invite_expired', null);
            socket.emit('tourney_duel_expired', {
                matchRoomId,
                opponentName: invite.starterName || 'Igrač'
            });
            starterSocket.emit('tourney_duel_expired', {
                matchRoomId,
                opponentName: invite.targetName || 'Igrač'
            });
            return;
        }

        if (isPlayerBusyForInvite(invite.starterSocketId, invite.starterUid) ||
            isPlayerBusyForInvite(socket.id, invite.targetUid)) {
            starterSocket.emit('tourney_duel_busy', {
                matchRoomId,
                opponentName: invite.targetName || 'Igrač'
            });
            socket.emit('error_msg', 'err_player_busy');
            return;
        }

        const match = getTournamentMatch(invite.round, invite.index)?.match;
        if (!match) {
            socket.emit('error_msg', 'err_invalid_room');
            starterSocket.emit('error_msg', 'err_invalid_room');
            return;
        }

        if (tournamentSchedulingCore.isManaged(tournamentState)) {
            if (getVerifiedUid(starterSocket) !== invite.starterUid || invite.cycleId !== tournamentState.registrationCycleId
                || invite.scheduleId !== match.scheduling?.id || invite.acceptedId !== match.scheduling?.accepted?.id
                || !canStartManagedTournamentMatch(match, invite.round, invite.index) || isTournamentMatchInPlay(invite.round, invite.index)) {
                socket.emit('error_msg', 'tourney_schedule_stale');
                starterSocket.emit('error_msg', 'tourney_schedule_stale');
                return;
            }
            const expiresAt = Math.min(Date.now() + 120000, match.scheduling.deadlineAt);
            const seats = [{ uid: invite.starterUid, socketId: starterSocket.id }, { uid: invite.targetUid, socketId: socket.id }];
            authorizedTournamentRooms.set(matchRoomId, { cycleId: invite.cycleId, scheduleId: invite.scheduleId,
                acceptedId: invite.acceptedId, seats, expiresAt });
            if (tournamentState.auditPolicyVersion) observeTournamentInvite(invite, 'invite_accepted', invite.targetUid);
            setTimeout(() => {
                if (!authorizedTournamentRooms.delete(matchRoomId)) return;
                if (privateRooms[matchRoomId] && !roomState[matchRoomId]) cleanupOnlineRoom(matchRoomId);
                for (const seat of seats) io.to(seat.socketId).emit('tourney_duel_expired', { matchRoomId, reason: 'tourney_schedule_stale' });
            }, Math.max(1, expiresAt - Date.now())).unref();
        }
        starterSocket.emit('tourney_join_allowed', matchRoomId);
        socket.emit('tourney_join_allowed', matchRoomId);
    });

    socket.on('tourney_submit_winner', async (data = {}) => {
        const uid = requireTournamentAuth(socket);
        if (!uid) return;

        const matchInfo = getTournamentMatch(data.round, data.index);
        if (!matchInfo) return rejectTournamentAction(socket, 'err_invalid_room');

        const { match, index } = matchInfo;
        const round = String(data.round || '');
        const winnerId = String(data.winnerId || '');
        if (!isTournamentParticipant(match, uid) || winnerId !== uid) return rejectTournamentAction(socket, 'err_invalid_room');

        if (match && (match.winnerId === null || match.winnerId === undefined)) {
            const activeRoomId = playerRooms[socket.id];
            const activeRoomInfo = parseTournamentRoomId(activeRoomId);
            const roomMatchesSubmittedMatch = activeRoomInfo
                && activeRoomInfo.round === round
                && activeRoomInfo.index === index
                && (!tournamentState.schedulingPolicyVersion || isCurrentTournamentRoomAttempt(activeRoomId, match));
            const regularScores = roomMatchesSubmittedMatch
                ? getTournamentRoomMatchScores(activeRoomId, match)
                : null;

            if (regularScores) {
                if (tournamentState.auditPolicyVersion) {
                    if (regularScores.p1Score !== regularScores.p2Score
                        && (regularScores.p1Score > regularScores.p2Score ? match.p1.id : match.p2.id) === uid) {
                        const receipt = roomState[activeRoomId]?.tournamentAuditGame;
                        if (receipt) await settleAuditedTournamentGame(receipt, { winnerId: uid });
                    }
                    return;
                }
                if (regularScores.p1Score === regularScores.p2Score) {
                    await recordTournamentDrawReplay(activeRoomId);
                    return rejectTournamentAction(socket, 'err_invalid_room');
                }

                const scoreWinnerId = regularScores.p1Score > regularScores.p2Score ? match.p1.id : match.p2.id;
                if (scoreWinnerId !== winnerId) {
                    return rejectTournamentAction(socket, 'err_invalid_room');
                }

                setTournamentMatchResult(match, 'regular', regularScores.p1Score, regularScores.p2Score);
                match.lastResolvedGameId = roomState[activeRoomId]?.matchId || '';
            } else {
                console.warn(`⚠️ TURNIR: Nije moguće izvući regularan skor za ${round}/${index} iz sobe ${activeRoomId || 'n/a'}.`);
                return rejectTournamentAction(socket, 'err_invalid_room');
            }

            match.winnerId = winnerId;
            const winnerObj = match.p1.id === winnerId ? match.p1 : match.p2;
            advanceTournamentBracket(round, index, winnerObj);
            if (tournamentState.schedulingPolicyVersion) emitTournamentStateUpdate();
            else io.emit('tourney_state_update', tournamentState);

            if (round === 'f') {
                try {
                    await settleTournamentFinalPrizes(match, winnerObj);
                    if (match.prizesAwarded) {
                        await recordTournamentChampion(match, winnerObj);
                        queueTournamentPush(() => notifyTournamentChampion(match, winnerObj), 'champion_announced', { retry: true });
                    }
                } catch (err) {
                    console.error("Greška pri upisu pobednika turnira u bazu:", err);
                }
            }
        } else if (round === 'f' && match.winnerId === winnerId && !match.prizesAwarded) {
            const winnerObj = match.p1.id === winnerId ? match.p1 : match.p2;
            try {
                await settleTournamentFinalPrizes(match, winnerObj);
                if (match.prizesAwarded) {
                    await recordTournamentChampion(match, winnerObj);
                    queueTournamentPush(() => notifyTournamentChampion(match, winnerObj), 'champion_announced', { retry: true });
                }
            } catch (err) {
                console.error("Greška pri ponovnom upisu finala turnira:", err);
            }
        } else if (match && match.winnerId !== winnerId) {
            return rejectTournamentAction(socket, 'err_invalid_room');
        }
    });
    
    // ==================================================================
    // 6. DISKONEKCIJA (SA RECONNECT GRACE TOLERANCIJOM I H2H KAZNOM)
    // ==================================================================
    socket.on('disconnect', (reason = '') => {
        console.log('⚠️ Klijent izgubio vezu:', socket.id, reason || 'unknown');
        
        if (socket.isSpectator && socket.spectatingRoom) {
            const roomId = socket.spectatingRoom;
            socket.isSpectator = false;
            socket.spectatingRoom = null;
            updateRoomSpectators(roomId);
        }

        activeConnections.delete(socket.id);
        const pid = registeredSockets[socket.id];
        const activeRoomId = playerRooms[socket.id];
        const activeRoomState = activeRoomId ? roomState[activeRoomId] : null;
        if (activeRoomId && activeRoomState && !activeRoomState.gameFinished) {
            resetMonitorRuntimeDayIfNeeded();
            monitorRuntimeMetrics.disconnectsToday += 1;
            updateMonitorDaily({ disconnectsToday: 1 });
        }
        clearChallengesForSocket(socket.id);
        clearPendingRoomInvitesForSocket(socket.id);
        clearPendingTournamentDuelInvitesForSocket(socket.id);

        if (pid && activeRoomId && !(activeRoomState && activeRoomState.gameFinished)) {
            beginReconnectGraceForSocket(socket, activeRoomId, 'disconnect', reason);
        } else {
            if (activeRoomId) {
                const stateOnDisconnect = roomState[activeRoomId];
                const winnerSocketId = Array.isArray(stateOnDisconnect?.players)
                    ? stateOnDisconnect.players.find(id => id !== socket.id)
                    : '';
                const winnerParticipant = stateOnDisconnect && winnerSocketId
                    ? getRoomParticipantMeta(stateOnDisconnect, winnerSocketId)
                    : null;
                const loserParticipant = stateOnDisconnect
                    ? getRoomParticipantMeta(stateOnDisconnect, socket.id)
                    : null;
                socket.to(activeRoomId).emit('opponent_left', {
                    roomId: activeRoomId,
                    winnerId: winnerSocketId || '',
                    loserId: socket.id,
                    duelType: getOnlineDuelType(activeRoomId),
                    winnerName: winnerParticipant?.name || 'Igrac',
                    loserName: loserParticipant?.name || 'Igrac'
                });
                cleanupOnlineRoom(activeRoomId);
            }
        }

        if (pid && onlinePlayers[pid] === socket.id) {
            delete onlinePlayers[pid]; 
        }
        delete registeredSockets[socket.id];

        clearScoreSession(socket.id);
        delete pendingGameRewards[socket.id];

        if (waitingPlayer && waitingPlayer.id === socket.id) {
            waitingPlayer = null;
        }

        updateOnlineCount();
    });
});

setTimeout(() => {
    runLeagueChampionPushCheck();
}, 15000);

setInterval(() => {
    runLeagueChampionPushCheck();
}, LEAGUE_CHAMPION_PUSH_INTERVAL_MS);

setInterval(() => {
    const now = Date.now();
    let obrisano = 0;
    for (const ip in chatBans) {
        if (now > chatBans[ip].banUntil + (24 * 60 * 60 * 1000)) { 
            delete chatBans[ip];
            obrisano++;
        }
    }
    for (const uid in globalChatRateLimits) {
        const state = globalChatRateLimits[uid];
        if (!state || now - (state.lastSeenAt || state.lastAt || 0) > GLOBAL_CHAT_RATE_LIMIT_TTL_MS) {
            delete globalChatRateLimits[uid];
        }
    }
    for (const uid in globalChatReportLimits) {
        if (now - globalChatReportLimits[uid] > GLOBAL_CHAT_REPORT_COOLDOWN_MS) {
            delete globalChatReportLimits[uid];
        }
    }
    if (obrisano > 0) {
        console.log(`🧹 Očišćeno ${obrisano} isteklih banova iz memorije.`);
    }
}, 60 * 60 * 1000);

scheduleGlobalChatWeeklyReset();

// ==================================================================
// ANTI-SLEEP (SELF-PING) MEHANIZAM
// ==================================================================
const SERVER_URL = 'https://yamb-of-the-balkan.onrender.com'; 

if (SERVER_RUNTIME.environment === 'production') setInterval(() => {
    https.get(SERVER_URL, (res) => {
        if (res.statusCode === 200) {
            console.log('☕ Self-ping uspešan: Server je budan.');
        }
    }).on('error', (err) => {
        console.log('❌ Self-ping greška: ' + err.message);
    });
}, 10 * 60 * 1000); 

const PORT = process.env.PORT || 3000;
if (ACCOUNT_DELETION_ENABLED) {
    const deletionWorker = setInterval(() => {
        accountDeletion.work().catch(() => console.error('[Account deletion] Worker unavailable.'));
    }, 15000);
    deletionWorker.unref();
}
server.listen(PORT, SERVER_RUNTIME.environment === 'test' ? '127.0.0.1' : undefined, () => {
    console.log(`🚀 Yamb Server sluša na portu ${PORT}`);
    if (MONGO_URI) startPlayUpdateNotices({ environment: SERVER_RUNTIME.environment, env: process.env,
        notices: PlayerGameNotice, available: () => mongoose.connection.readyState === 1,
        onPublished: () => io.emit('player_mailbox_official_changed'),
        onError: (stage, error) => console.warn('[Play update notice] Retry pending:', stage,
            typeof error.response?.status === 'number' ? error.response.status : error.name) });
    if (MAINTENANCE_MODE) {
        console.log('🛠️ MAINTENANCE_MODE je uključen: igrači vide YotB ekran održavanja.');
    }
});
