'use strict';

// Delivery window for event news. Player balances and existing inbox history are independent.
function isRecentMailboxEvent(value, now = Date.now()) {
    const at = value == null ? NaN : new Date(value).getTime();
    return Number.isFinite(at) && at <= now && now - at < 24 * 60 * 60 * 1000;
}

module.exports = { isRecentMailboxEvent };
