'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const gateSource = source.slice(source.indexOf('const BOARD_START_WINDOW_MS'), source.indexOf('function startTurnTimer('));

function fixture(tournament = false) {
    const room = { players: ['a', 'b'], playerUids: ['A', 'B'], matchId: 'attempt-1' };
    const roomId = 'fixture';
    const sockets = new Map(room.players.map(id => [id, { id, connected: true, handshake: { auth: { boardReady: 1 } } }]));
    const events = [];
    let now = 0, tick, grace = false;
    const ctx = vm.createContext({
        roomState: { [roomId]: room }, playerRooms: { a: roomId, b: roomId }, ghostSessions: {},
        io: { sockets: { sockets }, to: id => ({ emit: (name, data) => events.push({ name, id, data }) }) },
        Date: { now: () => now }, setInterval(fn) { tick = fn; return { unref() {} }; }, clearInterval() {},
        hasActiveDisconnectGraceForRoom: () => grace,
        startTurnTimer() { events.push({ name: 'clock', now }); },
        emitAuthoritativeRoomState(socket) { events.push({ name: 'sync', id: socket.id }); },
        isTournamentRoomId: () => tournament,
        recordTournamentNetworkReplay: async (id, reason) => { events.push({ name: 'replay', id, reason }); return true; },
        rememberEndedOnlineRoom() {}, cleanupOnlineRoom() { delete ctx.roomState[roomId]; }
    });
    vm.runInContext(gateSource, ctx);
    return { room, sockets, events,
        begin: () => ctx.prepareOnlineFirstTurn(roomId),
        advance(ms) { now += ms; tick(); },
        grace(value) { grace = value; },
        confirm(id, matchId = room.matchId) { ctx.acceptOnlineBoardReady(sockets.get(id) || { id }, { roomId, matchId }); },
        count: name => events.filter(event => event.name === name).length };
}

async function main() {
    const f = fixture();
    assert.equal(f.begin().boardPending, true);
    f.confirm('b');
    f.confirm('b');
    f.confirm('a', 'old-attempt');
    f.confirm('spectator');
    f.advance(103000);
    assert.equal(f.count('clock'), 0);
    assert(f.events.some(e => e.name === 'sync' && e.id === 'a'));
    f.grace(true);
    f.confirm('a');
    assert.equal(f.count('clock'), 0);
    f.grace(false);
    f.confirm('a');
    f.confirm('a');
    assert.deepEqual(f.events.filter(e => e.name === 'clock'), [{ name: 'clock', now: 103000 }]);
    assert.deepEqual(f.events.slice(-2).map(e => e.id), ['a', 'b']);

    for (const tournament of [false, true]) {
        const missing = fixture(tournament);
        missing.begin();
        missing.confirm('a');
        missing.advance(120000);
        missing.confirm('b');
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(missing.count('clock'), 0);
        assert.equal(missing.count('replay'), Number(tournament));
        const notices = missing.events.filter(e => e.name === 'match_ended_without_penalty');
        assert.equal(notices.length, 1);
        assert.equal(notices[0].data.reason, 'board_ready_timeout');
        assert.equal(notices[0].data.tournamentReplay, tournament);
    }

    const mixed = fixture();
    delete mixed.sockets.get('a').handshake.auth.boardReady;
    assert.equal(mixed.begin().boardPending, false);
    assert.equal(mixed.count('clock'), 1);
    console.log('PASS: delayed board, resync, duplicate/stale/foreign confirmations, active grace, single clock, neutral expiry and legacy client.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
